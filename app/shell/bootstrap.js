// The whole .app bundle: a loader for main.js in the project directory. Keep it
// stable; the ad-hoc signature (and Screen Recording grant) changes on repackage.

const fs = require('fs');
const path = require('path');
const os = require('os');

// Moving the project means editing this one-line file, not rebuilding.
const POINTER = path.join(
  os.homedir(), 'Library', 'Application Support', 'Yomi Overlay', 'project-path');

const BUNDLED = process.resourcesPath
  ? path.join(process.resourcesPath, 'app')
  : null;

function resolveProjectDir() {
  // A signed release never runs code from outside its own bundle.
  if (BUNDLED && fs.existsSync(path.join(BUNDLED, 'main.js'))) return BUNDLED;

  const candidates = [];
  if (process.env.YOMI_OVERLAY_DIR) candidates.push(process.env.YOMI_OVERLAY_DIR);
  try {
    const p = fs.readFileSync(POINTER, 'utf8').trim();
    if (p) candidates.push(p);
  } catch { /* no pointer file — normal */ }

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'main.js'))) return dir;
  }
  return null;
}

const dir = resolveProjectDir();

if (!dir) {
  // No terminal is attached, so explain in a dialog rather than a stack trace.
  const { app, dialog } = require('electron');
  const detail =
    'Looked for main.js in:\n' +
    `  $YOMI_OVERLAY_DIR  (${process.env.YOMI_OVERLAY_DIR || 'unset'})\n` +
    `  ${POINTER}\n\n` +
    'The app bundle intentionally contains only a loader; the code lives with ' +
    'index.db and dicts/. Point it at the project by writing the path into the ' +
    'file above, or set YOMI_OVERLAY_DIR.';
  app.whenReady().then(() => {
    dialog.showMessageBoxSync({
      type: 'error',
      title: 'Yomi Overlay: project directory not found',
      message: 'Cannot find the overlay source directory.',
      detail,
      buttons: ['Quit'],
    });
    app.quit();
  });
} else {
  process.env.YOMI_OVERLAY_DIR = dir;
  require(path.join(dir, 'main.js'));
}
