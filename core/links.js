const { createHash } = require('node:crypto');

function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}

function sourceLink(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error('Provide an absolute http:// or https:// source URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Only public HTTP(S) source URLs without embedded credentials are supported.');
  }
  const host = url.hostname.toLowerCase();
  let videoId;
  if (!url.port && ['youtu.be', 'www.youtu.be'].includes(host)) {
    videoId = url.pathname.split('/')[1];
  } else if (!url.port && ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'www.youtube-nocookie.com'].includes(host)) {
    const parts = url.pathname.split('/');
    if (url.pathname === '/watch') videoId = url.searchParams.get('v');
    else if (['shorts', 'embed', 'live'].includes(parts[1])) videoId = parts[2];
  }
  if (videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    return { source: 'youtube', id: videoId, url: 'https://www.youtube.com/watch?v=' + videoId };
  }
  return { source: 'link', id: digest(url.href), url: url.href };
}

module.exports = { sourceLink, digest };
