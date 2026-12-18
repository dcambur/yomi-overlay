// Transparent overlay pinned to the target window, with an invisible text layer
// over the real glyphs. Only the target window is ever captured.

const { app, globalShortcut, protocol, screen } = require('electron');
const { open: openDict } = require('./main/lookup.js');
const { SupervisedChild } = require('./main/supervised-child.js');
const { createHeldPress } = require('./main/held-press.js');
const { logf } = require('./main/log.js');
const { openSettings, sendSettings } = require('./main/settings-window.js');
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

app.setName('Yomi Overlay');

// Must be registered before ready. Standard so the CSP can name it in img-src;
// no fetch privilege, so only <img> can resolve dictionary bytes.
protocol.registerSchemesAsPrivileged([
  {
    scheme: media.SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: false },
  },
]);

// Two instances would fight over the same target and each spawn its own capture.
if (!app.requestSingleInstanceLock()) {
  logf('single-instance lock refused — another instance is running; exiting');
  app.quit();
  // Not process.exit(), which skips teardown; but stop before app.whenReady().
  return;
}
// A second launch or Dock click opens setup if unfinished, Settings otherwise.
const openMain = () => (setupOpen() || setupNeeded()
  ? openSetup() : openSettings(cfg.targetChosen() ? undefined : 'window'));
app.on('second-instance', openMain);
// The watcher emits something every pass, so total silence means it wedged.
const OCR_WATCHDOG_MS = 120000;

/** One NDJSON line from the capture child: payload, heartbeat, idle or crop reply. */
function onOcrLine(payload) {
  if (payload.crop) { onCropReply(payload.crop); return; }
  // The target is not visible (another Space, or covered): hide now so the
  // glyph layer and popup don't sit over another app.
  if (payload.idle) {
    tray.setCapture('away');
    overlayWindow.hide('target has no visible window');
    return;
  }
  if (!payload.frame) return;
  ocrChild.resetBackoff();
  tray.setCapture('reading');

  overlayWindow.trackTarget(payload.frame, payload.covers);

  // A heartbeat has no lines; sending it would wipe the glyph layer.
  if (!payload.unchanged) overlayWindow.sendCapture(payload);

  // Shift went down before the overlay was back and is still held.
  if (overlayWindow.isVisible() && heldPress.take()) {
    onTriggerEvent({ type: 'modifier', ...screen.getCursorScreenPoint() });
  }
}

/** Logs a child's stderr chunk line by line. */
function logLines(tag, text) {
  for (const line of text.split('\n')) if (line.trim()) logf(`${tag} ${line.trim()}`);
}

const ocrChild = new SupervisedChild({
  name: 'ocr',
  bin: YOMI_BIN,
  // Built per spawn, so a settings change applies on the next start.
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
  // Log every line: stderr goes nowhere when launched from Spotlight, and the
  // helper already throttles its own failures.
  onStderr: (text) => {
    logLines('[ocr]', text);
    // The watcher retries a refused capture, so this is the first sign of a
    // revoked permission.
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

// Remembers a press made while the overlay is hidden.
const heldPress = createHeldPress();

/** A press of the lookup key, or its release, in screen coordinates. */
function onTriggerEvent(ev) {
  if (cfg.trigger().mode === 'hover') return;
  if (ev.type === 'release') { heldPress.release(); return; }
  if (!overlayWindow.isVisible()) {
    if (ev.type === 'modifier') heldPress.press();
    return;
  }
  const b = overlayWindow.bounds();
  const x = ev.x - b.x, y = ev.y - b.y;
  if (x < 0 || y < 0 || x > b.width || y > b.height) return;
  overlayWindow.send('trigger', { type: ev.type, x, y });
}

const { onCropReply, requestCrop } = createCropChannel({ ocrChild });
// The card's picture is a crop of the watch process's last frame.
const anki = createAnki({ cfg, requestCrop });

// The lookup key, read by the helper, so a lookup fires without the mouse moving.
const eventsChild = new SupervisedChild({
  name: 'events',
  bin: YOMI_BIN,
  args: () => ['--events', '--modifier', cfg.trigger().modifier],
  // Flat backoff: nothing it needs can be missing, so there is nothing to wait out.
  backoff: { initial: 2000, max: 2000, factor: 1 },
  onLine: onTriggerEvent,
  onStderr: (text) => logLines('[events]', text),
  onSpawnError: (err) => reportSpawnFailure('events', err),
  log: (m) => console.log(m),
  logError: (m) => console.error(m),
});


// Started without a target, macOS would ask for Screen Recording over setup.
const startCapture = () => { if (cfg.targetChosen()) ocrChild.restart(); };

ipc.register({ overlayWindow, ocrChild, eventsChild, tray, anki });

app.on('will-quit', () => logf('will-quit'));
app.on('before-quit', () => logf('before-quit'));

app.whenReady().then(() => {
  logf('app ready');
  protocol.handle(media.SCHEME, (req) => media.serve(req.url, dictionaries));
  // macOS can still show a Dock tile despite LSUIElement; app-window.js shows it
  // only while a window is open.
  if (app.dock) app.dock.hide();
  app.on('activate', openMain);
  // An index from an older version lacks kanji stats; refreshing them is instant.
  try {
    if (dictionaries.upgradeKanji()) logf('[dict] kanji tables upgraded');
  } catch (e) {
    logf('[dict] kanji upgrade failed: ' + e.message);
  }
  // Fresh installs ship without a dictionary; everything but lookups still works.
  if (!openDict()) {
    console.error('no dictionary yet — add one from the menu bar: 読 → Settings → Dictionaries');
  }
  tray.build({
    onSettings: openSettings,
    onTarget: (target) => {
      cfg.save({ target });
      tray.refresh();
      // As a target saved in Settings: drop the old page's glyphs, then capture anew.
      overlayWindow.reset();
      ocrChild.restart();
      sendSettings('settings:target');
    },
    onRestartCapture: () => {
      overlayWindow.revive();
      startCapture();
      // The Shift listener is silent while working, so no watchdog covers it.
      eventsChild.restart();
    },
  });
  permissions.watch({
    changed: () => {
      tray.refresh();
      sendSetup('setup:changed');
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
  // A running helper misplaces every glyph on a newly added Retina display.
  screen.on('display-added', startCapture);

  // Fails silently if another app owns the combo; the tray is then the only way in.
  if (!globalShortcut.register('CommandOrControl+Alt+S', openSettings)) {
    console.error('[shortcut] ⌘⌥S is taken by another app — use the 読 menu-bar item');
  }

  if (setupNeeded()) openSetup();
});

app.on('window-all-closed', () => { /* overlay is headless; keep running */ });

// The helper does not die with its parent, and 'quit' alone misses signals.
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
    // Handling the signal replaces the default exit, so force one if quit stalls.
    setTimeout(() => process.exit(0), 1500);
    app.quit();
  });
}
