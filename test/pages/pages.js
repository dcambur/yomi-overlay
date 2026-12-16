// The suites that need Chromium — the overlay page and the settings page — in
// ONE Electron process.
//
// They used to be two, each a regular app for a few seconds: two Dock tiles
// and a menu-bar switch per run, on the user's own screen. An accessory app
// has neither (measured: lsappinfo reports it UIElement on every sample, where
// a plain `electron` run reports Foreground), and never takes focus. Their
// windows stay hidden either way.
//
//   test/run.sh pages          VERBOSE=1 for the pages' own console output

const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

// renderer.js asks main's own note validator, and requiring app/main modules
// sets up the log and the config: pointed here, not at the user's.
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
  // Side by side, in a window each: their IPC channels do not overlap, and
  // each asserts only on what reached its own handlers. Most of either suite
  // is fixed settle time, so together they take as long as the slower one.
  const suites = ['renderer', 'settings', 'setup'].map((s) => require(`./${s}.js`)());
  const failed = await Promise.all(suites);
  fs.rmSync(process.env.YOMI_USER_DIR, { recursive: true, force: true });
  app.exit(failed.some(Boolean) ? 1 : 0);
});
