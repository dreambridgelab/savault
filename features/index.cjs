'use strict';

const modules = {
  export: () => require('./export.cjs'),
  creator: () => require('./creator.cjs'),
  ask: () => require('./ask.cjs'),
  video: () => require('./video.cjs'),
  discover: () => require('./discover.cjs'),
  organize: () => require('./organize.cjs'),
};

function has(command) {
  return Object.hasOwn(modules, command);
}

function run(command, argv) {
  if (command === 'export' && argv[0] === 'notion-online') {
    return require('./notion-online.cjs').run(argv.slice(1));
  }
  const sources = command === 'creator' && ['collect', 'catalog'].includes(argv[0]);
  const handler = sources ? require('./creator-sources.cjs') : modules[command]();
  return handler.run(argv);
}

const usage = [
  '  creator catalog | collect | prepare | finalize | distill   Study selected works and cite sources',
  '  ask         Answer a question about a saved library with evidence',
  '  video       Produce timestamped highlights from video evidence',
  '  discover    Search public sources and save selected results',
  '  organize    Preview, apply and undo local library categories',
  '  export      Export to an Obsidian vault, Notion import files or a selected Notion data source',
];
module.exports = { has, run, usage };
