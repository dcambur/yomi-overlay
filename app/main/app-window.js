// Settings and Setup: one of each, with a Dock tile while any is open.

const { app, BrowserWindow } = require('electron');
const path = require('path');
const { PRELOAD_DIR } = require('../paths.js');

const open = new Set();

// One window, made on first use and brought forward after that. `name` is its
// preload script and log tag; `options` go to BrowserWindow.
function appWindow({ name, file, options }) {
  let win = null;
  const alive = () => !!win && !win.isDestroyed();

  return {
    isOpen: alive,
    /** Opens it, `query` in the page's URL; false if it was open already. */
    open(query) {
      if (alive()) { app.focus({ steal: true }); win.focus(); return false; }
      // An accessory app's window otherwise opens behind the frontmost app.
      if (app.dock) app.dock.show();
      win = new BrowserWindow({
        ...options,
        webPreferences: {
          preload: path.join(PRELOAD_DIR, `${name}.js`),
          contextIsolation: true, nodeIntegration: false,
        },
      });
      const self = win;
      open.add(self);
      app.focus({ steal: true });
      win.webContents.on('console-message', ({ message }) =>
        console.log(`[${name}] ${message}`));
      win.webContents.on('preload-error', (_e, _p, err) =>
        console.error(`[${name}] preload error: ${err}`));
      win.loadFile(file, query ? { query } : undefined);
      win.on('closed', () => {
        open.delete(self);
        if (win === self) win = null;
        // Back to menu-bar-only once the last of them is gone.
        if (app.dock && !open.size) app.dock.hide();
      });
      return true;
    },
    close() { if (alive()) win.close(); },
    /** Push an event to the page, if the window is open. */
    send(channel, payload) { if (alive()) win.webContents.send(channel, payload); },
  };
}

module.exports = { appWindow };
