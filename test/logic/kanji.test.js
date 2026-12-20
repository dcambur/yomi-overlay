// Kanji cards: what a kanji dictionary's banks become, and how an older index catches up.

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-kanji-'));
process.env.YOMI_USER_DIR = HOME;

const ROOT = path.resolve(__dirname, '../..');
const mk = require('../fixtures/make-dictionary.js');
const { build, upgradeKanji } = require(path.join(ROOT, 'app/main/index-builder.js'));
const lookup = require(path.join(ROOT, 'app/main/lookup.js'));
const cfg = require(path.join(ROOT, 'app/main/config.js'));

// Shaped like KANJIDIC's: tag bank order is freq, grade, jlpt, strokes.
const TAG_BANK = [
  ['jouyou', 'frequent', -5, 'included in list of regular-use characters', 0],
  ['freq', 'misc', 0, 'Frequency', 0],
  ['grade', 'misc', 0, 'Grade level', 0],
  ['jlpt', 'misc', 0, 'JLPT level', 0],
  ['strokes', 'misc', 0, 'Stroke count', 0],
  ['ucs', 'code', 0, 'Unicode hex code', 0],
  ['skip', 'class', 0, 'SKIP code', 0],
  ['heisig', 'index', 0, 'Remembering The  Kanji', 0],
];
const STATS = { strokes: '7', freq: '1509', ucs: '4e9c', skip: '4-7-1', heisig: '1809' };
const DICTS = path.join(HOME, 'dicts');
const DB = path.join(HOME, 'index.db');

function fresh() {
  lookup.close();
  fs.rmSync(DICTS, { recursive: true, force: true });
  fs.mkdirSync(DICTS, { recursive: true });
  mk.termDictionary(path.join(DICTS, 'words.zip'),
                    { title: 'Words', words: [['亜鉛', 'あえん'], ['一つ', 'ひとつ']] });
  mk.kanjiDictionary(path.join(DICTS, 'kanjidic.zip'), {
    title: 'KANJIDIC', chars: ['亜', '一'], stats: STATS, tags: 'jouyou', tagBank: TAG_BANK,
  });
  mk.kanjiDictionary(path.join(DICTS, 'other.zip'), { title: 'Other', chars: ['亜'] });
  const built = build(DICTS, DB);
  fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({
    dictionaries: built.labels.map((label) => ({ name: label, enabled: true })),
  }));
  cfg.refreshDictionaries();
  assert.ok(lookup.open(DB));
}

after(() => { lookup.close(); fs.rmSync(HOME, { recursive: true, force: true }); });

test('a kanji entry keeps its tags, and stats grouped by the tag bank', () => {
  fresh();
  const [entry] = lookup.kanji('亜');
  assert.strictEqual(entry.dict, 'KANJIDIC');
  assert.deepStrictEqual(entry.tags.map((tag) => tag.name), ['jouyou']);
  assert.match(entry.tags[0].notes, /regular-use/);
  assert.deepStrictEqual(entry.stats.misc.map((stat) => [stat.name, stat.value]),
                         [['freq', '1509'], ['strokes', '7']], 'in the bank\'s order');
  assert.strictEqual(entry.stats.misc[1].notes, 'Stroke count');
  assert.deepStrictEqual(Object.keys(entry.stats).sort(), ['class', 'code', 'index', 'misc']);
});

test('every kanji dictionary that has the character answers', () => {
  fresh();
  assert.deepStrictEqual(lookup.kanji('亜').map((entry) => entry.dict), ['KANJIDIC', 'Other']);
  assert.deepStrictEqual(lookup.kanji('鬱'), []);
});

test('a switched-off kanji dictionary is left out', () => {
  fresh();
  fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({
    dictionaries: [{ name: 'Words', enabled: true }, { name: 'KANJIDIC', enabled: false },
                   { name: 'Other', enabled: true }],
  }));
  cfg.refreshDictionaries();
  assert.deepStrictEqual(lookup.kanji('亜').map((entry) => entry.dict), ['Other']);
});

test('a word card names the kanji in its headword that have an entry', () => {
  fresh();
  const result = lookup.lookup(Array.from('亜鉛'));
  assert.ok(result);
  assert.deepStrictEqual(result.groups[0].kanjiIn, ['亜'], '鉛 has no entry, so it is no link');
});

test('the single-kanji fallback carries the full entry', () => {
  fresh();
  mk.kanjiDictionary(path.join(DICTS, 'kanjidic.zip'), {
    title: 'KANJIDIC', chars: ['亜', '一', '鬱'], stats: STATS, tags: 'jouyou', tagBank: TAG_BANK,
  });
  lookup.close();
  build(DICTS, DB);
  assert.ok(lookup.open(DB));
  const result = lookup.lookup(['鬱']);
  assert.ok(result && result.kanji);
  assert.ok(result.entries[0].stats.misc.length, 'stats reach the fallback card');
});

test('an index from before kanji stats is upgraded in place, once', () => {
  fresh();
  lookup.close();
  const db = new DatabaseSync(DB);
  db.exec('DROP TABLE kanji; DROP TABLE kanji_tags;'
    + ' CREATE TABLE kanji (char TEXT PRIMARY KEY, on_yomi TEXT, kun_yomi TEXT,'
    + ' meanings TEXT, dict TEXT);'
    + " INSERT INTO kanji VALUES ('亜', 'ア', '', '[\"Asia\"]', 'KANJIDIC');");
  db.close();
  assert.ok(lookup.open(DB), 'the old schema still opens');
  assert.deepStrictEqual(lookup.kanji('亜')[0].stats, {}, 'old rows have no stats');
  lookup.close();

  assert.strictEqual(upgradeKanji(DICTS, DB), true);
  assert.strictEqual(upgradeKanji(DICTS, DB), false, 'an up-to-date index is left alone');
  assert.ok(lookup.open(DB));
  assert.strictEqual(lookup.kanji('亜')[0].stats.misc.length, 2);
  assert.ok(lookup.lookup(Array.from('亜鉛')), 'terms are untouched');
});

test('an upgrade that fails half-way changes nothing, and runs again next start', () => {
  fresh();
  lookup.close();
  const db = new DatabaseSync(DB);
  db.exec('DROP TABLE kanji; DROP TABLE kanji_tags;'
    + ' CREATE TABLE kanji (char TEXT PRIMARY KEY, on_yomi TEXT, kun_yomi TEXT,'
    + ' meanings TEXT, dict TEXT);'
    + " INSERT INTO kanji VALUES ('亜', 'ア', '', '[\"Asia\"]', 'KANJIDIC');");
  db.close();
  const bad = path.join(DICTS, 'zz-broken.zip');
  mk.writeZip(bad, { 'index.json': '{"title":"Broken"}', 'kanji_bank_1.json': '[["x"' });
  assert.throws(() => upgradeKanji(DICTS, DB));
  const old = new DatabaseSync(DB, { readOnly: true });
  assert.strictEqual(old.prepare('SELECT COUNT(*) AS n FROM kanji').get().n, 1,
                     'the old rows were lost');
  old.close();
  fs.rmSync(bad);
  assert.strictEqual(upgradeKanji(DICTS, DB), true, 'the next start did not try again');
});

test('a tag category named like an object property is still just a category', () => {
  fresh();
  lookup.close();
  const db = new DatabaseSync(DB);
  db.exec("UPDATE kanji_tags SET category = 'constructor' WHERE name = 'strokes'");
  db.close();
  assert.ok(lookup.open(DB));
  const entry = lookup.kanji('亜').find((found) => found.dict === 'KANJIDIC');
  assert.strictEqual(entry.stats.constructor[0].value, '7');
});

test('no index, no upgrade', () => {
  assert.strictEqual(upgradeKanji(DICTS, path.join(HOME, 'missing.db')), false);
});

test('removing a kanji dictionary removes its tag names too', () => {
  fresh();
  lookup.close();
  const dictionaries = require(path.join(ROOT, 'app/main/dictionaries.js'));
  assert.ok(dictionaries.prune('KANJIDIC').pruned);
  const db = new DatabaseSync(DB, { readOnly: true });
  const left = (sql) => db.prepare(sql).get().n;
  assert.strictEqual(left("SELECT COUNT(*) AS n FROM kanji_tags WHERE dict = 'KANJIDIC'"), 0);
  assert.strictEqual(left("SELECT COUNT(*) AS n FROM kanji WHERE dict = 'Other'"), 1);
  db.close();
});
