// The settings window.

const path = require('path');
const { SETTINGS_DIR } = require('../paths.js');
const { appWindow } = require('./app-window.js');

const win = appWindow({
  name: 'settings',
  file: path.join(SETTINGS_DIR, 'settings.html'),
  options: { width: 560, height: 520, title: 'Overlay Settings' },
});

// `tab` is honoured only as a string: the tray and 'activate' pass an event
// or menu item here.
function openSettings(tab) {
  const show = typeof tab === 'string' ? tab : null;
  const opened = win.open(show ? { tab: show } : undefined);
  if (!opened && show) win.send('settings:tab', show);
}

module.exports = { openSettings, closeSettings: win.close, sendSettings: win.send };
