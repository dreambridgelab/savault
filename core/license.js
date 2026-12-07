'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const local = require('./local-config');

const UPGRADE = 'Upgrade to Savault Pro — $9 one-time lifetime license at https://yourdreamlab.net/apps/savault/#pricing';
const publicKey = crypto.createPublicKey(fs.readFileSync(path.join(__dirname, 'license-public.pem')));
function verifyLicense(key) {
  if (typeof key !== 'string' || key.length > 8192) return null;
  const match = /^SVG1-([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{86})$/.exec(key);
  if (!match) return null;
  try {
    const signature = Buffer.from(match[2], 'base64url');
    const data = Buffer.from(match[1], 'base64url');
    if (signature.toString('base64url') !== match[2] || data.toString('base64url') !== match[1]) return null;
    if (!crypto.verify(null, Buffer.from(match[1], 'ascii'), publicKey, signature)) return null;
    const claims = JSON.parse(data.toString('utf8'));
    if (claims.edition !== 'global-pro-lifetime' || claims.seats !== 2 ||
        typeof claims.orderId !== 'string' || !claims.orderId.trim() ||
        !Number.isFinite(Date.parse(claims.issuedAt))) return null;
    return { edition: claims.edition, seats: claims.seats, orderId: claims.orderId, issuedAt: claims.issuedAt };
  } catch { return null; }
}
function activate(key) {
  key = String(key || '').trim();
  if (!verifyLicense(key)) throw new Error('This license could not be verified. Paste the entire SVG1- key from your receipt.');
  local.write('license.json', { key });
  return status();
}
function status() {
  const claims = verifyLicense(local.read('license.json').key);
  return claims ? { pro: true, ...claims } : { pro: false, edition: 'free-starter', limit: 50 };
}
function requirePro() {
  if (!status().pro) throw new Error(UPGRADE);
}
module.exports = { UPGRADE, UPGRADE_MESSAGE: UPGRADE, verifyLicense, activate, status, requirePro };
