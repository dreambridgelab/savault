'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const config = require('../core/local-config');
const license = require('../core/license');
const models = require('../core/llm-provider');
const { run } = require('../core/service');
const notion = require('../features/notion-online.cjs');

function folders() {
  const saved = config.read('desktop.json');
  const libraryFolder = path.resolve(process.env.SAVAULT_LIBRARY || saved.libraryFolder || path.join(os.homedir(), 'Documents', 'Savault Vault'));
  return { ...saved, libraryFolder };
}
async function inventory(library) {
  const { items } = await run('list', { library });
  return items.map(item => ({ ...item, path: item.file, markdown: item.raw || item.body || item.description || '' }));
}
function updateSettings(input) {
  const saved = config.read('desktop.json');
  const patch = {};
  for (const name of ['libraryFolder','obsidianFolder','notionParent','notionToken']) {
    if (typeof input[name] !== 'string' || !input[name].trim()) continue;
    if (name !== 'libraryFolder') license.requirePro();
    patch[name] = name.endsWith('Folder') ? path.resolve(input[name].trim()) : input[name].trim();
  }
  if (input.provider) models.configure(input);
  config.write('desktop.json', { ...saved, ...patch });
  return { message: 'Settings saved on this device.' };
}
async function exportNotes(args, prefs) {
  license.requirePro();
  const library = prefs.libraryFolder;
  if (args.target === 'obsidian') {
    const vault = args.destination || prefs.obsidianFolder;
    if (!vault) throw new Error('Choose your Obsidian vault folder first.');
    const result = await run('export', { target: 'obsidian', library, vault, destination: vault, createVault: true });
    return { ...result, message: 'Obsidian notes exported to ' + (result.directory || vault) };
  }
  if (args.target !== 'notion') throw new Error('Choose Obsidian or Notion.');
  if (prefs.notionParent || prefs.notionToken) {
    if (!prefs.notionParent || !prefs.notionToken) throw new Error('Enter both the Notion token and the shared data source ID.');
    const flags = ['--library', library, '--data-source', prefs.notionParent, '--all'];
    const transport = { fetch: globalThis.fetch, token: prefs.notionToken };
    const preview = await notion.run(['preview', ...flags], transport);
    if (preview.hasConflicts) throw new Error('A source conflicts with an existing page. Review the destination before exporting.');
    const result = await notion.run(['apply', ...flags, '--confirm', preview.confirmation], transport);
    if (!result.complete) throw new Error('Notion needs review. Inspect pending or conflicting pages before retrying.');
    return { ...result, message: result.selected + ' notes synchronized with Notion.' };
  }
  const output = args.destination || path.join(path.dirname(library), 'Savault Notion Export');
  const result = await run('export', { target: 'notion', library, output, destination: output });
  return { ...result, message: 'Notion import files are ready in ' + result.directory };
}
async function dispatch(action, args = {}) {
  const prefs = folders();
  const library = prefs.libraryFolder;
  if (action === 'settings') return updateSettings(args);
  if (action === 'activate') return { ...license.activate(args.key), message: 'Savault Pro is unlocked on this device.' };
  if (action === 'state') {
    const result = await run('status', { library });
    const model = models.settings();
    const { count: noteCount } = await run('list', { library });
    return { pro: result.pro, tier: result.pro ? 'pro' : 'free', count: result.usage.used, used: result.usage.used, limit: 50,
      noteCount, ...model, libraryFolder: library, obsidianFolder: prefs.obsidianFolder || '', notionParent: prefs.notionParent || '', hasNotion: Boolean(prefs.notionToken) };
  }
  if (action === 'export') return exportNotes(args, prefs);
  if (action === 'search') {
    const query = String(args.query || '').trim();
    if (!query) return { items: await inventory(library) };
    const { results } = await run('search', { query, library });
    const byUrl = new Map((await inventory(library)).map(item => [item.url, item]));
    return { items: results.map(row => byUrl.get(row.url) || row) };
  }
  if (action === 'save' || action === 'sync') {
    const result = await run(action, { library, url: args.url || args.input });
    const message = result.title ? 'Saved “' + result.title + '” to your vault.' : (result.count ?? result.items?.length ?? 1) + ' items archived.';
    return { ...result, message: [message, result.notice, result.warning].filter(Boolean).join(' ') };
  }
  license.requirePro();
  let options = { library, url: args.url || args.query, query: args.query || args.question, creator: args.creator || args.query };
  if (action === 'undo') { action = 'organize'; options.undo = true; }
  if (!['ask','summary','video','creator','organize'].includes(action)) throw new Error('Unknown research tool.');
  let temp;
  try {
    if (action === 'video' && args.captions?.trim()) {
      temp = await fs.mkdtemp(path.join(os.tmpdir(), 'savault-captions-'));
      const text = args.captions.trim();
      if (/^\[\d+:/.test(text)) {
        const cues = text.split(/\r?\n/).map(line => {
          const match = /^\[(\d+):(\d{2})\]\s*(.+)/.exec(line);
          if (!match) throw new Error('Use one [MM:SS] transcript line per paragraph.');
          return { start: Number(match[1]) * 60 + Number(match[2]), text: match[3] };
        });
        const clock = seconds => new Date(seconds * 1000).toISOString().slice(11, 23);
        const blocks = cues.map((cue, i) => clock(cue.start) + ' --> ' + clock(Math.min(cue.start + 5, cues[i+1]?.start ?? Infinity)) + '\n' + cue.text);
        options.captions = path.join(temp, 'captions.vtt');
        await fs.writeFile(options.captions, 'WEBVTT\n\n' + blocks.join('\n\n'));
      } else {
        options.captions = path.join(temp, text.startsWith('WEBVTT') ? 'captions.vtt' : 'captions.srt');
        await fs.writeFile(options.captions, text);
      }
    }
    const result = await run(action, options);
    let text = result.text || result.answer || result.summary || result.message || result.markdown;
    if (action === 'ask' && result.sources?.length) text = (text || '') + '\n\n' + result.sources.map(s => '[Source ' + s.ref + '](' + s.url + ') ' + (s.locator || s.title || '')).join('\n');
    if (!text && action === 'creator' && typeof result.output === 'string' && result.output.endsWith('.md')) text = await fs.readFile(result.output, 'utf8');
    if (!text && result.highlights) text = result.highlights.map(h => '[' + h.label + '](' + h.url + ') ' + (h.text || h.summary || '')).join('\n\n');
    if (!text) text = JSON.stringify(result, null, 2);
    return { ...result, text: typeof text === 'string' ? text : JSON.stringify(text, null, 2) };
  } finally {
    if (temp) await fs.rm(temp, { recursive: true, force: true });
  }
}
module.exports = { dispatch };
