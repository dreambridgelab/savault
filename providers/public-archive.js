'use strict';
const fs = require('node:fs/promises');
const { parseDocument, DomUtils } = require('htmlparser2');
const { sourceLink } = require('../core/links');
const { publicUrl, readRemote } = require('../features/creator-sources.cjs');

const clean = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
const all = (doc, predicate) => DomUtils.findAll(predicate, doc.children || []);
function pageContent(html, url) {
  const doc = parseDocument(html);
  const meta = (...keys) => all(doc, n => n.name === 'meta' && keys.includes((n.attribs?.property || n.attribs?.name || '').toLowerCase()))[0]?.attribs.content || '';
  const title = clean(meta('og:title','twitter:title') || DomUtils.textContent(all(doc, n => n.name === 'title' || n.name === 'h1')[0] || []));
  const author = clean(meta('author','article:author') || DomUtils.textContent(all(doc, n => n.attribs?.rel === 'author')[0] || []));
  const publishedAt = clean(meta('article:published_time','date','datepublished') || all(doc, n => n.name === 'time')[0]?.attribs.datetime);
  for (const node of all(doc, n => ['head','script','style','nav','aside','footer','form','noscript','template','svg','iframe'].includes(n.name) || n.attribs?.hidden !== undefined || n.attribs?.['aria-hidden'] === 'true')) DomUtils.removeElement(node);
  const main = all(doc, n => n.name === 'article')[0] || all(doc, n => n.name === 'main')[0] || all(doc, n => n.name === 'body')[0] || doc;
  const blocks = [];
  function walk(node) {
    if (node.type === 'text') { blocks.push(node.data); return; }
    const block = /^(?:p|h[1-6]|br|hr|section|div|blockquote|li|tr|pre|article|main)$/.test(node.name || '');
    if (block) blocks.push('\n');
    for (const child of node.children || []) walk(child);
    if (block) blocks.push('\n');
  }
  walk(main);
  const description = blocks.join('').split('\n').map(clean).filter(Boolean).join('\n\n');
  if (!description) throw new Error('This page has no readable public text. Provide a note or choose another source.');
  return { title: title || new URL(url).hostname, author, publishedAt, description, capture: 'article', platform: 'Web' };
}
function embeddedJson(html, name) {
  const match = new RegExp('(?:var\\s+' + name + '\\s*=|"'+ name +'"\\s*:)\\s*').exec(html);
  if (!match) return null;
  const start = match.index + match[0].length;
  if (html[start] !== '{') return null;
  let level = 0, quoted = false, escaped = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') level++;
    else if (c === '}' && --level === 0) return JSON.parse(html.slice(start, i + 1));
  }
  return null;
}
function captionRows(raw) {
  if (Array.isArray(raw)) return raw.map(row => ({start: Number(row.start ?? row.startSeconds), text: clean(row.text)})).filter(row => row.text && Number.isFinite(row.start) && row.start >= 0).sort((a,b) => a.start-b.start);
  const doc = parseDocument(raw || '', { xmlMode: true, decodeEntities: true });
  return captionRows(all(doc,n => n.name === 'text' || n.name === 'p').map(node => ({
    start: node.attribs.start ?? Number(node.attribs.t) / 1000, text: DomUtils.textContent(node),
  })));
}
function timeLabel(seconds) {
  const n = Math.max(0, Math.floor(seconds));
  return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
}
async function readFixture(file) {
  if (!file) return null;
  return typeof file === 'string' ? JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')) : file;
}
async function videoContent(link, fixture) {
  let video, message = '';
  if (fixture) {
    video = fixture.videos?.[link.id] || fixture.videos?.[link.url];
    if (!video) throw new Error('The offline fixture has no matching public video.');
  } else {
    let response;
    try { response = embeddedJson((await readRemote(link.url, 'public')).text, 'ytInitialPlayerResponse'); } catch { /* A public embed can still supply metadata. */ }
    const details = response?.videoDetails;
    const micro = response?.microformat?.playerMicroformatRenderer || {};
    const tracks = response?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    const track = tracks.find(t => t.languageCode === 'en') || tracks.find(t => t.languageCode?.startsWith('en-')) || tracks[0];
    let transcript = [];
    if (track?.baseUrl) {
      try {
        const capUrl = new URL(track.baseUrl);
        if (/(^|\.)youtube\.com$/i.test(capUrl.hostname)) transcript = captionRows((await readRemote(capUrl.href, 'public')).text);
      } catch { /* Caption downloads can require additional permission. */ }
    }
    if (details?.title) video = { title: details.title, author: details.author, publishedAt: micro.publishDate || micro.uploadDate, description: details.shortDescription, transcript };
    else {
      const result = await readRemote('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(link.url), 'public');
      const embed = JSON.parse(result.text);
      if (!embed.title) throw new Error('This public video has no accessible metadata.');
      video = { title: embed.title, author: embed.author_name };
    }
  }
  const rows = captionRows(video.transcript || video.captions || []);
  if (!rows.length) message = 'No public captions were available. Only accessible video metadata was archived.';
  const timed = rows.map(row => '[' + timeLabel(row.start) + '](' + link.url + '&t=' + row.start + 's) ' + row.text);
  const description = [video.description, timed.length ? '## Transcript\n\n' + timed.join('\n\n') : message].filter(Boolean).join('\n\n');
  return { ...link, title: video.title, author: video.author, publishedAt: video.publishedAt, platform: 'YouTube', description,
    capture: rows.length ? 'transcript' : 'metadata-only', warning: message || undefined };
}
function playlistId(input) {
  const url = new URL(input);
  return /^(?:www\.|m\.)?youtube\.com$/i.test(url.hostname) && url.pathname === '/playlist' ? url.searchParams.get('list') : null;
}
async function playlist(input, fixture, limit) {
  const id = playlistId(publicUrl(input).href);
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('Provide a public YouTube playlist URL.');
  let videos, truncated = false;
  if (fixture) {
    const data = fixture.playlists?.[id] || fixture.playlists?.[input];
    if (!data) throw new Error('The offline fixture has no matching public playlist.');
    videos = Array.isArray(data) ? data : data.items || data.videos;
  } else if (process.env.YOUTUBE_API_KEY) {
    videos = [];
    let token;
    do {
      const url = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
      url.search = new URLSearchParams({part:'contentDetails',playlistId:id,maxResults:'50',key:process.env.YOUTUBE_API_KEY,...(token ? {pageToken:token}: {})});
      const page = JSON.parse((await readRemote(url.href,'public')).text);
      videos.push(...(page.items || []).map(row => row.contentDetails.videoId)); token = page.nextPageToken;
    } while (token && (!limit || videos.length < limit));
  } else {
    const source = (await readRemote(input, 'public')).text;
    const page = embeddedJson(source, 'ytInitialData');
    if (!page) throw new Error('This playlist could not be read anonymously. Verify that it is public or configure a YouTube Data API key.');
    videos = [];
    let next;
    function visit(node, listing = false) {
      if (!node || typeof node !== 'object') return;
      if (listing && node.playlistVideoRenderer?.videoId) videos.push(node.playlistVideoRenderer.videoId);
      if (listing && node.continuationItemRenderer) next = node.continuationItemRenderer.continuationEndpoint?.continuationCommand?.token;
      for (const [key,child] of Object.entries(node)) visit(child, listing || key === 'playlistVideoListRenderer' || key === 'appendContinuationItemsAction');
    }
    visit(page);
    const context = embeddedJson(source,'INNERTUBE_CONTEXT');
    const previous = new Set();
    while (next && (!limit || videos.length < limit)) {
      if (!context?.client || previous.has(next)) { truncated = true; break; }
      previous.add(next);
      const body = JSON.stringify({context,continuation:next});
      next = undefined;
      try {
        const response = await readRemote('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false','public',body);
        const page = JSON.parse(response.text);
        if (!page.onResponseReceivedActions && !page.onResponseReceivedEndpoints) { truncated = true; break; }
        visit(page);
      } catch { truncated = true; break; }
    }
    if (!videos.length) throw new Error('This playlist has no accessible public videos.');
  }
  const ids = [...new Set(videos.map(row => typeof row === 'string' ? row : row.id || row.videoId))];
  if (ids.some(videoId => !/^[A-Za-z0-9_-]{11}$/.test(videoId))) throw new Error('The playlist contains an invalid video identifier.');
  return { urls: ids.slice(0,limit || ids.length).map(v => 'https://www.youtube.com/watch?v=' + v), truncated };
}
async function capture(input, options, fixture) {
  const link = sourceLink(publicUrl(input).href);
  let data;
  if (link.source === 'youtube') data = await videoContent(link, fixture);
  else {
    let response;
    if (fixture) {
      const page = fixture.pages?.[link.url];
      if (page === undefined) throw new Error('The offline fixture has no matching public page.');
      response = typeof page === 'string' ? { html: page } : page;
    } else {
      const fetched = await readRemote(link.url, 'public');
      response = /html/.test(fetched.type) ? {html: fetched.text} : {text: fetched.text};
    }
    data = response.html ? pageContent(response.html,link.url) : {description:clean(response.text || response.body),title:response.title || new URL(link.url).hostname, capture:'article', platform:'Web'};
    if (!data.description) throw new Error('The public page did not contain readable text.');
    if (response.author) data.author = response.author;
    if (response.publishedAt) data.publishedAt = response.publishedAt;
  }
  return { ...link,...data,title:options.title || data.title,note:options.note,tags:options.tags };
}
module.exports = { capture, playlist, playlistId, readFixture, timeLabel };

