// The candidate windows the settings picker offers.

const { nativeImage } = require('electron');
const { execFile } = require('child_process');
const { OCR_BIN: YOMI_BIN } = require('../paths.js');

/** Every capturable window worth offering as a target. */
function listWindows() {
  return new Promise(resolve => {
    execFile(YOMI_BIN, ['--list-all'], (err, stdout) => {
      if (err) return resolve([]);
      let list = [];
      try { list = JSON.parse(stdout); } catch { return resolve([]); }
      // Never offer our own overlay, and drop helper popovers (autofill
      // panels, notification chrome) that are never a reading surface.
      const skip = new Set([
        'com.github.Electron', 'local.yomioverlay',
        'com.apple.SafariPlatformSupport.Helper',
        'com.apple.notificationcenterui', 'com.apple.controlcenter',
        'com.apple.spotlight', 'com.raycast.macos',
      ]);
      list = list.filter(w =>
        !skip.has(w.bundle) && w.width >= 400 && w.height >= 300);
      list.sort((a, b) => (b.onScreen - a.onScreen) ||
                          a.app.localeCompare(b.app));
      resolve(list);
    });
  });
}

const icons = new Map();          // app path -> icon data: URL

async function iconOf(path) {
  if (!path) return '';
  if (!icons.has(path)) {
    // Not app.getFileIcon: it goes by extension, so every .app gets the same one.
    const image = await nativeImage.createThumbnailFromPath(path, { width: 72, height: 72 })
      .catch(() => null);
    icons.set(path, image ? image.toDataURL() : '');
  }
  return icons.get(path);
}

// One entry per app, for setup and Settings. Following an app survives closing
// the book, which pinning one window would not.
async function listApps() {
  const shown = new Set();
  const byApp = new Map();
  for (const w of await listWindows()) {
    // Only apps with a Dock tile: loginwindow and menu-bar tools have windows too.
    if (w.regular === false) continue;
    const key = w.bundle || w.app, had = byApp.get(key);
    if (w.onScreen) shown.add(key);
    const named = had && !had.title && w.title && w.onScreen === had.onScreen;
    if (!had || named) byApp.set(key, w);
  }
  return Promise.all([...byApp.values()].map(async (w) => ({
    bundle: w.bundle || null, app: w.app, title: w.title, icon: await iconOf(w.path),
    onScreen: shown.has(w.bundle || w.app),
  })));
}

module.exports = { listWindows, listApps };
