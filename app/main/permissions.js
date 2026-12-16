// The one permission this app needs — Screen Recording — and the one thing
// besides it that can be missing: the capture helper itself.

const { dialog, shell } = require('electron');
const { execFile } = require('child_process');
const { OCR_BIN: YOMI_BIN } = require('../paths.js');

// How soon the menu follows a switch flipped in System Settings.
const CHECK_MS = 3000;
const PANE =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';

let hasScreenRecording = true;
let binaryMissingReported = false;
let toldOnce = false;
let onChange = () => {};
let onDenied = () => {};

// yomi is found beside the project directory paths.js resolves, so an
// unbuilt helper (or a bad YOMI_OVERLAY_DIR) means spawn() fails with ENOENT.
// A ChildProcess with no 'error' listener
// rethrows, which would take the whole app down before anything is on screen —
// catch it and say exactly which file to edit.
function reportSpawnFailure(what, err) {
  console.error(`[${what}] could not start yomi: ${err.message}`);
  if (err.code !== 'ENOENT' || binaryMissingReported) return;
  binaryMissingReported = true;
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

// Screen Recording is required for every capture. Without it nothing works and
// the failure is invisible: SCShareableContent stalls, then errors to a log the
// user never sees. Asked at launch, when a capture fails, and for as long as it
// is missing, because the grant can come or go while the app runs.
// Asynchronously: nothing waits for the answer, and the synchronous check held
// the main thread for 80-340 ms (measured).
/** Ask the helper, and tell whoever watches. Resolves to the latest answer. */
function checkScreenRecording() {
  return new Promise((resolve) => {
    execFile(YOMI_BIN, ['--check-permission'], { timeout: 5000 }, (_e, out) => {
      let granted = null;
      // No answer is not a refusal: whatever stopped the check stops capture
      // too, and the capture child reports it.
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

/**
 * What an app can do about it: have macOS list it under Screen Recording, and
 * open that list. Only the user can turn the switch on.
 */
function requestScreenRecording() {
  execFile(YOMI_BIN, ['--request-permission'], { timeout: 5000 }, () => openPane());
}

const openPane = () => shell.openExternal(PANE);

/**
 * Keep the answer current: macOS sends no event when it changes. `changed` runs
 * on every change; `denied` once, the first time it turns out to be missing.
 */
function watch({ changed, denied }) {
  onChange = changed;
  onDenied = denied;
  checkScreenRecording();
  setInterval(() => {
    if (!hasScreenRecording) checkScreenRecording();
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
