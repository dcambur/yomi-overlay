// Stroke order: what is kept from a KanjiVG release, and how a kanji is looked up.

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-strokes-'));
process.env.YOMI_USER_DIR = HOME;

const ROOT = path.resolve(__dirname, '../..');
const { writeZip } = require('../fixtures/make-dictionary.js');
const strokes = require(path.join(ROOT, 'app/main/strokes.js'));

after(() => {
  strokes.close();
  fs.rmSync(HOME, { recursive: true, force: true });
});

// Shaped like a KanjiVG file, strokes listed out of order on purpose.
const svg = (hex) => `<svg viewBox="0 0 109 109">
<g id="kvg:StrokePaths_${hex}"><g id="kvg:${hex}">
  <g><path id="kvg:${hex}-s2" kvg:type="㇐" d="M20,50L90,50"/></g>
  <path id="kvg:${hex}-s1" kvg:type="㇑" d="M54,10L54,100"/>
  <path id="kvg:${hex}-s3" d="M30,80L80,80"/>
</g></g>
<g id="kvg:StrokeNumbers_${hex}">
  <text transform="matrix(1 0 0 1 48.25 12.5)">1</text>
  <text transform="matrix(1 0 0 1 14 47)">2</text>
</g></svg>`;

test('strokes come out in drawing order, each with its number when it has one', () => {
  const s = strokes.fromSvg(svg('06c34'));
  assert.deepStrictEqual(s.p, ['M54,10L54,100', 'M20,50L90,50', 'M30,80L80,80']);
  assert.deepStrictEqual(s.n, [[48.25, 12.5], [14, 47], null]);
});

test('a release becomes a table, and each kanji is found by its character', () => {
  const zip = path.join(HOME, 'kanjivg.zip');
  writeZip(zip, {
    'kanji/06c34.svg': svg('06c34'),
    'kanji/0672c.svg': svg('0672c'),
    'README.md': 'not a kanji',
  });
  assert.strictEqual(strokes.available(), false);
  assert.strictEqual(strokes.strokes('水'), null, 'nothing before the download');
  assert.strictEqual(strokes.convert(zip), 2);
  assert.strictEqual(strokes.available(), true);
  assert.strictEqual(strokes.strokes('水').p.length, 3);
  assert.strictEqual(strokes.strokes('木'), null, 'a kanji KanjiVG lacks');
  assert.ok(!fs.existsSync(strokes.STROKES_PATH + '.part'));
});

test('an archive with no strokes leaves the installed data alone', () => {
  const zip = path.join(HOME, 'empty.zip');
  writeZip(zip, { 'README.md': 'nothing here' });
  assert.throws(() => strokes.convert(zip), /no strokes/);
  assert.strictEqual(strokes.strokes('水').p.length, 3);
  assert.ok(!fs.existsSync(strokes.STROKES_PATH + '.part'));
});

test('removing it takes the strokes away', () => {
  strokes.remove();
  assert.strictEqual(strokes.available(), false);
  assert.strictEqual(strokes.strokes('水'), null);
});
