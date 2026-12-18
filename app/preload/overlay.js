const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlay', {
  onCapture: (cb) => ipcRenderer.on('capture', (_e, payload) => cb(payload)),
  // Target frame origin {fx, fy} in screen coords; sent apart from captures,
  // since a static page sends only heartbeats.
  onOffset: (cb) => ipcRenderer.on('offset', (_e, off) => cb(off)),
  // Frame-local rects [{x,y,w,h}] of windows drawn over the target.
  onCovers: (cb) => ipcRenderer.on('covers', (_e, list) => cb(list)),
  // The overlay is leaving the screen: drop the popup too.
  onDismiss: (cb) => ipcRenderer.on('dismiss', () => cb()),
  // A global key press, already in window coords.
  onTrigger: (cb) => ipcRenderer.on('trigger', (_e, ev) => cb(ev)),
  // {modifier, mode, hoverDelayMs}
  onTriggerConfig: (cb) => ipcRenderer.on('trigger-config', (_e, t) => cb(t)),
  // {images, anki}: what the popup draws.
  onViewConfig: (cb) => ipcRenderer.on('view-config', (_e, v) => cb(v)),
  // Target changed: clear the glyph layer.
  onReset: (cb) => ipcRenderer.on('reset', () => cb()),
  // `glyphs` is one string per glyph, so match lengths index spans directly.
  // `hint` is the furigana printed beside the line, if any.
  lookup: (glyphs, hint) => ipcRenderer.invoke('lookup', glyphs, hint || null),
  // Every kanji dictionary's entry for one character; [] when none has it.
  kanji: (ch) => ipcRenderer.invoke('kanji', ch),
  // KanjiVG strokes for one character, or null.
  strokes: (ch) => ipcRenderer.invoke('strokes', ch),
  setInteractive: (v) => ipcRenderer.send('set-interactive', !!v),
  // Anki calls resolve to {ok, ...} and never reject. `find` gives each word's
  // existing note id in the deck, or null.
  ankiFind: (expressions) => ipcRenderer.invoke('anki:find', expressions),
  ankiAdd: (note) => ipcRenderer.invoke('anki:add', note),
  ankiRemove: (noteId) => ipcRenderer.invoke('anki:remove', noteId),
  // Only 'anki' is accepted.
  openSettings: (tab) => ipcRenderer.send('settings:open', tab),
});
