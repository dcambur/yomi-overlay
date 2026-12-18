const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('setup', {
  state: () => ipcRenderer.invoke('setup:state'),
  // State changed outside this window.
  onChanged: (fn) => ipcRenderer.on('setup:changed', () => fn()),
  allow: () => ipcRenderer.send('setup:allow'),
  reopen: () => ipcRenderer.send('setup:reopen'),

  // Catalogue ids. Progress arrives as jobs: 'Jitendex', 'Extras', 'import'.
  download: (ids) => ipcRenderer.invoke('setup:dictionaries', ids),
  importOwn: () => ipcRenderer.invoke('dict:import', 'import'),
  onProgress: (fn) => ipcRenderer.on('dict:progress', (_e, p) => fn(p)),

  apps: () => ipcRenderer.invoke('setup:apps'),
  saveTarget: (target) => ipcRenderer.invoke('cfg:save', { target }),
  windowLater: () => ipcRenderer.invoke('setup:window-later'),

  anki: () => ipcRenderer.invoke('setup:anki'),
  ankiGet: () => ipcRenderer.send('setup:anki-get'),
  // Installs what is missing and starts Anki. Never rejects.
  ankiPrepare: () => ipcRenderer.invoke('setup:anki-prepare'),
  ankiCancel: () => ipcRenderer.send('setup:anki-cancel'),
  onAnkiProgress: (fn) => ipcRenderer.on('setup:anki-progress', (_e, p) => fn(p)),
  ankiRestart: () => ipcRenderer.invoke('setup:anki-restart'),
  ankiInstall: () => ipcRenderer.invoke('anki:install'),
  saveAnki: (next) => ipcRenderer.invoke('cfg:anki', next),

  // Same shape as the overlay's lookup.
  lookup: (glyphs, hint) => ipcRenderer.invoke('lookup', glyphs, hint || null),
  close: () => ipcRenderer.send('setup:close'),
});
