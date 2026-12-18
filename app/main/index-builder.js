// Builds the SQLite lookup index from Yomitan dictionary archives.
// Glossaries are stored as structured JSON and rendered at display time.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { DatabaseSync } = require('node:sqlite');
const zip = require('./zip.js');

// Known dictionaries in popup priority order; anything else is appended.
const KNOWN_ORDER = [
  'jitendex-yomitan.zip', 'mono-sankoku8.zip', 'mono-meikyo2.zip',
  'mono-oukoku11.zip', 'mono-jitsuyou.zip', 'gram-dojg.zip', 'gram-donna.zip',
  'kty-ja-ja.zip', 'JMnedict.zip', 'KANJIDIC_english.zip',
];
const KNOWN_LABELS = {
  'jitendex-yomitan.zip': 'Jitendex',
  'JMnedict.zip': 'Names',
  'mono-sankoku8.zip': '三省堂',
  'mono-meikyo2.zip': '明鏡',
  'mono-oukoku11.zip': '旺文社',
  'mono-jitsuyou.zip': '実用',
  'gram-dojg.zip': 'DOJG',
  'gram-donna.zip': 'どんなとき',
  'kty-ja-ja.zip': 'Wiktionary',
  'KANJIDIC_english.zip': 'KANJIDIC',
};

// One row per character per kanji dictionary. stats is the bank's JSON object;
// kanji_tags holds each dictionary's names for its tags and stats.
const KANJI_SCHEMA = `
  CREATE TABLE kanji (char TEXT, on_yomi TEXT, kun_yomi TEXT, meanings TEXT,
                      dict TEXT, tags TEXT, stats TEXT);
  CREATE TABLE kanji_tags (dict TEXT, name TEXT, category TEXT, notes TEXT, ord INT);
`;

// Glossaries live in their own table, deflated and deduplicated: each entry is
// indexed under both surface form and reading, which doubled them on the row.
const SCHEMA = `
  PRAGMA journal_mode = OFF;
  PRAGMA synchronous = OFF;
  CREATE TABLE glosses (id INTEGER PRIMARY KEY, h TEXT UNIQUE, blob BLOB);
  CREATE TABLE terms (key TEXT, reading TEXT, gloss INT, score INT, dict TEXT);
  CREATE TABLE freq  (term TEXT, source TEXT, value INT);
  -- A dict column on every table, so a dictionary can be removed by deleting
  -- its rows instead of rebuilding the whole index. kanji and pitch had no
  -- such column, which is why removing anything used to cost a full rebuild.
  CREATE TABLE pitch (term TEXT, reading TEXT, position INT, dict TEXT);
` + KANJI_SCHEMA;

/** The `dict`/`source` name; frequency and pitch files carry versions, so use the prefix. */
function freqLabel(file) {
  return file.replace(/\.zip$/i, '').split('_')[0];
}

/** Bank files of a kind, in archive order. */
function banks(archive, prefix) {
  return archive.names().filter((name) => name.startsWith(prefix)).sort();
}

/** What kind of dictionary an archive is, and what it calls itself. */
function classify(zipPath) {
  let archive;
  try {
    archive = zip.open(zipPath);
  } catch (e) {
    return { kind: null, title: '', error: e.message };
  }
  // Always closed here: installed() classifies every archive on each settings render.
  try {
    return describe(archive);
  } finally {
    archive.close();
  }
}

/** What an opened archive is, judged by the banks it holds. */
function describe(archive) {
  let title = '';
  // No index.json is not fatal: the banks say what the archive is.
  try {
    title = String(archive.readJSON('index.json').title || '').trim();
  } catch { /* no index.json */ }
  // The bank count is returned so progress can be reported per bank.
  const kanjiBanks = banks(archive, 'kanji_bank');
  if (kanjiBanks.length) return { kind: 'kanji', title, banks: kanjiBanks.length };
  const termBanks = banks(archive, 'term_bank');
  if (termBanks.length) return { kind: 'term', title, banks: termBanks.length };
  const metaBanks = banks(archive, 'term_meta_bank');
  if (metaBanks.length) {
    // The kind is each record's second field. Read only a prefix (full read ~900 ms)
    // and search for the tag, since a prefix is not valid JSON.
    const head = archive.readPrefix(metaBanks[0], 64 * 1024).toString('utf8');
    const pitchAt = head.indexOf('"pitch"');
    const freqAt = head.indexOf('"freq"');
    const bankCount = metaBanks.length;
    if (pitchAt >= 0 && (freqAt < 0 || pitchAt < freqAt)) {
      return { kind: 'pitch', title, banks: bankCount };
    }
    if (freqAt >= 0) return { kind: 'freq', title, banks: bankCount };
  }
  return { kind: null, title };
}

/** Every archive in `dir`, grouped by kind, known ones first and in order. */
function discover(dir) {
  const present = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((name) => name.toLowerCase().endsWith('.zip')).sort()
    : [];
  const ordered = [
    ...KNOWN_ORDER.filter((name) => present.includes(name)),
    ...present.filter((name) => !KNOWN_ORDER.includes(name)),
  ];
  const found = { term: [], kanji: [], pitch: [], freq: [], skipped: [] };
  const labels = new Map();
  const banked = new Map();
  for (const name of ordered) {
    const { kind, title, banks: bankCount, error } = classify(path.join(dir, name));
    if (!kind) {
      found.skipped.push({ name, why: error || 'no recognisable banks' });
      continue;
    }
    labels.set(name, KNOWN_LABELS[name] || title || name.replace(/\.zip$/i, ''));
    banked.set(name, bankCount || 1);
    found[kind].push(name);
  }
  return { ...found, labels, banks: banked };
}

// Stores the glossary as-is, indexed under both surface form and reading.
function loadTerms(zipPath, db, dict, insert, glossary, onBank = () => {}) {
  const archive = zip.open(zipPath);
  try {
    return readTerms(archive, dict, insert, glossary, onBank);
  } finally {
    archive.close();
  }
}

/** Term banks: [expression, reading, tags, rules, score, glossary, ...]. */
function readTerms(archive, dict, insert, glossary, onBank) {
  let entries = 0;
  for (const bank of banks(archive, 'term_bank')) {
    for (const entry of archive.readJSON(bank)) {
      if (!Array.isArray(entry) || entry.length < 6) continue;
      const [expression, reading, , , score, gloss] = entry;
      const id = glossary.id(JSON.stringify(gloss));
      for (const key of new Set([expression, reading])) {
        if (key) insert.run(String(key), String(reading || ''), id, score || 0, dict);
      }
      entries++;
    }
    onBank();
  }
  return entries;
}

// One id per distinct glossary, keyed by SHA-1 so the JSON need not be held in memory.
function glossaryTable(db) {
  const insert = db.prepare('INSERT INTO glosses (h, blob) VALUES (?,?)');
  const seen = new Map();
  let next = 1;
  return {
    id(json) {
      const h = crypto.createHash('sha1').update(json).digest('base64');
      const known = seen.get(h);
      if (known !== undefined) return known;
      const id = next++;
      insert.run(h, zlib.deflateSync(Buffer.from(json, 'utf8'), { level: 6 }));
      seen.set(h, id);
      return id;
    },
    get size() { return seen.size; },
  };
}

/** KANJIDIC banks: [character, onyomi, kunyomi, tags, meanings, stats]. */
function loadKanji(zipPath, inserts, dict, onBank = () => {}) {
  const archive = zip.open(zipPath);
  try {
    return readKanji(archive, inserts, dict, onBank);
  } finally {
    archive.close();
  }
}

function readKanji(archive, inserts, dict, onBank) {
  let count = 0;
  for (const bank of banks(archive, 'kanji_bank')) {
    for (const entry of archive.readJSON(bank)) {
      if (!Array.isArray(entry) || entry.length < 5 || !entry[0]) continue;
      const [character, onyomi, kunyomi, tags, meanings, stats] = entry;
      const isObject = stats && typeof stats === 'object' && !Array.isArray(stats);
      inserts.kanji.run(String(character), String(onyomi || ''), String(kunyomi || ''),
                        JSON.stringify(meanings || []), dict, String(tags || ''),
                        JSON.stringify(isObject ? stats : {}));
      count++;
    }
    onBank();
  }
  readKanjiTags(archive, inserts.tag, dict);
  return count;
}

/** Tag banks: [name, category, order, notes, score]. Labels for a kanji card. */
function readKanjiTags(archive, insert, dict) {
  for (const bank of banks(archive, 'tag_bank')) {
    for (const tag of archive.readJSON(bank)) {
      if (!Array.isArray(tag) || !tag[0]) continue;
      const [name, category, order, notes] = tag;
      insert.run(dict, String(name), String(category || ''), String(notes || ''),
                 Number.isFinite(order) ? order : 0);
    }
  }
}

/** Load every kanji dictionary in `sources`; returns entries per archive. */
function loadAllKanji(db, dictsDir, sources, opts = {}) {
  const { onStart = () => {}, tick = () => () => {} } = opts;
  const inserts = {
    kanji: db.prepare('INSERT INTO kanji VALUES (?,?,?,?,?,?,?)'),
    tag: db.prepare('INSERT INTO kanji_tags VALUES (?,?,?,?,?)'),
  };
  const counts = {};
  for (const name of sources.kanji) {
    onStart(name);
    // A savepoint, so this also works inside the upgrade's own transaction.
    db.exec('SAVEPOINT kanji');
    counts[name] = loadKanji(path.join(dictsDir, name), inserts, sources.labels.get(name),
                             tick(name));
    db.exec('RELEASE kanji');
  }
  db.exec('CREATE INDEX idx_kanji_char ON kanji(char)');
  return counts;
}

// Reload only the kanji tables of an index built before they held stats.
// Takes well under a second, so an app update needs no full rebuild.
function upgradeKanji(dictsDir, indexPath) {
  if (!fs.existsSync(indexPath)) return false;
  const db = new DatabaseSync(indexPath, { timeout: 5000 });
  try {
    const columns = db.prepare('PRAGMA table_info(kanji)').all().map((column) => column.name);
    if (columns.includes('stats')) return false;
    const sources = discover(dictsDir);
    // All or nothing: a half-done upgrade would look finished and never run again.
    db.exec('BEGIN');
    db.exec('DROP TABLE IF EXISTS kanji');
    db.exec('DROP TABLE IF EXISTS kanji_tags');
    db.exec(KANJI_SCHEMA);
    loadAllKanji(db, dictsDir, sources);
    db.exec('COMMIT');
    return true;
  } finally {
    db.close();
  }
}

/** NHK banks: [term, "pitch", {reading, pitches:[{position}]}]. */
function loadPitch(zipPath, db, insert, dict, onBank = () => {}) {
  const archive = zip.open(zipPath);
  try {
    return readPitch(archive, insert, dict, onBank);
  } finally {
    archive.close();
  }
}

function readPitch(archive, insert, dict, onBank) {
  let count = 0;
  for (const bank of banks(archive, 'term_meta_bank')) {
    for (const entry of archive.readJSON(bank)) {
      if (!Array.isArray(entry) || entry.length < 3) continue;
      const [term, kind, data] = entry;
      if (kind !== 'pitch' || !data || typeof data !== 'object') continue;
      for (const accent of data.pitches || []) {
        if (!Number.isInteger(accent.position)) continue;
        insert.run(String(term), String(data.reading || ''), accent.position, dict);
        count++;
      }
    }
    onBank();
  }
  return count;
}

/** Frequency banks. Lowest value wins — these are ranks, not counts. */
function loadFreq(zipPath, onBank = () => {}) {
  const archive = zip.open(zipPath);
  try {
    return readFreq(archive, onBank);
  } finally {
    archive.close();
  }
}

/** The rank in a freq record: a number, {value}, {frequency}, or {frequency: {value}}. */
function rankOf(data) {
  let rank = data;
  if (rank && typeof rank === 'object') {
    rank = rank.value ?? rank.frequency;
    if (rank && typeof rank === 'object') rank = rank.value;
  }
  return Number.isInteger(rank) ? rank : null;
}

function readFreq(archive, onBank) {
  const freq = new Map();
  for (const bank of banks(archive, 'term_meta_bank')) {
    for (const entry of archive.readJSON(bank)) {
      if (!Array.isArray(entry) || entry.length < 3) continue;
      const [term, kind, data] = entry;
      const rank = kind === 'freq' ? rankOf(data) : null;
      if (rank === null) continue;
      const best = freq.get(term);
      if (best === undefined || rank < best) freq.set(term, rank);
    }
    onBank();
  }
  return freq;
}

// Full rebuild into a temp file; frequency ordering is global, so no merging.
function build(dictsDir, outPath, onProgress = () => {}) {
  const tmp = outPath + '.building';
  fs.rmSync(tmp, { force: true });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  try {
    return buildInto(tmp, dictsDir, outPath, onProgress);
  } finally {
    // Never leave a half-built index behind, e.g. after the disk filled up.
    for (const left of [tmp, tmp + '-journal']) fs.rmSync(left, { force: true });
  }
}

function buildInto(tmp, dictsDir, outPath, onProgress) {
  const sources = discover(dictsDir);

  const db = new DatabaseSync(tmp);
  db.exec(SCHEMA);
  const labels = [];
  const counts = {};

  const glossary = glossaryTable(db);
  const insTerm = db.prepare('INSERT INTO terms VALUES (?,?,?,?,?)');
  const insPitch = db.prepare('INSERT INTO pitch VALUES (?,?,?,?)');
  const insFreq = db.prepare('INSERT INTO freq VALUES (?,?,?)');

  // Progress is counted in bank files, so a single dictionary still shows progress.
  const banked = sources.banks || new Map();
  const all = [...sources.term, ...sources.kanji, ...sources.pitch, ...sources.freq];
  const total = all.reduce((sum, name) => sum + (banked.get(name) || 1), 0);
  let done = 0;
  // `done` counts finished banks, so the first report is 0 of the total.
  const tick = (name) => () => onProgress({ name, done: ++done, total });
  const step = (name) => onProgress({ name, done, total });

  for (const name of sources.term) {
    step(name);
    const label = sources.labels.get(name);
    db.exec('BEGIN');
    counts[name] = loadTerms(path.join(dictsDir, name), db, label, insTerm,
                             glossary, tick(name));
    db.exec('COMMIT');
    if (counts[name]) labels.push(label);
  }
  const kanjiCounts = loadAllKanji(db, dictsDir, sources, { onStart: step, tick });
  for (const name of sources.kanji) {
    counts[name] = kanjiCounts[name];
    if (counts[name]) labels.push(sources.labels.get(name));
  }
  for (const name of sources.pitch) {
    step(name);
    const label = freqLabel(name);
    db.exec('BEGIN');
    counts[name] = loadPitch(path.join(dictsDir, name), db, insPitch, label,
                             tick(name));
    db.exec('COMMIT');
    // Listed so it shows in settings and can be removed, though it adds no senses.
    if (counts[name]) labels.push(label);
  }
  for (const name of sources.freq) {
    step(name);
    const freq = loadFreq(path.join(dictsDir, name), tick(name));
    const label = freqLabel(name);
    db.exec('BEGIN');
    for (const [term, value] of freq) insFreq.run(String(term), label, value);
    db.exec('COMMIT');
    counts[name] = freq.size;
    if (freq.size) labels.push(label);
  }

  onProgress({ name: 'building index', done: total, total });
  db.exec('CREATE INDEX idx_terms_key ON terms(key)');
  // Speeds up the orphan-glossary delete when pruning (~4.2 s -> 1.7 s).
  db.exec('CREATE INDEX idx_terms_gloss ON terms(gloss)');
  db.exec('CREATE INDEX idx_freq_term ON freq(term)');
  db.exec('CREATE INDEX idx_pitch_term ON pitch(term)');
  const glosses = glossary.size;
  const rows = db.prepare('SELECT COUNT(*) AS count FROM terms').get().count;
  const keys = db.prepare('SELECT COUNT(DISTINCT key) AS count FROM terms').get().count;
  db.exec('VACUUM');
  db.close();

  // Renamed only once complete, so a failed build never replaces a working index.
  fs.renameSync(tmp, outPath);
  fs.writeFileSync(path.join(path.dirname(outPath), 'dictionaries.json'),
                   JSON.stringify(labels, null, 2) + '\n');
  return { labels, counts, rows, keys, glosses, skipped: sources.skipped };
}

module.exports = { build, discover, classify, freqLabel, upgradeKanji, KNOWN_LABELS };
