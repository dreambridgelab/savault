#!/usr/bin/env node
/**
 * savault-global CLI — auth (OAuth loopback) + sync
 * Secrets: never print; store under %APPDATA%/savault-global or .local/
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { URL } = require('url');
const { exec } = require('child_process');

const { createHttp } = require('../core/http');
const { netFetch, ensureProxyFetch } = require('../core/net');
const { sync } = require('../core/engine');
const youtube = require('../providers/youtube');
const markdown = require('../targets/markdown');
const { sourceLink } = require('../core/links');
const { writeReport } = require('../core/search-report');

const SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

function appDataDir() {
  const base = process.env.APPDATA || path.join(process.env.HOME || '.', '.config');
  return path.join(base, 'savault-global');
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function readJson(p) {
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function writeJson(p, obj) {
  ensureDir(path.dirname(p));
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
}

function loadClient() {
  if (process.env.YOUTUBE_CLIENT_ID && process.env.YOUTUBE_CLIENT_SECRET) {
    return {
      client_id: process.env.YOUTUBE_CLIENT_ID,
      client_secret: process.env.YOUTUBE_CLIENT_SECRET,
    };
  }
  const appClient = path.join(appDataDir(), 'oauth-client.json');
  const localSecret = path.join(__dirname, '..', '.local', 'client_secret.json');
  for (const p of [appClient, localSecret]) {
    const j = readJson(p);
    if (!j) continue;
    const block = j.installed || j.web || j;
    if (block.client_id && block.client_secret) {
      return {
        client_id: block.client_id,
        client_secret: block.client_secret,
        source: p,
      };
    }
  }
  throw new Error(
    'Missing OAuth client. Put Google Desktop client JSON at .local/client_secret.json ' +
      'or %APPDATA%/savault-global/oauth-client.json, or set YOUTUBE_CLIENT_ID/SECRET.'
  );
}

function loadCredentials() {
  const p = path.join(appDataDir(), 'credentials.json');
  const j = readJson(p);
  if (!j || !j.refresh_token) {
    throw new Error('No refresh token. Run: node bin/cli.js auth');
  }
  return j;
}

function openBrowser(url) {
  const cmd =
    process.platform === 'win32'
      ? 'start "" "' + url + '"'
      : process.platform === 'darwin'
        ? 'open "' + url + '"'
        : 'xdg-open "' + url + '"';
  exec(cmd);
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--out', '--playlist', '--title', '--note', '--html', '--limit', '--port'].includes(a)) {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error('Missing value for ' + a);
      const key = a.slice(2);
      out[key] = value;
      if (key === 'limit' || key === 'port') {
        out[key] = Number(value);
        if (!Number.isSafeInteger(out[key]) || out[key] < 1) throw new Error('Invalid value for ' + a);
      }
    } else if (a.startsWith('--') && a !== '--help') {
      throw new Error('Unknown option: ' + a);
    } else out._.push(a);
  }
  return out;
}

async function cmdAuth(args) {
  ensureProxyFetch();
  const client = loadClient();
  const port = args.port || 53682;
  const redirectUri = 'http://127.0.0.1:' + port + '/oauth2callback';
  const state = crypto.randomBytes(16).toString('hex');

  const authUrl =
    AUTH_URL +
    '?' +
    new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      state,
    }).toString();

  const code = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const u = new URL(req.url, 'http://127.0.0.1:' + port);
        if (u.pathname !== '/oauth2callback') {
          res.writeHead(404);
          res.end('not found');
          return;
        }
        if (u.searchParams.get('state') !== state) {
          res.writeHead(400);
          res.end('bad state');
          reject(new Error('OAuth state mismatch'));
          server.close();
          return;
        }
        const err = u.searchParams.get('error');
        if (err) {
          res.writeHead(400);
          res.end('error: ' + err);
          reject(new Error('OAuth error: ' + err));
          server.close();
          return;
        }
        const c = u.searchParams.get('code');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h1>OK</h1><p>You can close this window and return to the CLI.</p>');
        server.close();
        resolve(c);
      } catch (e) {
        reject(e);
        try {
          server.close();
        } catch (_) {}
      }
    });
    server.listen(port, '127.0.0.1', () => {
      console.log('Listening on', redirectUri);
      console.log('Opening browser for YouTube readonly OAuth…');
      console.log('If browser did not open, visit:\n' + authUrl);
      openBrowser(authUrl);
    });
    server.on('error', reject);
  });

  if (!code) throw new Error('No authorization code');

  const body = new URLSearchParams({
    code,
    client_id: client.client_id,
    client_secret: client.client_secret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  }).toString();

  const r = await netFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const json = await r.json();
  if (!r.ok || !json.refresh_token) {
    throw new Error(
      'Token exchange failed (status ' +
        r.status +
        '). Ensure redirect URI is registered and prompt=consent returned a refresh_token.'
    );
  }

  const credPath = path.join(appDataDir(), 'credentials.json');
  writeJson(credPath, {
    refresh_token: json.refresh_token,
    token_type: json.token_type || 'Bearer',
    scope: json.scope || SCOPE,
    obtained_at: new Date().toISOString(),
  });
  // Also stash client next to credentials for sync convenience (still outside git)
  writeJson(path.join(appDataDir(), 'oauth-client.json'), {
    installed: {
      client_id: client.client_id,
      client_secret: client.client_secret,
      redirect_uris: [redirectUri],
    },
  });
  console.log('Saved refresh token to', credPath);
  console.log('Auth OK. Next: node bin/cli.js sync --limit 3');
}

async function cmdSync(args) {
  const client = loadClient();
  const creds = loadCredentials();
  const scope = String(creds.scope || '');
  if (scope.includes('auth/youtube') && !scope.includes('youtube.readonly')) {
    console.warn(
      'WARNING: stored token scope is not youtube.readonly (' +
        scope +
        '). Product CLI expects readonly; run: npm run auth'
    );
  }
  const env = Object.assign({}, process.env, {
    YOUTUBE_CLIENT_ID: client.client_id,
    YOUTUBE_CLIENT_SECRET: client.client_secret,
    YOUTUBE_REFRESH_TOKEN: creds.refresh_token,
  });
  const outDir = path.resolve(args.out || path.join(process.cwd(), 'out'));
  const result = await sync({
    provider: youtube,
    target: { ...markdown, async write(ctx, rows) { const items = []; for (const row of rows) { const full = await require('../providers/public-archive').capture(row.item.url, {}, null); items.push({ ...row.item, ...full, collections: row.item.collections }); } return (await require('./quota').saveWithQuota(ctx.outDir, items)).map(r => r.file); } },
    http: createHttp(),
    env,
    outDir,
    limit: args.limit != null && !Number.isNaN(args.limit) ? args.limit : undefined,
    collectionIds: args.playlist ? [args.playlist] : undefined,
  });
  return result;
}
module.exports = { cmdAuth, cmdSync };
