// Persisted settings: which window to attach to, and which dictionaries to
// show and in what order.

const fs = require('fs');
const path = require('path');

const { ASSET_DIR, USER_DIR } = require('../paths.js');
const strokes = require('./strokes.js');
const CONFIG_PATH = path.join(USER_DIR, 'config.json');
// Must match lookup.js, which prefers the user's own index over the bundled one.
const USER_MANIFEST = path.join(USER_DIR, 'dictionaries.json');
const MANIFEST_PATH = fs.existsSync(USER_MANIFEST)
  ? USER_MANIFEST : path.join(ASSET_DIR, 'dictionaries.json');

// mode 'hold' is modifier + point; 'hover' looks up after dwelling on a glyph.
const DEFAULT_TRIGGER = { modifier: 'shift', mode: 'hold', hoverDelayMs: 250 };

// Off until a deck is chosen. `url` and `key` are AnkiConnect's own defaults.
const DEFAULT_ANKI = {
  enabled: false, deck: null, tags: ['yomi-overlay'], picture: true,
  url: 'http://127.0.0.1:8765', key: null,
};

const DEFAULTS = {
  // `app` is set only for a target with no bundle id (e.g. a CrossOver .exe).
  target: { bundle: 'com.amazon.Lassen', app: null, windowId: null, label: 'Amazon Kindle' },
  windowLater: false,
  interval: 0.6,
  trigger: DEFAULT_TRIGGER,
  // 'auto' prefers Live Text (reads tategaki natively) and falls back to Vision.
  engine: 'auto',
  // Re-OCR a static page up to `passes` times and vote per character; 1 disables.
  voting: { passes: 3, everyN: 2 },
  images: true,
  anki: DEFAULT_ANKI,
  // Apps read from before, newest first, for the menu's Read from list.
  recentTargets: [],
};
const MAX_RECENT = 5;

let cached = null;
// config.json as written, without DEFAULTS, so a later default change still
// reaches this install.
let chosen = {};

/** The dictionaries in index.db, in build order, from the builder's manifest. */
function knownDictionaries() {
  try {
    const list = JSON.parse(fs.readFileSync(manifestPath(), 'utf8'));
    const names = Array.isArray(list)
      ? list.filter(n => typeof n === 'string' && n.trim())
      : [];
    return names.map(name => ({ name, enabled: true }));
  } catch { /* no index has been built on this machine yet */ }
  // null means no manifest, which must leave the saved list alone; [] means
  // every dictionary was removed.
  return null;
}

/** Stroke order is listed while its download is on disk, as the last entry when new. */
function withStrokes(list) {
  const others = list.filter((d) => d.name !== strokes.LABEL);
  if (!strokes.available()) return others;
  return others.length < list.length ? list : [...list, { name: strokes.LABEL, enabled: true }];
}

/** Whether a listed name is a dictionary, not the stroke order listed with them. */
const isDictionary = (name) => name !== strokes.LABEL;

function load() {
  if (cached) return cached;
  const known = knownDictionaries();
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    chosen = raw;
    // Keep the user's order and switches, bounded by what the index holds.
    const saved = raw.dictionaries || [];
    let merged;
    if (known === null) {
      merged = [...saved];
    } else {
      const inIndex = new Set([...known.map(d => d.name), strokes.LABEL]);
      const have = new Set(saved.map(d => d.name));
      merged = saved.filter(d => inIndex.has(d.name));
      for (const d of known) if (!have.has(d.name)) merged.push({ ...d });
    }
    // Older configs may lack these keys entirely.
    cached = { ...DEFAULTS, ...raw, dictionaries: withStrokes(merged),
               trigger: { ...DEFAULT_TRIGGER, ...(raw.trigger || {}) },
               anki: { ...DEFAULT_ANKI, ...(raw.anki || {}) } };
  } catch (e) {
    // No file is a first run. A file that won't parse is kept as .bad, since
    // the next save writes over it.
    if (e.code !== 'ENOENT') {
      console.error(`[config] ${CONFIG_PATH} cannot be read (${e.message}); using defaults`);
      try {
        fs.copyFileSync(CONFIG_PATH, CONFIG_PATH + '.bad');
        console.error(`[config] the old file is kept as ${CONFIG_PATH}.bad`);
      } catch { /* unreadable altogether: nothing to keep */ }
    }
    chosen = {};
    cached = { ...JSON.parse(JSON.stringify(DEFAULTS)),
               dictionaries: withStrokes(known || []) };
  }
  return cached;
}


// Clamps settings so a bad value can't make the capture child fail confusingly.
// Unknown keys pass through untouched.
const MODIFIERS = new Set(['shift', 'control', 'option', 'command']);
const MODES = new Set(['hold', 'hover']);
const ENGINES = new Set(['auto', 'vision', 'livetext']);

const num = (v, lo, hi, fallback) =>
  (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi) ? v : fallback;

function sanitize(next, current) {
  const out = { ...next };
  if (out.target && typeof out.target === 'object') {
    const t = { ...out.target };
    if (typeof t.bundle !== 'string' || !t.bundle) t.bundle = null;
    if (typeof t.app !== 'string' || !t.app) t.app = null;
    t.windowId = Number.isInteger(t.windowId) && t.windowId > 0 ? t.windowId : null;
    if (t.front === true) Object.assign(t, { bundle: null, app: null, windowId: null });
    else delete t.front;
    if (typeof t.label !== 'string') t.label = t.bundle || t.app || 'not set';
    out.target = t;
  }
  if (out.trigger && typeof out.trigger === 'object') {
    const g = { ...out.trigger };
    if (!MODIFIERS.has(g.modifier)) g.modifier = current.trigger.modifier;
    if (!MODES.has(g.mode)) g.mode = current.trigger.mode;
    g.hoverDelayMs = num(g.hoverDelayMs, 50, 2000, current.trigger.hoverDelayMs);
    out.trigger = g;
  }
  if ('images' in out) out.images = !!out.images;
  if (out.anki && typeof out.anki === 'object') {
    const k = { ...current.anki, ...out.anki };
    k.enabled = !!k.enabled;
    k.deck = typeof k.deck === 'string' && k.deck.trim() ? k.deck.trim().slice(0, 256) : null;
    // Anki tags cannot hold a space; the settings field is space-separated.
    k.tags = Array.isArray(k.tags)
      ? k.tags.filter((t) => typeof t === 'string').map((t) => t.trim()).filter(Boolean)
        .slice(0, 16)
      : current.anki.tags;
    k.picture = k.picture !== false;
    k.url = typeof k.url === 'string' && /^https?:\/\//.test(k.url) ? k.url : current.anki.url;
    k.key = typeof k.key === 'string' && k.key ? k.key : null;
    out.anki = k;
  }
  if ('engine' in out && !ENGINES.has(out.engine)) out.engine = current.engine;
  if ('interval' in out) out.interval = num(out.interval, 0.1, 10, current.interval);
  if (out.voting && typeof out.voting === 'object') {
    out.voting = {
      passes: num(out.voting.passes, 1, 9, current.voting.passes),
      everyN: num(out.voting.everyN, 1, 60, current.voting.everyN),
    };
  }
  if (Array.isArray(out.dictionaries)) {
    out.dictionaries = out.dictionaries
      .filter((d) => d && typeof d.name === 'string' && d.name)
      .map((d) => ({ name: d.name, enabled: !!d.enabled }));
  }
  return out;
}

/** The app a target belongs to; a pinned window's label is "App — title". */
function appOf(target) {
  const label = String(target.label || '').split(' — ')[0] || target.bundle || target.app;
  const front = target.front ? { front: true } : {};
  return { bundle: target.bundle, app: target.app, windowId: null, label, ...front };
}

/** What makes two targets the same: following the front window is one of its own. */
const targetKey = (target) => (target.front ? ':front' : target.bundle || target.app);
const sameApp = (a, b) => targetKey(a) === targetKey(b);

function withRecent(recent, target) {
  const app = appOf(target);
  const others = (Array.isArray(recent) ? recent : []).filter((old) => !sameApp(old, app));
  return [app, ...others].slice(0, MAX_RECENT);
}

function save(next) {
  const current = load();
  const written = { ...chosen, ...sanitize(next, current) };
  if (next.target) written.recentTargets = withRecent(current.recentTargets, written.target);
  // A release install writes to Application Support, which may not exist yet.
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  // Write-then-rename, so a crash mid-write can't lose the user's settings.
  const tmp = CONFIG_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(written, null, 2));
  fs.renameSync(tmp, CONFIG_PATH);
  cached = null;
  return load();
}

/** Whether a target was ever chosen: the default one was not. */
function targetChosen() {
  load();
  return !!chosen.target;
}

/** Enabled dictionary names, in the popup's display priority. */
function enabledDictionaries() {
  return load().dictionaries.filter(d => d.enabled && isDictionary(d.name)).map(d => d.name);
}

/** Whether the kanji card draws stroke order: downloaded and switched on. */
function strokesShown() {
  return load().dictionaries.some((d) => d.name === strokes.LABEL && d.enabled);
}

// A pinned window goes with its app: the id dies with the window, so alone it
// never matches a reopened one.
function targetArgs() {
  const t = load().target || {};
  if (t.front) return ['--front'];
  const app = t.bundle ? ['--bundle', t.bundle] : t.app ? ['--app', t.app] : [];
  return t.windowId ? ['--window', String(t.windowId), ...app] : app;
}

/** Trigger settings, always fully populated. */
function trigger() {
  return { ...DEFAULT_TRIGGER, ...(load().trigger || {}) };
}

/** Anki settings, always fully populated. */
function anki() {
  return { ...DEFAULT_ANKI, ...(load().anki || {}) };
}

/** Drops the cache so an imported dictionary shows without a restart. */
function refreshDictionaries() {
  cached = null;
  return load();
}

/** Where the manifest is read from right now. */
function manifestPath() {
  return fs.existsSync(USER_MANIFEST) ? USER_MANIFEST : MANIFEST_PATH;
}

module.exports = {
  load, save, sameApp, targetChosen, enabledDictionaries, strokesShown, isDictionary,
  targetArgs, trigger, anki, refreshDictionaries,
  manifestPath,
  CONFIG_PATH, DEFAULT_TRIGGER, DEFAULT_ANKI, sanitize,
};
