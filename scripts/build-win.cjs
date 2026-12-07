'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');

const appRoot = path.resolve(__dirname, '..');
const dist = path.join(appRoot, 'dist');
const packageInfo = require(path.join(appRoot, 'package.json'));

function findPackage(name, from) {
  const localRequire = createRequire(path.join(from, 'package.json'));
  for (const base of localRequire.resolve.paths(name) || []) {
    const candidate = path.join(base, name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return fs.realpathSync(candidate);
  }
  throw Error('Install the locked dependency before packaging: ' + name);
}

function copyDependency(name, from, destination, ancestry) {
  const source = findPackage(name, from);
  if (ancestry.has(source)) return;
  const target = path.join(destination, 'node_modules', name);
  fs.cpSync(source, target, { recursive: true, dereference: true, filter: entry => path.basename(entry) !== 'node_modules' });
  const pkg = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
  const next = new Set(ancestry).add(source);
  for (const child of Object.keys(pkg.dependencies || {})) copyDependency(child, source, target, next);
}

function stageApp(resources) {
  const target = path.join(resources, 'app');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify(packageInfo, null, 2));
  for (const dir of ['desktop', 'bin', 'core', 'features', 'providers', 'targets']) {
    fs.cpSync(path.join(appRoot, dir), path.join(target, dir), { recursive: true, filter: entry => path.basename(entry) !== 'smoke-headless.cjs' });
  }
  for (const name of Object.keys(packageInfo.dependencies || {})) copyDependency(name, appRoot, target, new Set());
  const defaultApp = path.join(resources, 'default_app.asar');
  if (fs.existsSync(defaultApp)) fs.unlinkSync(defaultApp);
}

function buildInTemp(filename, build) {
  fs.mkdirSync(dist, { recursive: true });
  const prefix = path.join(fs.realpathSync(os.tmpdir()), 'savault-global-package-');
  const workspace = fs.mkdtempSync(prefix);
  const archive = path.join(workspace, filename);
  try {
    build(workspace, archive);
    const hash = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
    const target = path.join(dist, filename);
    fs.copyFileSync(archive, target);
    fs.writeFileSync(target + '.sha256', hash + '  ' + filename + '\n');
    process.stdout.write(target + '\nSHA-256 ' + hash + '\n');
  } finally {
    const final = fs.realpathSync(workspace);
    if (path.dirname(final) === path.dirname(prefix) && path.basename(final).startsWith(path.basename(prefix))) fs.rmSync(final, { recursive: true, force: true });
  }
}

function buildWindows() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Use native x64 Windows to package this build.');
  const electron = process.env.SAVAULT_ELECTRON_PATH || require('electron');
  if (typeof electron !== 'string' || path.extname(electron).toLowerCase() !== '.exe') throw Error('Install the Windows Electron runtime or set SAVAULT_ELECTRON_PATH to electron.exe.');
  buildInTemp('Savault-Global-win-x64.zip', (workspace, archive) => {
    const bundle = path.join(workspace, 'Savault Global');
    fs.cpSync(path.dirname(electron), bundle, { recursive: true });
    fs.renameSync(path.join(bundle, path.basename(electron)), path.join(bundle, 'Savault Global.exe'));
    stageApp(path.join(bundle, 'resources'));
    fs.writeFileSync(path.join(bundle, 'savault.cmd'), '@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%~dp0Savault Global.exe" "%~dp0resources\\app\\bin\\savault.js" %*\r\nexit /b %errorlevel%\r\n');
    execFileSync('tar.exe', ['-a', '-c', '-f', archive, '-C', workspace, 'Savault Global'], { stdio: 'inherit' });
  });
}

if (require.main === module) buildWindows();
module.exports = { stageApp, buildInTemp };
