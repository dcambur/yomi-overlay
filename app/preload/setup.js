const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('setup', {
  // Everything the steps start from: the permission, what is installed, what
  // is being downloaded, what was chosen before.
  state: () => ipcRenderer.invoke('setup:state'),
  // Something in it changed without this window doing it.
  onChanged: (fn) => ipcRenderer.on('setup:changed', () => fn()),
  // Have macOS list the app under Screen Recording, and open that list.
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
  // Anki if there is none, AnkiConnect in its folder, Anki started. Never rejects.
  ankiPrepare: () => ipcRenderer.invoke('setup:anki-prepare'),
  ankiCancel: () => ipcRenderer.send('setup:anki-cancel'),
  onAnkiProgress: (fn) => ipcRenderer.on('setup:anki-progress', (_e, p) => fn(p)),
  ankiRestart: () => ipcRenderer.invoke('setup:anki-restart'),
  ankiInstall: () => ipcRenderer.invoke('anki:install'),
  saveAnki: (next) => ipcRenderer.invoke('cfg:anki', next),

  // As the overlay asks: one string per glyph, and the furigana printed beside them.
  lookup: (glyphs, hint) => ipcRenderer.invoke('lookup', glyphs, hint || null),
  close: () => ipcRenderer.send('setup:close'),
});
