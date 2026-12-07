'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const config = require('./local-config');
const { digest } = require('./links');
const { itemKey } = require('./model');
const { requirePro, status } = require('./license');
const markdown = require('../targets/markdown');
const { parseDocument } = require('../targets/notes');

const limit = 50;
const ledgerName = 'archive-usage.json';
function readLedger() {
  const ledger = config.read(ledgerName, { keys: [], pending: [] });
  if (!Array.isArray(ledger.keys) || !Array.isArray(ledger.pending)) throw new Error('The archive usage ledger needs recovery.');
  return ledger;
}
function usage() {
  const used = new Set(readLedger().keys).size;
  return { used, limit, remaining: Math.max(0, limit - used) };
}
async function lock() {
  await fs.mkdir(config.home(), { recursive: true, mode: 0o700 });
  const file = path.join(config.home(), 'archive-usage.lock');
  const token = randomUUID();
  const deadline = Date.now() + 15000;
  for (;;) {
    try {
      const handle = await fs.open(file, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify({ pid: process.pid, token })); }
      finally { await handle.close(); }
      return async () => fs.unlink(file);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error('Another archive operation holds the usage lock. If its process stopped, remove the stale archive-usage.lock and retry.');
      await delay(35);
    }
  }
}
async function recover(ledger) {
  for (const row of ledger.pending) {
    try {
      const doc = parseDocument(await fs.readFile(row.file, 'utf8'), row.file);
      if (doc && digest(itemKey(doc.item)) === row.key) ledger.keys.push(row.key);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  ledger.keys = [...new Set(ledger.keys)];
  ledger.pending = [];
  config.write(ledgerName, ledger);
}
async function saveWithQuota(library, items) {
  const release = await lock();
  try {
    const ledger = readLedger();
    if (ledger.pending.length) await recover(ledger);
    const known = new Set(ledger.keys);
    const newItems = new Set(items.map(item => digest(itemKey(item))).filter(key => !known.has(key)));
    if (!status().pro && newItems.size && known.size + newItems.size > limit) requirePro();
    if (!items.length) return [];
    await fs.mkdir(library, { recursive: true });
    const existing = new Map((await markdown.readLibrary(library)).map(doc => [itemKey(doc.item), doc.file]));
    ledger.pending = items.filter(item => newItems.has(digest(itemKey(item)))).map(item => ({
      key: digest(itemKey(item)), file: existing.get(itemKey(item)) || markdown.stablePath(library, item),
    }));
    config.write(ledgerName, ledger);
    try {
      const records = await markdown.saveBatch(library, items);
      ledger.keys = [...new Set([...known, ...newItems])];
      ledger.pending = [];
      config.write(ledgerName, ledger);
      return records;
    } catch (error) { await recover(ledger); throw error; }
  } finally { await release(); }
}
module.exports = { usage, saveWithQuota };

