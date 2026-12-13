'use strict';
// The only bridge between the window's page and the app. The page is handed a
// handful of functions and nothing else: no Node, no files, no network. Each
// function passes one message to the app (main.js), which checks where the
// message came from before doing anything.

const { contextBridge, ipcRenderer } = require('electron');

// Wraps an event the app sends, so the page can listen and stop listening.
function channel(name) {
  return (listener) => {
    const handler = (_event, value) => listener(value);
    ipcRenderer.on(name, handler);
    return () => ipcRenderer.removeListener(name, handler);
  };
}

contextBridge.exposeInMainWorld('emanate', Object.freeze({
  state: () => ipcRenderer.invoke('state'),
  onState: channel('state'),
  onLog: channel('log'),
  settings: (patch) => ipcRenderer.invoke('settings', patch),
  persona: (id, on) => ipcRenderer.invoke('persona', id, on),
  site: (id, action, url) => ipcRenderer.invoke('site', id, action, url),
  run: (personaId) => ipcRenderer.invoke('run', personaId || null),
  stop: () => ipcRenderer.invoke('stop'),
  openDataFolder: () => ipcRenderer.invoke('open-data-folder'),
  resetAll: () => ipcRenderer.invoke('reset'),
  runEffectProbe: () => ipcRenderer.invoke('effect:run'),
  runPriceCheck: () => ipcRenderer.invoke('price:run'),
  checkAi: () => ipcRenderer.invoke('ai:check'),
  forge: (options) => ipcRenderer.invoke('persona:forge', options || {}),
  writeSearches: (options) => ipcRenderer.invoke('searches:write', options || {}),
  quit: () => ipcRenderer.invoke('quit'),
}));
