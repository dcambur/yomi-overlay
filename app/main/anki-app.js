// Anki itself, as setup meets it: is it on this Mac, does it have AnkiConnect,
// and what can be done about that — get Anki (anki-download.js), put the add-on
// in its folder, restart it. Talking to a running Anki is anki.js.

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installAnki, ANKI_MB } = require('./anki-download.js');
const { logf } = require('./log.js');
const zip = require('./zip.js');

/** AnkiConnect's number on AnkiWeb, which is also its folder's name. */
const ADDON = '2055492159';
const ADDON_URL = `https://ankiweb.net/shared/download/${ADDON}`;
const DOWNLOAD_PAGE = 'https://apps.ankiweb.net';
const DOWNLOAD_TIMEOUT_MS = 30000;
// The add-on is 123 KB packed (measured 2026-12-16). Far past that is not it.
const MAX_PACKED = 5 * 1024 * 1024;

const execute = (bin, args, timeout = 5000) => new Promise((resolve) =>
  execFile(bin, args, { timeout }, (e, out) => resolve({ ok: !e, out: String(out || '') })));

/**
 * Anki's version as AnkiWeb counts it: 25.09.2 is 250902, and the 2.1 series
 * went by its last number. AnkiWeb picks the add-on's build by this.
 */
function pointVersion(version) {
  const [a, b, c] = String(version).split('.').map((n) => parseInt(n, 10));
  if (a === 2 && b === 1) return c || 0;
  if (!(a >= 23)) return 0;
  return a * 10000 + (b || 0) * 100 + (c || 0);
}

/** Where an entry may land inside `dir`; null for one that would leave it. */
function inside(dir, name) {
  const to = path.resolve(dir, name);
  return to.startsWith(dir + path.sep) ? to : null;
}

function createAnkiApp({
  helper, home = os.homedir(), url = ADDON_URL, releases, run = execute, report = () => {},
  apps = ['/Applications/Anki.app', path.join(home, 'Applications', 'Anki.app')],
} = {}) {
  const addons = path.join(home, 'Library', 'Application Support', 'Anki2', 'addons21');
  const folder = path.join(addons, ADDON);

  const readMeta = () =>
    JSON.parse(fs.readFileSync(path.join(folder, 'meta.json'), 'utf8'));
  const appPath = () => apps.find((p) => fs.existsSync(p)) || null;

  /** One key of the app's Info.plist, or ''. */
  async function info(key) {
    const plist = path.join(appPath() || '', 'Contents', 'Info.plist');
    return (await run('/usr/bin/plutil', ['-extract', key, 'raw', plist])).out.trim();
  }

  /** Whether Anki will load the add-on: there, and not switched off in Anki. */
  function hasAddon() {
    if (!fs.existsSync(path.join(folder, '__init__.py'))) return false;
    try {
      return readMeta().disabled !== true;
    } catch { return true; }
  }

  async function isRunning() {
    const app = appPath();
    return !!app && (await run('/usr/bin/pgrep', ['-f', `${app}/Contents/`])).ok;
  }

  /**
   * Put AnkiConnect where Anki looks for it, as Anki's own "Get Add-ons" does:
   * the archive from AnkiWeb, unpacked, and a meta.json that lets Anki update
   * it later. Unpacked beside the folder and moved in whole, so Anki never
   * starts on half of it.
   */
  async function installAddon() {
    const version = pointVersion(await info('CFBundleShortVersionString'));
    const res = await fetch(`${url}?v=2.1&p=${version}`, {
      headers: { 'User-Agent': 'yomi-overlay' },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`AnkiWeb answered ${res.status}`);
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > MAX_PACKED) throw new Error('AnkiWeb sent something else');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-addon-'));
    const next = `${folder}.new`;
    try {
      const file = path.join(tmp, 'addon.zip');
      fs.writeFileSync(file, body);
      const archive = zip.open(file);
      try {
        const names = archive.names().filter((n) => !n.endsWith('/'));
        if (!names.includes('__init__.py')) throw new Error('AnkiWeb sent something else');
        fs.rmSync(next, { recursive: true, force: true });
        for (const name of names) {
          const to = inside(next, name);
          if (!to) continue;
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.writeFileSync(to, archive.read(name));
        }
      } finally { archive.close(); }
      // AnkiWeb names the build in the address it ends at.
      const at = new URL(res.url).searchParams;
      const num = (k) => parseInt(at.get(k), 10) || 0;
      let kept = {};
      try { kept = readMeta(); }
      catch { /* not installed before */ }
      fs.writeFileSync(path.join(next, 'meta.json'), JSON.stringify({
        ...kept, name: 'AnkiConnect', mod: num('t'), min_point_version: num('minpt'),
        max_point_version: num('maxpt'), branch_index: num('bidx'), disabled: false,
      }));
      fs.rmSync(folder, { recursive: true, force: true });
      fs.renameSync(next, folder);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(next, { recursive: true, force: true });
    }
    logf(`[anki] put AnkiConnect in ${folder}`);
  }

  // macOS pauses an app nobody looks at, and a paused Anki answers no add-on:
  // AnkiConnect's own README asks for this setting on a Mac.
  async function keepAwake() {
    const id = await info('CFBundleIdentifier');
    if (!id) return;
    await run('/usr/bin/defaults', ['write', id, 'NSAppSleepDisabled', '-bool', 'true']);
  }

  let getting = null;            // how far Anki's own download is, while it runs
  let preparing = null;
  let stop = null;               // ends that download

  async function prepare() {
    const first = !appPath();
    try {
      if (first) {
        stop = new AbortController();
        const { signal } = stop;
        const to = await installAnki({ run, apps, signal, url: releases, report: (p) => {
          getting = p;
          report(p);
        } });
        logf(`[anki] installed ${to}`);
      }
      getting = null;
      if (!hasAddon()) await installAddon();
      await keepAwake();
    } catch (e) {
      if (stop && stop.signal.aborted && !appPath()) return { ok: false, cancelled: true };
      logf(`[anki] ${first && !appPath() ? 'Anki' : 'AnkiConnect'}: ${e.message}`);
      return { ok: false, error: e.message };
    } finally { getting = null; }
    if (await isRunning()) return { ok: true, restart: true };
    return { ok: await start(), first };
  }

  async function start() {
    const app = appPath();
    return !!app && (await run('/usr/bin/open', [app])).ok;
  }

  return {
    downloadPage: DOWNLOAD_PAGE,
    /** What setup needs to know before Anki answers for itself. */
    status: async () => ({
      installed: !!appPath(), addon: hasAddon(), running: await isRunning(),
      getting, mb: ANKI_MB,
    }),
    /**
     * Get Anki if there is none, AnkiConnect in place and Anki started. An Anki
     * already running has to restart to load it, which is the user's call:
     * `restart` says so. Asked twice, it is done once.
     */
    prepare() {
      preparing = preparing || prepare().finally(() => { preparing = null; });
      return preparing;
    },
    /** Stop getting Anki. Once it is being copied in, it is let finish. */
    cancel() { if (stop) stop.abort(); },
    /** Quit as ⌘Q would, then start again. False if Anki did not quit. */
    async restart() {
      if (!(await run(helper, ['--quit-anki'], 25000)).ok) return { ok: false };
      return { ok: await start() };
    },
  };
}

module.exports = { createAnkiApp, pointVersion, inside, ADDON };
