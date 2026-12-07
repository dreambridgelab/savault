'use strict';
function escape(text) {
  return String(text).replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function literal(text) {
  return escape(text.replace(/\\([\\\`*_{}\[\]()#+!|~])/g,'$1').replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&')).replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>');
}
function inline(text) {
  const links = /\[((?:\\.|[^\]\\])*)\]\(<(https?:\/\/[^\s<>]+)>\)/gi;
  let html='',at=0;
  for (const match of text.matchAll(links)) {
    const link = new URL(match[2].replaceAll('&amp;','&'));
    html += literal(text.slice(at,match.index)) + '<a href="' + escape(link.href) + '" rel="noreferrer">' + literal(match[1]) + '</a>';
    at = match.index+match[0].length;
  }
  return html + literal(text.slice(at));
}
function render(markdown) {
  const body = markdown.split('\n').filter(Boolean).map(line => {
    const heading=/^(#{1,4}) (.*)$/.exec(line);
    if (heading) return '<h' + heading[1].length + '>' + inline(heading[2]) + '</h' + heading[1].length + '>';
    return '<p>' + inline(line.replace(/^\s*- /,'• ')) + '</p>';
  }).join('\n');
  return '<!doctype html>\n<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Creator study · Savault</title><style>body{margin:3rem auto;max-width:48rem;padding:0 1.2rem;line-height:1.65;font-family:system-ui,sans-serif;color:#1b2523}h1,h2,h3{line-height:1.2}h2{margin-top:2rem}a{color:#116a53;overflow-wrap:anywhere}</style><main>'+body+'</main></html>\n';
}
module.exports = { render };

