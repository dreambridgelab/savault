'use strict';

const fs = require('node:fs/promises');
const { parseArgs } = require('node:util');
const { sourceLink } = require('../core/links');
const { saveBatch } = require('../targets/markdown');

const FORMAT = 'savault-discover/v1';
const MAX_LIMIT = 20;
const TIMEOUT_MS = 15000;
const USAGE = [
  'discover search <query> [--provider archive|youtube] [--limit 1..20] [--review NEW.json]',
  'discover pick --review FILE.json [--out DIR] -- <result-id>',
];

function resultUrl(provider, id) {
  if (typeof id === 'string') {
    if (provider === 'archive' && /^[a-z\d][a-z\d._-]*$/i.test(id)) return 'https://archive.org/details/' + id;
    if (provider === 'youtube' && /^[\w-]{11}$/.test(id)) return 'https://www.youtube.com/watch?v=' + id;
  }
  throw new Error('Invalid ' + provider + ' result ID.');
}

// Both APIs may encode punctuation. Archive descriptions can contain formatting tags.
function previewText(value) {
  const fields = Array.isArray(value) ? value : [value];
  const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  return fields.filter(v => typeof v === 'string').join(' ')
    .replace(/<!--[\s\S]*?-->|<\/?[a-z][\w:-]*(?:\s[^<>]*?)?\s*\/?>/gi, ' ')
    .replace(/&(amp|quot|apos|lt|gt|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (original, entity) => {
      if (!entity.startsWith('#')) return named[entity.toLowerCase()];
      const hex = entity[1].toLowerCase() === 'x';
      const code = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return original;
      return String.fromCodePoint(code);
    })
    .replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, ' ').trim();
}

function makeResult(provider, id, title, description) {
  const url = resultUrl(provider, id);
  return { provider, id, url, title: previewText(title) || id, description: previewText(description) };
}

function requestFor(provider, query, limit, env) {
  const headers = { Accept: 'application/json' };
  let url;
  if (provider === 'archive') {
    url = new URL('https://archive.org/advancedsearch.php');
    for (const field of ['identifier', 'title', 'description']) url.searchParams.append('fl[]', field);
    url.searchParams.set('output', 'json');
    url.searchParams.set('rows', String(limit));
    url.searchParams.set('page', '1');
  } else {
    const key = env.YOUTUBE_API_KEY?.trim();
    if (!key) throw new Error('Public YouTube search requires YOUTUBE_API_KEY in the local environment.');
    url = new URL('https://www.googleapis.com/youtube/v3/search');
    url.searchParams.set('type', 'video');
    url.searchParams.set('part', 'snippet');
    url.searchParams.set('maxResults', String(limit));
    headers['X-Goog-Api-Key'] = key;
  }
  url.searchParams.set('q', query);
  return { url, headers };
}

async function requestJson(provider, request, fetch) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let response;
  let data;
  try {
    response = await fetch(request.url.href, { headers: request.headers, signal, redirect: 'error', credentials: 'omit' });
    data = await response.json();
  } catch {
    if (signal.aborted) throw new Error(provider + ' search timed out after 15 seconds.');
    if (!response) throw new Error(provider + ' search could not reach the public API.');
    if (response.ok) throw new Error(provider + ' search could not read the JSON response.');
  }
  // Provider messages may echo request data. Surface only known status/reason codes.
  if (!response.ok || data?.error || (data?.responseHeader?.status != null && data.responseHeader.status !== 0)) {
    const reason = data?.error?.errors?.[0]?.reason;
    const known = ['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded', 'keyInvalid', 'accessNotConfigured', 'forbidden'];
    throw new Error(provider + ' API error (HTTP ' + response.status + (known.includes(reason) ? ', ' + reason : '') + ').');
  }
  return data;
}

function readResults(provider, data, limit) {
  if (provider === 'archive') {
    const { docs, numFound } = data?.response || {};
    if (!Array.isArray(docs) || !Number.isSafeInteger(numFound) || numFound < docs.length || (numFound > 0 && !docs.length)) {
      throw new Error('Invalid archive search response.');
    }
    return docs.slice(0, limit).map(row => makeResult(provider, row?.identifier, row?.title, row?.description));
  }
  if (!Array.isArray(data?.items)) throw new Error('Invalid youtube search response.');
  return data.items.slice(0, limit).map(row => makeResult(provider, row?.id?.videoId, row?.snippet?.title, row?.snippet?.description));
}

async function search(provider, query, limit, dependencies, file) {
  const request = requestFor(provider, query, limit, dependencies.env || process.env);
  const fetch = dependencies.fetch || require('../core/net').netFetch;
  // Reserve a new name before spending a request. A partial JSON document cannot be picked.
  const handle = file && await fs.open(file, 'wx', 0o600);
  let complete = false;
  try {
    const data = await requestJson(provider, request, fetch);
    const results = readResults(provider, data, limit);
    const review = { format: FORMAT, provider, query, limit, maxLimit: MAX_LIMIT, returned: results.length, results };
    if (handle) await handle.writeFile(JSON.stringify(review, null, 2) + '\n');
    complete = true;
    return review;
  } finally {
    if (handle) {
      await handle.close();
      if (!complete) await fs.unlink(file);
    }
  }
}

function noteText(text) {
  return text.replace(/[\r\n]+/g, ' ').replace(/([\\<`])/g, '\\$1')
    .replace(/!\[/g, '!\\[').replace(/\](?=\s*(?:\(|\[))/g, '\\]');
}

async function pick(file, id, out) {
  let review;
  const contents = await fs.readFile(file, 'utf8');
  try {
    review = JSON.parse(contents.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('Invalid review JSON.');
  }
  if (review?.format !== FORMAT || !['archive', 'youtube'].includes(review.provider) || !Array.isArray(review.results)
      || !Number.isInteger(review.limit) || review.limit < 1 || review.limit > MAX_LIMIT || review.results.length > review.limit) {
    throw new Error('Expected a Savault discover review.');
  }
  const matches = review.results.filter(row => row?.id === id);
  if (matches.length !== 1) throw new Error('Select exactly one result by its ID from this review.');
  const [row] = matches;
  const url = resultUrl(review.provider, id);
  if (row.provider !== review.provider || row.url !== url || typeof row.title !== 'string' || !row.title.trim()
      || typeof row.description !== 'string') throw new Error('Invalid reviewed result.');
  // Notes render these strings as Markdown. Keep external metadata inert when opened.
  const item = { ...sourceLink(url), title: noteText(row.title) };
  if (row.description) item.description = noteText(row.description);
  const [saved] = await saveBatch(out, [item]);
  return { provider: row.provider, id, saved };
}

async function run(argv, dependencies = {}) {
  if (!Array.isArray(argv) || argv.some(v => typeof v !== 'string')) throw new Error('Expected string arguments.');
  if (argv.length === 1 && argv[0] === '--help') return { usage: USAGE, defaultProvider: 'archive', defaultLimit: 5, defaultOut: './out' };
  const [command, ...args] = argv;
  if (command !== 'search' && command !== 'pick') throw new Error(USAGE.join('\n'));
  const str = { type: 'string' };
  const options = command === 'search' ? { provider: str, limit: str, review: str } : { review: str, out: str };
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true, strict: true });
  if (Object.values(values).some(v => !v.trim())) throw new Error('Options require nonempty values.');
  if (command === 'pick') {
    if (positionals.length !== 1 || !positionals[0] || !values.review) throw new Error(USAGE[1]);
    return pick(values.review, positionals[0], values.out || 'out');
  }
  const query = positionals.join(' ').trim();
  if (!query) throw new Error(USAGE[0]);
  const provider = values.provider || 'archive';
  if (!['archive', 'youtube'].includes(provider)) throw new Error('Choose archive or youtube.');
  const limit = Number(values.limit ?? 5);
  if ((values.limit && !/^\d+$/.test(values.limit)) || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new Error('Search limit must be an integer from 1 to ' + MAX_LIMIT + '.');
  }
  return search(provider, query, limit, dependencies, values.review);
}

module.exports = { run };
