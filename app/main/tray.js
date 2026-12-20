// The menu-bar item, the only discoverable way into an LSUIElement app.

const { app, Menu, Tray, shell } = require('electron');
const path = require('path');
const { ASSETS_DIR, LOG_FILE } = require('../paths.js');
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
    case 'failing': return 'Capture keeps stopping';
    case 'unstartable': return 'Capture could not start';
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

/** Gaps that stop lookups, each with the place to fix it. */
function todoItems() {
  const items = [];
  if (!permissions.screenRecording) {
    items.push(
      { label: '⚠ Screen Recording not granted', enabled: false },
      { label: 'Open Privacy settings…', click: () => permissions.openPane() });
  }
  // The default target (Kindle) was not picked by the user.
  if (!cfg.targetChosen()) {
    items.push({ label: 'No window chosen — choose one…',
                 click: () => actions.onSettings('window') });
  }
  if (!cfg.enabledDictionaries().length) {
    items.push({ label: 'No dictionary yet — add one…',
                 click: () => actions.onSettings('dicts') });
  }
  return items;
}

/** The current app, ticked, and the ones read from before; one click switches. */
function readFromMenu() {
  const conf = cfg.load();
  const current = cfg.targetChosen() ? conf.target : null;
  const apps = (conf.recentTargets || []).map((recent) => {
    const isCurrent = !!current && cfg.sameApp(recent, current);
    return {
      label: recent.label, type: 'checkbox', checked: isCurrent,
      click: () => (isCurrent ? refreshTrayMenu() : actions.onTarget(recent)),
    };
  });
  return {
    label: 'Read from',
    submenu: [
      ...apps,
      ...(apps.length ? [{ type: 'separator' }] : []),
      { label: 'Choose another window…', click: () => actions.onSettings('window') },
    ],
  };
}

function refreshTrayMenu() {
  if (!tray) return;
  const target = cfg.load().target || {};
  const status = captureLine(target.label || target.bundle || 'not set');
  const todo = todoItems();
  const statusItems = status ? [{ label: status, enabled: false }] : [];
  if (capture.state === 'failing' || capture.state === 'unstartable') {
    statusItems.push({ label: 'Show log', click: () => shell.openPath(LOG_FILE) });
  }
  const section = (items) => (items.length ? [...items, { type: 'separator' }] : []);
  tray.setContextMenu(Menu.buildFromTemplate([
    // What it is doing first, then what stops it, then where it reads from.
    ...section(statusItems),
    ...section(todo),
    ...section(cfg.targetChosen() || cfg.load().recentTargets.length ? [readFromMenu()] : []),
    { label: 'Settings…', accelerator: 'CommandOrControl+Alt+S',
      click: () => actions.onSettings() },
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
