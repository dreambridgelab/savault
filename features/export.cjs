'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { parseDocument } = require('../targets/notes');

const usage = [
  'export obsidian --library DIR --vault VAULT [--create-vault]',
  'export notion --library DIR --output DIR',
  'To export specific sources, add --select youtube:VIDEO_ID,link:LINK_ID.',
];
const hash = text => createHash('sha256').update(text).digest('hex');

function optionsFor(mode, args) {
  const options = {};
  const destination = mode === 'obsidian' ? '--vault' : '--output';
  const allowed = new Set(['--library', '--select', destination]);
  for (let i = 0; i < args.length; i++) {
    const flag = args[i], key = flag.slice(2);
    if (Object.hasOwn(options, key)) throw new Error('Repeated argument: ' + flag);
    if (['--create-vault','--linked'].includes(flag) && mode === 'obsidian') { options[key] = true; continue; }
    if (!allowed.has(flag) || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error('Invalid argument: ' + flag);
    options[key] = args[++i];
  }
  if (!options.library || !options[destination.slice(2)]) throw new Error(usage.join('\n'));
  return options;
}

async function stat(file) {
  try { return await fs.lstat(file); }
  catch (err) { if (err.code !== 'ENOENT') throw err; return null; }
}

async function directory(dir, create = false) {
  if (create) {
    try { await fs.mkdir(dir); } catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
  const info = await stat(dir);
  if (!info?.isDirectory()) throw new Error('Choose a regular directory: ' + dir);
}

async function rejectOverlap(library, target) {
  let ancestor = target;
  while (!(await stat(ancestor))) ancestor = path.dirname(ancestor);
  const location = path.resolve(await fs.realpath(ancestor), path.relative(ancestor, target));
  const relative = path.relative(library, location);
  const outside = relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
  if (!outside) throw new Error('Choose an export destination outside the source library.');
}

function filename(title, key) {
  const stem = [...title.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, ' ').replace(/\s+/gu, ' ').trim()].slice(0, 64).join('').trim() || 'Saved note';
  // The suffix also keeps Windows reserved names such as CON from becoming filenames.
  return stem.replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?=\.|$)/iu, '_$1') + ' --' + hash(key).slice(0, 24) + '.md';
}

async function readNotes(library, select) {
  const selected = select && new Set(select.split(',').map(s => s.trim()));
  const notes = new Map();
  for (const entry of (await fs.readdir(library, { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name, 'en'))) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
    const file = path.join(library, entry.name);
    const note = parseDocument(await fs.readFile(file, 'utf8'), file);
    if (!note) continue;
    const key = note.item.source + ':' + note.item.id;
    if (selected && !selected.has(key)) continue;
    const url = new URL(note.item.url);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid source URL for ' + key);
    if (notes.has(key)) throw new Error('Multiple saved records share the source ' + key + '. Resolve the duplicate before exporting.');
    notes.set(key, { ...note, key, filename: filename(note.item.title, key) });
  }
  if (selected) for (const key of selected) if (!notes.has(key)) throw new Error('Selected source was not found: ' + key);
  if (!notes.size) throw new Error('No saved Savault notes were found in the selected library.');
  return [...notes.values()].sort((a,b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

async function compareFile(file, expected) {
  const info = await stat(file);
  if (!info) return 'missing';
  if (!info.isFile() || info.size !== Buffer.byteLength(expected, 'utf8')) return 'conflict';
  return (await fs.readFile(file)).equals(Buffer.from(expected)) ? 'unchanged' : 'conflict';
}

async function installFile(file, expected) {
  const status = await compareFile(file, expected);
  if (status !== 'missing') return status;
  const temp = path.join(path.dirname(file), '.savault-export-' + randomUUID() + '.tmp');
  await fs.writeFile(temp, expected, { flag: 'wx', mode: 0o600 });
  try {
    try { await fs.link(temp, file); return 'created'; }
    catch (err) { if (err.code !== 'EEXIST') throw err; return compareFile(file, expected); }
  } finally { await fs.unlink(temp); }
}

async function obsidian(options, library, notes) {
  const vault = path.resolve(options.vault);
  const out = path.join(vault, 'Savault');
  await rejectOverlap(library, out);
  await directory(vault, options['create-vault']);
  const settings = path.join(vault, '.obsidian');
  if (!(await stat(settings))) {
    if (!options['create-vault'] || (await fs.readdir(vault)).length) {
      throw new Error('Select a vault with a .obsidian directory, or use --create-vault on a new or empty folder.');
    }
    await directory(settings, true);
  } else { await directory(settings); }
  await directory(out, true);
  const lock = path.join(out, '.savault-export.lock');
  try { await fs.mkdir(lock); }
  catch (err) {
    if (err.code !== 'EEXIST') throw err;
    throw new Error('Another export may be active. Retry after it finishes. If it crashed, confirm it has stopped before removing ' + lock);
  }
  try {
    const byIdentity = new Map();
    const bySuffix = new Map();
    const index = (map, key, file) => map.set(key, [...(map.get(key) || []), file]);
    for (const entry of await fs.readdir(out, { withFileTypes: true })) {
      if (!entry.name.toLowerCase().endsWith('.md')) continue;
      const file = path.join(out, entry.name);
      const suffix = / --([a-f0-9]{24})\.md$/i.exec(entry.name);
      if (suffix) index(bySuffix, suffix[1].toLowerCase(), file);
      if (!entry.isFile()) continue;
      const note = parseDocument(await fs.readFile(file, 'utf8'), file);
      if (note) index(byIdentity, note.item.source + ':' + note.item.id, file);
    }
    const files = [];
    for (const note of notes) {
      const matches = new Set([...(byIdentity.get(note.key) || []), ...(bySuffix.get(hash(note.key).slice(0,24)) || [])]);
      if (matches.size > 1) {
        files.push({ key: note.key, status: 'conflict', locations: [...matches] });
        continue;
      }
      const existing = matches.values().next().value || path.join(out, note.filename);
      const source = note.raw + (options.linked ? '\n> [!source] Original reference\n> [Open original source](<' + note.item.url + '>)\n\n[[Savault Library]]\n' : '');
      files.push({ key: note.key, path: existing, status: await installFile(existing, source) });
    }
    const count = status => files.filter(f => f.status === status).length;
    let indexFile;
    if (options.linked) {
      indexFile = path.join(out,'Savault Library.md');
      const signature = '<!-- Savault generated index -->\n';
      const rows = [];
      for (const entry of await fs.readdir(out, {withFileTypes:true})) {
        if (!entry.isFile() || !entry.name.endsWith('.md') || entry.name === 'Savault Library.md') continue;
        const doc = parseDocument(await fs.readFile(path.join(out,entry.name),'utf8'),entry.name);
        if (doc) rows.push('- [[' + path.basename(entry.name,'.md') + ']]');
      }
      const next = signature + '# Savault Library\n\n' + rows.sort().join('\n') + '\n';
      const old = (await stat(indexFile)) && await fs.readFile(indexFile,'utf8');
      if (old && !old.startsWith(signature)) throw new Error('A reader-owned Savault Library.md already exists. Choose another vault.');
      if (!old) await installFile(indexFile,next);
      else if (next !== old) {
        const temp = indexFile + '.' + randomUUID() + '.tmp';
        try { await fs.writeFile(temp,next,{flag:'wx'}); await fs.rename(temp,indexFile); }
        finally { await fs.rm(temp,{force:true}); }
      }
    }
    return { target: 'obsidian', directory: out, created: count('created'), unchanged: count('unchanged'), conflicts: count('conflict'), files, indexFile };
  } finally { await fs.rmdir(lock); }
}

function bodyText(note) {
  const body = note.body.replaceAll('\r\n', '\n');
  const title = note.item.title.replace(/[\r\n]+/g, ' ');
  const prefix = '\n# ' + title + '\n\n' + (note.isLegacy ? '[Open](' + note.item.url + ')\n' : '[Open source](<' + note.item.url + '>)\n\n');
  return (body.startsWith(prefix) ? body.slice(prefix.length) : body).trim();
}

function csvField(value) {
  let text = String(value);
  if (/^\s*[=+@-]/u.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

async function notion(options, library, notes) {
  const base = path.resolve(options.output);
  await rejectOverlap(library, base);
  await directory(base, true);
  const files = new Map();
  const rows = [['Name', 'Source URL', 'Source type', 'Savault ID', 'Published', 'Playlist IDs', 'Notes', 'Author', 'Platform', 'Saved at', 'Tags']];
  for (const note of notes) {
    const { title, url, source, publishedAt, collections } = note.item;
    const body = bodyText(note);
    const titleLine = title.replace(/[\r\n]+/gu, ' ');
    // Include the literal URL as well: a Markdown importer may discard fragment navigation.
    const page = '# ' + titleLine + '\n\n[Open original source](<' + url + '>)\n\nSource URL: ' + url + '\n\n' + body + '\n';
    files.set('pages/' + note.filename, page);
    rows.push([title, url, source, note.key, publishedAt, collections.map(c => c.id).join(', '), body, note.item.author || '', note.item.platform || source, note.item.savedAt || '', (note.item.tags || []).join(', ')]);
  }
  files.set('Savault.csv', rows.map(row => row.map(csvField).join(',')).join('\r\n') + '\r\n');
  const fingerprint = createHash('sha256');
  for (const [name, data] of files) fingerprint.update(JSON.stringify([name, hash(data)]));
  const snapshot = path.join(base, 'Savault-' + fingerprint.digest('hex').slice(0, 24));
  await directory(snapshot, true);
  await directory(path.join(snapshot, 'pages'), true);
  for (const [name, data] of files) {
    if (await compareFile(path.join(snapshot, name), data) === 'conflict') {
      throw new Error('The export snapshot contains an edited file. Choose another output directory to preserve it: ' + name);
    }
  }
  let created = 0;
  for (const [name, data] of files) {
    const status = await installFile(path.join(snapshot, name), data);
    if (status === 'conflict') throw new Error('The snapshot changed while exporting. Existing files were preserved.');
    if (status === 'created') created++;
  }
  return { target: 'notion-files', directory: snapshot, csv: path.join(snapshot, 'Savault.csv'),
    pages: path.join(snapshot, 'pages'), records: notes.length, created, unchanged: files.size - created,
    importSteps: 'In Notion desktop or web, go to Settings → Import. Choose CSV for the database (map Name to title and Source URL to URL), or Text & Markdown for the individual pages. Reimporting into Notion can add duplicate pages.',
    csvText: 'An apostrophe protects CSV cells that start with a spreadsheet operator. The Markdown preserves their original text.' };
}

async function run(argv) {
  const [mode, ...args] = argv;
  if (!mode || mode === '--help' || mode === 'help') return { usage };
  if (!['obsidian','notion'].includes(mode)) throw new Error(usage.join('\n'));
  const options = optionsFor(mode, args);
  const library = await fs.realpath(path.resolve(options.library));
  const notes = await readNotes(library, options.select);
  return mode === 'obsidian' ? obsidian(options, library, notes) : notion(options, library, notes);
}

module.exports = { run };
