// The menu-bar item, the only discoverable way into an LSUIElement app.

const { app, Menu, Tray } = require('electron');
const path = require('path');
const { ASSETS_DIR } = require('../paths.js');
const cfg = require('./config.js');
const permissions = require('./permissions.js');

let tray = null;
let actions = {};

// Capture state shown in the menu, since the overlay itself is invisible.
let capture = { state: null };
let slowTimer = null;
// A first read takes 1-3 s, but a fresh helper compiles Vision's model (~30-60 s).
const SLOW_START_MS = 10000;
// Exits in a row with no good payload: failing, not one stumble.
const FAILING_EXITS = 3;
let exitsInARow = 0;

function captureLine(label) {
  switch (capture.state) {
    case 'starting': return 'Starting capture…';
    case 'slow': return 'Starting capture… can take a minute after an update';
    case 'reading': return `Reading ${label}`;
    case 'away': return `${label} is not on screen`;
    case 'failing': return 'Capture keeps stopping — see the log';
    case 'unstartable': return 'Capture could not start — see the log';
    case 'stopped': return 'The overlay crashed — choose Restart capture';
    default: return null;
  }
}

/** Sets the capture state; redraws the menu only when it changes. */
function setCapture(state) {
  if (state === 'exited') {
    exitsInARow++;
    if (exitsInARow < FAILING_EXITS || capture.state === 'stopped') return;
    state = 'failing';
  }
  if (state === 'reading' || state === 'away') exitsInARow = 0;
  // Only a page reload ends "stopped"; a child restart leaves the page dead.
  if (capture.state === 'stopped' && state !== 'revived') return;
  if (state === 'revived') state = 'starting';
  // Failing stays failing until a read, not just a backoff restart.
  if (capture.state === 'failing' && state === 'starting') return;
  if (state === capture.state) return;
  capture = { state };
  if (slowTimer) { clearTimeout(slowTimer); slowTimer = null; }
  if (state === 'starting') {
    slowTimer = setTimeout(() => { slowTimer = null; setCapture('slow'); }, SLOW_START_MS);
    if (slowTimer.unref) slowTimer.unref();
  }
  refreshTrayMenu();
}

function buildTray() {
  const icon = path.join(ASSETS_DIR, 'trayTemplate.png');
  tray = new Tray(icon);
  tray.setToolTip('Yomi Overlay');
  refreshTrayMenu();
}

function refreshTrayMenu() {
  if (!tray) return;
  const t = cfg.load().target || {};
  const label = t.label || t.bundle || 'not set';
  const dicts = cfg.enabledDictionaries();
  const items = [];
  const status = captureLine(label);
  if (status) items.push({ label: status, enabled: false }, { type: 'separator' });
  if (!permissions.screenRecording) {
    items.push(
      { label: '⚠ Screen Recording not granted', enabled: false },
      { label: 'Open Privacy settings…', click: () => permissions.openPane() },
      { type: 'separator' });
  }
  tray.setContextMenu(Menu.buildFromTemplate([
    ...items,
    // The default target (Kindle) was not picked by the user.
    cfg.targetChosen() ? { label: `Target: ${label}`, enabled: false }
      : { label: 'No window chosen — choose one…', click: () => actions.onSetup() },
    { label: dicts.length ? `Dictionaries: ${dicts.length} enabled`
      : 'No dictionary — add one in Settings', enabled: false },
    { type: 'separator' },
    { label: 'Settings…', accelerator: 'CommandOrControl+Alt+S',
      click: () => actions.onSettings() },
    { label: 'Setup…', click: () => actions.onSetup() },
    { label: 'Restart capture', click: () => actions.onRestartCapture() },
    { type: 'separator' },
    { label: 'Quit Yomi Overlay', click: () => app.quit() },
  ]));
}


module.exports = {
  build(handlers) { actions = handlers; buildTray(); },
  refresh: refreshTrayMenu,
  setCapture,
};
