'use strict';

const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs/promises');
const path = require('node:path');
const { dispatch } = require('./service.cjs');

const documentPath = path.join(__dirname, 'index.html');
const trustedURL = pathToFileURL(documentPath).href;
const actions = new Set(['state', 'save', 'sync', 'search', 'ask', 'summary', 'video', 'creator', 'organize', 'undo', 'export', 'settings', 'activate']);

function trusted(handler) {
  return (event, ...args) => {
    if (event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== trustedURL) throw Error('Please reopen Savault to continue.');
    return handler(...args);
  };
}

ipcMain.handle('vault:run', trusted((action, args) => {
  if (!actions.has(action) || !args || typeof args !== 'object' || Array.isArray(args)) throw Error('Unknown vault operation.');
  return dispatch(action, args);
}));
ipcMain.handle('vault:choose-folder', trusted(async () => {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
  return result.canceled ? null : result.filePaths[0];
}));
ipcMain.handle('vault:open-folder', trusted(async () => {
  const { libraryFolder } = await dispatch('state', {});
  if (!libraryFolder) throw Error('Choose a vault folder in Settings first.');
  const error = await shell.openPath(libraryFolder);
  if (error) throw Error(error);
}));
ipcMain.handle('vault:open-document', trusted(async (id) => {
  const { libraryFolder } = await dispatch('state', {});
  const results = await dispatch('search', { query: '' });
  const item = typeof id === 'string' && results.items.find(entry => (entry.id || entry.path || entry.file || entry.url) === id);
  const file = item?.path || item?.filePath || item?.file || item?.relativePath;
  if (!file || !libraryFolder) throw Error('The note is available in the preview. Open the vault folder to locate its file.');
  const root = await fs.realpath(libraryFolder);
  const target = await fs.realpath(path.resolve(root, file));
  const relative = path.relative(root, target);
  if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || path.extname(target).toLowerCase() !== '.md') throw Error('Choose a Markdown note in your vault.');
  const error = await shell.openPath(target);
  if (error) throw Error(error);
}));
ipcMain.handle('vault:open-source', trusted(async (value) => {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw Error('Use a public web source link.');
  return shell.openExternal(url.href);
}));

function createWindow() {
  const win = new BrowserWindow({ title: 'Savault Global', width: 1240, height: 830, minWidth: 390, minHeight: 550,
    show: app.isPackaged || !process.argv.includes('--savault-headless'), backgroundColor: '#f5f5ef', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => { if (url !== trustedURL) event.preventDefault(); });
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  win.loadFile(documentPath);
}

app.whenReady().then(() => { createWindow(); app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); }); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
