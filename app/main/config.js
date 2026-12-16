// Persisted settings: which window to attach to, and which dictionaries to
// show and in what order.

const fs = require('fs');
const path = require('path');

const { ASSET_DIR, USER_DIR } = require('../paths.js');
// Settings are the user's and get written; the manifest ships with the index
// that produced it. In a checkout both are data/ and this is a distinction
// without a difference — in a release build the bundle is signed and read-only.
const CONFIG_PATH = path.join(USER_DIR, 'config.json');
// The manifest belongs to whichever index is actually being read, and
// lookup.js prefers the user's own over the bundled one — so this has to agree
// with it, or the settings window lists the dictionaries from a bundle that is
// no longer the one answering lookups.
const USER_MANIFEST = path.join(USER_DIR, 'dictionaries.json');
const MANIFEST_PATH = fs.existsSync(USER_MANIFEST)
  ? USER_MANIFEST : path.join(ASSET_DIR, 'dictionaries.json');

// How a lookup is triggered.
//   modifier: which key must be held — Shift collides with shift-click and some
//             IME candidate selection, so it has to be changeable.
//   mode:     'hold'  — modifier + point (Yomitan/10ten muscle memory)
//             'hover' — no key; look up after dwelling on a glyph. Good for
//                       dense scanning, tiring for casual reading; both exist
//                       in Yomitan, so offer both rather than picking for the user.
const DEFAULT_TRIGGER = { modifier: 'shift', mode: 'hold', hoverDelayMs: 250 };

// Anki, through the AnkiConnect add-on (docs/ANKI.md). Off until a deck is
// chosen: the popup draws its card marks only while this is on. `url` and
// `key` are the add-on's own defaults — edit-and-restart keys for an
// AnkiConnect that was moved or locked with an API key.
const DEFAULT_ANKI = {
  enabled: false, deck: null, tags: ['yomi-overlay'], picture: true,
  url: 'http://127.0.0.1:8765', key: null,
};

const DEFAULTS = {
  // Until a target is chosen (targetChosen) or put off (windowLater), setup
  // opens at launch.
  // `app` is the target's name, set only for an app that has no bundle id — a
  // CrossOver .exe is a bare executable — and yomi follows it with --app.
  target: { bundle: 'com.amazon.Lassen', app: null, windowId: null, label: 'Amazon Kindle' },
  windowLater: false,
  interval: 0.6,
  trigger: DEFAULT_TRIGGER,
  // Which recognizer yomi uses: 'auto' prefers Live Text (private
  // VisionKit — reads tategaki natively) and degrades to Vision on failure;
  // 'vision' is the one-line revert (INTEGRATION.md Phase 1).
  engine: 'auto',
  // Temporal voting (Phase 2): re-OCR a static page up to `passes` times
  // (every `everyN`th unchanged capture) and majority-vote per character.
  // passes: 1 disables.
  voting: { passes: 3, everyN: 2 },
  // Dictionary images. On, because a dictionary that ships them means
  // them; off for a reader who wants the popup to stay text.
  images: true,
  anki: DEFAULT_ANKI,
};

let cached = null;
// What the user has chosen: config.json as read, and as written. Kept apart
// from `cached`, which fills in DEFAULTS, because a save used to write those
// too — and a default written out is frozen for that install: a later version
// that changes it (the documented `engine: 'vision'` revert included) never
// reaches it.
let chosen = {};

/**
 * The dictionaries actually present in index.db, in build order.
 *
 * The index builder writes this alongside the index. It is the only list: a
 * hardcoded one meant a dictionary the user dropped into dicts/ was indexed
 * and queryable but absent from the settings window, so it could be neither
 * hidden nor reordered.
 */
function knownDictionaries() {
  try {
    const list = JSON.parse(fs.readFileSync(manifestPath(), 'utf8'));
    const names = Array.isArray(list)
      ? list.filter(n => typeof n === 'string' && n.trim())
      : [];
    return names.map(name => ({ name, enabled: true }));
  } catch { /* no index has been built on this machine yet */ }
  // null, not []: "there is no manifest" and "the manifest is empty" mean
  // different things. The first must leave a pre-manifest install's own list
  // alone; the second means every dictionary really has been removed.
  return null;
}

function load() {
  if (cached) return cached;
  const known = knownDictionaries();
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    chosen = raw;
    // The saved list carries the user's order and which are switched off. The
    // manifest says what the index actually holds. Keep the first, bounded by
    // the second: dictionaries added since appear, and a dictionary that has
    // been REMOVED stops being listed — it used to sit in the priority list
    // for ever, still reorderable, answering nothing.
    const saved = raw.dictionaries || [];
    let merged;
    if (known === null) {
      merged = [...saved];              // no manifest: nothing to bound it by
    } else {
      const inIndex = new Set(known.map(d => d.name));
      const have = new Set(saved.map(d => d.name));
      merged = saved.filter(d => inIndex.has(d.name));
      for (const d of known) if (!have.has(d.name)) merged.push({ ...d });
    }
    // Merge trigger too: a config written before this setting existed has no
    // `trigger` key, and spreading `raw` over DEFAULTS would leave it undefined
    // for every consumer rather than falling back.
    cached = { ...DEFAULTS, ...raw, dictionaries: merged,
               trigger: { ...DEFAULT_TRIGGER, ...(raw.trigger || {}) },
               anki: { ...DEFAULT_ANKI, ...(raw.anki || {}) } };
  } catch (e) {
    // No file is a first run. One that does not parse still holds the user's
    // choices, and the next save writes over it.
    if (e.code !== 'ENOENT') {
      console.error(`[config] ${CONFIG_PATH} cannot be read (${e.message}); using defaults`);
      try {
        fs.copyFileSync(CONFIG_PATH, CONFIG_PATH + '.bad');
        console.error(`[config] the old file is kept as ${CONFIG_PATH}.bad`);
      } catch { /* unreadable altogether: nothing to keep */ }
    }
    chosen = {};
    cached = { ...JSON.parse(JSON.stringify(DEFAULTS)), dictionaries: known || [] };
  }
  return cached;
}


// Values that reach the capture child's argv, clamped where the schema lives.
//
// spawn() is called with an argv ARRAY and no shell, so nothing here can be
// injected into a command line. This is about keeping a malformed setting from
// producing a child that fails in a confusing way — a windowId of "abc"
// becomes --window abc, and yomi exits with a usage error the user then has to
// trace back to a settings field.
//
// Unknown keys pass through untouched: the settings window is allowed to grow
// without this function having to know about it first.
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

function save(next) {
  const current = load();
  const written = { ...chosen, ...sanitize(next, current) };
  // A release install writes to Application Support, which may not exist yet.
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  // Write-then-rename: a crash partway through a direct write leaves unparseable
  // JSON, and load() silently falls back to defaults — losing the user's target.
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

/** Ordered list of enabled dictionary names — the popup's display priority. */
function enabledDictionaries() {
  return load().dictionaries.filter(d => d.enabled).map(d => d.name);
}

// Arguments selecting the capture target for yomi. A pinned window goes with
// its app: the id dies with the window, so alone it never matches a reopened one.
function targetArgs() {
  const t = load().target || {};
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

/**
 * Forget the cached settings so the next load() re-reads the manifest.
 *
 * Importing a dictionary rewrites dictionaries.json, and load() merges that
 * into the user's list — but only once, at startup. Without this the settings
 * window keeps showing the dictionaries that existed when the app launched,
 * and a freshly imported one is invisible until a restart.
 */
function refreshDictionaries() {
  cached = null;
  return load();
}

/** Where the manifest is being read from right now. Diagnostics and tests. */
function manifestPath() {
  return fs.existsSync(USER_MANIFEST) ? USER_MANIFEST : MANIFEST_PATH;
}

module.exports = {
  load, save, targetChosen, enabledDictionaries, targetArgs, trigger, anki,
  refreshDictionaries,
  manifestPath,
  CONFIG_PATH, DEFAULT_TRIGGER, DEFAULT_ANKI, sanitize,
};
