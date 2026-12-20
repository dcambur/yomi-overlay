// Kanji cards: what a kanji dictionary's banks become.

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-kanji-'));
process.env.YOMI_USER_DIR = HOME;

const ROOT = path.resolve(__dirname, '../..');
const mk = require('../fixtures/make-dictionary.js');
const { build } = require(path.join(ROOT, 'app/main/index-builder.js'));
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
const STORE = path.join(HOME, 'lookup');

// `category` renames the strokes stat's category, for the odd-name test.
function fresh({ category = 'misc' } = {}) {
  lookup.close();
  const tagBank = TAG_BANK.map((tag) =>
    (tag[0] === 'strokes' ? [tag[0], category, ...tag.slice(2)] : tag));
  fs.rmSync(DICTS, { recursive: true, force: true });
  fs.mkdirSync(DICTS, { recursive: true });
  mk.termDictionary(path.join(DICTS, 'words.zip'),
                    { title: 'Words', words: [['亜鉛', 'あえん'], ['一つ', 'ひとつ']] });
  mk.kanjiDictionary(path.join(DICTS, 'kanjidic.zip'), {
    title: 'KANJIDIC', chars: ['亜', '一'], stats: STATS, tags: 'jouyou', tagBank,
  });
  mk.kanjiDictionary(path.join(DICTS, 'other.zip'), { title: 'Other', chars: ['亜'] });
  const built = build(DICTS, STORE);
  fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({
    dictionaries: built.labels.map((label) => ({ name: label, enabled: true })),
  }));
  cfg.refreshDictionaries();
  assert.ok(lookup.open(STORE));
}

after(() => { lookup.close(); fs.rmSync(HOME, { recursive: true, force: true }); });

test('a kanji entry keeps its tags, and stats grouped by the tag bank', async () => {
  fresh();
  const [entry] = await lookup.kanji('亜');
  assert.strictEqual(entry.dict, 'KANJIDIC');
  assert.deepStrictEqual(entry.tags.map((tag) => tag.name), ['jouyou']);
  assert.match(entry.tags[0].notes, /regular-use/);
  assert.deepStrictEqual(entry.stats.misc.map((stat) => [stat.name, stat.value]),
                         [['freq', '1509'], ['strokes', '7']], 'in the bank\'s order');
  assert.strictEqual(entry.stats.misc[1].notes, 'Stroke count');
  assert.deepStrictEqual(Object.keys(entry.stats).sort(), ['class', 'code', 'index', 'misc']);
});

test('every kanji dictionary that has the character answers', async () => {
  fresh();
  const answered = (await lookup.kanji('亜')).map((entry) => entry.dict);
  assert.deepStrictEqual(answered, ['KANJIDIC', 'Other']);
  assert.deepStrictEqual(await lookup.kanji('鬱'), []);
});

test('a switched-off kanji dictionary is left out', async () => {
  fresh();
  fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({
    dictionaries: [{ name: 'Words', enabled: true }, { name: 'KANJIDIC', enabled: false },
                   { name: 'Other', enabled: true }],
  }));
  cfg.refreshDictionaries();
  assert.deepStrictEqual((await lookup.kanji('亜')).map((entry) => entry.dict), ['Other']);
});

test('a word card names the kanji in its headword that have an entry', async () => {
  fresh();
  const result = await lookup.lookup(Array.from('亜鉛'));
  assert.ok(result);
  assert.deepStrictEqual(result.groups[0].kanjiIn, ['亜'], '鉛 has no entry, so it is no link');
});

test('the single-kanji fallback carries the full entry', async () => {
  fresh();
  mk.kanjiDictionary(path.join(DICTS, 'kanjidic.zip'), {
    title: 'KANJIDIC', chars: ['亜', '一', '鬱'], stats: STATS, tags: 'jouyou', tagBank: TAG_BANK,
  });
  lookup.close();
  build(DICTS, STORE);
  assert.ok(lookup.open(STORE));
  const result = await lookup.lookup(['鬱']);
  assert.ok(result && result.kanji);
  assert.ok(result.entries[0].stats.misc.length, 'stats reach the fallback card');
});

test('a tag category named like an object property is just a category', async () => {
  fresh({ category: 'constructor' });
  const entry = (await lookup.kanji('亜')).find((found) => found.dict === 'KANJIDIC');
  assert.strictEqual(entry.stats.constructor[0].value, '7');
});

test('removing a kanji dictionary removes its tag names too', async () => {
  fresh();
  const dictionaries = require(path.join(ROOT, 'app/main/dictionaries.js'));
  assert.deepStrictEqual(dictionaries.prune('kanjidic.zip').labels, ['Words', 'Other']);
  assert.ok(!fs.readdirSync(STORE).includes('kanjidic'), 'its folder and tags.json are gone');
  lookup.close();
  assert.deepStrictEqual((await lookup.kanji('亜')).map((entry) => entry.dict), ['Other']);
});
