// Builds the lookup store: every dictionary archive imported by yomi-dict
// (hoshidicts) into a folder of its own, with a manifest that names them.

const fs = require('fs');
const path = require('path');
const zip = require('./zip.js');
const store = require('./dict-store.js');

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

/** A kanji dictionary's tag bank: [name, category, order, notes, score]. */
function readKanjiTags(zipPath) {
  const archive = zip.open(zipPath);
  try {
    const tags = [];
    for (const bank of banks(archive, 'tag_bank')) {
      for (const tag of archive.readJSON(bank)) {
        if (!Array.isArray(tag) || !tag[0]) continue;
        const [name, category, order, notes] = tag;
        tags.push({ name: String(name), category: String(category || ''),
                    notes: String(notes || ''), order: Number.isFinite(order) ? order : 0 });
      }
    }
    return tags;
  } finally {
    archive.close();
  }
}

// A full build into a sibling folder, swapped in only once complete, so a
// failed build never replaces a working store.
function build(dictsDir, storeDir, onProgress = () => {}) {
  const sources = discover(dictsDir);
  const building = storeDir + '.building';
  fs.rmSync(building, { recursive: true, force: true });
  fs.mkdirSync(building, { recursive: true });

  // Progress is weighted by bank files, so a big dictionary counts for more.
  const order = [...sources.term, ...sources.kanji, ...sources.pitch, ...sources.freq];
  const total = order.reduce((sum, name) => sum + (sources.banks.get(name) || 1), 0);
  let done = 0;
  const labels = [];
  const counts = {};
  const entries = [];
  const skipped = [...sources.skipped];
  try {
    for (const name of order) {
      onProgress({ name, done, total });
      const kind = ['term', 'kanji', 'pitch', 'freq'].find((k) => sources[k].includes(name));
      const label = kind === 'freq' || kind === 'pitch'
        ? freqLabel(name) : sources.labels.get(name);
      const zipPath = path.join(dictsDir, name);
      const imported = store.importZip(zipPath, building, kind);
      done += sources.banks.get(name) || 1;
      counts[name] = imported.count;
      if (!imported.count) {
        skipped.push({ name, why: imported.error || 'no entries' });
        continue;
      }
      if (kind === 'kanji') store.writeTags(building, imported.folder, readKanjiTags(zipPath));
      entries.push({ file: name, label, kind, folder: imported.folder, title: imported.title });
      labels.push(label);
    }
    onProgress({ name: 'finishing', done: total, total });
    store.writeManifest(building, entries);
    store.swapIn(building, storeDir);
  } finally {
    fs.rmSync(building, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(path.dirname(storeDir), 'dictionaries.json'),
                   JSON.stringify(labels, null, 2) + '\n');
  return { labels, counts, skipped };
}

module.exports = { build, discover, classify, freqLabel, KNOWN_LABELS };
