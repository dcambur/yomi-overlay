// The settings window.

const path = require('path');
const { SETTINGS_DIR } = require('../paths.js');
const { appWindow } = require('./app-window.js');

const win = appWindow({
  name: 'settings',
  file: path.join(SETTINGS_DIR, 'settings.html'),
  options: { width: 560, height: 520, title: 'Overlay Settings' },
});

/**
 * Open the window, or bring it forward. `tab` names the tab to show; it is
 * only honoured as a string, because the tray and app.on('activate') call
 * this with an event or a menu item as the first argument.
 */
function openSettings(tab) {
  const show = typeof tab === 'string' ? tab : null;
  const opened = win.open(show ? { tab: show } : undefined);
  if (!opened && show) win.send('settings:tab', show);
}

module.exports = { openSettings, closeSettings: win.close, sendSettings: win.send };
