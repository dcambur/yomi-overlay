// Dictionary lookup: deinflection, prefix scanning, ranking, kanji fallback, against
// generated dictionaries. Asserts shape and order, not gloss text.
//
//   test/run.sh logic           (node:sqlite prints an experimental warning)

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Before anything reads it: lookup shows only enabled dictionaries, so it needs
// a config that knows these ones.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-home-'));
process.env.YOMI_USER_DIR = HOME;

const mk = require('../fixtures/make-dictionary.js');
const { build } = require(path.resolve(__dirname, '../../app/main/index-builder.js'));
const { lookup, open, close } =
  require(path.resolve(__dirname, '../../app/main/lookup.js'));

const glyphs = (s) => Array.from(s);

// 見つける conjugates, 日本 is a prefix of 日本語, and 人 has a codepoint twin.
// 神's common reading is written second: bank score (popularity) must beat bank order.
const COMMON_SCORE = 200;
// 高い deinflects as an i-adjective; 信じられている takes three chained steps.
const WORDS = [['見つける', 'みつける'], ['言葉', 'ことば'],
               ['人', 'ひと'], ['日本', 'にほん'], ['日本語', 'にほんご'],
               ['行く', 'いく'], ['行う', 'おこなう'], ['連れて行く', 'つれていく'],
               ['高い', 'たかい'], ['信じる', 'しんじる'],
               ['神', 'しん', 0], ['神', 'かみ', COMMON_SCORE]];
const KANJI = ['憑', '人'];

before(() => {
  const dicts = path.join(HOME, 'dicts');
  fs.mkdirSync(dicts, { recursive: true });
  mk.termDictionary(path.join(dicts, 'words.zip'),
                    { title: 'Words', words: WORDS, shape: 'jmdict' });
  mk.kanjiDictionary(path.join(dicts, 'kanjidic.zip'),
                     { title: 'KANJIDIC', chars: KANJI });
  fs.writeFileSync(path.join(HOME, 'dictionaries.json'),
                   JSON.stringify(['Words', 'KANJIDIC']));
  fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({
    dictionaries: [{ name: 'Words', enabled: true },
                   { name: 'KANJIDIC', enabled: true }],
  }));
  const store = path.join(HOME, 'lookup');
  build(dicts, store);
  assert.ok(open(store), 'the fixture store did not open');
});

after(() => {
  close();
  fs.rmSync(HOME, { recursive: true, force: true });
});

test('deinflects a conjugated verb to its dictionary form', async () => {
  const r = await lookup(glyphs('見つけた'));
  assert.ok(r, 'no result for 見つけた');
  assert.strictEqual(r.base, '見つける');
  assert.strictEqual(r.surface, '見つけた');
});

test('matchLength is counted in GLYPHS, so it indexes spans directly', async () => {
  const r = await lookup(glyphs('見つけた本'));
  assert.ok(r);
  // 見つけた is four glyphs; a UTF-16 offset could not be used to slice spans.
  assert.strictEqual(r.matchLength, 4);
  assert.strictEqual(r.surface.length, r.matchLength);
});

test('longest match wins, and shorter prefixes still appear as groups', async () => {
  const r = await lookup(glyphs('日本語'));
  assert.ok(r);
  assert.ok(r.groups.length > 1, 'expected more than one headword group');
  // Yomitan's chain: source length desc first.
  for (let i = 1; i < r.groups.length; i++) {
    assert.ok(r.groups[i - 1].matchLength >= r.groups[i].matchLength,
      `groups out of order at ${i}: `
      + r.groups.map((g) => `${g.surface}(${g.matchLength})`).join(' '));
  }
  assert.strictEqual(r.groups[0].matchLength, r.matchLength);
  assert.strictEqual(r.groups[0].surface, '日本語', 'the longer word first');
});

test('every group carries at least one entry with a dictionary name', async () => {
  const r = await lookup(glyphs('言葉'));
  assert.ok(r);
  for (const g of r.groups) {
    assert.ok(g.entries.length > 0, `${g.surface} has no entries`);
    for (const e of g.entries) {
      assert.ok(typeof e.dict === 'string' && e.dict.length, 'entry without a dict');
      assert.ok(Array.isArray(e.glosses) && e.glosses.length, 'entry without glosses');
    }
  }
});

test('falls back to the single kanji when no word matches', async () => {
  // In the kanji dictionary, and deliberately not a headword in the term one.
  const r = await lookup(glyphs('憑'));
  assert.ok(r, 'no kanji fallback');
  assert.strictEqual(r.matchLength, 1);
  assert.strictEqual(r.entries[0].dict, 'KANJIDIC');
  assert.ok('on' in r.entries[0] && 'kun' in r.entries[0],
            'kanji entries must keep 音/訓 separate for the popup');
});

test('a word beats the kanji fallback', async () => {
  // 人 is in both fixtures. The fallback is a last resort, not a competitor.
  const r = await lookup(glyphs('人'));
  assert.ok(r);
  assert.strictEqual(r.groups[0].entries[0].dict, 'Words');
});

test('the commonest reading leads, whatever order the bank is in', async () => {
  const r = await lookup(glyphs('神'));
  assert.ok(r);
  // One card per reading, as in Yomitan.
  const readings = r.groups.map((g) => g.entries[0].reading);
  assert.strictEqual(readings[0], 'かみ',
                     `score decides, not bank order (${readings.join(', ')})`);
  assert.ok(readings.includes('しん'), 'the rarer reading is still offered');
});

test('NFKC-normalises the query, so OCR codepoint twins still hit', async () => {
  // The CJK-radical variant of 人 renders identically to the normal form but is
  // a different codepoint; OCR emits both.
  const plain = await lookup(glyphs('人'));
  const twin = await lookup(['⼈']);            // KANGXI RADICAL MAN
  assert.ok(plain, 'no result for 人');
  assert.ok(twin, 'NFKC normalisation is not being applied to the query');
  assert.strictEqual(twin.surface, plain.surface);
});

test('accepts a plain string as well as a glyph array', async () => {
  const a = await lookup(glyphs('言葉'));
  const b = await lookup('言葉');
  assert.strictEqual(b.surface, a.surface);
  assert.strictEqual(b.matchLength, a.matchLength);
});

test('returns null rather than throwing on empty input', async () => {
  assert.strictEqual(await lookup([]), null);
  assert.strictEqual(await lookup(''), null);
});

test('respects maxLen, so the caller can bound the scan', async () => {
  const long = await lookup(glyphs('日本語'), 2);
  assert.ok(long, 'the bounded scan still found the shorter word');
  assert.ok(long.matchLength <= 2, 'maxLen was ignored');
});

test('the route from the page form to the dictionary form is kept', async () => {
  // The deinflection steps are what a learner wants to see, and only the
  // transformer knows them.
  const r = await lookup(glyphs('見つけた'));
  assert.ok(r);
  const g = r.groups[0];
  assert.strictEqual(g.base, '見つける');
  assert.ok(Array.isArray(g.route) && g.route.length > 0,
            `the steps are named (${JSON.stringify(g.route)})`);
  assert.ok(g.route.every((s) => typeof s === 'string' && s.length),
            'each step is a name, not an object');
});

test('a word already in its dictionary form has no route', async () => {
  const r = await lookup(glyphs('言葉'));
  assert.deepStrictEqual(r.groups[0].route, [], 'nothing to explain');
  assert.strictEqual(r.groups[0].base, null);
});

test('行く, whose past and te-form no other verb shares, is found from them', async () => {
  for (const form of ['行った', '行って', '行っていた', 'いった']) {
    assert.ok((await lookup(glyphs(form))).groups.some((g) => g.base === '行く'), form);
  }
  assert.strictEqual((await lookup(glyphs('連れて行った'))).base, '連れて行く');
  assert.ok(!(await lookup(glyphs('行わない'))).groups.some((g) => g.base === '行く'),
            '行わない is only ever 行う');
});

test('deinflects an i-adjective, not just a verb', async () => {
  // Adjectives conjugate too: 高くなかった is as common as 見つけた.
  for (const form of ['高くない', '高かった', '高くなかった', '高ければ']) {
    const r = await lookup(glyphs(form));
    assert.ok(r, `no result for ${form}`);
    assert.strictEqual(r.base, '高い', `${form} did not reach 高い`);
  }
});

test('follows a chain of transformations, not just one step', async () => {
  // 信じる -> 信じられる -> 信じられて -> 信じられている: needs a recursive table.
  const r = await lookup(glyphs('信じられている'));
  assert.ok(r, 'no result for 信じられている');
  assert.strictEqual(r.base, '信じる');
  assert.ok(r.groups[0].route.length >= 2,
            `every step is named (${JSON.stringify(r.groups[0].route)})`);
});
