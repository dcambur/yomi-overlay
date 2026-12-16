// Setup: the steps between a fresh install and the first lookup — permission,
// dictionary, window, and Anki for who wants it. It opens by itself only while
// something the app cannot work without is missing, and picks up at that step.

const path = require('path');
const { SETUP_DIR } = require('../paths.js');
const { appWindow } = require('./app-window.js');
const { open: openDict } = require('./lookup.js');
const cfg = require('./config.js');

const win = appWindow({
  name: 'setup',
  file: path.join(SETUP_DIR, 'setup.html'),
  options: {
    // The window buttons sit on a strip of the page's own colour.
    width: 940, height: 600, useContentSize: true, title: 'Yomi Overlay Setup',
    titleBarStyle: 'hidden', backgroundColor: '#1b1a1f',
    resizable: false, fullscreenable: false, maximizable: false,
  },
});

/** Whether setup opens by itself: no dictionary, or no window and none put off. */
const setupNeeded = () =>
  !openDict() || (!cfg.targetChosen() && !cfg.load().windowLater);

module.exports = {
  setupNeeded,
  openSetup: () => { win.open(); },
  closeSetup: win.close,
  sendSetup: win.send,
  setupOpen: win.isOpen,
};
