const { netFetch } = require('../core/net');
/**
 * YouTube provider — mode: 'api' only.
 * YouTube Data API v3 + user OAuth owned reads.
 *
 * Env / credential key NAMES (values never committed):
 *   YOUTUBE_CLIENT_ID
 *   YOUTUBE_CLIENT_SECRET
 *   YOUTUBE_REFRESH_TOKEN
 */

const { createItem } = require('../core/model');

const API_BASE = 'https://www.googleapis.com/youtube/v3';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

async function fetchAccessToken(ctx) {
  const env = ctx.env || {};
  const clientId = env.YOUTUBE_CLIENT_ID;
  const clientSecret = env.YOUTUBE_CLIENT_SECRET;
  const refreshToken = env.YOUTUBE_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      'Missing OAuth env: YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN'
    );
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  }).toString();

  let res;
  if (typeof ctx.http.httpPost === 'function') {
    res = await ctx.http.httpPost(TOKEN_URL, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
  } else {
    const r = await netFetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const text = await r.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch (_) {
      json = null;
    }
    res = { status: r.status, json, text };
  }

  if (!res || res.status >= 400 || !res.json || !res.json.access_token) {
    throw new Error('OAuth token refresh failed (status ' + (res && res.status) + ')');
  }
  return res.json.access_token;
}

async function youtubeGet(ctx, pathName, params) {
  const qs = new URLSearchParams(params).toString();
  const url = API_BASE + pathName + '?' + qs;
  const headers = {};
  if (ctx._accessToken) {
    headers.Authorization = 'Bearer ' + ctx._accessToken;
  }
  const res = await ctx.http.httpGet(url, { headers });
  if (!res || res.status >= 400) {
    const reason =
      res && res.json && res.json.error && Array.isArray(res.json.error.errors)
        ? (res.json.error.errors[0] && res.json.error.errors[0].reason) || ''
        : '';
    const msg =
      (res && res.json && res.json.error && res.json.error.message) ||
      ('YouTube API ' + pathName + ' failed (status ' + (res && res.status) + ')');
    const err = new Error(msg);
    err.status = res && res.status;
    err.reason = reason;
    err.body = res && res.json;
    throw err;
  }
  return res.json || {};
}

async function listAllPages(ctx, pathName, baseParams) {
  const items = [];
  let pageToken = '';
  do {
    const params = Object.assign({}, baseParams);
    if (pageToken) params.pageToken = pageToken;
    const data = await youtubeGet(ctx, pathName, params);
    for (const row of data.items || []) items.push(row);
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return items;
}

const youtubeProvider = {
  id: 'youtube',
  mode: 'api',

  async auth(ctx) {
    ctx._accessToken = await fetchAccessToken(ctx);
  },

  async listCollections(ctx) {
    let rows;
    try {
      rows = await listAllPages(ctx, '/playlists', {
        part: 'snippet,contentDetails',
        mine: 'true',
        maxResults: '50',
      });
    } catch (e) {
      // Account with no YouTube channel yet: treat as empty owned library.
      if (e && (e.reason === 'channelNotFound' || /Channel not found/i.test(String(e.message || '')))) {
        ctx._emptyChannel = true;
        return [];
      }
      throw e;
    }
    return rows.map(function (pl) {
      return {
        id: pl.id,
        title: (pl.snippet && pl.snippet.title) || pl.id,
        itemCount: (pl.contentDetails && pl.contentDetails.itemCount) || 0,
        raw: pl,
      };
    });
  },

  async listItems(ctx, collection) {
    const rows = await listAllPages(ctx, '/playlistItems', {
      part: 'snippet,contentDetails',
      playlistId: collection.id,
      maxResults: '50',
    });
    const items = [];
    for (const row of rows) {
      const sn = row.snippet || {};
      const videoId =
        (row.contentDetails && row.contentDetails.videoId) ||
        (sn.resourceId && sn.resourceId.videoId);
      if (!videoId) continue;
      items.push(createItem({
        id: videoId,
        title: sn.title || videoId,
        description: sn.description || '',
        url: videoId ? 'https://www.youtube.com/watch?v=' + videoId : '',
        source: 'youtube',
        collectionId: collection.id,
        addedAt: sn.publishedAt || '',
        publishedAt: (row.contentDetails && row.contentDetails.videoPublishedAt) || '',
        meta: {
          playlistItemId: row.id,
          channelTitle: sn.channelTitle || '',
          position: sn.position,
        },
      }));
    }
    return items;
  },
};

module.exports = youtubeProvider;
