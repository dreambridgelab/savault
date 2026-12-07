const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function escapeHtml(s) {
  const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(s).replace(/[&<>"']/g, ch => escapes[ch]);
}

async function writeReport(destination, query, rows) {
  const file = path.resolve(destination);
  if (!/\.html?$/i.test(file)) throw new Error('--html requires a .html or .htm file.');
  const signature = '<!doctype html>\n<!-- Savault Global search results -->';
  const items = rows.map(r => '<li><a href="' + escapeHtml(r.url) + '">' + escapeHtml(r.title) + '</a><br><small>' + escapeHtml(r.url) + '</small></li>').join('\n');
  const html = signature + '\n<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>Savault search results</title><style>body{font:1rem/1.6 system-ui;max-width:48rem;margin:3rem auto;padding:0 1rem;overflow-wrap:anywhere}li{margin:.8rem 0}</style>'
    + '<main><h1>Savault search results</h1><p>' + rows.length + ' results for <strong>' + escapeHtml(query) + '</strong></p><ul>' + items + '</ul></main></html>\n';
  await fs.mkdir(path.dirname(file), { recursive: true });
  let previous;
  try { previous = await fs.readFile(file, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  if (previous !== undefined && !previous.startsWith(signature)) throw new Error('Choose another output file: ' + file + ' already exists.');
  const temp = path.join(path.dirname(file), '.savault-report-' + randomUUID() + '.tmp');
  await fs.writeFile(temp, html, { flag: 'wx' });
  try {
    if (previous === undefined) await fs.link(temp, file);
    else await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
  return file;
}

module.exports = { writeReport };
