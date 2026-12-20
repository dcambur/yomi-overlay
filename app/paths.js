// Where everything lives. Paths are derived, not hard-coded, so a clone on any
// machine works. Keep this file beside main.js: APP_DIR falls back to __dirname.

const path = require('path');
const os = require('os');

/** The directory bootstrap.js found main.js in. */
const APP_DIR = process.env.YOMI_OVERLAY_DIR || __dirname;

/** The checkout. */
const PROJECT_ROOT = path.resolve(APP_DIR, '..');

// True when loaded from inside the .app bundle (a release build). resourcesPath
// is set unpackaged too, so check where the code came from.
const BUNDLED = !!process.resourcesPath &&
  APP_DIR.startsWith(process.resourcesPath + path.sep);

/** Overlay window: index.html and its scripts. */
const RENDERER_DIR = path.join(APP_DIR, 'renderer');

/** Settings window: settings.html and its script. */
const SETTINGS_DIR = path.join(APP_DIR, 'settings');

/** Setup window: setup.html and its scripts. */
const SETUP_DIR = path.join(APP_DIR, 'setup');

/** Preload scripts, the trust boundary between renderer and Node. */
const PRELOAD_DIR = path.join(APP_DIR, 'preload');

/** Tray icons and other bundled image assets. */
const ASSETS_DIR = path.join(APP_DIR, 'assets');

/** Generated + user data: lookup/, dictionaries.json, config.json, dicts/. */
const DATA_DIR = path.join(PROJECT_ROOT, 'data');

// Read-only material the app ships with. In a release it is inside the signed
// bundle, so nothing may write there.

// Everything the app writes. YOMI_USER_DIR lets tests aim it elsewhere: in a
// checkout it is the real data/ directory.
const USER_DIR = process.env.YOMI_USER_DIR || (BUNDLED
  ? path.join(os.homedir(), 'Library', 'Application Support', 'Yomi Overlay')
  : DATA_DIR);

/** The app's log; an instance with its own YOMI_USER_DIR logs there. A release
 * logs where Console.app looks, since /tmp is emptied on restart. */
const LOG_FILE = process.env.YOMI_USER_DIR
  ? path.join(USER_DIR, 'yomi-overlay.log')
  : BUNDLED
    ? path.join(os.homedir(), 'Library', 'Logs', 'Yomi Overlay', 'yomi-overlay.log')
    : '/tmp/yomi-overlay.log';

/** Compiled helpers. */
const BIN_DIR = BUNDLED
  ? path.join(process.resourcesPath, 'bin')
  : path.join(PROJECT_ROOT, 'bin');

/** The capture helper. */
const OCR_BIN = path.join(BIN_DIR, 'yomi');
/** Dictionary import and lookup (hoshidicts). The index worker is handed the path. */
const DICT_BIN = process.env.YOMI_DICT_BIN || path.join(BIN_DIR, 'yomi-dict');

module.exports = {
  PROJECT_ROOT, APP_DIR, RENDERER_DIR, SETTINGS_DIR, SETUP_DIR,
  PRELOAD_DIR, ASSETS_DIR, DATA_DIR, USER_DIR, LOG_FILE,
  BIN_DIR, OCR_BIN, DICT_BIN, BUNDLED,
};
