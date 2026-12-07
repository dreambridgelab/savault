const { mergeCollections } = require('../core/model');

const owned = new Set(['savaultFormat', 'id', 'title', 'source', 'url', 'description', 'collectionId', 'collections', 'publishedAt', 'source_url', 'platform', 'author', 'published_at', 'saved_at', 'tags', 'capture']);

function scalar(value) {
  const s = String(value ?? '');
  return /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(s) && !/^(true|false|null|yes|no|on|off)$/i.test(s)
    ? s : JSON.stringify(s);
}

// Only parse fields written by this application. Keep unrelated user frontmatter verbatim.
function parseDocument(raw, file) {
  const block = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(raw);
  if (!block || !/^source: (?:youtube|link|"youtube"|"link")\r?$/m.test(block[1])
      || !/^id: /m.test(block[1]) || !/^url: /m.test(block[1])) return null;
  const fields = Object.create(null);
  const extras = [];
  for (const line of block[1].split(/\r?\n/)) {
    const m = /^([\w-]+): *(.*)$/.exec(line);
    if (!m || !owned.has(m[1])) {
      extras.push(line);
      continue;
    }
    const [, key, value] = m;
    if (Object.hasOwn(fields, key)) throw new Error('Duplicate field ' + key + ' in ' + file);
    try {
      if (key === 'tags') {
        extras.push(line);
        try { fields.tags = JSON.parse(value); }
        catch { fields.tags = value.replace(/^\[|\]$/g, '').split(',').map(tag => tag.trim()).filter(Boolean); }
      } else fields[key] = value.startsWith('"') || key === 'collections' ? JSON.parse(value) : value;
    } catch {
      throw new Error('Cannot read ' + key + ' in ' + file + '. The file was kept.');
    }
  }
  if (!fields.id || !fields.title || !fields.url) throw new Error('Incomplete saved record in ' + file);
  if (fields.savaultFormat && fields.savaultFormat !== '2') throw new Error('Unsupported note format in ' + file);
  const isLegacy = !fields.savaultFormat;
  let collections = fields.collections;
  if (!collections) {
    collections = fields.collectionId ? [{ id: fields.collectionId, addedAt: isLegacy ? fields.publishedAt || '' : '' }] : [];
  }
  if (!Array.isArray(collections) || collections.some(c => !c || typeof c.id !== 'string' || typeof c.addedAt !== 'string')) {
    throw new Error('Invalid playlist metadata in ' + file);
  }
  const item = {
    id: fields.id, source: fields.source, url: fields.url, title: fields.title,
    description: fields.description || '', collections, platform: fields.platform, author: fields.author,
    savedAt: fields.saved_at, tags: fields.tags, capture: fields.capture,
    // Version 0.1.1 put the playlist addition time under publishedAt.
    publishedAt: isLegacy ? '' : fields.publishedAt || '',
  };
  return { file, raw, item, extras, body: block[2], isLegacy };
}

function generatedBody(item) {
  const title = item.title.replace(/[\r\n]+/g, ' ');
  return '\n# ' + title + '\n\n[Open source](<' + item.url + '>)\n\n'
    + (item.description ? item.description + '\n\n' : '');
}

function personalText(previous) {
  if (!previous) return '';
  const { body, item, isLegacy } = previous;
  // Remove only a known generated prefix. If the reader edited it, keep the entire body.
  const prefix = isLegacy
    ? '\n# ' + item.title + '\n\n[Open](' + item.url + ')\n'
    : generatedBody(item);
  // Compare using the file's own newlines; the remainder retains its original bytes.
  for (const expected of [prefix, prefix.replaceAll('\n', '\r\n')]) {
    if (body.startsWith(expected)) return body.slice(expected.length);
  }
  return body;
}

function render(item, notes = '', extras = []) {
  const fields = [
    'savaultFormat: 2',
    'id: ' + scalar(item.id), 'title: ' + scalar(item.title),
    'source: ' + scalar(item.source), 'url: ' + scalar(item.url),
    'publishedAt: ' + scalar(item.publishedAt),
    'collectionId: ' + scalar(item.collections?.[0]?.id || item.collectionId),
    'collections: ' + JSON.stringify(item.collections || []),
    'description: ' + scalar(item.description),
    'source_url: ' + scalar(item.url), 'platform: ' + scalar(item.platform || (item.source === 'youtube' ? 'YouTube' : 'Web')),
    'author: ' + scalar(item.author), 'published_at: ' + scalar(item.publishedAt),
    'saved_at: ' + scalar(item.savedAt), 'capture: ' + scalar(item.capture || 'saved'),
    ...(!extras.some(line => /^tags:/.test(line)) ? ['tags: ' + JSON.stringify(item.tags || [])] : []),
  ];
  return ['---', ...fields, ...extras, '---', ''].join('\n') + generatedBody(item) + notes;
}

function updateDocument(previous, input) {
  const old = previous?.item;
  const item = {
    id: input.id, source: input.source, url: input.url,
    title: input.title || old?.title || input.url,
    description: input.description ?? old?.description ?? '',
    publishedAt: input.publishedAt || old?.publishedAt || '',
    collections: mergeCollections(old?.collections, input.collections),
    author: input.author || old?.author || '', platform: input.platform || old?.platform,
    savedAt: old?.savedAt || new Date().toISOString(), tags: input.tags || old?.tags || [],
    capture: input.capture || old?.capture,
  };
  let notes = personalText(previous);
  const note = input.note?.trim();
  if (note && !('\n' + notes.replaceAll('\r\n', '\n').trim() + '\n').includes('\n' + note.replaceAll('\r\n','\n') + '\n')) {
    notes += (notes ? '\n\n' : '') + note + '\n';
  }
  const extras = input.tags ? previous?.extras.filter(line => !/^tags:/.test(line)) : previous?.extras;
  return { item, text: render(item, notes, extras) };
}

module.exports = { parseDocument, render, updateDocument };
