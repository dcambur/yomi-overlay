// A word looked up by its kana: each way of writing it is a card of its own, as
// in Yomitan's default grouping ("term-reading pairs").

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-kana-'));
process.env.YOMI_USER_DIR = HOME;

const mk = require('../fixtures/make-dictionary.js');
const { build } = require('../../app/main/index-builder.js');
const { lookup, open, close } = require('../../app/main/lookup.js');

const entry = (word, reading, score, gloss) =>
  [word, reading, '', mk.wordClass(word, reading), score, [gloss], 0, ''];
const archive = (title, entries) => mk.writeZip(path.join(HOME, 'dicts', `${title}.zip`), {
  'index.json': JSON.stringify({ title, format: 3, revision: '1' }),
  'term_bank_1.json': JSON.stringify(entries),
});

before(() => {
  archive('Words', [
    entry('多価', 'たか', 0, 'polyvalent'),
    entry('鷹', 'たか', 200, 'hawk'),
    // One entry, four ways to write it: the same text under each.
    entry('分る', 'わかる', 97, 'to understand'),
    entry('分かる', 'わかる', 200, 'to understand'),
    entry('解る', 'わかる', 199, 'to understand'),
    entry('為る', 'する', 500, 'to do'),
    entry('する', 'する', 200, 'to do'),
    entry('綯う', 'なう', 0, 'to twist'),
    entry('夏', 'なつ', 300, 'summer'),
    entry('成る', 'なる', 200, 'to become'),
    ...Array.from({ length: 50 }, (_, i) =>
      entry(String.fromCodePoint(0x4e00 + i), 'こう', i, `sense ${i}`)),
  ]);
  archive('Mono', [entry('鷹', 'たか', 0, '鳥の一種')]);
  archive('JMnedict', [entry('たか', 'たか', 0, 'Taka')]);
  mk.writeZip(path.join(HOME, 'dicts', 'freq.zip'), {
    'index.json': JSON.stringify({ title: 'Freq', format: 3, revision: '1' }),
    'term_meta_bank_1.json': JSON.stringify([
      ['綯う', 'freq', 50000], ['夏', 'freq', 900], ['成る', 'freq', 20]]),
  });
  const names = ['Words', 'Mono', 'Names', 'Freq'];
  fs.writeFileSync(path.join(HOME, 'dictionaries.json'), JSON.stringify(names));
  fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({
    dictionaries: names.map((name) => ({ name, enabled: true })),
  }));
  build(path.join(HOME, 'dicts'), path.join(HOME, 'lookup'));
  assert.ok(open(path.join(HOME, 'lookup')));
});

after(() => {
  close();
  fs.rmSync(HOME, { recursive: true, force: true });
});

const words = async (text) => (await lookup(Array.from(text))).groups
  .filter((g) => g.matchLength === text.length).map((g) => g.base || g.surface);

test('each kanji form is its own card, commonest first, names last', async () => {
  assert.deepStrictEqual(await words('たか'), ['鷹', '多価', 'たか']);
  assert.deepStrictEqual(await words('わかる'), ['分かる', '解る', '分る']);
});

test('a card holds what every dictionary says of that one word', async () => {
  const [hawk] = (await lookup(Array.from('たか'))).groups;
  assert.deepStrictEqual(hawk.entries.map((e) => [e.dict, e.reading, e.glosses[0]]),
                         [['Words', 'たか', 'hawk'], ['Mono', 'たか', '鳥の一種']]);
});

test('a word the dictionary writes in kana comes before its kanji', async () => {
  assert.deepStrictEqual(await words('する'), ['する', '為る']);
});

test('the route of a conjugated form stops at the kana it reached', async () => {
  const g = (await lookup(Array.from('わかった'))).groups[0];
  assert.strictEqual(g.base, '分かる');
  assert.strictEqual(g.lemma, 'わかる');
  assert.ok(g.route.length > 0);
});

test('a conjugated form finds verbs, commonest first, and no nouns', async () => {
  assert.deepStrictEqual(await words('なった'), ['成る', '綯う']);
  assert.deepStrictEqual(await words('なつ'), ['夏'], 'unconjugated, the noun is the word');
});

test('a kanji look-up is one card, as before', async () => {
  assert.deepStrictEqual(await words('鷹'), ['鷹']);
});

test('a kana shared by fifty words gives Yomitan\'s 32 cards, not fifty', async () => {
  const { groups } = await lookup(Array.from('こう'));
  assert.strictEqual(groups.length, 32);
  assert.strictEqual(groups[0].score, 49);
});
