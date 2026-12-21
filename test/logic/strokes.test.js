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
const cfg = require(path.join(ROOT, 'app/main/config.js'));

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

test('strokes come out in drawing order', () => {
  const parsed = strokes.fromSvg(svg('06c34'));
  assert.deepStrictEqual(parsed.paths, ['M54,10L54,100', 'M20,50L90,50', 'M30,80L80,80']);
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
  assert.strictEqual(strokes.strokes('水').paths.length, 3);
  assert.strictEqual(strokes.strokes('木'), null, 'a kanji KanjiVG lacks');
  assert.ok(!fs.existsSync(strokes.STROKES_PATH + '.part'));
});

test('an archive with no strokes leaves the installed data alone', () => {
  const zip = path.join(HOME, 'empty.zip');
  writeZip(zip, { 'README.md': 'nothing here' });
  assert.throws(() => strokes.convert(zip), /no strokes/);
  assert.strictEqual(strokes.strokes('水').paths.length, 3);
  assert.ok(!fs.existsSync(strokes.STROKES_PATH + '.part'));
});

test('downloaded, it is listed and switched like a dictionary, but is not one', () => {
  fs.writeFileSync(path.join(HOME, 'dictionaries.json'), JSON.stringify(['Words']));
  const names = () => cfg.refreshDictionaries().dictionaries.map((d) => d.name);
  assert.deepStrictEqual(names(), ['Words', strokes.LABEL], 'listed last when new');
  assert.deepStrictEqual(cfg.enabledDictionaries(), ['Words'], 'never looked up in');
  assert.strictEqual(cfg.strokesShown(), true);

  // Moved first and switched off: both are kept.
  cfg.save({ dictionaries: [{ name: strokes.LABEL, enabled: false },
                            { name: 'Words', enabled: true }] });
  assert.deepStrictEqual(names(), [strokes.LABEL, 'Words']);
  assert.strictEqual(cfg.strokesShown(), false, 'the kanji card leaves it out');
});

test('removing it takes the strokes away', () => {
  strokes.remove();
  assert.strictEqual(strokes.available(), false);
  assert.strictEqual(strokes.strokes('水'), null);
  assert.deepStrictEqual(cfg.refreshDictionaries().dictionaries.map((d) => d.name), ['Words'],
                         'and its row with them');
});
