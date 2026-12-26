'use strict';
/* contextBridge 安全暴露：渲染层只能通过 window.boundless 调用主进程能力。 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('boundless', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  pickFolder: (opts) => ipcRenderer.invoke('dialog:pickFolder', opts),
  openFolder: (p) => ipcRenderer.invoke('folder:open', p),
  cacheStats: () => ipcRenderer.invoke('cache:stats'),
  clearCache: () => ipcRenderer.invoke('cache:clear'),
  startHost: (opts) => ipcRenderer.invoke('host:start', opts),
  stopHost: () => ipcRenderer.invoke('host:stop'),
  hostStatus: () => ipcRenderer.invoke('host:status'),
  discover: () => ipcRenderer.invoke('discover'),
  download: (opts) => ipcRenderer.invoke('download', opts),
  dragFile: (opts) => ipcRenderer.invoke('drag:start', opts),
  copyImage: (opts) => ipcRenderer.invoke('clipboard:image', opts),
  setAutoStart: (on) => ipcRenderer.invoke('autostart:set', on),
  setBadge: (on) => ipcRenderer.invoke('tray:badge', on),
  setFullscreen: (on) => ipcRenderer.invoke('fullscreen:set', on),
  onEvent: (cb) => ipcRenderer.on('boundless:event', (e, data) => cb(data)),
});
