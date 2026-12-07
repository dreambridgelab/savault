'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('savault', {
  run: (action, args = {}) => ipcRenderer.invoke('vault:run', action, args),
  chooseFolder: () => ipcRenderer.invoke('vault:choose-folder'),
  openFolder: () => ipcRenderer.invoke('vault:open-folder'),
  openSource: (url) => ipcRenderer.invoke('vault:open-source', url),
  openDocument: (id) => ipcRenderer.invoke('vault:open-document', id),
});
