// Rendering structured content, checked against the old flattener's text as an
// oracle (run live via fixtures/legacy-index.js): no word it showed may be lost.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '../..');
const mk = require('../fixtures/make-dictionary.js');
const legacy = require('../fixtures/legacy-index.js');

// One dictionary per glossary shape the old flattener knows.
const ENTRIES = 25;
const SHAPES = ['jmdict', 'mono', 'plain', 'sc'];

// The module is a browser IIFE on window; give it one.
global.window = global.window || {};
require(path.join(ROOT, 'app/renderer/structured.js'));
const { textOf } = global.window.structured;

/**
 * Comparable form: letters and decimal digits only, from both sides. Sense markers
 * (①②ⓐ, ◆, →) differ between the two legitimately and are not words.
 */
const norm = (s) => String(s).replace(/[^\p{L}\p{Nd}]/gu, '');

/**
 * Is every character of `needle` in `hay`, in order? The new rendering carries
 * more (e.g. 三省堂's ［円］ headword), so the old text is interleaved, not contained.
 */
function subsequence(needle, hay) {
  // By code point, so characters outside the BMP (明鏡's 𠤎) still match.
  const want = Array.from(needle);
  let i = 0;
  for (const ch of hay) {
    if (ch === want[i]) i++;
    if (i === want.length) return true;
  }
  return want.length === 0;
}

test('structured rendering keeps every sense the old index showed', {
  // The oracle is Python; without it there is nothing to compare against.
  skip: legacy.available() ? false : 'no python3 to run the old flattener',
}, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-sc-'));
  const dicts = path.join(tmp, 'dicts');
  fs.mkdirSync(dicts);
  const labels = {};
  for (const shape of SHAPES) {
    labels[`${shape}.zip`] = shape;
    mk.termDictionary(path.join(dicts, `${shape}.zip`),
                      { title: shape, entries: ENTRIES, shape });
  }
  const OLD_DB = path.join(tmp, 'old.db');
  legacy.build(dicts, OLD_DB, labels);
  const newDb = path.join(tmp, 'index.db');
  require(path.join(ROOT, 'app/main/index-builder.js')).build(dicts, newDb);

  const oldD = new DatabaseSync(OLD_DB, { readOnly: true });
  const newD = new DatabaseSync(newDb, { readOnly: true });
  t.after(() => {
    oldD.close(); newD.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const qOld = oldD.prepare('SELECT gloss, dict FROM terms WHERE key = ?');
  const qNew = newD.prepare(
    'SELECT g.blob AS b, t.dict FROM terms t JOIN glosses g ON g.id = t.gloss'
    + ' WHERE t.key = ?');
  // Every key, in key order — the fixtures are small enough to check whole.
  const keys = oldD.prepare('SELECT DISTINCT key FROM terms ORDER BY key')
    .all().map((r) => r.key);

  let senses = 0, covered = 0;
  const missing = [];
  for (const k of keys) {
    const rendered = {};
    for (const r of qNew.all(k)) {
      const g = JSON.parse(zlib.inflateSync(r.b).toString('utf8'));
      rendered[r.dict] = (rendered[r.dict] || '') + norm(textOf(g));
    }
    for (const r of qOld.all(k)) {
      let flat;
      try { flat = JSON.parse(r.gloss); } catch { continue; }
      if (!Array.isArray(flat)) continue;
      const hay = rendered[r.dict];
      if (hay === undefined) continue;      // dictionary absent from this build
      for (const s of flat) {
        const n = norm(s);
        if (Array.from(n).length < 2) continue;
        senses++;
        if (subsequence(n, hay)) covered++;
        else if (missing.length < 5) missing.push(`${k} [${r.dict}] ${s.slice(0, 40)}`);
      }
    }
  }

  await t.test('the comparison actually compared something', () => {
    // Surface form and reading are both indexed, so each entry is reached twice.
    assert.strictEqual(senses, SHAPES.length * ENTRIES * 2,
                       'every sense of every fixture was compared');
  });

  await t.test('no sense the old index displayed was lost', () => {
    assert.deepStrictEqual(missing, [], 'nothing missing');
    assert.strictEqual(covered, senses, `${covered}/${senses} senses preserved`);
  });

  await t.test('ruby readings stay out of the text, as they always did', () => {
    const ruby = { tag: 'ruby', content: ['迷惑', { tag: 'rt', content: 'めいわく' }] };
    assert.strictEqual(textOf(ruby), '迷惑', 'rt is not inlined');
  });

  await t.test('an unrecognised tag keeps its words', () => {
    const odd = { tag: 'marquee', content: [{ tag: 'blink', content: 'still here' }] };
    assert.strictEqual(textOf(odd), 'still here');
  });
});
