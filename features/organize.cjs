'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parseDocument } = require('../targets/notes');
const { itemKey } = require('../core/model');
const { digest, sourceLink } = require('../core/links');

const help = {
  usage: [
    'organize list [--out DIR] [--category NAME | --uncategorized]',
    'organize preview [--out DIR] [--category NAME] [--select KEY ...]',
    'organize apply [--out DIR] --plan PLAN_ID (--select KEY ... | --all)',
    'organize undo [--out DIR] --transaction TRANSACTION_ID',
  ],
  selection: 'Repeat --select with keys from list or preview. Default library: ./out.',
  preview: 'Saves a separate local plan in .savault-organize. Default rules group uncategorized links by hostname and YouTube records under YouTube. An explicit category can reassign existing items.',
  undo: 'Reverts one apply transaction. The list includes the current transaction ID for each categorized item.',
};
const options = {
  list: ['--out', '--category', '--uncategorized'],
  preview: ['--out', '--category', '--select'],
  apply: ['--out', '--plan', '--select', '--all'],
  undo: ['--out', '--transaction'],
};
const hashPattern = /^[a-f0-9]{64}$/;
const empty = Object.freeze({ category: null, owner: null, revision: null });

function parse(argv) {
  if (!Array.isArray(argv) || argv.some(arg => typeof arg !== 'string')) throw new Error('Expected string argv.');
  const [command, ...args] = argv;
  if (!Object.hasOwn(options, command)) throw new Error('Expected organize list, preview, apply or undo. See organize --help.');
  const flags = { select: new Set() };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (!options[command].includes(flag)) throw new Error('Unexpected argument for organize ' + command + ': ' + flag);
    const name = flag.slice(2);
    if (name !== 'select' && Object.hasOwn(flags, name)) throw new Error('Repeated option ' + flag);
    if (name === 'all' || name === 'uncategorized') {
      flags[name] = true;
      continue;
    }
    const value = args[++i];
    if (!value?.trim() || value.startsWith('--')) throw new Error('Missing value for ' + flag);
    if (name === 'select') flags.select.add(value);
    else flags[name] = value;
  }
  if (flags.category && (flags.category !== flags.category.trim() || /[\x00-\x1f\x7f]/u.test(flags.category))) {
    throw new Error('Use a category without outer whitespace or control characters.');
  }
  if (flags.uncategorized && flags.category) throw new Error('Choose --category or --uncategorized.');
  if (command === 'apply') {
    if (!hashPattern.test(flags.plan || '')) throw new Error('Expected --plan PLAN_ID from preview.');
    if (Boolean(flags.all) === Boolean(flags.select.size)) throw new Error('Choose --all or one or more --select KEY arguments.');
  }
  if (command === 'undo' && !hashPattern.test(flags.transaction || '')) throw new Error('Expected --transaction TRANSACTION_ID from apply.');
  return { command, flags };
}

async function inventory(library) {
  const records = new Map();
  const files = await fs.readdir(library, { withFileTypes: true });
  for (const entry of files) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
    const file = path.join(library, entry.name);
    const bytes = await fs.readFile(file);
    const doc = parseDocument(bytes.toString('utf8'), file);
    if (!doc) continue;
    const { item } = doc;
    const key = itemKey(item);
    if (records.has(key)) throw new Error('Multiple existing notes for ' + key + ': ' + records.get(key).file + ', ' + file);
    records.set(key, {
      key, source: item.source, title: item.title, url: sourceLink(item.url).url, file,
      fingerprint: digest(bytes),
    });
  }
  return records;
}

async function checkStore(store, create = false) {
  if (create) {
    try { await fs.mkdir(store, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  try {
    if (!(await fs.lstat(store)).isDirectory()) throw new Error('Expected a local sidecar directory at ' + store);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT' && !create) return false;
    throw error;
  }
}

async function readRegular(file) {
  if (!(await fs.lstat(file)).isFile()) throw new Error('Expected a regular sidecar file at ' + file);
  return fs.readFile(file, 'utf8');
}

async function syncDirectory(dir) {
  // Node cannot open a directory for fsync on Windows.
  if (process.platform === 'win32') return;
  const handle = await fs.open(dir, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

// A hard link publishes a fully flushed immutable file only if its name is free.
// A stopped writer can leave a temp file. Readers only open published names.
async function publish(store, name, text, beforeLink) {
  const temp = path.join(store, '.pending-' + randomUUID() + '.tmp');
  const handle = await fs.open(temp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally { await handle.close(); }
    if (beforeLink) await beforeLink();
    try { await fs.link(temp, path.join(store, name)); }
    catch (error) {
      if (error.code === 'EEXIST') return false;
      throw error;
    }
    await syncDirectory(store);
    return true;
  } finally { await fs.unlink(temp); }
}

// Replay complete batches in publication order. Keep both the active assignment's
// owner (for stacked undo) and last revision (to catch change-then-restore).
function replay(state, id, event) {
  if (event.kind === 'apply') {
    const before = new Map();
    for (const { key, category } of event.changes) {
      before.set(key, state.items.get(key) || empty);
      state.items.set(key, { category, owner: id, revision: id });
    }
    state.transactions.set(id, { planId: event.planId, before, undone: false });
  } else if (event.kind === 'undo') {
    const transaction = state.transactions.get(event.transactionId);
    if (!transaction || transaction.undone) throw new Error('Invalid undo in organize history.');
    for (const [key, previous] of transaction.before) {
      if (state.items.get(key).owner !== event.transactionId) throw new Error('Conflicting undo in organize history.');
      state.items.set(key, { ...previous, revision: id });
    }
    transaction.undone = true;
  } else {
    throw new Error('Unknown event in organize history.');
  }
  state.head = id;
  state.count++;
}

async function history(store) {
  const state = { head: null, count: 0, items: new Map(), transactions: new Map() };
  if (!await checkStore(store)) return state;
  const names = (await fs.readdir(store)).filter(n => /^commit-\d+\.json$/.test(n));
  // Only immutable names are counted. A later publisher either wins the next
  // numbered slot or reloads after EEXIST. No lock or stale-lock removal.
  for (let i = 1; i <= names.length; i++) {
    const file = path.join(store, 'commit-' + i + '.json');
    const { id, event } = JSON.parse(await readRegular(file));
    if (event?.version !== 1 || event.parent !== state.head || id !== digest(JSON.stringify(event))) {
      throw new Error('Invalid organize history at ' + file);
    }
    replay(state, id, event);
  }
  return state;
}

function validateKeys(keys, records) {
  for (const key of keys) if (!records.has(key)) throw new Error('Unknown selection: ' + key);
}

function publicRow(record) {
  const { key, title, source, url, file } = record;
  return { key, title, source, url, file };
}

async function list(library, store, flags) {
  const records = await inventory(library);
  const state = await history(store);
  const items = [];
  const counts = new Map();
  let uncategorized = 0;
  for (const key of [...records.keys()].sort()) {
    const { owner, category } = state.items.get(key) || empty;
    if (category === null) uncategorized++;
    else counts.set(category, (counts.get(category) || 0) + 1);
    if (flags.category && flags.category !== category) continue;
    if (flags.uncategorized && category !== null) continue;
    items.push({ ...publicRow(records.get(key)), category, transactionId: owner });
  }
  const categories = [...counts.keys()].sort().map(name => ({ name, count: counts.get(name) }));
  return { library, categories, uncategorized, items };
}

async function preview(library, store, flags) {
  const records = await inventory(library);
  validateKeys(flags.select, records);
  const state = await history(store);
  const changes = [];
  for (const key of [...(flags.select.size ? flags.select : records.keys())].sort()) {
    const record = records.get(key);
    const { category: from, revision } = state.items.get(key) || empty;
    const to = flags.category || from || (record.source === 'youtube' ? 'YouTube' : new URL(record.url).hostname);
    if (from !== to) changes.push({ key, name: path.basename(record.file), fingerprint: record.fingerprint, from, to, revision });
  }
  const bytes = JSON.stringify({ version: 1, changes });
  const planId = digest(bytes);
  const name = 'plan-' + planId + '.json';
  await checkStore(store, true);
  if (!await publish(store, name, bytes) && await readRegular(path.join(store, name)) !== bytes) {
    throw new Error('Saved plan differs from its ID: ' + planId);
  }
  await syncDirectory(library);
  return {
    library, planId, planFile: path.join(store, name),
    changes: changes.map(({ key, from, to }) => ({ ...publicRow(records.get(key)), from, to })),
  };
}

async function loadSelection(store, flags) {
  if (!await checkStore(store)) throw new Error('Unknown organize plan: ' + flags.plan);
  const bytes = await readRegular(path.join(store, 'plan-' + flags.plan + '.json'));
  if (digest(bytes) !== flags.plan) throw new Error('Saved plan changed: ' + flags.plan);
  const plan = JSON.parse(bytes);
  if (plan.version !== 1 || !Array.isArray(plan.changes)) throw new Error('Unsupported organize plan.');
  validateKeys(flags.select, new Set(plan.changes.map(row => row.key)));
  return flags.all ? plan.changes : plan.changes.filter(row => flags.select.has(row.key));
}

function prepareApply(state, planId, selection) {
  const pending = [];
  const alreadyApplied = [];
  for (const row of selection) {
    const current = state.items.get(row.key) || empty;
    if (state.transactions.get(current.owner)?.planId === planId) {
      alreadyApplied.push({ key: row.key, transactionId: current.owner });
    } else if (current.revision !== row.revision || current.category !== row.from) {
      throw new Error('Stale category for ' + row.key + '. Preview again.');
    } else {
      pending.push(row);
    }
  }
  const owners = new Set(alreadyApplied.map(row => row.transactionId));
  const result = {
    planId, transactionId: owners.size === 1 ? alreadyApplied[0].transactionId : null,
    applied: pending.map(row => row.key), alreadyApplied,
  };
  const changes = pending.map(row => ({ key: row.key, category: row.to }));
  return { result, event: pending.length ? { kind: 'apply', planId, changes } : null, pending };
}

function prepareUndo(state, transactionId) {
  const tx = state.transactions.get(transactionId);
  if (!tx) throw new Error('Unknown apply transaction: ' + transactionId);
  const keys = [...tx.before.keys()];
  const result = { transactionId, undone: tx.undone ? [] : keys, alreadyUndone: tx.undone };
  if (tx.undone) return { result };
  for (const key of keys) {
    if (state.items.get(key).owner !== transactionId) throw new Error('Undo conflict for ' + key + '. A later assignment is active.');
  }
  return { result, event: { kind: 'undo', transactionId } };
}

async function verifyNotes(library, pending) {
  const records = await inventory(library);
  for (const { key, fingerprint, name } of pending) {
    const current = records.get(key);
    if (!current || current.fingerprint !== fingerprint || path.basename(current.file) !== name) {
      throw new Error('Stale note for ' + key + '. Preview again.');
    }
  }
}

async function mutate(library, store, command, flags) {
  const selection = command === 'apply' ? await loadSelection(store, flags) : null;
  for (;;) {
    const state = await history(store);
    const step = selection ? prepareApply(state, flags.plan, selection) : prepareUndo(state, flags.transaction);
    if (!step.event) return step.result;
    const event = { version: 1, parent: state.head, ...step.event };
    const id = digest(JSON.stringify(event));
    const bytes = JSON.stringify({ id, event });
    const verify = selection ? () => verifyNotes(library, step.pending) : null;
    if (await publish(store, 'commit-' + (state.count + 1) + '.json', bytes, verify)) {
      if (selection) step.result.transactionId = id;
      return step.result;
    }
  }
}

async function run(argv) {
  if (Array.isArray(argv) && argv.length === 1 && argv[0] === '--help') return help;
  const { command, flags } = parse(argv);
  const library = await fs.realpath(path.resolve(flags.out || 'out'));
  const store = path.join(library, '.savault-organize');
  if (command === 'list') return list(library, store, flags);
  if (command === 'preview') return preview(library, store, flags);
  return mutate(library, store, command, flags);
}

async function latest(library) {
  const state = await history(path.join(library,'.savault-organize'));
  return [...state.transactions].reverse().find(([,tx]) => !tx.undone)?.[0];
}
module.exports = { run, latest };

if (require.main === module) {
  Promise.resolve().then(() => {
    require('../core/license').requirePro();
    return run(process.argv.slice(2));
  }).then(
    result => console.log(JSON.stringify(result, null, 2)),
    error => { console.error(error.message); process.exitCode = 1; },
  );
}
