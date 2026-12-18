// The Chromium suites (overlay page and settings page) in one accessory Electron
// process, so a run puts no Dock tile or menu bar on the user's screen.
//
//   test/run.sh pages          VERBOSE=1 for the pages' own console output

const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Requiring app/main modules sets up the log and config: point them here, not
// at the user's.
process.env.YOMI_USER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-pages-'));

app.setActivationPolicy('accessory');
app.on('window-all-closed', () => {});

// About 35 s here and 50 s on GitHub's Macs; one that hangs fails here, loudly.
const LIMIT_MS = 180000;

app.whenReady().then(async () => {
  setTimeout(() => {
    console.log(`FAIL  the page suites ran past ${LIMIT_MS / 1000}s — stopped`);
    app.exit(1);
  }, LIMIT_MS);
  // Side by side, a window each: their IPC channels do not overlap. Most of
  // each suite is settle time, so together they take as long as the slower one.
  const suites = ['renderer', 'settings', 'setup'].map((s) => require(`./${s}.js`)());
  const failed = await Promise.all(suites);
  fs.rmSync(process.env.YOMI_USER_DIR, { recursive: true, force: true });
  app.exit(failed.some(Boolean) ? 1 : 0);
});
