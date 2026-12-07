'use strict';
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const archive = require('../providers/public-archive');
const libraryTools = require('../features/library-tools.cjs');
const markdown = require('../targets/markdown');
const { sourceLink, digest } = require('./links');
const { itemKey } = require('./model');
const { writeReport } = require('./search-report');
const license = require('./license');
const config = require('./local-config');
const model = require('./llm-provider');
const quota = require('./quota');
const legacy = require('../features/index.cjs');
const PRO = new Set(['ask','summary','video','creator','organize','export','provider','discover']);
function defaultLibrary() {
  return path.resolve(process.env.SAVAULT_LIBRARY || config.read('desktop.json').libraryFolder || path.join(os.homedir(),'Documents','Savault Vault'));
}
async function run(command, options = {}) {
  const o = {...options};
  const library = path.resolve(o.library || o.out || defaultLibrary());
  if (PRO.has(command)) license.requirePro();
  if (command === 'status') return {...license.status(),usage:quota.usage(),library};
  if (command === 'activate') return license.activate(o.key);
  if (command === 'settings') return model.settings();
  if (command === 'provider') return model.configure(o);
  if (command === 'list' || command === 'inventory' || command === 'library') return libraryTools.inventory(library);
  if (command === 'read') {
    const doc = await libraryTools.selected(library,o.url || o.key || o.id || o.file);
    return {...doc.item, file:doc.file,body:doc.body,markdown:doc.raw};
  }
  if (command === 'auth') return require('./oauth').cmdAuth(o);
  if (command === 'save' || command === 'sync') {
    const supplied = o.urls || o.url || o.playlist;
    const ownedPlaylist = o.playlist && !o.url && !o.urls && /^[A-Za-z0-9_-]+$/.test(o.playlist);
    if (command === 'sync' && (!supplied || ownedPlaylist)) return require('./oauth').cmdSync({...o,out:library});
    if (!supplied) throw new Error('Provide a public web or YouTube URL.');
    const fixture = await archive.readFixture(o.fixture);
    const urls = [];
    let truncated = false;
    const limit = o.limit === undefined ? undefined : Number(o.limit);
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('Choose a positive integer limit.');
    for (const input of Array.isArray(supplied) ? supplied : [supplied]) {
      if (archive.playlistId(input)) {
        const rows = await archive.playlist(input,fixture,limit);
        urls.push(...rows.urls);
        truncated ||= rows.truncated;
      } else urls.push(input);
    }
    const unique = [...new Set(urls.map(url => sourceLink(url).url))].slice(0,limit || undefined);
    const known = new Set(config.read('archive-usage.json',{keys:[]}).keys);
    const fresh = unique.filter(url => !known.has(digest(itemKey(sourceLink(url)))));
    if (fresh.length && !license.status().pro && known.size + fresh.length > 50) license.requirePro();
    const items = [];
    const tags = typeof o.tags === 'string' ? o.tags.split(',').map(s => s.trim()).filter(Boolean) : o.tags;
    for (const input of unique) items.push(await archive.capture(input,{...o,tags},fixture));
    const records = await quota.saveWithQuota(library,items);
    const archived = records.map((record,i) => ({...record, ...Object.fromEntries(['platform','author','publishedAt','capture','warning'].filter(k => items[i][k] !== undefined).map(k => [k,items[i][k]]))}));
    if (command === 'save' && !archive.playlistId(Array.isArray(supplied) ? supplied[0] : supplied) && archived.length === 1) return {...archived[0],usage:quota.usage()};
    return {items:archived,files:archived.map(r => r.file),count:archived.length,usage:quota.usage(),truncated,...(truncated ? {notice:'Archived the publicly listed playlist page. Configure a YouTube Data API key for additional pages.'} : {})};
  }
  if (command === 'search') {
    const query = o.query || o.question || '';
    let results;
    try { results = await markdown.search(library,query); } catch (error) { if (error.code !== 'ENOENT') throw error; results = []; }
    const report = o.html && await writeReport(o.html,query,results);
    return {results,report};
  }
  if (command === 'creator' && o.action && o.action !== 'distill') return legacy.run('creator',[o.action,...o.raw]);
  if (command === 'discover') return legacy.run('discover',o.raw || []);
  if (['ask','summary','video','creator','organize'].includes(command)) return libraryTools[command](library,o);
  if (command === 'export') {
    const target = o.target;
    const dest = o.destination || o.vault || o.output;
    if (target === 'notion-online') return legacy.run('export',[target,...o.raw]);
    if (!['obsidian','notion'].includes(target) || !dest) throw new Error('Choose obsidian or notion and an export destination.');
    const argv = [target,'--library',library,...libraryTools.flags(o,['select'])];
    if (target === 'obsidian') argv.push('--vault',dest,'--linked',...(o.createVault || o['create-vault'] ? ['--create-vault'] : []));
    else argv.push('--output',dest);
    return legacy.run('export',argv);
  }
  throw new Error('Unknown command: ' + command + '. Run savault --help.');
}
module.exports = { run, defaultLibrary };

