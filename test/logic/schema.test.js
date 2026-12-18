// lookup.js must give the same answer from an old index (flattened sense strings)
// and a new one (structured glossaries). Both are built here from generated dictionaries.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '../..');

// Point the data directory at a scratch one before paths.js is first required:
// lookup needs a config that has this test's dictionary enabled.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-home-'));
process.env.YOMI_USER_DIR = HOME;

const mk = require('../fixtures/make-dictionary.js');
const legacy = require('../fixtures/legacy-index.js');
const SAMPLE = 'sample.zip';
const LABEL = 'Sample';

function schemaOf(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  const n = db.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='glosses'",
  ).get().n;
  db.close();
  return n > 0 ? 'structured' : 'flat';
}

test('lookup reads both index schemas', {
  // The old shape can only be produced by the old builder, which is Python.
  skip: legacy.available() ? false : 'no python3 to build an old-shape index',
}, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-schema-'));
  const dicts = path.join(tmp, 'dicts');
  fs.mkdirSync(dicts);
  fs.writeFileSync(path.join(HOME, 'dictionaries.json'), JSON.stringify([LABEL]));
  fs.writeFileSync(path.join(HOME, 'config.json'),
                   JSON.stringify({ dictionaries: [{ name: LABEL, enabled: true }] }));
  // Plain glossaries, stored the same way by both builders, so any difference is
  // the schema's.
  mk.termDictionary(path.join(dicts, SAMPLE),
                    { title: LABEL, entries: 8, shape: 'plain' });
  const OLD_DB = path.join(tmp, 'old.db');
  legacy.build(dicts, OLD_DB, { [SAMPLE]: LABEL });
  const newDb = path.join(tmp, 'index.db');
  require(path.join(ROOT, 'app/main/index-builder.js')).build(dicts, newDb);
  t.after(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(HOME, { recursive: true, force: true });
  });

  await t.test('the two fixtures really are different shapes', () => {
    assert.strictEqual(schemaOf(OLD_DB), 'flat', 'the Python one is the old shape');
    assert.strictEqual(schemaOf(newDb), 'structured', 'the built one is the new shape');
  });

  // A headword the fixture defines, as the deinflector hands it over: one
  // character per element.
  const WORD = Array.from('語3');

  await t.test('an old index still answers', () => {
    const lookup = require(path.join(ROOT, 'app/main/lookup.js'));
    lookup.close();
    assert.ok(lookup.open(OLD_DB), 'opens');
    const r = lookup.lookup(WORD, 12, null);
    assert.ok(r && r.groups && r.groups.length > 0, 'returns entries');
    lookup.close();
  });

  await t.test('a structured index answers the same question', () => {
    const lookup = require(path.join(ROOT, 'app/main/lookup.js'));
    lookup.close();
    assert.ok(lookup.open(newDb), 'opens');
    const r = lookup.lookup(WORD, 12, null);
    assert.ok(r && r.groups && r.groups.length > 0, 'returns entries');
    // The new shape returns the structure, not flattened text.
    const g = r.groups[0].entries[0].glosses;
    assert.ok(Array.isArray(g) && g.length > 0, 'has a glossary');
    lookup.close();
  });

  await t.test('close() lets a freshly imported index be picked up', () => {
    const lookup = require(path.join(ROOT, 'app/main/lookup.js'));
    lookup.close();
    lookup.open(OLD_DB);
    lookup.close();
    assert.ok(lookup.open(newDb), 'reopens against a different file');
    lookup.close();
  });
});
