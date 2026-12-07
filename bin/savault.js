#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const {run} = require('../core/service');

const usage = [
  'Savault — archive public sources in a local Markdown vault.',
  '  save URL [--out DIR] [--title TITLE] [--note TEXT] [--tags TAGS]',
  '  sync PLAYLIST_URL [--out DIR] [--limit N]',
  '  search WORDS [--out DIR] [--html FILE]',
  '  list | read URL | status | activate LICENSE',
  '  summary URL | ask QUESTION | video URL [--captions FILE]',
  '  creator distill --author NAME [--out DIR] [--output FILE]',
  '  organize [--category NAME] | organize --undo [TRANSACTION]',
  '  export obsidian --library DIR --vault DIR [--create-vault]',
  '  export notion --library DIR --output DIR',
  '  provider PROVIDER [--model MODEL] [--endpoint URL] [--key-stdin] | settings',
  '  auth | discover search | discover pick | export notion-online',
  'Use --json for machine-readable errors. Public archive fixtures use --fixture FILE.',
].join('\n');
function parse(argv) {
  const options = {}, positional = [];
  const switches = new Set(['json','create-vault','key-stdin','all','uncategorized','linked']);
  const values = new Set(['url','out','library','title','note','tags','html','limit','fixture','port','playlist','captions','media','model','whisper-bin','author','username','creator','sources','output','focus','select','plan','transaction','category','vault','destination','provider','endpoint','agent','key','question','query','id','key-file']);
  for (let i=0;i<argv.length;i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const key = arg.slice(2);
    if (switches.has(key)) { options[key] = true; continue; }
    if (key === 'undo') { options.undo = (argv[i+1] && !argv[i+1].startsWith('--')) ? argv[++i] : true; continue; }
    if (!values.has(key)) throw new Error('Unknown option: ' + arg);
    const value = argv[++i];
    if (!value || value.startsWith('--')) throw new Error('Missing value for ' + arg);
    if (key === 'select' && options.select) options.select = [].concat(options.select,value);
    else options[key] = value;
  }
  return {options,positional};
}
async function main(argv) {
  const [command,...args] = argv;
  if (command === '--version' || command === '-v') { console.log(require('../package.json').version); return; }
  if (!command || ['-h','--help','help'].includes(command) || args.includes('--help')) { console.log(usage); return; }
  const raw = args.filter(a => a !== '--json');
  let result;
  if (command === 'discover') result = await run('discover',{raw});
  else if (command === 'creator' && ['collect','catalog','prepare','finalize'].includes(raw[0])) result = await run(command,{action:raw[0],raw:raw.slice(1)});
  else if (command === 'export' && raw[0] === 'notion-online') result = await run(command,{target:'notion-online',raw:raw.slice(1)});
  else {
    const {options:o,positional:p} = parse(raw);
    if (['save','sync','video','read','summary'].includes(command)) {
      if (p.length > 1) throw new Error('Provide one source URL.');
      o.url ||= p[0];
    }
    if (['ask','search'].includes(command)) o.query ||= p.join(' ');
    if (command === 'activate') o.key ||= p[0];
    if (command === 'export') o.target = p[0];
    if (command === 'organize') o.action = p[0];
    if (command === 'creator') { o.action = p[0]; o.creator ||= p.slice(1).join(' '); }
    if (command === 'provider') {
      o.provider ||= p[0];
      if (o['key-stdin']) o.apiKey = fs.readFileSync(0,'utf8').trim();
      else if (process.env.SAVAULT_PROVIDER_KEY) o.apiKey = process.env.SAVAULT_PROVIDER_KEY;
    }
    result = await run(command,o);
  }
  if (result?.complete === false && command === 'export' && raw[0] === 'notion-online' && raw[1] === 'apply') process.exitCode=2;
  if (result !== undefined) console.log(JSON.stringify(result,null,2));
}
function entry(argv=process.argv.slice(2)) {
  return main(argv).catch(error => {
    console.error(argv.includes('--json') ? JSON.stringify({error:error.message}) : 'Error: ' + error.message);
    process.exitCode=1;
  });
}
if (require.main === module) entry();
module.exports = {entry};

