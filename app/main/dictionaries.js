// Downloads the free dictionaries, imports the user's own, and builds the index.
// Release URLs are resolved at download time: upstream rebuilds often.

const fs = require('fs');
const path = require('path');
const { fork } = require('child_process');
const { USER_DIR } = require('../paths.js');
const { DatabaseSync } = require('node:sqlite');
const {
  build, classify, freqLabel, upgradeKanji: upgradeKanjiAt, KNOWN_LABELS,
} = require('./index-builder.js');

const DICTS_DIR = path.join(USER_DIR, 'dicts');
const INDEX_PATH = path.join(USER_DIR, 'index.db');

// `file` is also the key index-builder.js uses for labels and order; don't rename.
// `mb` is the download size, shown before it starts.
const CATALOGUE = [
  {
    id: 'jitendex',
    mb: 37,
    label: 'Jitendex',
    file: 'jitendex-yomitan.zip',
    name: 'Jitendex',
    detail: 'Japanese to English. The one to start with.',
    github: { repo: 'stephenmk/stephenmk.github.io', asset: 'jitendex-yomitan.zip' },
  },
  {
    id: 'jmnedict',
    mb: 11,
    label: 'Names',
    file: 'JMnedict.zip',
    name: 'JMnedict',
    detail: 'Names of people, places and organisations.',
    github: { repo: 'yomidevs/jmdict-yomitan', asset: 'JMnedict.zip' },
  },
  {
    id: 'kanjidic',
    mb: 1,
    label: 'KANJIDIC',
    file: 'KANJIDIC_english.zip',
    name: 'KANJIDIC',
    detail: 'Readings and meanings for individual kanji.',
    github: { repo: 'yomidevs/jmdict-yomitan', asset: 'KANJIDIC_english.zip' },
  },
  {
    id: 'jpdb',
    mb: 6,
    label: 'JPDB',
    file: 'JPDB_frequency.zip',
    name: 'JPDB frequency',
    detail: 'How common a word is. Orders senses in the popup.',
    // Matched, not named: the repo keeps old versioned files beside new ones.
    // The kana variant, since entries are indexed under their reading too.
    tree: {
      repo: 'Kuuuube/yomitan-dictionaries',
      dir: 'dictionaries',
      match: /^JPDB_v[\d.]+_Frequency_Kana_\d{4}-\d{2}-\d{2}\.zip$/,
    },
  },
  {
    id: 'bccwj',
    mb: 18,
    label: 'BCCWJ',
    file: 'BCCWJ_frequency.zip',
    name: 'BCCWJ frequency',
    detail: 'Another source for how common a word is.',
    tree: {
      repo: 'Kuuuube/yomitan-dictionaries',
      dir: 'dictionaries',
      match: /^BCCWJ_SUW_LUW_combined\.zip$/,
    },
  },
];

/** Where a catalogue entry's bytes actually are, asked at download time. */
async function resolveURL(entry) {
  if (entry.url) return entry.url;
  if (entry.tree) {
    const api = `https://api.github.com/repos/${entry.tree.repo}/contents/${entry.tree.dir}`;
    const res = await fetch(api, { headers: { 'User-Agent': 'yomi-overlay' } });
    if (!res.ok) {
      throw new Error(`${entry.name}: could not find the latest version (${res.status})`);
    }
    const files = (await res.json())
      .filter((f) => entry.tree.match.test(f.name))
      .sort((a, b) => a.name.localeCompare(b.name));
    const newest = files[files.length - 1];
    if (!newest) throw new Error(`${entry.name}: nothing in ${entry.tree.dir} matches`);
    return newest.download_url;
  }
  const api = `https://api.github.com/repos/${entry.github.repo}/releases/latest`;
  const res = await fetch(api, { headers: { 'User-Agent': 'yomi-overlay' } });
  if (!res.ok) {
    throw new Error(`${entry.name}: could not find the latest version (${res.status})`);
  }
  const data = await res.json();
  const asset = (data.assets || []).find((a) => a.name === entry.github.asset);
  if (!asset) {
    throw new Error(`${entry.github.asset} is not in release ${data.tag_name}`);
  }
  return asset.browser_download_url;
}

/** Dictionaries present on this machine, with what the index made of them. */
function installed() {
  if (!fs.existsSync(DICTS_DIR)) return [];
  return fs.readdirSync(DICTS_DIR)
    .filter((n) => n.toLowerCase().endsWith('.zip'))
    .sort()
    .map((file) => {
      const info = classify(path.join(DICTS_DIR, file));
      const label = labelOf(file, info.kind, info.title);
      const cat = CATALOGUE.find((c) => c.label === label);
      return {
        file,
        // The index's name for it: priority list, manifest and pruning all key on this.
        label,
        name: cat ? cat.name : label,
        // The archive's own title: identifies the same dictionary under any filename.
        title: info.title || '',
        kind: info.kind,
        size: fs.statSync(path.join(DICTS_DIR, file)).size,
      };
    });
}

/** The catalogue, marked up with what is already here. */
function catalogue() {
  // By label: upstream filenames carry a version.
  const have = new Set(installed().map((d) => d.label));
  return CATALOGUE.map((c) => ({
    id: c.id, name: c.name, detail: c.detail, file: c.file, label: c.label,
    installed: have.has(c.label),
  }));
}

/** Fetch one entry via a .part file, so an interrupted download leaves nothing. */
async function download(id, onProgress = () => {}) {
  const entry = CATALOGUE.find((c) => c.id === id);
  if (!entry) throw new Error(`unknown dictionary: ${id}`);
  fs.mkdirSync(DICTS_DIR, { recursive: true });
  const dest = path.join(DICTS_DIR, entry.file);
  const part = dest + '.part';

  const url = await resolveURL(entry);
  const res = await fetch(url, { headers: { 'User-Agent': 'yomi-overlay' } });
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;

  let got = 0;
  const out = fs.createWriteStream(part);
  // A failed stream never emits 'drain', so listen for errors too.
  let failed = null;
  out.on('error', (e) => { failed = e; });
  try {
    for await (const chunk of res.body) {
      if (failed) throw failed;
      got += chunk.length;
      if (!out.write(chunk)) {
        await new Promise((resolve, reject) => {
          const onError = (e) => { out.off('drain', onDrain); reject(e); };
          const onDrain = () => { out.off('error', onError); resolve(); };
          out.once('drain', onDrain);
          out.once('error', onError);
        });
      }
      onProgress({ name: entry.name, got, total });
    }
    if (failed) throw failed;
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  } catch (e) {
    out.destroy();
    fs.rmSync(part, { force: true });
    throw e;
  }

  // Reject anything that is not a dictionary, e.g. a saved 404 page.
  const info = classify(part);
  if (!info.kind) {
    fs.rmSync(part, { force: true });
    throw new Error(`${entry.name}: downloaded file is not a Yomitan dictionary`);
  }
  fs.renameSync(part, dest);
  // The download replaces any copy of the same dictionary imported under another name.
  const replaced = dropDuplicates(info.title, entry.file);
  return { file: entry.file, kind: info.kind, size: got, replaced };
}

// Drop an installed copy of the same dictionary under another filename.
// Matched on the index.json title only.
function dropDuplicates(title, keepFile) {
  if (!title) return [];
  const dropped = [];
  for (const d of installed()) {
    if (d.file !== keepFile && d.title && d.title === title) {
      fs.rmSync(path.join(DICTS_DIR, d.file), { force: true });
      dropped.push(d.file);
    }
  }
  return dropped;
}

// Import several archives; a bad one is reported by name and does not stop the rest.
function importFiles(sources) {
  const added = [];
  const failed = [];
  for (const src of sources) {
    try { added.push(importFile(src)); }
    catch (e) { failed.push({ file: path.basename(src), error: e.message }); }
  }
  return { added, failed };
}

function importFile(src) {
  const info = classify(src);
  if (!info.kind) throw new Error('not a Yomitan dictionary archive');
  fs.mkdirSync(DICTS_DIR, { recursive: true });
  const file = path.basename(src);
  // Copy then rename: a failed copy must not delete an installed dictionary.
  const part = path.join(DICTS_DIR, file + '.part');
  try {
    fs.copyFileSync(src, part);
    fs.renameSync(part, path.join(DICTS_DIR, file));
  } finally { fs.rmSync(part, { force: true }); }
  const replaced = dropDuplicates(info.title, file);
  return { file, kind: info.kind, title: info.title, replaced };
}

/** Forget a dictionary. The index still holds it until it is pruned. */
function remove(file) {
  // basename, so a crafted name cannot reach outside the dictionaries folder.
  const target = path.join(DICTS_DIR, path.basename(file));
  if (!fs.existsSync(target)) throw new Error(`no such dictionary: ${file}`);
  fs.rmSync(target);
}

/** What the index calls a dictionary, derived the same way the build did. */
function labelOf(file, kind, title) {
  if (kind === 'freq' || kind === 'pitch') return freqLabel(file);
  return KNOWN_LABELS[file] || title || file.replace(/\.zip$/i, '');
}

/** What the dictionaries among `sources`, files still to import, will be called. */
function namesOf(sources) {
  return sources.flatMap((src) => {
    const { kind, title } = classify(src);
    return kind ? [labelOf(path.basename(src), kind, title)] : [];
  });
}

/** Can this index have one dictionary deleted out of it, or must it be rebuilt? */
function hasTable(db, name) {
  const sql = "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?";
  return !!db.prepare(sql).get(name);
}

function prunable(db) {
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  return cols('kanji').includes('dict') && cols('pitch').includes('dict')
    && cols('terms').includes('dict');
}

// Delete one dictionary's rows instead of rebuilding (seconds vs ~80 s).
// An index without dict columns can't be pruned; the caller rebuilds instead.
function prune(label, onProgress = () => {}) {
  if (!fs.existsSync(INDEX_PATH)) return { pruned: false, reason: 'no index' };
  // The lookup connection may hold a lock briefly; waiting beats an ~80 s rebuild.
  const db = new DatabaseSync(INDEX_PATH, { timeout: 5000 });
  try {
    if (!prunable(db)) return { pruned: false, reason: 'index predates per-dictionary rows' };
    onProgress({ phase: 'pruning', step: 'entries', done: 0, total: 3 });
    db.exec('BEGIN');
    db.prepare('DELETE FROM terms WHERE dict = ?').run(label);
    db.prepare('DELETE FROM kanji WHERE dict = ?').run(label);
    if (hasTable(db, 'kanji_tags')) {
      db.prepare('DELETE FROM kanji_tags WHERE dict = ?').run(label);
    }
    db.prepare('DELETE FROM pitch WHERE dict = ?').run(label);
    db.prepare('DELETE FROM freq  WHERE source = ?').run(label);
    db.exec('COMMIT');

    onProgress({ phase: 'pruning', step: 'glossaries', done: 1, total: 3 });
    db.exec('BEGIN');
    db.exec('DELETE FROM glosses WHERE NOT EXISTS'
            + ' (SELECT 1 FROM terms WHERE terms.gloss = glosses.id)');
    db.exec('COMMIT');

    onProgress({ phase: 'pruning', step: 'reclaiming space', done: 2, total: 3 });
    const left = db.prepare('SELECT COUNT(*) AS n FROM terms').get().n;
    const any = left
      + db.prepare('SELECT COUNT(*) AS n FROM kanji').get().n
      + db.prepare('SELECT COUNT(*) AS n FROM pitch').get().n
      + db.prepare('SELECT COUNT(*) AS n FROM freq').get().n;
    // Deleting rows does not shrink the file.
    if (any) db.exec('VACUUM');
    db.close();
    if (!any) fs.rmSync(INDEX_PATH, { force: true });
    // Written here in the worker: its terms scan would block the main process ~250 ms.
    return { pruned: true, rows: left, emptied: !any, labels: writeManifest() };
  } finally {
    try { db.close(); } catch { /* closed above on the success path */ }
  }
}

/** The manifest, rewritten from what is still installed and still indexed. */
function writeManifest() {
  const labels = [];
  if (fs.existsSync(INDEX_PATH)) {
    const db = new DatabaseSync(INDEX_PATH, { readOnly: true });
    try {
      // Build order is the popup's sense priority, and rowid preserves it.
      for (const r of db.prepare(
        'SELECT dict, MIN(rowid) AS first FROM terms GROUP BY dict ORDER BY first').all()) {
        if (r.dict) labels.push(r.dict);
      }
      for (const sql of ['SELECT DISTINCT dict FROM kanji',
                         'SELECT DISTINCT dict FROM pitch',
                         'SELECT DISTINCT source AS dict FROM freq']) {
        for (const r of db.prepare(sql).all()) {
          if (r.dict && !labels.includes(r.dict)) labels.push(r.dict);
        }
      }
    } finally { db.close(); }
  }
  fs.mkdirSync(path.dirname(INDEX_PATH), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(INDEX_PATH), 'dictionaries.json'),
                   JSON.stringify(labels, null, 2) + '\n');
  return labels;
}

/** Nothing installed: no index, and a manifest that says so. */
function emptyIndex() {
  fs.rmSync(INDEX_PATH, { force: true });
  // build() normally writes the manifest; with nothing to build, write it here.
  writeManifest();
  return { labels: [], rows: 0, keys: 0, glosses: 0, counts: {}, skipped: [] };
}

function rebuild(onProgress = () => {}) {
  if (!installed().length) return emptyIndex();
  return build(DICTS_DIR, INDEX_PATH, onProgress);
}

// Run a build or prune in a child process so the overlay stays responsive.
// ELECTRON_RUN_AS_NODE reuses the app binary as Node.
function inWorker(message, onProgress) {
  return new Promise((resolve, reject) => {
    const child = fork(require.resolve('./index-build-worker.js'), [], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let settled = false;
    const finish = (fn, arg) => { if (!settled) { settled = true; fn(arg); } };
    child.on('message', (m) => {
      if (m.type === 'progress') onProgress(m);
      else if (m.type === 'done') finish(resolve, m.result);
      else if (m.type === 'error') finish(reject, new Error(m.message));
    });
    child.on('error', (e) => finish(reject, e));
    child.on('exit', (code) => {
      finish(reject, new Error(`indexing stopped before finishing (code ${code})`));
    });
    child.send(message);
  });
}

function rebuildAsync(onProgress = () => {}) {
  if (!installed().length) return Promise.resolve(emptyIndex());
  return inWorker({ type: 'build', dictsDir: DICTS_DIR, outPath: INDEX_PATH },
                  onProgress);
}

function pruneAsync(label, onProgress = () => {}) {
  return inWorker({ type: 'prune', label }, onProgress);
}

/** Bring an older index's kanji tables up to date; true if it did. */
function upgradeKanji() {
  return upgradeKanjiAt(DICTS_DIR, INDEX_PATH);
}

module.exports = {
  upgradeKanji,
  importFiles, namesOf,
  CATALOGUE, catalogue, installed, download, importFile, remove, rebuild,
  rebuildAsync, pruneAsync, prune, labelOf, writeManifest, dropDuplicates,
  DICTS_DIR, INDEX_PATH,
};
