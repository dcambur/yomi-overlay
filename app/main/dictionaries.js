// Getting dictionaries onto the machine, and turning them into an index.
//
// Two ways in, because there are two kinds of dictionary. The freely licensed
// ones are fetched here by name so nobody has to go and find them; the ones a
// user owns — 三省堂, 明鏡, DOJG — can never ship with the app or be offered for
// download, so those arrive as a file the user already has.
//
// The catalogue mirrors what Yomitan itself recommends (yomitan.wiki/dictionaries),
// checked rather than assumed: Jitendex from stephenmk, JMnedict and KANJIDIC
// from the jmdict-yomitan daily builds, the two frequency lists from Kuuuube.
// Release URLs are resolved when asked rather than pinned, because
// jmdict-yomitan rebuilds daily and a pinned link goes stale within a week.

const fs = require('fs');
const path = require('path');
const { fork } = require('child_process');
const { USER_DIR } = require('../paths.js');
const { DatabaseSync } = require('node:sqlite');
const { build, classify, freqLabel, KNOWN_LABELS } = require('./index-builder.js');

const DICTS_DIR = path.join(USER_DIR, 'dicts');
const INDEX_PATH = path.join(USER_DIR, 'index.db');

/**
 * What can be fetched, in the order it should be offered.
 *
 * `file` is the name it lands under, which is also what index-builder.js keys
 * its display labels and priority order off — so these must not be renamed
 * casually. `mb` is the download's size, for saying so before it starts.
 */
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
    // Matched rather than named. This repository publishes versioned
    // filenames and keeps the old ones beside the new, so a pinned name
    // silently keeps fetching a stale build — v2.1 is still sitting next to
    // v2.2 today. The kana variant, because entries are indexed under their
    // reading as well as their surface form.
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
        // The name the INDEX uses. Everything that has to line up — the
        // priority list, the manifest, removing the right rows — lines up on
        // this and not on the filename or the archive's own title. Keying the
        // settings list on the title instead showed 明鏡 twice: once as 明鏡
        // from the manifest and once as 明鏡国語辞典　第二版 from the archive.
        label,
        name: cat ? cat.name : label,
        // What the archive calls itself: how two files are recognised as the
        // same dictionary whatever they were named on disk.
        title: info.title || '',
        kind: info.kind,
        size: fs.statSync(path.join(DICTS_DIR, file)).size,
      };
    });
}

/** The catalogue, marked up with what is already here. */
function catalogue() {
  // By label, not by filename: these are fetched under whatever name the
  // upstream release uses, and a frequency list carries its version in it.
  const have = new Set(installed().map((d) => d.label));
  return CATALOGUE.map((c) => ({
    id: c.id, name: c.name, detail: c.detail, file: c.file, label: c.label,
    installed: have.has(c.label),
  }));
}

/**
 * Fetch one catalogue entry. Written to a partial file and renamed, so an
 * interrupted download cannot leave something that looks like a dictionary.
 */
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
  // A stream that fails instead of draining (disk full, the .part removed)
  // never emits 'drain'; waiting for that alone parked every later job
  // behind this one for ever.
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

  // Only a real dictionary earns the name. A 404 page saved as a zip would
  // otherwise sit in dicts/ and be reported as a broken import forever.
  const info = classify(part);
  if (!info.kind) {
    fs.rmSync(part, { force: true });
    throw new Error(`${entry.name}: downloaded file is not a Yomitan dictionary`);
  }
  fs.renameSync(part, dest);
  // The same dictionary may already be here under whatever name it was
  // imported as; the download is the one that stays.
  const replaced = dropDuplicates(info.title, entry.file);
  return { file: entry.file, kind: info.kind, size: got, replaced };
}

/**
 * Drop an already-installed copy of the same dictionary under another name.
 *
 * A Yomitan archive names itself in index.json, and that is its identity —
 * importing `jitendex.zip` when `jitendex-yomitan.zip` is already here is the
 * same dictionary twice, not two dictionaries. Left alone it is indexed twice
 * under two labels and every sense appears twice in the popup. Importing a
 * newer build of something you already have is the common case, so replacing
 * is what someone means.
 *
 * Matched on title only, never on filename: the file it is being imported from
 * is usually named nothing like the one already installed.
 */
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

/** Take a dictionary the user already has. Same validation as a download. */
/**
 * Import several archives, and say what happened to each.
 *
 * The file picker allows a multi-selection, so this is the normal case, not a
 * corner: someone points at a folder of downloads and takes the lot. That
 * makes one of them not being a dictionary the normal case too.
 *
 * It does NOT stop at the first bad one. Stopping left the archives already
 * copied sitting in dicts/ and out of the index — the settings window lists a
 * row per archive, so they showed up installed, offered a Remove button, and
 * answered nothing. Every readable archive goes in; the rest are reported by
 * name so the window can say which.
 */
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
  // Renamed into place: a copy that fails part-way (disk full) deletes its
  // destination, which can be the dictionary already installed.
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
function prunable(db) {
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  return cols('kanji').includes('dict') && cols('pitch').includes('dict')
    && cols('terms').includes('dict');
}

/**
 * Delete one dictionary's rows instead of rebuilding the index around it.
 *
 * Removing used to cost a full rebuild — ~80 seconds on twelve dictionaries —
 * justified by frequency ordering being global. That was wrong: frequency rows
 * carry the source they came from, so deleting one dictionary cannot disturb
 * another's ranking. Nothing is recomputed across dictionaries, so nothing has
 * to be rebuilt. Measured on a 2-million-row index: 930 ms to delete the terms
 * and 1,665 ms to drop the glossaries left with nothing pointing at them,
 * against ~80,000 ms.
 *
 * An index built before the dict columns existed cannot be pruned, and says so
 * rather than deleting the wrong rows; the caller rebuilds instead.
 */
function prune(label, onProgress = () => {}) {
  if (!fs.existsSync(INDEX_PATH)) return { pruned: false, reason: 'no index' };
  // The main process's lookup connection may be mid-statement when this
  // commits. It lets go within milliseconds, and this runs in the index
  // worker, where waiting costs nothing — failing costs the ~80 s rebuild.
  const db = new DatabaseSync(INDEX_PATH, { timeout: 5000 });
  try {
    if (!prunable(db)) return { pruned: false, reason: 'index predates per-dictionary rows' };
    onProgress({ phase: 'pruning', step: 'entries', done: 0, total: 3 });
    db.exec('BEGIN');
    db.prepare('DELETE FROM terms WHERE dict = ?').run(label);
    db.prepare('DELETE FROM kanji WHERE dict = ?').run(label);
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
    // Deleting rows does not give the pages back, so an index that has had a
    // dictionary taken out of it keeps the size it had with the dictionary in
    // it. Removing everything left a 448 MB file that answered nothing.
    if (any) db.exec('VACUUM');
    db.close();
    if (!any) fs.rmSync(INDEX_PATH, { force: true });
    // Here, not after: this runs in the index worker, and the manifest's scan
    // of the terms table held the main process — overlay included — for
    // ~250 ms on a 0.9 M-row index (measured).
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

/**
 * Rebuild the index from everything installed.
 *
 * Always everything, never an increment: frequency ordering is global, so
 * adding one dictionary changes how senses from the others rank.
 */
/** Nothing installed: no index, and a manifest that says so. */
function emptyIndex() {
  fs.rmSync(INDEX_PATH, { force: true });
  // build() writes the manifest as part of building; with nothing to build
  // it has to be written here, or the settings list and the tray keep naming
  // the dictionaries that were just removed.
  writeManifest();
  return { labels: [], rows: 0, keys: 0, glosses: 0, counts: {}, skipped: [] };
}

function rebuild(onProgress = () => {}) {
  if (!installed().length) return emptyIndex();
  return build(DICTS_DIR, INDEX_PATH, onProgress);
}

/**
 * Run a build or a prune off the main process.
 *
 * The synchronous versions are fine for a script and wrong for an app. A build
 * is ~80 seconds on a full set and a prune a few, and the main process is what
 * draws the overlay over whatever the user is reading — so either one freezes
 * it, and a progress message cannot be painted by a process that is busy
 * producing it. Forked as the same binary through ELECTRON_RUN_AS_NODE, so
 * there is no second Node to depend on.
 */
function inWorker(message, onProgress) {
  return new Promise((resolve, reject) => {
    // require.resolve, not a path built from __dirname: one file knows the
    // layout (CONVENTIONS), and the module system already knows where its own
    // sibling lives.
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

module.exports = {
  importFiles, namesOf,
  CATALOGUE, catalogue, installed, download, importFile, remove, rebuild,
  rebuildAsync, pruneAsync, prune, labelOf, writeManifest, dropDuplicates,
  DICTS_DIR, INDEX_PATH,
};
