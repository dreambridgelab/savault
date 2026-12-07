const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { itemKey } = require('../core/model');
const { digest, sourceLink } = require('../core/links');
const { parseDocument, render, updateDocument } = require('./notes');

function stablePath(dir, item) {
  return path.join(dir, 'savault-' + digest(itemKey(item)) + '.md');
}

async function readLibrary(dir, io = fs) {
  const entries = await io.readdir(dir, { withFileTypes: true });
  const records = [];
  for (const e of entries) {
    if (!e.isFile() || !e.name.toLowerCase().endsWith('.md')) continue;
    const file = path.join(dir, e.name);
    const doc = parseDocument(await io.readFile(file, 'utf8'), file);
    if (doc) records.push(doc);
  }
  return records;
}

// Each published Markdown is atomic. A killed writer may leave a visibly recoverable lock.
async function withLibraryLock(io, dir, action) {
  await io.mkdir(dir, { recursive: true });
  const lock = path.join(dir, '.savault-write.lock');
  const deadline = Date.now() + 10000;
  let handle;
  while (!handle) {
    try {
      handle = await io.open(lock, 'wx');
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error('Library is busy. Check the writer before removing a stale lock: ' + lock);
      await delay(50);
    }
  }
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    return await action();
  } finally {
    await handle.close();
    await io.unlink(lock);
  }
}

async function saveBatch(dir, items, io = fs) {
  dir = path.resolve(dir);
  return withLibraryLock(io, dir, async () => {
    const byKey = new Map();
    for (const doc of await readLibrary(dir, io)) {
      const key = itemKey(doc.item);
      const rows = byKey.get(key) || [];
      rows.push(doc);
      byKey.set(key, rows);
    }

    const saved = [];
    for (const input of items) {
      const key = itemKey(input);
      const existing = byKey.get(key) || [];
      if (existing.length > 1) throw new Error('Multiple existing notes for ' + key + '; originals kept: ' + existing.map(r => r.file).join(', '));
      const previous = existing[0];
      const file = previous?.file || stablePath(dir, input);
      const { item, text } = updateDocument(previous, input);
      if (text !== previous?.raw) {
        const temp = path.join(dir, '.savault-' + randomUUID() + '.tmp');
        await io.writeFile(temp, text, { encoding: 'utf8', flag: 'wx' });
        try {
          if (previous) {
            if ((await io.readFile(file, 'utf8')) !== previous.raw) {
              throw new Error('Note changed during save; retry: ' + file);
            }
            await io.rename(temp, file);
          } else {
            // Publish only if the name is still free; never replace an unrelated file.
            await io.link(temp, file);
          }
        } finally {
          await io.rm(temp, { force: true });
        }
        byKey.set(key, [parseDocument(text, file)]);
      }
      saved.push({ id: item.id, source: item.source, title: item.title, url: item.url, file });
    }
    return saved;
  });
}

async function write(ctx, rendered) {
  const dir = ctx.outDir || 'out';
  const io = ctx.fs || fs;
  // Legacy injected write-only sinks (e.g. the in-memory collector) have no existing library to scan.
  if (ctx.fs && typeof io.readdir !== 'function') {
    await io.mkdir(dir, { recursive: true });
    const files = [];
    for (const entry of rendered) {
      const file = stablePath(dir, entry.item);
      await io.writeFile(file, entry.body, 'utf8');
      files.push(file);
    }
    return files;
  }
  return (await saveBatch(dir, rendered.map(e => e.item), io)).map(r => r.file);
}

function words(text) {
  return new Set(text.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}_]+/gu) || []);
}

async function search(dir, query) {
  const terms = [...words(query)];
  if (!terms.length) throw new Error('Provide at least one search word.');
  const rows = await readLibrary(path.resolve(dir));
  const hits = [];
  for (const { item, file, body } of rows) {
    const title = words(item.title);
    const content = words(body + '\n' + item.description);
    if (!terms.every(t => title.has(t) || content.has(t))) continue;
    const score = terms.reduce((n,t) => n + Number(title.has(t)), 0);
    // Even an edited note can only link to an HTTP(S) resource without credentials.
    const url = sourceLink(item.url).url;
    hits.push({ id: item.id, source: item.source, title: item.title, url, file, score });
  }
  return hits.sort((a,b) => b.score - a.score || a.title.localeCompare(b.title) || a.file.localeCompare(b.file));
}

module.exports = { id: 'markdown', render, write, saveBatch, search, stablePath, readLibrary };
