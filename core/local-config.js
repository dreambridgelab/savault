'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function home() {
  return path.resolve(process.env.SAVAULT_HOME || path.join(os.homedir(), '.savault'));
}
function read(name, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(path.join(home(), name), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw new Error('Local configuration could not be read: ' + name);
  }
}
function write(name, value) {
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  const target = path.join(home(), name);
  const temp = target + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
module.exports = { home, read, write };
