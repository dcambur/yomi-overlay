// Removing a dictionary by deleting its rows: the pruned index must hold exactly
// what an index built without it holds. Frequency rows carry their source, so this is safe.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '../..');
const mk = require('../fixtures/make-dictionary.js');

process.env.YOMI_USER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-prune-'));
const dictionaries = require(path.join(ROOT, 'app/main/dictionaries.js'));
const { build } = require(path.join(ROOT, 'app/main/index-builder.js'));

assert.ok(dictionaries.DICTS_DIR.startsWith(process.env.YOMI_USER_DIR),
          `refusing to run: would write to ${dictionaries.DICTS_DIR}`);

// A term dictionary to remove, one to keep, a kanji dictionary and a frequency
// list that must survive untouched.
const SRC = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-src-'));
// Big enough to span many pages: reclaimed space only shows with a page's worth.
mk.termDictionary(path.join(SRC, 'drop.zip'), { title: 'Drop', entries: 3000 });
mk.termDictionary(path.join(SRC, 'keep.zip'), { title: 'Keep', entries: 10 });
mk.kanjiDictionary(path.join(SRC, 'kanji.zip'), { title: 'Kanji' });
mk.freqDictionary(path.join(SRC, 'freq_x.zip'), { title: 'Freq' });
const PICKS = ['drop.zip', 'keep.zip', 'kanji.zip', 'freq_x.zip'];
const DROP = 'drop.zip';

/** Everything that defines an index's answers, as comparable rows. */
function snapshot(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  const rows = (sql) => db.prepare(sql).all().map((r) => JSON.stringify(r));
  const out = {
    terms: rows('SELECT key, reading, dict, score FROM terms ORDER BY key, dict, reading'),
    kanji: rows('SELECT char, dict FROM kanji ORDER BY char'),
    freq: rows('SELECT term, source, value FROM freq ORDER BY term, source'),
    pitch: rows('SELECT term, reading, position FROM pitch ORDER BY term, position'),
  };
  db.close();
  return out;
}

test('pruning a dictionary equals never having built it', async (t) => {
  const tmp = process.env.YOMI_USER_DIR;
  t.after(() => { fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(SRC, { recursive: true, force: true }); });

  // The index we expect to end up with: built from everything except DROP.
  const refDir = path.join(tmp, 'ref');
  fs.mkdirSync(refDir, { recursive: true });
  for (const n of PICKS) {
    if (n !== DROP) fs.copyFileSync(path.join(SRC, n), path.join(refDir, n));
  }
  const refDb = path.join(tmp, 'ref.db');
  build(refDir, refDb);

  // The index we actually have: built from everything, then pruned.
  fs.mkdirSync(dictionaries.DICTS_DIR, { recursive: true });
  for (const n of PICKS) {
    fs.copyFileSync(path.join(SRC, n), path.join(dictionaries.DICTS_DIR, n));
  }
  build(dictionaries.DICTS_DIR, dictionaries.INDEX_PATH);

  const entry = dictionaries.installed().find((d) => d.file === DROP);
  const label = dictionaries.labelOf(DROP, entry.kind, entry.name);

  await t.test('the label matches what the build actually stored', () => {
    const db = new DatabaseSync(dictionaries.INDEX_PATH, { readOnly: true });
    const n = db.prepare('SELECT COUNT(*) AS n FROM terms WHERE dict = ?').get(label).n;
    db.close();
    assert.ok(n > 0, `${label} has rows to delete`);
  });

  const steps = [];
  await t.test('pruning reports progress and succeeds', () => {
    dictionaries.remove(DROP);
    const r = dictionaries.prune(label, (p) => steps.push(p.step));
    assert.ok(r.pruned, 'pruned rather than falling back');
    // The prune writes the manifest itself, in the worker, and says what is in it.
    const manifest = path.join(path.dirname(dictionaries.INDEX_PATH), 'dictionaries.json');
    assert.deepStrictEqual(r.labels, JSON.parse(fs.readFileSync(manifest, 'utf8')));
    assert.ok(!r.labels.includes(label), 'the pruned dictionary is still listed');
    assert.ok(steps.length >= 2, `reported progress (${steps.join(', ')})`);
  });

  await t.test('the result is identical to an index built without it', () => {
    const pruned = snapshot(dictionaries.INDEX_PATH);
    const reference = snapshot(refDb);
    for (const table of ['terms', 'kanji', 'freq', 'pitch']) {
      assert.deepStrictEqual(pruned[table], reference[table],
                             `${table} matches a clean build`);
    }
  });

  await t.test('no glossary is left with nothing pointing at it', () => {
    const db = new DatabaseSync(dictionaries.INDEX_PATH, { readOnly: true });
    const orphans = db.prepare(
      'SELECT COUNT(*) AS n FROM glosses WHERE NOT EXISTS'
      + ' (SELECT 1 FROM terms WHERE terms.gloss = glosses.id)').get().n;
    db.close();
    assert.strictEqual(orphans, 0);
  });

  await t.test('the manifest no longer lists it', () => {
    const labels = dictionaries.writeManifest();
    assert.ok(!labels.includes(label), `${label} is gone from the manifest`);
    assert.ok(labels.length > 0, 'the others are still there');
  });

  await t.test('the pages the dictionary used are given back', () => {
    // Deleting rows frees pages without shrinking the file; count free pages,
    // which does not depend on page size or when SQLite truncates.
    const db = new DatabaseSync(dictionaries.INDEX_PATH, { readOnly: true });
    const free = db.prepare('PRAGMA freelist_count').get();
    db.close();
    assert.strictEqual(Object.values(free)[0], 0, 'nothing left unreclaimed');
  });

  await t.test('removing the last dictionary leaves no index behind', () => {
    for (const d of dictionaries.installed()) {
      dictionaries.remove(d.file);
      dictionaries.prune(d.label);
    }
    // An empty index is not a smaller index: the app treats a missing index as
    // "none yet", which is the user's real state.
    assert.ok(!fs.existsSync(dictionaries.INDEX_PATH),
              'the empty index was deleted, not left at full size');
    assert.deepStrictEqual(dictionaries.writeManifest(), [],
                           'and nothing is listed as installed');
  });
});
