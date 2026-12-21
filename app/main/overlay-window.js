// The transparent panel and everything that decides what the renderer sees.

const { BrowserWindow, screen } = require('electron');
const path = require('path');
const { RENDERER_DIR, PRELOAD_DIR } = require('../paths.js');
const cfg = require('./config.js');

let win = null;
let interactive = false;
let idleTimer = null;
// Last target origin sent, so it is only resent on change.
let lastOffset = { fx: NaN, fy: NaN };
// Same for the regions other windows cover, compared as a JSON signature.
let lastCovers = '';
// Replayed to a page that loads late; a static page sends only heartbeats.
let lastCapture = null;
let lastCrashAt = 0;
// Set after two quick crashes: the panel stays hidden instead of showing empty.
let rendererGivenUp = false;
let onGiveUp = () => {};
let onRevive = () => {};

// A probing OCR pass can go ~9s without a payload, and a false hide eats
// Shift presses.
const IDLE_HIDE_MS = 8000;

// Without skipTransformProcessType Electron makes the app Foreground, and a
// Foreground app's panel cannot float over another app's fullscreen Space.
const ALL_SPACES = { visibleOnFullScreen: true, skipTransformProcessType: true };

function hideOverlay(why) {
  if (!win || win.isDestroyed() || !win.isVisible()) return;
  win.hide();
  // Not left to the page: a busy page would keep taking every click.
  setInteractive(false);
  // Otherwise the popup reappears with the target, on a word that may be gone.
  win.webContents.send('dismiss');
  console.log('[win] hidden — ' + why);
}

function noteActivity() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => hideOverlay(`no capture for ${IDLE_HIDE_MS}ms`),
                         IDLE_HIDE_MS);
}

// The panel covers the whole display and never moves with the target: window
// moves are async and unreliable, and glyphs are placed from the payload alone.
function ensureCover(frame) {
  const d = screen.getDisplayMatching(frame);
  const b = win.getBounds();
  const db = d.bounds;
  if (b.x !== db.x || b.y !== db.y || b.width !== db.width || b.height !== db.height) {
    win.setBounds(db);
    console.log(`[win] covering display ${db.x},${db.y} ${db.width}x${db.height}`);
  }
  return db;
}

/** Creates the panel; o.onGiveUp / o.onRevive hear when its page is abandoned or reloaded. */
function createWindow(o = {}) {
  onGiveUp = o.onGiveUp || onGiveUp;
  onRevive = o.onRevive || onRevive;
  win = new BrowserWindow({
    ...screen.getPrimaryDisplay().bounds,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: false,
    // Otherwise macOS clamps the window to the work area and shifts the glyphs.
    enableLargerThanScreen: true,
    show: false,
    focusable: false,         // keyboard focus stays with the target
    skipTaskbar: true,
    // Only a non-activating panel floats over another app's fullscreen Space.
    type: 'panel',
    webPreferences: {
      preload: path.join(PRELOAD_DIR, 'overlay.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Must outrank the menu bar: at 'floating', y=0 is clamped to y=30.
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, ALL_SPACES);
  win.setFullScreenable(false);
  // The renderer still sees mousemove; clicks and scroll go to the target.
  win.setIgnoreMouseEvents(true, { forward: true });
  win.webContents.on('console-message', ({ message, lineNumber }) => {
    console.log(`[renderer] ${message}` + (lineNumber ? ` (line ${lineNumber})` : ''));
  });
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error(`[renderer] load failed ${code}: ${desc}`);
  });
  win.webContents.on('preload-error', (_e, p, err) => {
    console.error(`[renderer] preload error in ${p}: ${err}`);
  });
  win.webContents.on('did-finish-load', () => {
    console.log('[renderer] loaded');
    sendTrigger();
    // Anything sent before the listeners existed was dropped: replay it.
    lastOffset = { fx: NaN, fy: NaN };
    lastCovers = '';
    if (lastCapture) win.webContents.send('capture', lastCapture);
    interactive = false;
    win.setFocusable(false);
    win.setIgnoreMouseEvents(true, { forward: true });
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    // A dead page must not keep the mouse, or the panel takes every click.
    interactive = false;
    win.setFocusable(false);
    win.setIgnoreMouseEvents(true, { forward: true });
    // Twice in 10s: a reload would replay the payload that may be killing it.
    if (Date.now() - lastCrashAt < 10000) {
      rendererGivenUp = true;
      hideOverlay('the overlay page keeps crashing');
      console.error(`[renderer] gone again (${d.reason}); not reloading`);
      onGiveUp();
      return;
    }
    lastCrashAt = Date.now();
    console.error(`[renderer] gone (${d.reason}); reloading`);
    win.webContents.reload();
  });
  win.loadFile(path.join(RENDERER_DIR, 'index.html'));
}

/** Push trigger settings to the renderer, which does the modifier test itself. */
function sendTrigger() {
  if (!win || win.isDestroyed()) return;
  const t = cfg.trigger();
  win.webContents.send('trigger-config', t);
  const a = cfg.anki();
  win.webContents.send('view-config', {
    images: cfg.load().images !== false,
    anki: { enabled: a.enabled, deck: a.deck },
  });
  console.log(`[trigger] ${t.mode === 'hover'
    ? `hover (${t.hoverDelayMs}ms dwell)` : t.modifier + ' + point'}`);
}

/** The target is on screen: show the panel on its display and send its position. */
function trackTarget(frame, covers) {
  if (!win || rendererGivenUp) return;
  ensureCover(frame);
  if (!win.isVisible()) {
    win.showInactive();
    // Re-apply after showing: macOS often drops the fullscreen-auxiliary flag.
    win.setVisibleOnAllWorkspaces(true, ALL_SPACES);
    win.setAlwaysOnTop(true, 'screen-saver');
    console.log('[win] shown; allWorkspaces=' + win.isVisibleOnAllWorkspaces());
  }
  noteActivity();

  // Checked on heartbeats too: the window can move or be covered while its
  // content stays the same.
  if (frame.x !== lastOffset.fx || frame.y !== lastOffset.fy) {
    lastOffset = { fx: frame.x, fy: frame.y };
    win.webContents.send('offset', lastOffset);
    const pb = win.getBounds();
    console.log(`[win] target frame ${frame.x},${frame.y} ` +
                `${frame.width}x${frame.height} | panel bounds ` +
                `${pb.x},${pb.y} ${pb.width}x${pb.height}`);
  }
  const list = Array.isArray(covers) ? covers : [];
  const csig = JSON.stringify(list);
  if (csig !== lastCovers) {
    lastCovers = csig;
    win.webContents.send('covers', list);
    console.log(`[win] covered by ${list.length} window(s)`);
  }
}

/** The renderer grabs the mouse only while the cursor is over the popup. */
function setInteractive(want) {
  if (!win || want === interactive) return;
  interactive = want;
  // A click activates the app; if the panel cannot take focus, macOS gives it
  // to Settings and switches to that window's Space.
  win.setFocusable(want);
  if (want) win.setIgnoreMouseEvents(false);
  else win.setIgnoreMouseEvents(true, { forward: true });
}

/** Reloads a given-up page, on "Restart capture" or a new target. */
function revive() {
  if (!rendererGivenUp || !win || win.isDestroyed()) return;
  rendererGivenUp = false;
  lastCrashAt = 0;
  console.log('[renderer] reloading the page it gave up on');
  win.webContents.reload();
  onRevive();
}

/** Retarget: the glyph layer describes a window we no longer track. */
function reset() {
  revive();
  if (win && !win.isDestroyed()) {
    if (win.isVisible()) win.hide();
    win.webContents.send('reset');
  }
  // Force a resend, even of a frame equal to the stale one.
  lastOffset = { fx: NaN, fy: NaN };
  lastCovers = '';
  lastCapture = null;
}

/** A changed payload for the glyph layer, kept for a page that loads later. */
function sendCapture(payload) {
  lastCapture = payload;
  if (win && !win.isDestroyed()) win.webContents.send('capture', payload);
}

module.exports = {
  create: createWindow,
  sendTrigger,
  hide: hideOverlay,
  trackTarget,
  setInteractive,
  reset,
  revive,
  sendCapture,
  send: (channel, ...a) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...a);
  },
  get window() { return win; },
  isVisible: () => !!win && !win.isDestroyed() && win.isVisible(),
  bounds: () => (win ? win.getBounds() : null),
};
