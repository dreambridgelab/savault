'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { parseDocument } = require('../targets/notes');

const VERSION = '2026-03-11';
const ROOT = 'https://api.notion.com/v1';
const KEY = 'Savault ID', SOURCE = 'Source URL';
const usage = [
  'export notion-online preview --library DIR --data-source UUID (--select source:id,... | --all)',
  'export notion-online apply --library DIR --data-source UUID (--select source:id,... | --all) --confirm PREVIEW_HASH',
  'Use an existing data source with a title property, Savault ID (Text) and Source URL (URL).',
  'Set NOTION_TOKEN or NOTION_API_KEY in the process environment. Preview sends source IDs and URLs to the selected data source. Apply also sends selected titles and note bodies.',
];
const hash = value => createHash('sha256').update(value).digest('hex');
function uuid(value) {
  if (typeof value !== 'string' || !/^(?:[a-f\d]{32}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/iu.test(value)) {
    throw new Error('Expected a Notion UUID.');
  }
  return value.toLowerCase().replaceAll('-','').replace(/^(\w{8})(\w{4})(\w{4})(\w{4})(\w{12})$/, '$1-$2-$3-$4-$5');
}
function optionsFor(mode, args) {
  const flags = new Set(['--library', '--select', '--data-source']);
  if (mode === 'apply') flags.add('--confirm');
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i], name = flag.slice(2);
    if (Object.hasOwn(options, name)) throw new Error('Repeated argument: ' + flag);
    if (flag === '--all') { options.all = true; continue; }
    if (!flags.has(flag) || !args[i+1] || args[i+1].startsWith('--')) throw new Error('Invalid argument: ' + flag);
    options[name] = args[++i];
  }
  if (!options.library || !options['data-source'] || Boolean(options.all) === Boolean(options.select) ||
      (mode === 'apply' && !/^[a-f\d]{64}$/.test(options.confirm || ''))) throw new Error(usage.join('\n'));
  options.destination = uuid(options['data-source']);
  return options;
}

function rich(text) { return [{ type: 'text', text: { content: text } }]; }
function paragraphs(body) {
  const blocks = [];
  for (const para of body.trim().split(/\n\s*\n/u).filter(Boolean)) {
    let chunk = '';
    const emit = () => blocks.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: rich(chunk) } });
    for (const codepoint of para) {
      if (chunk.length + codepoint.length > 2000) { emit(); chunk = ''; }
      chunk += codepoint;
    }
    if (chunk) emit();
  }
  if (blocks.length > 100) throw new Error('This note exceeds the single-page request limit. Use the file export to preserve it.');
  return blocks;
}

async function selectedNotes(library, select) {
  const wanted = select && new Set(select.split(',').map(s => s.trim()));
  const notes = new Map();
  for (const e of await fs.readdir(library, { withFileTypes:true })) {
    if (!e.isFile() || !e.name.toLowerCase().endsWith('.md')) continue;
    const file = path.join(library, e.name);
    const doc = parseDocument(await fs.readFile(file,'utf8'), file);
    if (!doc) continue;
    const { source, id, title, url } = doc.item;
    const key = source + ':' + id;
    if (wanted && !wanted.has(key)) continue;
    if (notes.has(key)) throw new Error('Duplicate local source ' + key + '.');
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('Invalid source URL for ' + key);
    if ([key,title,url].some(value => typeof value !== 'string' || value.length > 2000)) throw new Error('Notion property exceeds its 2000-character limit: ' + key);
    const body = doc.body.replaceAll('\r\n','\n');
    const heading = '\n# ' + title.replace(/[\r\n]+/g,' ') + '\n\n';
    const standard = heading + (doc.isLegacy ? '[Open](' + url + ')\n' : '[Open source](<' + url + '>)\n\n');
    const blocks = paragraphs(body.startsWith(standard) ? body.slice(standard.length) : body);
    notes.set(key,{ key, title, url, blocks });
  }
  if (wanted) for (const key of wanted) if (!notes.has(key)) throw new Error('Selected local source missing: ' + key);
  if (!notes.size) throw new Error('The selection has no saved notes.');
  return [...notes.values()].sort((a,b) => a.key < b.key ? -1 : 1);
}

function client(fetchImpl, token) {
  return async function request(route, method, body, readable = true) {
    for (let attempt = 0; ; attempt++) {
      const response = await fetchImpl(ROOT + route, { method, headers: {
        Authorization: 'Bearer ' + token, 'Notion-Version': VERSION, 'Content-Type': 'application/json',
      }, body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(25000) });
      if (readable && attempt < 2 && [429,502,503,504].includes(response.status)) {
        const delay = Number(response.headers.get('retry-after') ?? '1');
        if (Number.isFinite(delay) && delay >= 0 && delay <= 5) {
          await response.body?.cancel(); await sleep(delay * 1000); continue;
        }
      }
      if (!response.ok) {
        const error = Object.assign(new Error('Notion HTTP ' + response.status + '.'), { status: response.status });
        await response.body?.cancel(); throw error;
      }
      return response.json();
    }
  };
}

function pageScope(page, destination) {
  if (page?.object !== 'page' || page.parent?.type !== 'data_source_id' || uuid(page.parent.data_source_id) !== destination) {
    throw new Error('Notion returned a page outside the selected data source.');
  }
  return uuid(page.id);
}
function keyValue(page) {
  const parts = page.properties?.[KEY]?.rich_text;
  if (!Array.isArray(parts)) throw new Error('The returned page has no readable Savault ID property.');
  return parts.map(part => part.plain_text ?? part.text?.content ?? '').join('');
}
async function lookup(api, destination, note) {
  const list = await api('/data_sources/' + destination + '/query', 'POST', {
    page_size: 2, filter: { or: [
      { property: KEY, rich_text: { equals: note.key } },
      { property: SOURCE, url: { equals: note.url } },
    ] },
  });
  if (list?.object !== 'list' || !Array.isArray(list.results) || typeof list.has_more !== 'boolean') throw new Error('Unexpected Notion query result.');
  if (list.has_more || list.results.length > 1) return { status:'conflict' };
  if (!list.results.length) return { status:'new' };
  const page = list.results[0], pageId = pageScope(page, destination);
  const key = keyValue(page), url = page.properties?.[SOURCE]?.url;
  if (typeof url !== 'string' && url !== null) throw new Error('The returned page has no readable Source URL property.');
  if ((key && key !== note.key) || (url && url !== note.url) || (!key && !url)) return { status:'conflict', pageId };
  return { status:'existing', pageId };
}

async function markerExists(file) {
  try { await fs.lstat(file); return true; } catch (err) { if (err.code !== 'ENOENT') throw err; return false; }
}
async function ensureDirectory(dir) {
  try { await fs.mkdir(dir); } catch (err) { if (err.code !== 'EEXIST') throw err; }
  if (!(await fs.lstat(dir)).isDirectory()) throw new Error('Use a regular local receipt directory.');
}
async function createOnce(api, destination, titleProperty, note, marker) {
  const payload = {
    parent: { type:'data_source_id', data_source_id:destination },
    properties: { [titleProperty]:{type:'title',title:rich(note.title)}, [KEY]:{type:'rich_text',rich_text:rich(note.key)}, [SOURCE]:{type:'url',url:note.url} },
    children: note.blocks,
  };
  if (Buffer.byteLength(JSON.stringify(payload)) > 500000) throw new Error('The page exceeds Notion’s request size limit. Use file export.');
  let claim;
  try { claim = await fs.open(marker,'wx',0o600); }
  catch (err) { if (err.code === 'EEXIST') return {status:'pending-verification'}; throw err; }
  // Persist intent before calling the service. A crash or a lost response must never trigger a second blind create.
  try { await claim.writeFile(JSON.stringify({destination,key:note.key,issuedAt:new Date().toISOString()})); await claim.sync(); }
  finally { await claim.close(); }
  try {
    const page = await api('/pages','POST',payload,false);
    const pageId = pageScope(page,destination);
    if (keyValue(page) !== note.key || page.properties?.[SOURCE]?.url !== note.url) throw new Error('Page acknowledgement did not match the selected source.');
    return {status:'created',pageId};
  } catch (err) {
    // These explicit responses rejected the request. Timeouts, unexpected 2xx, conflicts and 5xx remain uncertain.
    if ([400,401,403,404,413,429].includes(err.status)) {
      await fs.unlink(marker);
      return {status:'rejected',httpStatus:err.status};
    }
    return {status:'pending-verification'};
  }
}

async function run(argv, transport) {
  const [mode,...args] = argv;
  if (!mode || mode === 'help' || mode === '--help') return { usage };
  if (!['preview','apply'].includes(mode)) throw new Error(usage.join('\n'));
  const options = optionsFor(mode,args), destination = options.destination;
  const library = await fs.realpath(options.library);
  const notes = await selectedNotes(library,options.select);
  const confirmation = hash(JSON.stringify([VERSION,destination,notes]));
  if (mode === 'apply' && options.confirm !== confirmation) throw new Error('Selection or note content changed. Run preview again using the same selection.');
  const token = transport ? transport.token : process.env.NOTION_TOKEN || process.env.NOTION_API_KEY;
  if (!token) throw new Error('Configure NOTION_TOKEN or NOTION_API_KEY for the intended data source.');
  const api = client(transport ? transport.fetch : globalThis.fetch,token);
  const schema = await api('/data_sources/' + destination,'GET');
  const names = Object.entries(schema?.properties || {}).filter(([,p]) => p.type === 'title');
  if (schema?.object !== 'data_source' || uuid(schema.id) !== destination || names.length !== 1 ||
      schema.properties[KEY]?.type !== 'rich_text' || schema.properties[SOURCE]?.type !== 'url' ||
      schema.in_trash || schema.archived) throw new Error('Verify destination, title, Savault ID (Text), and Source URL (URL). No schema was changed.');
  const base = path.join(library,'.savault-notion-online'), folder = path.join(base,destination);
  const files = [];
  for (const note of notes) {
    const marker = path.join(folder,hash(note.key) + '.intent');
    let result = await lookup(api,destination,note);
    if (result.status === 'new') {
      if (await markerExists(marker)) result = {status:'pending-verification'};
      else if (mode === 'apply') {
        await ensureDirectory(base); await ensureDirectory(folder);
        result = await createOnce(api,destination,names[0][0],note,marker);
      }
    }
    files.push({ key:note.key,title:note.title,url:note.url,...result });
    if (result.status === 'rejected' || (mode === 'apply' && result.status === 'pending-verification')) break;
  }
  const unprocessed = notes.length - files.length;
  const complete = unprocessed === 0 && (mode === 'preview' ||
    files.every(({status}) => status === 'created' || status === 'existing'));
  return { mode,destination,apiVersion:VERSION,confirmation,selected:notes.length,unprocessed,complete,
    hasConflicts:files.some(({status}) => status === 'conflict'),items:files,
    concurrency:'Use one writer and the same library. Parallel writers on different devices or library copies cannot share the local receipt.',
    recovery:'For pending-verification, query this source again and inspect the destination. A missing result alone does not permit another create. Existing pages are never edited.' };
}
module.exports = { run };
