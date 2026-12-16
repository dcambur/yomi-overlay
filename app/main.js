// Transparent overlay pinned to the target window, carrying an invisible
// text layer positioned over the real glyphs. Hold Shift and point at a word.
//
// Scoping: yomi only ever captures the target window (see ocr/Sources/).
// This process renders on top of it and never reads any other window.

// Only what this file itself uses. It once imported the whole surface of the
// app — windows, tray, dialogs, paths — and kept the imports after the pieces
// moved into main/, which is how a 40-line entry point reads like a god object.
const { app, globalShortcut, protocol, screen } = require('electron');
const { open: openDict } = require('./main/lookup.js');
const { SupervisedChild } = require('./main/supervised-child.js');
const { createHeldPress } = require('./main/held-press.js');
const { logf } = require('./main/log.js');
const { openSettings } = require('./main/settings-window.js');
const {
  openSetup, sendSetup, setupNeeded, setupOpen,
} = require('./main/setup-window.js');
const { createCropChannel } = require('./main/crop.js');
const { createAnki } = require('./main/anki.js');
const overlayWindow = require('./main/overlay-window.js');
const permissions = require('./main/permissions.js');
const { reportSpawnFailure } = permissions;
const tray = require('./main/tray.js');
const ipc = require('./main/ipc.js');
const media = require('./main/media.js');
const dictionaries = require('./main/dictionaries.js');

logf('--- launch, argv=' + process.argv.slice(1).join(' ') +
     ' RUN_AS_NODE=' + (process.env.ELECTRON_RUN_AS_NODE || 'unset'));
const cfg = require('./main/config.js');

const { OCR_BIN: YOMI_BIN } = require('./paths.js');

// Shown in the app switcher and menu bar instead of "Electron".
app.setName('Yomi Overlay');

// The scheme dictionary images are served on, declared before the app is ready
// because that is the only time Chromium accepts a new one. Registering it as
// standard is what lets the renderer's CSP name it in img-src; it is NOT given
// fetch/CORS privileges, because nothing should be able to READ a dictionary's
// bytes from script — only <img> should resolve them.
protocol.registerSchemesAsPrivileged([
  {
    scheme: media.SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: false },
  },
]);

// Without a lock every launch stacks another instance, and they fight over the
// same target window while each spawning their own capture and event monitors.
if (!app.requestSingleInstanceLock()) {
  logf('single-instance lock refused — another instance is running; exiting');
  app.quit();
  // Not process.exit() — that skips app.quit()'s teardown. But we must still
  // stop here: falling through reaches app.whenReady() and spawns a second
  // capture pair, which is exactly what the lock exists to prevent. The log
  // above is already on disk (appendFileSync), so nothing is truncated.
  return;
}
// A second launch, or a Dock click, is a request to configure: finish setting
// up if that is not done, Settings otherwise.
const openMain = () => (setupOpen() || setupNeeded() || !cfg.targetChosen()
  ? openSetup() : openSettings());
app.on('second-instance', openMain);
// The watch process emits a payload, heartbeat, or idle marker every pass, so
// prolonged TOTAL silence means it wedged — not that the target is off screen.
const OCR_WATCHDOG_MS = 120000;

/**
 * One line of NDJSON from the capture child: payload, heartbeat, idle marker
 * or crop reply. The whole overlay is driven from here.
 */
function onOcrLine(payload) {
  if (payload.crop) { onCropReply(payload.crop); return; }
  // Idle marker: the target has no window the watcher can see — you swiped
  // to another Space, or another window came up over the reader. Hide NOW.
  // This is not the silence IDLE_HIDE_MS is about: it is a measurement,
  // taken between passes (~150ms), that the overlay is currently painted
  // over something that is not the target. Waiting it out is what left the
  // glyph layer and an open popup sitting on the app you switched to.
  // Still proof the watch loop is alive, which is what the watchdog needs.
  if (payload.idle) {
    tray.setCapture('away');
    overlayWindow.hide('target has no visible window');
    return;
  }
  if (!payload.frame) return;
  ocrChild.resetBackoff();   // a good payload means the process is healthy
  tray.setCapture('reading');

  overlayWindow.trackTarget(payload.frame, payload.covers);

  // A heartbeat means the page is unchanged: keep the panel alive, tracking
  // and aligned, but don't hand the renderer an empty line set — that would
  // wipe the glyph layer it is still using.
  if (!payload.unchanged) overlayWindow.sendCapture(payload);

  // Shift went down before the overlay was back over the target, and is still
  // down: answer it now, where the cursor has got to.
  if (overlayWindow.isVisible() && heldPress.take()) {
    onTriggerEvent({ type: 'modifier', ...screen.getCursorScreenPoint() });
  }
}

/** A child's stderr chunk into the log, a line per line. */
function logLines(tag, text) {
  for (const line of text.split('\n')) if (line.trim()) logf(`${tag} ${line.trim()}`);
}

const ocrChild = new SupervisedChild({
  name: 'ocr',
  bin: YOMI_BIN,
  // Built per spawn, so a settings change lands on the next start with no
  // extra plumbing.
  args: () => {
    const conf = cfg.load();
    const voting = conf.voting || {};
    console.log('[ocr] target: ' + (cfg.targetArgs().join(' ') || '(default)'));
    return ['--json', '--watch', '--interval', String(conf.interval || 0.6),
            '--engine', conf.engine || 'auto',
            '--votes', String(voting.passes ?? 3),
            '--vote-every', String(voting.everyN ?? 2),
            ...cfg.targetArgs()];
  },
  backoff: { initial: 1000, max: 30000, factor: 2 },
  watchdog: { silenceMs: OCR_WATCHDOG_MS, checkMs: 30000 },
  exitHint: 'its stderr above says why (revoked Screen Recording is one cause)',
  onLine: onOcrLine,
  // Every line, into the log: launched from Spotlight stderr goes nowhere,
  // and engine and vote diagnostics were invisible exactly when needed. The
  // helper already throttles its own failures (the 1st, then every 10th); a
  // second filter here, per chunk, dropped all but the first for good. A
  // target on another Space is an idle marker now, not a failure.
  onStderr: (text) => {
    logLines('[ocr]', text);
    // The watch loop retries a refused capture rather than exiting, so this
    // line is the first sign of a permission taken away.
    if (text.includes('capture failed')) permissions.checkScreenRecording();
  },
  onStart: () => tray.setCapture('starting'),
  onExit: () => tray.setCapture('exited'),
  onSpawnError: (err) => {
    tray.setCapture('unstartable');
    reportSpawnFailure('ocr', err);
  },
  log: (m) => console.log(m),
  logError: (m) => console.error(m),
});

// A press made before the overlay is back used to be dropped until Shift was
// let go and pressed again.
const heldPress = createHeldPress();

/** A press of the lookup key, or its release, in screen coordinates. */
function onTriggerEvent(ev) {
  // Hover mode looks up without a key, so the key means nothing there.
  if (cfg.trigger().mode === 'hover') return;
  if (ev.type === 'release') { heldPress.release(); return; }
  if (!overlayWindow.isVisible()) {
    if (ev.type === 'modifier') heldPress.press();
    return;
  }
  const b = overlayWindow.bounds();
  // Screen coords -> window-local, which is what the glyph layer uses.
  const x = ev.x - b.x, y = ev.y - b.y;
  if (x < 0 || y < 0 || x > b.width || y > b.height) return;
  overlayWindow.send('trigger', { type: ev.type, x, y });
}

const { onCropReply, requestCrop } = createCropChannel({ ocrChild });
// The card's picture is a crop of the watch process's last frame.
const anki = createAnki({ cfg, requestCrop });

// The lookup key, read by the helper. Lets a lookup fire without the cursor
// having to move — the overlay itself can only see forwarded mouse-move
// messages.
const eventsChild = new SupervisedChild({
  name: 'events',
  bin: YOMI_BIN,
  args: () => ['--events', '--modifier', cfg.trigger().modifier],
  // Flat 2s rather than escalating: it needs nothing that can be missing, so
  // there is nothing for a growing backoff to wait out.
  backoff: { initial: 2000, max: 2000, factor: 1 },
  onLine: onTriggerEvent,
  onStderr: (text) => logLines('[events]', text),
  onSpawnError: (err) => reportSpawnFailure('events', err),
  log: (m) => console.log(m),
  logError: (m) => console.error(m),
});


// Capture follows the window the user chose, so it waits for that choice:
// started without one, macOS asks for Screen Recording over the setup window.
const startCapture = () => { if (cfg.targetChosen()) ocrChild.restart(); };

// Registered here, not earlier: it hands out both children, and eventsChild
// is declared above only a few lines back.
ipc.register({ overlayWindow, ocrChild, eventsChild, tray, anki });

app.on('will-quit', () => logf('will-quit'));
app.on('before-quit', () => logf('before-quit'));

app.whenReady().then(() => {
  logf('app ready');
  // Dictionary images, read out of the archives themselves. See main/media.js
  // for why nothing is extracted to disk.
  protocol.handle(media.SCHEME, (req) => media.serve(req.url, dictionaries));
  // The bundle's LSUIElement hides the Dock tile for packaged launches, but
  // macOS can still surface one (dev launches are regular apps; some window
  // states re-show it) — and that tile did nothing when clicked. Enforce
  // menu-bar-only at runtime; app-window.js shows the tile only while a
  // window is open. Any Dock click that reaches us means what a second launch
  // does.
  if (app.dock) app.dock.hide();
  app.on('activate', openMain);
  // No dictionary is the state every fresh install starts in — the app ships
  // without one, because the dictionaries worth having are either a large
  // download or licensed so they cannot be redistributed. Capture, OCR and the
  // glyph layer all work regardless; only lookups have nothing to answer with.
  if (!openDict()) {
    console.error('no dictionary yet — add one from the menu bar: 読 → Settings → Dictionaries');
  }
  tray.build({
    onSettings: openSettings,
    onSetup: openSetup,
    onRestartCapture: () => {
      overlayWindow.revive();
      startCapture();
      // The Shift listener too: it is silent while it works, so no
      // watchdog can tell that it has stopped.
      eventsChild.restart();
    },
  });
  permissions.watch({
    changed: () => {
      tray.refresh();
      sendSetup('setup:changed');
      // Turned on in System Settings: back to setup, which goes on from here.
      if (permissions.screenRecording && setupOpen()) openSetup();
    },
    denied: openSetup,
  });
  overlayWindow.create({
    onGiveUp: () => tray.setCapture('stopped'),
    onRevive: () => tray.setCapture('revived'),
  });
  startCapture();
  eventsChild.start();
  // A running helper takes a Retina display that arrives for a plain one, and
  // misplaces every glyph on it until it starts again (measured 2026-12-15).
  screen.on('display-added', startCapture);

  // The app is LSUIElement (no Dock icon, no menu bar), so a global shortcut is
  // the only way in. Cmd+Opt+S anywhere opens settings. Registration fails
  // silently if another app already owns the combination — say so, because the
  // tray menu is then the only remaining entry point.
  if (!globalShortcut.register('CommandOrControl+Alt+S', openSettings)) {
    console.error('[shortcut] ⌘⌥S is taken by another app — use the 読 menu-bar item');
  }

  // First run, or one that stopped half-way.
  if (setupNeeded()) openSetup();
});

app.on('window-all-closed', () => { /* overlay is headless; keep running */ });

// yomi does not die with its parent, so an unclean shutdown would leave
// two processes capturing the screen with no UI left to stop them. 'quit' alone
// misses SIGINT/SIGTERM (a terminal ^C, Activity Monitor, a logout).
function killChildren() {
  ocrChild.stop();
  eventsChild.stop();
}
app.on('before-quit', killChildren);
app.on('quit', killChildren);
app.on('will-quit', () => globalShortcut.unregisterAll());
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    killChildren();
    // Handling the signal replaces Node's default "terminate", so a stalled
    // app.quit() — an open modal, a window that won't close — would leave a
    // process nothing but SIGKILL can stop. Guarantee the exit either way.
    setTimeout(() => process.exit(0), 1500);
    app.quit();
  });
}
