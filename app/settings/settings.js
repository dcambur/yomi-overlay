// The settings window: target window, lookup trigger, dictionaries, Anki.
// A classic script; every action is a request to main via window.settings.

// --- state ------------------------------------------------------------------

let config = null;
let windows = [];
// {bundle, app, windowId, label}. `app` stands in for apps with no bundle id
// (a CrossOver .exe).
let selected = null;
const expanded = new Set(); // apps opened to pin one of their windows
let lastWinJson = '';     // to skip no-op redraws

let lastCatalogue = [];
let lastInstalled = [];
let strokesInfo = null;
// An import has no row yet, so each gets its own job key; a shared key would
// refuse the second import as already running.
const IMPORT = 'import:';
const isImport = (job) => typeof job === 'string' && job.startsWith(IMPORT);
let importSeq = 0;

// Progress bar per job, so updates write into the one on screen.
const bars = new Map();

// Queued work in main, keyed by row; several dictionaries can be waiting.
const dictJobs = new Map();

// --- helpers ----------------------------------------------------------------

const $ = (id) => document.getElementById(id);

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => HTML_ESCAPES[c]);

const MB = 1024 * 1024;
const inMB = (bytes) => (bytes / MB).toFixed(1);

/** A progress payload as {what, pct}; pct is null when it can't be measured. */
function progressOf(p) {
  const of = (done, total) => (total ? Math.round(100 * done / total) : null);
  switch (p.phase) {
    case 'queued': return { what: 'waiting…', pct: null };
    // `done` counts finished units, so a step just begun is 0%.
    case 'downloading': return { what: 'downloading', pct: of(p.got, p.total) };
    case 'indexing': return { what: 'indexing', pct: of(p.done || 0, p.total) };
    case 'pruning': return { what: 'removing', pct: of(p.done || 0, p.total) };
    default: return { what: p.phase || '', pct: null };
  }
}

// --- tabs -------------------------------------------------------------------

const PANELS = { window: 'p-window', dicts: 'p-dicts', trigger: 'p-trigger', anki: 'p-anki' };

/** Show a tab, and the footer Save button only where it applies. */
function showTab(name) {
  for (const t of document.querySelectorAll('.tab')) {
    t.classList.toggle('on', t.dataset.tab === name);
  }
  for (const [tab, id] of Object.entries(PANELS)) {
    $(id).classList.toggle('on', tab === name);
  }
  // Only the target needs applying: it restarts capture. Other tabs save live.
  $('save').classList.toggle('hidden', name !== 'window');
  // It counts windows and names the target: news only on that tab.
  $('status').classList.toggle('hidden', name !== 'window');
  // Ask Anki when the tab is shown, not on a timer.
  if (name === 'anki') refreshAnki();
}

for (const tab of document.querySelectorAll('.tab')) {
  tab.onclick = () => showTab(tab.dataset.tab);
}

// --- target window ----------------------------------------------------------

async function refreshWindows(auto) {
  if (!auto) $('status').textContent = 'scanning windows…';
  const ws = await window.settings.listWindows();
  // Re-render only on change, so auto-refresh doesn't flicker or eat a click.
  const j = JSON.stringify(ws);
  if (auto && j === lastWinJson) return;
  lastWinJson = j;
  windows = ws;
  renderWindows();
  if (!auto) {
    $('status').textContent = windows.length + (windows.length === 1 ? ' window' : ' windows');
  }
}

/** An app's identity: bundle id, or its name when it has none (as --list-all). */
const identity = (w) =>
  (w.bundle ? { bundle: w.bundle, app: null } : { bundle: null, app: w.app });
const keyOf = (t) => t.bundle || t.app;

function byApp(list) {
  const groups = new Map();
  for (const w of list) {
    const key = keyOf(w);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(w);
  }
  return groups;
}

/** One app: any of its windows, with the option to expand and pin one. */
function appRow(key, ws) {
  // Amber, not grey, for windows on another Space: their visibility is unknown.
  const anyLive = ws.some((w) => w.onScreen);
  const biggest = ws.reduce((a, b) => (a.width * a.height >= b.width * b.height ? a : b));
  const sub = ws.length === 1
    ? (ws[0].title || '(untitled)')
    : ws.length + ' windows — click to ' + (expanded.has(key) ? 'collapse' : 'expand');

  const el = document.createElement('div');
  el.className = 'win';
  if (keyOf(selected) === key && !selected.windowId) el.classList.add('sel');
  el.innerHTML =
    `<span class="dot ${anyLive ? 'live' : 'away'}" title="${anyLive
      ? 'visible on this Space' : 'running — on another Space or hidden'}"></span>`
    + '<span class="grow">'
    + `<div class="app">${esc(ws[0].app)}</div>`
    + `<div class="title">${esc(sub)}</div>`
    + '</span>'
    + `<span class="meta">${biggest.width}×${biggest.height}</span>`;

  el.onclick = () => {
    selected = { ...identity(ws[0]), windowId: null, label: ws[0].app };
    if (ws.length > 1) {
      if (expanded.has(key)) expanded.delete(key);
      else expanded.add(key);
    }
    renderWindows();
    $('status').textContent = 'target: ' + ws[0].app + ' (any window)';
  };
  return el;
}

function windowRow(w, appName) {
  const el = document.createElement('div');
  el.className = 'win subwin';
  if (selected.windowId === w.id) el.classList.add('sel');
  el.innerHTML =
    `<span class="dot ${w.onScreen ? 'live' : 'away'}"></span>`
    + `<span class="grow"><div class="title">${esc(w.title || '(untitled)')}</div></span>`
    + `<span class="meta">${w.width}×${w.height}</span>`;
  el.onclick = (ev) => {
    ev.stopPropagation();
    const label = appName + ' — ' + (w.title || 'window');
    selected = { ...identity(w), windowId: w.id, label };
    renderWindows();
    $('status').textContent = 'target: ' + selected.label + ' (pinned window)';
  };
  return el;
}

function renderWindows() {
  const host = $('winlist');
  host.innerHTML = '';
  for (const [key, ws] of byApp(windows)) {
    // A pinned window keeps its app expanded so the pin stays visible.
    if (selected.windowId && ws.some((w) => w.id === selected.windowId)) {
      expanded.add(key);
    }
    host.appendChild(appRow(key, ws));
    if (ws.length > 1 && expanded.has(key)) {
      for (const w of ws) host.appendChild(windowRow(w, ws[0].app));
    }
  }
}

// --- lookup trigger ---------------------------------------------------------

const DEFAULT_TRIGGER = { mode: 'hold', modifier: 'shift', hoverDelayMs: 250 };

function renderTrigger() {
  $('images').checked = config.images !== false;
  const t = config.trigger || DEFAULT_TRIGGER;
  $('mode').value = t.mode || DEFAULT_TRIGGER.mode;
  $('modifier').value = t.modifier || DEFAULT_TRIGGER.modifier;
  $('delay').value = t.hoverDelayMs ?? DEFAULT_TRIGGER.hoverDelayMs;
  syncTriggerRows();
}

/** Show the save result only once main has answered; main can refuse. */
async function report(save, line = 'status', done = 'saved') {
  try {
    await save;
    $(line).textContent = done;
  } catch (e) {
    $(line).textContent = 'not saved — ' + e.message;
  }
}

function saveTrigger() {
  report(window.settings.saveTrigger(currentTrigger()));
}

function syncTriggerRows() {
  const hover = $('mode').value === 'hover';
  $('row-mod').classList.toggle('hidden', hover);
  $('row-delay').classList.toggle('hidden', !hover);
}

function currentTrigger() {
  const delay = parseInt($('delay').value, 10) || DEFAULT_TRIGGER.hoverDelayMs;
  return {
    mode: $('mode').value,
    modifier: $('modifier').value,
    // min/max on the input don't stop a typed value.
    hoverDelayMs: Math.min(2000, Math.max(50, delay)),
  };
}

// --- dictionaries -----------------------------------------------------------
//
// Two groups: installed and downloadable. All installed ones share one group
// because priority is one list. Rows are keyed on the index label, not the title.

/** Save priority and on/off flags; live, nothing restarts. */
function saveDictionaryOrder() {
  report(window.settings.saveDictionaries(config.dictionaries), 'dictstatus');
}

async function refreshDictionaries() {
  [lastCatalogue, lastInstalled, strokesInfo] = await Promise.all([
    window.settings.dictCatalogue(), window.settings.dictInstalled(),
    window.settings.strokesStatus(),
  ]);
  config = await window.settings.getConfig();
  renderDictionaries();
}

/** Ask for one install/import/removal; main queues them. */
async function dictAction(label, fn) {
  if (dictJobs.has(label)) return;
  dictJobs.set(label, { phase: 'starting' });
  renderDictionaries();
  // A rejection must still clear the row's busy state.
  let r;
  try { r = await fn(); } catch (e) { r = { ok: false, error: e.message }; }
  dictJobs.delete(label);
  await refreshDictionaries();
  // An import of several archives can half-succeed.
  if (r && r.failed && r.failed.length) {
    $('dictstatus').textContent = `could not read ${r.failed.map((f) => f.file).join(', ')}`;
  } else if (r && r.ok === false && !r.cancelled) {
    $('dictstatus').textContent = 'failed: ' + r.error;
  } else {
    $('dictstatus').textContent = '';
  }
}

/** A progress bar; returns its parts so updates can write into them. */
function progressBar(p) {
  const text = document.createElement('span');
  text.className = 'pct';

  const fill = document.createElement('span');

  const bar = document.createElement('span');
  bar.className = 'bar';
  bar.appendChild(fill);

  const wrap = document.createElement('span');
  wrap.className = 'prog';
  wrap.appendChild(text);
  wrap.appendChild(bar);

  const parts = { wrap, text, fill };
  paintProgress(parts, p);
  return parts;
}

/** Update an existing bar; rebuilding it would restart its CSS animation. */
function paintProgress({ text, fill }, p) {
  const { what, pct } = progressOf(p);
  text.textContent = pct === null ? what : `${what} ${pct}%`;
  fill.className = 'fill' + (pct === null ? ' indeterminate' : '');
  fill.style.width = pct === null ? '' : pct + '%';
}

function enableBox(cfg) {
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = !!cfg.enabled;
  cb.disabled = dictJobs.has(cfg.name);
  cb.onchange = () => {
    cfg.enabled = cb.checked;
    saveDictionaryOrder();
    renderDictionaries();
  };
  return cb;
}

/**
 * Up/down priority arrows. A press swaps with the neighbour in `shown` (the
 * drawn order), which can differ from the saved list.
 */
function priorityButtons(label, shown) {
  const move = document.createElement('span');
  move.className = 'move';
  const at = shown.indexOf(label);
  for (const [glyph, delta] of [['▲', -1], ['▼', 1]]) {
    const b = document.createElement('button');
    b.textContent = glyph;
    const neighbour = shown[at + delta];
    b.disabled = dictJobs.size > 0 || neighbour === undefined;
    b.onclick = () => {
      const list = config.dictionaries;
      const i = list.findIndex((d) => d.name === label);
      const j = list.findIndex((d) => d.name === neighbour);
      if (i < 0 || j < 0) return;
      [list[i], list[j]] = [list[j], list[i]];
      saveDictionaryOrder();
      renderDictionaries();
    };
    move.appendChild(b);
  }
  return move;
}

function dictionaryDetail(entry, indexed) {
  const { label, detail, info } = entry;
  if (!info) return detail || '';
  const named = info.title && info.title !== label ? ` · ${info.title}` : '';
  // On disk but not in the index.
  const orphan = indexed ? '' : ' · not loaded — remove it and import it again';
  return `${info.kind || 'unreadable'} · ${inMB(info.size)} MB${named}${orphan}`;
}

function dictionaryRow(entry, shown) {
  const { label, name, info, catalogueId } = entry;
  const idx = config.dictionaries.findIndex((d) => d.name === label);
  const cfg = idx >= 0 ? config.dictionaries[idx] : null;
  // In the index, not merely on disk.
  const indexed = !!(info && cfg);

  const el = document.createElement('div');
  el.className = 'dict' + (cfg && !cfg.enabled ? ' off' : '')
    + (info && !cfg ? ' orphan' : '');

  const cb = indexed ? enableBox(cfg) : document.createElement('span');
  el.appendChild(cb);
  el.appendChild(indexed ? priorityButtons(label, shown)
                         : document.createElement('span'));

  // The checkbox is outside the label, so link them by id.
  const mid = document.createElement('label');
  mid.className = 'grow';
  if (indexed) {
    cb.id = 'enable-' + idx;
    mid.htmlFor = cb.id;
  }
  const txt = document.createElement('span');
  txt.innerHTML = `<div class="app">${esc(name)}</div>`
    + `<div class="title">${esc(dictionaryDetail(entry, indexed))}</div>`;
  mid.appendChild(txt);
  el.appendChild(mid);

  const job = dictJobs.get(label);
  if (job) {
    const parts = progressBar(job);
    bars.set(label, parts);
    el.appendChild(parts.wrap);
  }
  const act = document.createElement('button');
  act.disabled = !!job;
  if (info) {
    act.textContent = 'Remove';
    act.onclick = () => dictAction(label, () => window.settings.dictRemove(info.file));
  } else {
    act.textContent = 'Download';
    act.onclick = () => dictAction(label, () => window.settings.dictDownload(catalogueId));
  }
  el.appendChild(act);
  return el;
}

function group(host, title, rows, shown) {
  if (!rows.length) return;
  const h = document.createElement('p');
  h.className = 'hint group-head';
  h.textContent = title;
  host.appendChild(h);
  for (const r of rows) host.appendChild(dictionaryRow(r, shown));
}

function renderDictionaries() {
  const mine = $('dict-installed');
  const more = $('dict-more');
  mine.innerHTML = '';
  more.innerHTML = '';
  bars.clear();

  const byCatalogue = new Map(lastCatalogue.map((c) => [c.label, c]));
  // Position in the saved list; not in the index sorts last.
  const priority = (label) => {
    const i = config.dictionaries.findIndex((d) => d.name === label);
    return i >= 0 ? i : Number.MAX_SAFE_INTEGER;
  };

  const installed = lastInstalled
    .map((d) => ({
      label: d.label,
      // Prefer the catalogue's friendlier name.
      name: (byCatalogue.get(d.label) || {}).name || d.name,
      info: d,
    }))
    .sort((a, b) => priority(a.label) - priority(b.label));

  const have = new Set(lastInstalled.map((d) => d.label));
  const available = lastCatalogue
    .filter((c) => !have.has(c.label))
    .map((c) => ({ label: c.label, name: c.name, detail: c.detail, catalogueId: c.id }));

  // Installed rows in drawn (priority) order, for the arrows.
  const shown = installed.filter((r) => priority(r.label) < Number.MAX_SAFE_INTEGER)
    .map((r) => r.label);

  group(mine, 'Installed', installed, shown);
  if (!installed.length) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = 'No dictionary yet — download one below, or import a .zip you own.';
    mine.appendChild(empty);
  }
  group(more, 'Free to download', available, shown);
  if (strokesInfo) {
    const heading = document.createElement('p');
    heading.className = 'hint group-head';
    heading.textContent = 'Extras';
    more.append(heading, strokesRow(strokesInfo));
  }
}

/** Stroke order for the kanji card: a download of its own, not a dictionary. */
function strokesRow({ installed, mb, credit, job: jobKey }) {
  const row = document.createElement('div');
  row.className = 'dict';
  row.append(document.createElement('span'), document.createElement('span'));
  // Name over detail, as in the dictionary rows.
  const text = document.createElement('span');
  text.className = 'grow';
  const detail = installed ? credit : `Shown on the kanji card · ${mb} MB · ${credit}`;
  const lines = document.createElement('span');
  lines.innerHTML = '<div class="app">Kanji stroke order</div>'
    + `<div class="title">${esc(detail)}</div>`;
  text.appendChild(lines);
  row.appendChild(text);

  const job = dictJobs.get(jobKey);
  if (job) {
    const bar = progressBar(job);
    bars.set(jobKey, bar);
    row.appendChild(bar.wrap);
  }
  const button = document.createElement('button');
  button.disabled = !!job;
  button.textContent = installed ? 'Remove' : 'Download';
  button.onclick = () => dictAction(jobKey, installed
    ? () => window.settings.strokesRemove() : () => window.settings.strokesDownload());
  row.appendChild(button);
  return row;
}

// --- anki -------------------------------------------------------------------
//
// Saved as it changes. The deck list is fetched when the tab is shown.

const DEFAULT_ANKI = { enabled: false, deck: null, tags: ['yomi-overlay'], picture: true };
let ankiStatus = null;

/** Saved Anki settings, with defaults for older configs. */
function ankiConfig() {
  config.anki = { ...DEFAULT_ANKI, ...(config.anki || {}) };
  return config.anki;
}

function saveAnki() {
  report(window.settings.saveAnki(ankiConfig()));
}

function renderAnki() {
  const a = ankiConfig();
  $('anki-on').checked = !!a.enabled;
  $('anki-notes').classList.toggle('off', !a.enabled);
  $('anki-tags').value = (a.tags || []).join(' ');
  $('anki-picture').checked = a.picture !== false;
  renderAnkiStatus();
  renderDecks();
}

/** Status dot: green ready, amber missing Lapis, grey not there. */
function renderAnkiStatus() {
  const s = ankiStatus;
  let cls = 'idle', state = 'not checked yet', detail = '';
  if (s && s.running && s.model) {
    cls = 'live';
    state = 'Ready';
    const n = (s.decks || []).length;
    detail = `Lapis note type · ${n} ${n === 1 ? 'deck' : 'decks'}`;
  } else if (s && s.running) {
    cls = 'away';
    state = 'No Lapis';
    detail = 'install it below';
  } else if (s) {
    // Other failures (timeout, 403) are shown as reported.
    const refused = /not running/.test(s.error || '');
    state = refused ? 'Not running' : 'Not answering';
    detail = refused
      ? 'open Anki with AnkiConnect'
      : (s.error || '');
  }
  $('anki-dot').className = 'dot ' + cls;
  $('anki-state').textContent = state;
  $('anki-detail').textContent = detail;
}

// --- installing Lapis ---
// Offered only while Anki runs without Lapis; the row says what it will add.
const LAPIS_WHAT = 'Adds the card layout from github.com/donkuri/lapis (1.7.0). '
  + 'No decks or notes.';
let installing = false;
let installError = '';

function renderInstall() {
  const s = ankiStatus;
  const missing = !!(s && s.running && !s.model);
  $('anki-install-row').classList.toggle('hidden', !(missing || installing));
  $('anki-install-prog').classList.toggle('hidden', !installing);
  $('anki-install').disabled = installing;
  $('anki-install-text').textContent = installing
    ? 'Downloading and adding to Anki…'
    : installError ? `Not installed: ${installError}` : LAPIS_WHAT;
}

async function installLapis() {
  installing = true;
  installError = '';
  renderInstall();
  let r;
  try {
    r = await window.settings.ankiInstall();
  } catch (e) {
    r = { ok: false, error: e.message };
  }
  installing = false;
  if (!r || !r.ok) installError = (r && r.error) || 'Anki did not answer';
  await refreshAnki();
}

async function refreshAnki() {
  $('anki-state').textContent = 'checking…';
  $('anki-detail').textContent = '';
  // A rejection here is the bridge (e.g. an older main), not Anki.
  try {
    ankiStatus = await window.settings.ankiStatus();
  } catch (e) {
    ankiStatus = { running: false, error: e.message };
  }
  renderAnkiStatus();
  renderInstall();
  renderDecks();
}

// Decks are drawn as a tree from `Parent::Child` names. Folds start closed
// except on the path to the chosen deck; fold state is not saved.
const openDecks = new Set();
let openDecksSeeded = false;

/** Deck names as a tree: [{ name, path, kids }], in Anki's order. */
function deckTree(names) {
  const roots = [];
  const byPath = new Map();
  for (const path of names) {
    const parts = path.split('::');
    let level = roots, prefix = '';
    for (const part of parts) {
      prefix = prefix ? `${prefix}::${part}` : part;
      let node = byPath.get(prefix);
      if (!node) {
        node = { name: part, path: prefix, kids: [] };
        byPath.set(prefix, node);
        level.push(node);
      }
      level = node.kids;
    }
  }
  return roots;
}

/** Every proper ancestor of a deck path, nearest last. */
function ancestors(path) {
  const parts = (path || '').split('::');
  const out = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join('::'));
  return out;
}

/** One deck and its subdecks; a closed parent is marked if it holds the choice. */
function deckNode(node, chosen) {
  const el = document.createElement('div');
  el.className = 'deck-node';
  const open = openDecks.has(node.path);
  const hasKids = node.kids.length > 0;
  const chosenInside = !open && ancestors(chosen).includes(node.path);
  const row = document.createElement('div');
  row.className = 'deck' + (node.path === chosen ? ' sel' : '')
    + (chosenInside ? ' holds-sel' : '');
  row.dataset.path = node.path;
  const fold = document.createElement('button');
  fold.className = 'fold' + (hasKids ? (open ? ' open' : '') : ' leaf');
  fold.type = 'button';
  fold.title = hasKids ? (open ? 'Fold the subdecks away' : 'Show the subdecks') : '';
  fold.tabIndex = hasKids ? 0 : -1;
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = node.name;
  row.append(fold, name);
  if (hasKids && !open) {
    const count = document.createElement('span');
    count.className = 'sub';
    const n = node.kids.length;
    count.textContent = `${n} ${n === 1 ? 'subdeck' : 'subdecks'}`;
    row.append(count);
  }
  el.append(row);
  if (hasKids) {
    const kids = document.createElement('div');
    kids.className = 'deck-kids' + (open ? '' : ' hidden');
    for (const k of node.kids) kids.append(deckNode(k, chosen));
    el.append(kids);
  }
  row.onclick = () => {
    ankiConfig().deck = node.path;
    saveAnki();
    renderDecks();
  };
  if (hasKids) {
    fold.onclick = (e) => {
      e.stopPropagation();
      if (open) openDecks.delete(node.path); else openDecks.add(node.path);
      renderDecks();
    };
  }
  return el;
}

function renderDecks() {
  const host = $('decklist');
  host.innerHTML = '';
  const a = ankiConfig();
  const decks = (ankiStatus && ankiStatus.decks) || [];
  // Keep the chosen deck listed even when Anki is closed or lacks it.
  const listed = decks.slice();
  if (a.deck && !listed.includes(a.deck)) listed.push(a.deck);
  if (!openDecksSeeded) {
    for (const p of ancestors(a.deck)) openDecks.add(p);
    openDecksSeeded = true;
  }
  for (const node of deckTree(listed)) host.appendChild(deckNode(node, a.deck));
  if (!listed.length) {
    const p = document.createElement('p');
    p.className = 'hint empty';
    p.textContent = 'No decks to show — open Anki and check again.';
    host.appendChild(p);
  }
}

// --- wiring -----------------------------------------------------------------

$('anki-on').onchange = () => {
  ankiConfig().enabled = $('anki-on').checked;
  $('anki-notes').classList.toggle('off', !$('anki-on').checked);
  saveAnki();
};
$('anki-picture').onchange = () => {
  ankiConfig().picture = $('anki-picture').checked;
  saveAnki();
};
$('anki-tags').onchange = () => {
  const tags = $('anki-tags').value.split(/\s+/).filter(Boolean);
  ankiConfig().tags = tags;
  $('anki-tags').value = tags.join(' ');
  saveAnki();
};
$('anki-refresh').onclick = () => refreshAnki();
$('anki-install').onclick = () => installLapis();
// The popup's Anki marks open this window on a given tab.
window.settings.onShowTab((name) => { if (PANELS[name]) showTab(name); });
window.settings.onTargetChanged(async () => {
  config = await window.settings.getConfig();
  selected = { ...(config.target || {}) };
  renderWindows();
});

for (const id of ['mode', 'modifier', 'delay']) {
  $(id).onchange = () => { syncTriggerRows(); saveTrigger(); };
}
// Live: images are read from the archives when shown, so nothing restarts.
$('images').onchange = () => {
  config.images = $('images').checked;
  report(window.settings.saveView({ images: config.images }));
};
$('import').onclick = () => {
  const job = IMPORT + (++importSeq);
  dictAction(job, () => window.settings.dictImport(job));
};
$('close').onclick = () => window.settings.close();
$('save').onclick = () => {
  $('status').textContent = 'applying…';
  // Only the target: the other tabs save themselves.
  return report(window.settings.saveConfig({ target: selected }), 'status',
                'now watching ' + (selected.label || 'the chosen window'));
};

// Each progress event names its job. The row shows its state; the status
// line says how many are waiting.
window.settings.onDictProgress((p) => {
  const bar = bars.get(p.job);
  if (p.phase === 'done' || p.phase === 'error') {
    dictJobs.delete(p.job);
    renderDictionaries();
  } else {
    dictJobs.set(p.job, p);
    // Redraw the list only when this job has no bar yet.
    if (bar) paintProgress(bar, p);
    else renderDictionaries();
  }

  const { what, pct } = progressOf(p);
  const shown = pct === null ? '' : ` — ${pct}%`;
  if (p.phase === 'error') {
    $('dictstatus').textContent = 'failed: ' + p.message;
  } else if (p.phase === 'done') {
    $('dictstatus').textContent = 'ready — ' + (p.labels || []).join(', ');
  } else if (isImport(p.job)) {
    // An import has no row yet, so its progress goes on the status line.
    $('dictstatus').textContent = `${what}${shown}`;
  } else {
    const rest = dictJobs.size - 1;
    $('dictstatus').textContent = rest > 0 ? `${rest} more waiting` : '';
  }
});

// Poll the window list only while its tab is shown; each scan spawns a process.
setInterval(() => {
  if ($('p-window').classList.contains('on')) refreshWindows(true).catch(() => {});
}, 2000);

async function init() {
  config = await window.settings.getConfig();
  selected = { ...(config.target || {}) };
  renderTrigger();
  renderAnki();
  const asked = new window.URLSearchParams(window.location.search).get('tab');
  showTab(PANELS[asked] ? asked : 'window');
  await refreshDictionaries();
  await refreshWindows();
}

init();
