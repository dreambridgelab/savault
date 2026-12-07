const { parseDocument, DomUtils } = require('htmlparser2');
const ipaddr = require('ipaddr.js');
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parseArgs } = require('node:util');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_WORKS = 8;
const OMIT = new Set(['head','script','style','noscript','template','iframe','form','nav','footer','aside','svg','canvas','button']);
const BLOCKS = new Set(['p','div','section','article','main','blockquote','li','ul','ol','pre','figcaption','br','hr']);
const BLOCKED_PLATFORMS = ['youtube.com','youtu.be','youtube-nocookie.com','googlevideo.com','tiktok.com','reddit.com'];
const clean = s => String(s || '').replace(/\s+/gu,' ').trim();
const textOf = n => clean(DomUtils.textContent(n));
const all = (node, predicate) => DomUtils.findAll(predicate, node.children || []);
const child = (node, name) => (node.children || []).find(n => n.name === name);
const digits = (value, min, max, option) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw Error(option + ' must be between ' + min + ' and ' + max);
  return n;
};

function publicIp(address) {
  const ip = ipaddr.parse(address);
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || ip.match(ipaddr.parse('2000::'),3));
}

function publicUrl(input, base, collecting = false) {
  const url = new URL(input, base);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g,'').replace(/\.$/,'');
  if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.port ||
      (!net.isIP(host) && !host.includes('.')) || /(?:^|\.)(?:localhost|local|internal|test|invalid|onion)$/.test(host) ||
      (net.isIP(host) && !publicIp(host))) throw Error('A public HTTP(S) source on its standard port is required.');
  if (collecting && BLOCKED_PLATFORMS.some(domain => host === domain || host.endsWith('.' + domain))) {
    throw Error('Use the authorized platform integration or supply a local text file with its original source.');
  }
  return url;
}

// Inspect the complete answer, then pass these same addresses to the socket.
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, {all:true,verbatim:true}, (error, records) => {
    if (error) return callback(error);
    if (!records.length || records.some(r => !publicIp(r.address))) return callback(Error('Source DNS did not resolve exclusively to public addresses.'));
    if (options.all) return callback(null, records);
    const selected = records.find(r => !options.family || r.family === options.family);
    if (!selected) return callback(Error('Source has no matching public address.'));
    return callback(null, selected.address, selected.family);
  });
}

async function readRemote(input, category, postBody) {
  const isCollection = category === 'feed' || category === 'article';
  let url = publicUrl(input, undefined, isCollection);
  const signal = AbortSignal.timeout(18000);
  for (let count = 0; count <= 4; count++) {
    const transport = url.protocol === 'https:' ? https : http;
    const response = await new Promise((resolve,reject) => {
      const req = transport.request(url, {
        method:postBody ? 'POST' : 'GET',
        signal,lookup:publicLookup,agent:false,
        headers:{'user-agent':'Savault Global public archive/1.0','accept-encoding':'identity',accept:category === 'feed' ? 'application/atom+xml,application/rss+xml,application/xml,text/xml' : '*/*',...(postBody ? {'content-type':'application/json'} : {})},
      },resolve);
      req.on('error',reject);
      req.end(postBody);
    });
    if ([301,302,303,307,308].includes(response.statusCode) && response.headers.location) {
      response.destroy();
      if (postBody) throw Error('Public pagination endpoint returned a redirect.');
      url = publicUrl(response.headers.location, url, isCollection);
      continue;
    }
    try {
      if (response.statusCode !== 200) throw Error('Source returned HTTP ' + response.statusCode + ' at ' + url.origin);
      const type = (response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      const allowed = category === 'feed'
        ? ['text/xml','application/xml','application/rss+xml','application/atom+xml','text/plain']
        : category === 'public' ? ['text/html','application/xhtml+xml','text/plain','text/markdown','application/json','text/xml','application/xml','text/vtt','application/atom+xml'] : ['text/html','application/xhtml+xml','text/plain','text/markdown'];
      if (!allowed.includes(type)) throw Error('Unsupported ' + category + ' content type: ' + (type || 'missing'));
      if (Number(response.headers['content-length']) > MAX_BYTES) throw Error('Source exceeds 2 MiB.');
      let size = 0;
      const chunks=[];
      for await (const chunk of response) {
        size+=chunk.length;
        if (size>MAX_BYTES) throw Error('Source exceeds 2 MiB.');
        chunks.push(chunk);
      }
      const bytes=Buffer.concat(chunks);
      const charset=/charset=["']?([a-z\d_.:-]+)/i.exec(response.headers['content-type']||'')?.[1]
        || /(?:charset=["']?([a-z\d_.:-]+)|<\?xml[^>]*encoding=["']([^"']+))/i.exec(bytes.subarray(0,2400).toString('latin1'))?.slice(1).find(Boolean)
        || 'utf-8';
      if (!bytes.length) throw Error('Source returned an empty body.');
      return {text:new TextDecoder(charset).decode(bytes), url:url.href, type};
    } finally { response.destroy(); }
  }
  throw Error('Too many source redirects.');
}

function decodeHtml(raw, source) {
  const doc = parseDocument(raw);
  const titleTag = all(doc, n => n.name === 'title')[0];
  const metaTitle = all(doc, n => n.name === 'meta' && n.attribs?.property === 'og:title')[0];
  const title = clean(metaTitle?.attribs.content || (titleTag && textOf(titleTag)) || '');
  const candidates = all(doc, n => n.name === 'article' || n.name === 'main' || n.attribs?.role === 'main');
  const rank = nodes => nodes.sort((a,b) => textOf(b).length-textOf(a).length)[0];
  let body = rank(candidates.filter(n => n.name === 'article')) || rank(candidates);
  // Early independent blogs used a font or table cell as their article container.
  const legacy = !body && rank(all(doc,n => n.name === 'font' && n.attribs?.face && textOf(n).length > 400));
  body ||= legacy || all(doc,n => n.name === 'body')[0] || doc;
  const heading = all(body,n => n.name === 'h1')[0];
  const result={title:title || (heading && textOf(heading)) || '',paragraphs:[]};
  let chunks=[], section='', stopped=false, anchor='';
  function flush() {
    const text=clean(chunks.join(''));
    chunks=[];
    if (text.length >= 40) result.paragraphs.push({section,text,anchor});
  }
  function visit(n) {
    if (stopped) return;
    if (n.type === 'text') { chunks.push(n.data); return; }
    if (!n.name || OMIT.has(n.name) || (legacy && n.name === 'table') || n.attribs?.hidden !== undefined ||
        n.attribs?.['aria-hidden'] === 'true') return;
    const label = /^(h[1-6]|b|strong)$/i.test(n.name) ? textOf(n) : '';
    if (legacy && /^(thanks|acknowledg(e)?ments)$/i.test(label)) { flush(); stopped=true; return; }
    const isHeading = /^h[1-6]$/.test(n.name) || (legacy && label && label.length <= 65 &&
      clean(chunks.join('')) === '' && !/[.!?:;]$/.test(label) && (n.next?.name === 'br' || (n.next?.type === 'text' && !clean(n.next.data) && n.next.next?.name === 'br')));
    if (isHeading) { flush(); section=label; anchor=n.attribs?.id||''; return; }
    const isBlock = BLOCKS.has(n.name);
    if (isBlock) flush();
    const previousAnchor=anchor;
    if (isBlock && n.attribs?.id) anchor=n.attribs.id;
    for (const inner of n.children||[]) visit(inner);
    if (isBlock) flush();
    if (isBlock && n.attribs?.id) anchor=previousAnchor;
  }
  if (body.type === 'root') { for (const n of body.children) visit(n); } else visit(body);
  flush();
  if (!result.title || !result.paragraphs.length) throw Error('No readable titled article found at ' + source + '. Supply the original article as a local text file.');
  return result;
}

function fromText(raw, file) {
  const blocks=raw.replace(/^\uFEFF/,'').replaceAll('\r\n','\n').split(/\n\s*\n/u).map(clean).filter(Boolean);
  const title=path.basename(file,path.extname(file));
  return {title,paragraphs:blocks.map(text => ({section:'',text,anchor:''})).filter(p => p.text.length>=40)};
}

function textFragment(url, text, anchor) {
  const u=new URL(url); u.hash='';
  if (anchor) return u.href + '#' + encodeURIComponent(anchor);
  const phrase=text.split(' ').slice(0,8).join(' ').slice(0,110);
  const encoded=encodeURIComponent(phrase).replace(/[-!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
  return u.href+'#:~:text='+encoded;
}

function sample(article, source, limit, focus) {
  const rows=article.paragraphs;
  if (!rows.length) throw Error('This source contains no substantive paragraphs: ' + source);
  const selected = new Set();
  for (const term of focus) {
    const index=rows.findIndex(r=>r.text.toLowerCase().includes(term.toLowerCase()));
    if(index>=0 && selected.size<limit) selected.add(index);
  }
  // Span the work, including later passages, when no motif was specified.
  if (selected.size < limit) {
    const choices=rows.map((_,i)=>i).filter(i=>!selected.has(i));
    const slots=Math.min(limit-selected.size,choices.length);
    for(let i=0;i<slots;i++) selected.add(choices[slots===1?0:Math.round(i*(choices.length-1)/(slots-1))]);
  }
  return [...selected].sort((a,b)=>a-b).map(i=>{
    const row=rows[i];
    let text=row.text;
    if(text.length>1100) {
      const terms=focus.map(t=>text.toLowerCase().indexOf(t.toLowerCase())).filter(n=>n>=0);
      const near=terms.length?Math.max(0,Math.min(...terms)-160):0;
      let start=near>0?text.lastIndexOf(' ',near)+1:0;
      if(start>text.length-1100) start=Math.max(0,text.indexOf(' ',text.length-1100)+1);
      let end=Math.min(text.length,start+1100);
      if(end<text.length) {const cut=text.lastIndexOf(' ',end); if(cut>start) end=cut;}
      text=text.slice(start,end);
    }
    return {id:'p'+(i+1),kind:'excerpt',locator:(row.section?row.section+' · ':'')+'paragraph '+(i+1),text,url:textFragment(source,text,row.anchor)};
  });
}

function parseFeed(raw, source, limit) {
  const doc=parseDocument(raw,{xmlMode:true});
  const root=doc.children.find(n=>n.name==='feed'||n.name==='rss'||n.name==='rdf:RDF');
  if(!root) throw Error('Expected a public RSS or Atom feed.');
  const channel=child(root,'channel')||root;
  const nodes=all(root,n=>n.name==='item'||n.name==='entry');
  const items=[];const seen=new Set();
  for(const node of nodes) {
    const link=(node.children||[]).find(n=>n.name==='link'&&(!n.attribs?.rel||n.attribs.rel==='alternate'));
    const fallback=child(node,'guid');
    const href=link?.attribs?.href || (link && textOf(link)) || (fallback && fallback.attribs?.isPermaLink!=='false' && textOf(fallback));
    const title=child(node,'title');
    if(!href || !title || !textOf(title)) continue;
    const hierarchy=[];for(let p=node;p;p=p.parent){if(p.attribs?.['xml:base'])hierarchy.unshift(p.attribs['xml:base']);}
    let base=source;let url;
    try {for(const part of hierarchy) base=new URL(part,base).href; if(link?.attribs?.['xml:base']) base=new URL(link.attribs['xml:base'],base).href; url=publicUrl(href,base).href;}catch{continue;}
    if(seen.has(url))continue;
    seen.add(url);
    const date=child(node,'published')||child(node,'pubDate')||child(node,'updated')||child(node,'dc:date');
    items.push({title:textOf(title),url,date:date?textOf(date):null});
    if(items.length>=limit)break;
  }
  return {feed:source,title:child(channel,'title')?textOf(child(channel,'title')):'',items};
}

async function readLocal(file) {
  const h=await fs.open(file,'r');
  try {
    const stat=await h.stat();
    if(!stat.isFile()||stat.size>MAX_BYTES) throw Error('Local article must be a regular file of at most 2 MiB.');
    return await h.readFile({encoding:'utf8'});
  }finally {await h.close();}
}

async function writeNew(file, manifest) {
  const dest=path.resolve(file);
  const tmp=path.join(path.dirname(dest),'.savault-source-'+randomUUID()+'.tmp');
  await fs.writeFile(tmp, JSON.stringify(manifest,null,2)+'\n', {flag:'wx',mode:0o600});
  try {
    try { await fs.link(tmp,dest); }
    catch (e) {
      if (!['ENOTSUP','EOPNOTSUPP','ENOSYS','EPERM'].includes(e.code)) throw e;
      await fs.copyFile(tmp,dest,fs.constants.COPYFILE_EXCL);
    }
  } catch (e) {
    if (e.code==='EEXIST') throw Error('Destination already exists. Choose a new manifest path.');
    throw e;
  } finally {await fs.unlink(tmp);}
  return dest;
}

async function run(argv) {
  const [verb,...args]=argv;
  if(verb==='catalog') {
    const {values:v}=parseArgs({args,options:{feed:{type:'string'},limit:{type:'string',default:'12'}}});
    if(!v.feed)throw Error('Usage: creator catalog --feed PUBLIC_RSS_OR_ATOM [--limit 12]');
    const limit=digits(v.limit,1,100,'--limit');
    const raw=await readRemote(v.feed,'feed');
    return parseFeed(raw.text,raw.url,limit);
  }
  if(verb!=='collect')throw Error('Expected creator collect or catalog.');
  const repeated={type:'string',multiple:true,default:[]};
  const {values:v}=parseArgs({args,options:{author:{type:'string'},url:repeated,file:repeated,'source-url':repeated,
    focus:repeated,passages:{type:'string',default:'8'},output:{type:'string'}}});
  if(!clean(v.author)||!v.output||v.file.length!==v['source-url'].length||v.file.length+v.url.length<1||v.file.length+v.url.length>MAX_WORKS)
    throw Error('Usage: creator collect --author NAME --output NEW.json --url URL [--url URL...] or --file FILE --source-url URL; select 1–8 works.');
  const limit=digits(v.passages,1,12,'--passages');
  const works=[];const observations=[];const seen=new Set();
  const candidates=[...v.url.map(url=>({url})),...v.file.map((file,i)=>({file,url:v['source-url'][i]}))];
  for(const candidate of candidates) {
    let url=publicUrl(candidate.url,undefined,!candidate.file).href;
    let raw, html;
    if(candidate.file) {
      raw=await readLocal(candidate.file);html=/\.(?:html?|xhtml)$/i.test(candidate.file);
    } else {
      const fetched=await readRemote(url,'article');raw=fetched.text;url=fetched.url;html=['text/html','application/xhtml+xml'].includes(fetched.type);
    }
    const canonical=new URL(url);canonical.hash='';url=canonical.href;
    if(seen.has(url))throw Error('Duplicate article URL: '+url);seen.add(url);
    const parsed=html?decodeHtml(raw,url):fromText(raw,candidate.file||new URL(url).pathname);
    const passages=sample(parsed,url,limit,v.focus);
    works.push({id:'w'+(works.length+1),title:parsed.title,url,passages});
    observations.push({
      title:parsed.title,url,paragraphsFound:parsed.paragraphs.length,passagesSelected:passages.length,
      material:candidate.file?'local file':'public article',
      passages:passages.map(({id,locator,url})=>({id,locator,url})),
    });
  }
  if(works.reduce((sum,w)=>sum+w.passages.reduce((n,p)=>n+p.text.length,0),0)>100000)throw Error('Selected material exceeds the distiller limit; choose fewer passages.');
  const output=await writeNew(v.output,{author:clean(v.author),works});
  return {output,author:clean(v.author),works:observations};
}
module.exports={run,decodeHtml,parseFeed,sample,publicUrl,publicIp,readRemote};
