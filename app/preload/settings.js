const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('settings', {
  getConfig: () => ipcRenderer.invoke('cfg:get'),
  saveConfig: (next) => ipcRenderer.invoke('cfg:save', next),
  // These apply live, without restarting capture.
  saveTrigger: (next) => ipcRenderer.invoke('cfg:trigger', next),
  saveView: (next) => ipcRenderer.invoke('cfg:view', next),
  saveDictionaries: (list) => ipcRenderer.invoke('cfg:dictionaries', list),
  saveAnki: (next) => ipcRenderer.invoke('cfg:anki', next),
  ankiStatus: () => ipcRenderer.invoke('anki:status'),
  // Resolves to {ok, error?}; never rejects.
  ankiInstall: () => ipcRenderer.invoke('anki:install'),
  onShowTab: (fn) => ipcRenderer.on('settings:tab', (_e, name) => fn(name)),
  // The menu-bar menu switched the app it reads from.
  onTargetChanged: (fn) => ipcRenderer.on('settings:target', () => fn()),
  listWindows: () => ipcRenderer.invoke('cfg:windows'),
  close: () => ipcRenderer.send('cfg:close'),

  // Dictionaries: main owns the index, so all changes go through it.
  dictCatalogue: () => ipcRenderer.invoke('dict:catalogue'),
  dictInstalled: () => ipcRenderer.invoke('dict:installed'),
  dictDownload: (id) => ipcRenderer.invoke('dict:download', id),
  // Named so its progress is told apart from another queued import.
  dictImport: (job) => ipcRenderer.invoke('dict:import', job),
  dictRemove: (file) => ipcRenderer.invoke('dict:remove', file),
  onDictProgress: (fn) => ipcRenderer.on('dict:progress', (_e, p) => fn(p)),

  // Stroke order: one download of its own, not a dictionary.
  strokesStatus: () => ipcRenderer.invoke('strokes:status'),
  strokesDownload: () => ipcRenderer.invoke('strokes:download'),
  strokesRemove: () => ipcRenderer.invoke('strokes:remove'),
});
