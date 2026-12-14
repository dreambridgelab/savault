'use strict';

const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const native = window.savault;
const sample = { id: 'example', title: 'A field guide to keeping research notes', url: 'https://www.loc.gov/research-centers/', markdown: '# A field guide to keeping research notes\n\nA sample note from Savault.\n\n## Keep a source trail\n\nSave the original link, a short description, and the question that led you there. Searchable Markdown keeps that context alongside the source.', path: '' };
const preview = { items: [], libraryFolder: '', obsidianFolder: '', notionParent: '', provider: 'offline', model: 'extractive' };
const names = { save: 'Save & Sync', vault: 'Vault & Search', ask: 'Ask & Distill', settings: 'Settings' };
const tools = {
  ask: ['Your question', 'What do my notes say about…?', 'Ask your vault', 'Answers use the notes in your local vault.'],
  summary: ['Source URL', 'https://…', 'Summarize source', 'Choose a source to summarize with your connected model.'],
  video: ['Video URL', 'https://www.youtube.com/watch?v=…', 'Create highlights', 'Paste timestamped captions for highlights linked to moments in the video.'],
  creator: ['Creator name or channel', 'Creator name', 'Distill creator', 'Group insights from a creator’s saved sources.'],
  organize: ['', '', 'Organize vault', 'Group saved notes and record the changes so you can undo them.'],
  undo: ['', '', 'Undo last organization', 'Restore the most recent organization changes.'],
};
let current = {};
let selected = null;
let searchGeneration = 0;
let searchTimer;

function flash(message, error = false) {
  const notice = $('notice');
  notice.textContent = message;
  notice.dataset.error = error;
  notice.hidden = !message;
  if (message) notice.scrollIntoView({ block: 'nearest' });
}

async function interact(button, operation) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try { flash(''); await operation(); }
  catch (error) {
    const message = String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
    flash(message, true);
  } finally { if (button) button.disabled = false; }
}

function onForm(id, operation) {
  $(id).addEventListener('submit', event => { event.preventDefault(); interact(event.submitter, operation); });
}

function secureURL(value) {
  const u = new URL(value);
  if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password) throw Error('Enter a public web URL.');
  return u;
}

async function run(action, args = {}) {
  if (native) {
    const result = await native.run(action, args);
    if (result?.ok === false) throw Error(result.error || result.message || 'The operation could not be completed.');
    return result || {};
  }
  if (action === 'state') {
    const count = preview.items.filter(item => item.id !== sample.id).length;
    return { ...preview, count, used: count, noteCount: count, pro: false };
  }
  if (action === 'search') {
    const query = args.query.toLowerCase();
    return { items: preview.items.filter(item => [item.title, item.url, item.markdown].join(' ').toLowerCase().includes(query)) };
  }
  if (action === 'save' || action === 'sync') {
    const url = secureURL(args.url);
    const existing = preview.items.find(item => item.url === url.href);
    if (!existing) preview.items.unshift({ id: 'preview-' + (preview.items.length + 1), title: url.hostname + url.pathname.replace(/\/$/, ''), url: url.href, markdown: '# Preview link\n\n' + url.href + '\n\nThis browser preview holds the URL for this session. The desktop app retrieves and saves the source to disk.' });
    return { message: 'URL added to this preview session. Open the desktop app to fetch and save it.' };
  }
  throw Error('This action runs in the desktop app. You can explore the sample note and search this browser preview.');
}

async function refresh() {
  current = await run('state');
  $('plan').textContent = current.pro ? 'Lifetime Pro' : 'Free Starter';
  $('top-quota').textContent = current.pro ? 'Lifetime Pro' : 'Free ' + (current.count || 0) + '/50';
  $('usage').textContent = current.pro ? 'Unlimited saves' : (current.count || 0) + ' of 50 saves used';
  const noteCount = current.noteCount ?? current.count ?? 0;
  $('vault-count').textContent = noteCount + (noteCount === 1 ? ' saved note' : ' saved notes');
  $('library-folder').value = current.libraryFolder || '';
  $('obsidian-folder').value = current.obsidianFolder || '';
  $('notion-parent').value = current.notionParent || '';
  $('provider').value = current.provider || 'offline';
  $('model').value = current.model || '';
  $('api-key').placeholder = current.hasApiKey ? 'Key saved · enter a replacement' : 'Enter API key';
  $('notion-token').placeholder = current.hasNotion ? 'Token saved · enter a replacement' : 'Enter token';
  $('mode').textContent = native ? 'Local workspace' : 'Browser preview';
}

async function openTab(id) {
  if (!names[id]) return;
  all('.panel').forEach(el => { el.hidden = el.id !== 'panel-' + id; });
  all('[data-tab]').forEach(button => { const active = button.dataset.tab === id; button.classList.toggle('active', active); if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current'); });
  $('section-name').textContent = names[id];
  if (id === 'vault') await search();
  else invalidateSearch();
}

function showNote(item) {
  selected = item;
  $('note').hidden = false;
  $('note-title').textContent = item.title || 'Untitled note';
  $('note-content').textContent = item.markdown || item.text || item.content || item.description || 'Open the file to read this note.';
  $('open-note').hidden = !native || item === sample;
  $('open-source').hidden = !item.url;
}

function invalidateSearch() {
  clearTimeout(searchTimer);
  return ++searchGeneration;
}

async function search(generation = invalidateSearch()) {
  const query = $('search').value.trim();
  let result;
  try {
    result = await run('search', { query });
  } catch (error) {
    if (generation === searchGeneration) throw error;
    return;
  }
  if (generation !== searchGeneration) return;
  const { items = [] } = result;
  const list = $('results');
  list.replaceChildren();
  const hasExample = !native && items.some(item => item.id === sample.id);
  const count = items.length - Number(hasExample);
  $('result-count').textContent = count + (count === 1 ? ' note' : ' notes') + (hasExample ? ' · 1 sample' : '');
  $('note').hidden = true;
  for (const item of items) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'note-button';
    const title = document.createElement('span'); title.textContent = item.title || 'Untitled note';
    const origin = document.createElement('small');
    try { origin.textContent = secureURL(item.url).hostname + ' ↗'; } catch { origin.textContent = 'Local Markdown'; }
    button.append(title, origin);
    button.addEventListener('click', () => { list.querySelectorAll('.note-button.is-selected').forEach(el => el.classList.remove('is-selected')); button.classList.add('is-selected'); showNote(item); $('note').scrollIntoView({ block: 'nearest' }); });
    list.append(button);
  }
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = query ? 'No matching notes. Try a shorter phrase.' : 'No saved notes yet. Add your first source in Save & Sync.';
    list.append(empty);
  }
}

async function openSource(url) {
  const parsed = secureURL(url);
  if (native) await native.openSource(parsed.href);
  else window.open(parsed.href, '_blank', 'noopener,noreferrer');
}

all('[data-tab],[data-to]').forEach(button => button.addEventListener('click', () => interact(button, () => openTab(button.dataset.tab || button.dataset.to))));
all('[data-price]').forEach(button => button.addEventListener('click', () => $('pricing').showModal()));
$('buy').addEventListener('click', () => interact($('buy'), () => openSource('https://yourdreamlab.net/apps/savault/checkout')));
$('pricing-link').addEventListener('click', event => { event.preventDefault(); interact(null, () => openSource(event.currentTarget.href)); });
$('enter-key').addEventListener('click', () => { $('pricing').close(); openTab('settings'); $('license').focus(); });
$('top-license').addEventListener('click', () => { openTab('settings'); $('license').focus(); });

onForm('save-form', async () => {
  const result = await run('save', { url: secureURL($('source').value.trim()).href });
  await refresh(); $('source').value = ''; flash(result.message || 'Source saved. Open Vault & Search to read it.');
});
onForm('sync-form', async () => {
  const url = secureURL($('playlist').value.trim());
  if (!['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname) || !url.searchParams.get('list')) throw Error('Enter a public YouTube playlist URL with a list ID.');
  const result = await run('sync', { url: url.href });
  await refresh(); flash(result.message || 'Playlist sync completed. Open Vault & Search to review your notes.');
});
$('example').addEventListener('click', () => interact($('example'), async () => {
  if (!native && !preview.items.some(item => item.id === sample.id)) preview.items.push(sample);
  await refresh(); await openTab('vault'); showNote(sample);
  flash(native ? 'Sample preview. This example has not been saved to your vault.' : 'Sample loaded for this browser session. Search for “source trail” to find it again.');
}));
onForm('search-form', search);
$('search').addEventListener('input', () => {
  const generation = invalidateSearch();
  searchTimer = setTimeout(() => interact(null, () => search(generation)), 160);
});
$('search').addEventListener('search', () => interact(null, search));
$('open-source').addEventListener('click', () => interact($('open-source'), () => openSource(selected.url)));
$('open-note').addEventListener('click', () => interact($('open-note'), () => native.openDocument(selected.id || selected.path || selected.file || selected.url)));
$('open-folder').addEventListener('click', () => interact($('open-folder'), async () => {
  if (!native) throw Error('Open the desktop app to browse files on your computer.');
  await native.openFolder();
}));

function updateTool() {
  const action = $('research-tool').value;
  const [label, placeholder, button, hint] = tools[action];
  $('query-label').hidden = !label; $('query').required = Boolean(label); $('query-title').textContent = label;
  $('query').placeholder = placeholder; $('research-run').textContent = button + ' →'; $('tool-tip').textContent = hint;
  $('captions-label').hidden = action !== 'video';
}
$('research-tool').addEventListener('change', updateTool);
function answerLink(text, url) {
  const a = document.createElement('a');
  a.textContent = text;
  a.href = secureURL(url).href;
  a.addEventListener('click', event => { event.preventDefault(); interact(null, () => openSource(a.href)); });
  return a;
}
function showAnswer(result) {
  const block = $('answer-content');
  const text = String(result.text || result.message || 'Completed.');
  block.replaceChildren();
  const links = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s<>"\])]+/g;
  let end = 0;
  for (const match of text.matchAll(links)) {
    block.append(text.slice(end, match.index));
    try { block.append(answerLink(match[1] || match[0], match[2] || match[0])); }
    catch { block.append(match[0]); }
    end = match.index + match[0].length;
  }
  block.append(text.slice(end));
  for (const cite of result.citations || []) {
    if (!cite.url) continue;
    try { block.append('\n', answerLink('[' + (cite.ref || 'Source') + '] ' + (cite.title || cite.url), cite.url)); } catch { /* Incomplete citation. */ }
  }
}
onForm('research-form', async () => {
  if (!current.pro) { $('pricing').showModal(); return; }
  const action = $('research-tool').value, value = $('query').value.trim();
  const args = action === 'creator' ? { creator: value } : action === 'ask' ? { query: value } : action === 'video' ? { url: secureURL(value).href, captions: $('captions').value.trim() } : action === 'summary' ? { url: secureURL(value).href } : {};
  const result = await run(action, args);
  $('answer').hidden = false; showAnswer(result);
});

all('[data-pick]').forEach(button => button.addEventListener('click', () => interact(button, async () => {
  if (!native) throw Error('Folder selection is available in the desktop app.');
  const folder = await native.chooseFolder(); if (folder) $(button.dataset.pick).value = folder;
})));
onForm('dest-form', async () => {
  const args = { libraryFolder: $('library-folder').value.trim() };
  if ($('obsidian-folder').value.trim()) args.obsidianFolder = $('obsidian-folder').value.trim();
  if ($('notion-token').value.trim()) args.notionToken = $('notion-token').value.trim();
  if ($('notion-parent').value.trim()) args.notionParent = $('notion-parent').value.trim();
  const result = await run('settings', args); $('notion-token').value = ''; await refresh(); flash(result.message || 'Destinations saved.');
});
all('[data-export]').forEach(button => button.addEventListener('click', () => interact(button, async () => {
  if (!current.pro) { $('pricing').showModal(); return; }
  const target = button.dataset.export;
  const result = await run('export', { target, destination: target === 'obsidian' ? $('obsidian-folder').value.trim() : undefined });
  flash(result.message || 'Export completed.');
})));
$('provider').addEventListener('change', () => {
  $('model').value = $('provider').value === current.provider ? current.model || '' : '';
  $('api-key').value = '';
  $('api-key').placeholder = $('provider').value === current.provider && current.hasApiKey ? 'Key saved · enter a replacement' : 'Enter API key';
});
onForm('provider-form', async () => {
  if (!current.pro) { $('pricing').showModal(); return; }
  const args = { provider: $('provider').value, model: $('model').value.trim() };
  if ($('api-key').value.trim()) args.apiKey = $('api-key').value.trim();
  const result = await run('settings', args); $('api-key').value = ''; await refresh(); flash(result.message || 'Model settings saved.');
});
onForm('license-form', async () => {
  const result = await run('activate', { key: $('license').value.trim() }); $('license').value = '';
  await refresh(); flash(result.message || 'License activated.');
});
updateTool();
interact(null, refresh);
