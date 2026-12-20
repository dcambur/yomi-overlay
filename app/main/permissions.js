// Screen Recording permission, and the capture helper being present.

const { dialog, shell } = require('electron');
const { execFile } = require('child_process');
const { OCR_BIN: YOMI_BIN, BUNDLED } = require('../paths.js');

// How soon the menu follows a switch flipped in System Settings.
const CHECK_MS = 3000;
// Once granted it is still asked, less often: macOS can take it back.
const RECHECK_MS = 60000;
const PANE =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';

let hasScreenRecording = true;
let binaryMissingReported = false;
let toldOnce = false;
let onChange = () => {};
let onDenied = () => {};

// ENOENT means an unbuilt helper or a bad YOMI_OVERLAY_DIR; say which to fix.
function reportSpawnFailure(what, err) {
  console.error(`[${what}] could not start yomi: ${err.message}`);
  if (err.code !== 'ENOENT' || binaryMissingReported) return;
  binaryMissingReported = true;
  if (BUNDLED) {
    dialog.showMessageBox({
      type: 'error',
      title: 'Yomi Overlay is damaged',
      message: 'Yomi Overlay cannot find its capture helper.',
      detail: 'Download the app again and replace the copy in Applications.',
      buttons: ['OK'],
    });
    return;
  }
  dialog.showMessageBox({
    type: 'error',
    title: 'yomi not found',
    message: 'Yomi Overlay cannot find its capture helper.',
    detail:
      `Expected it at:\n${YOMI_BIN}\n\n` +
      'Build it with:\n  ocr/build.sh\n\n' +
      'If that path is not where the project lives, the loader resolved the ' +
      'wrong directory — fix ~/Library/Application Support/Yomi Overlay/' +
      'project-path or set YOMI_OVERLAY_DIR.',
    buttons: ['OK'],
  });
}

// Async: the sync check held the main thread for 80-340 ms. The grant can
// change while the app runs, so this is asked again.
function checkScreenRecording() {
  return new Promise((resolve) => {
    execFile(YOMI_BIN, ['--check-permission'], { timeout: 5000 }, (_e, out) => {
      let granted = null;
      // No answer is not a refusal; the capture child reports that failure.
      try { granted = JSON.parse(String(out)).screenRecording === true; } catch { /* none */ }
      if (granted !== null && granted !== hasScreenRecording) {
        hasScreenRecording = granted;
        onChange();
        if (!granted && !toldOnce) { toldOnce = true; onDenied(); }
      }
      resolve(hasScreenRecording);
    });
  });
}

/** Lists the app under Screen Recording and opens the pane; only the user can grant. */
function requestScreenRecording() {
  execFile(YOMI_BIN, ['--request-permission'], { timeout: 5000 }, () => openPane());
}

const openPane = () => shell.openExternal(PANE);

// Polls, since macOS sends no event. `changed` runs on every change; `denied`
// once, the first time it is missing.
function watch({ changed, denied }) {
  onChange = changed;
  onDenied = denied;
  checkScreenRecording();
  let lastCheck = Date.now();
  setInterval(() => {
    if (hasScreenRecording && Date.now() - lastCheck < RECHECK_MS) return;
    lastCheck = Date.now();
    checkScreenRecording();
  }, CHECK_MS).unref();
}

module.exports = {
  reportSpawnFailure,
  watch,
  checkScreenRecording,
  requestScreenRecording,
  openPane,
  get screenRecording() { return hasScreenRecording; },
};
