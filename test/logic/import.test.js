// Importing several archives at once (the picker allows multiSelections): one job,
// one index rebuild. importFiles() is the real one; only the dialog is missing.

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '../..');
const mk = require('../fixtures/make-dictionary.js');

process.env.YOMI_USER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-imp-'));
const dictionaries = require(path.join(ROOT, 'app/main/dictionaries.js'));

assert.ok(dictionaries.DICTS_DIR.startsWith(process.env.YOMI_USER_DIR),
          `refusing to run: would write to ${dictionaries.DICTS_DIR}`);

/** Somewhere to pick files FROM, which is not the dictionaries directory. */
const SRC = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-picked-'));
mk.termDictionary(path.join(SRC, 'one.zip'), { title: 'One', entries: 6 });
mk.termDictionary(path.join(SRC, 'two.zip'), { title: 'Two', entries: 6 });
mk.kanjiDictionary(path.join(SRC, 'three.zip'), { title: 'Three' });
mk.notADictionary(path.join(SRC, 'junk.zip'));

const labelsIn = (db) => {
  const d = new DatabaseSync(db, { readOnly: true });
  const rows = d.prepare('SELECT DISTINCT dict FROM terms').all()
    .concat(d.prepare('SELECT DISTINCT dict FROM kanji').all());
  d.close();
  return rows.map((r) => r.dict).sort();
};

// Once, at the end: the tests below share the imported state on purpose.
after(() => {
  fs.rmSync(process.env.YOMI_USER_DIR, { recursive: true, force: true });
  fs.rmSync(SRC, { recursive: true, force: true });
});

test('three at once become three dictionaries and one rebuild', async () => {
  const picked = ['one.zip', 'two.zip', 'three.zip'].map((n) => path.join(SRC, n));
  const r = dictionaries.importFiles(picked);
  assert.deepStrictEqual(r.failed, [], 'all three were readable');
  assert.strictEqual(r.added.length, 3);

  let builds = 0;
  await dictionaries.rebuildAsync(() => { builds++; });
  assert.ok(builds > 0, 'the index was built');
  assert.deepStrictEqual(labelsIn(dictionaries.INDEX_PATH), ['One', 'Three', 'Two']);
  assert.deepStrictEqual(dictionaries.writeManifest().sort(), ['One', 'Three', 'Two'],
                         'and all three are listed');
});

test('one bad archive does not strand the good ones', async () => {
  // A whole folder selected with a non-dictionary in it: the others must still
  // be indexed, not left on disk and out of the index.
  const picked = ['one.zip', 'junk.zip', 'two.zip'].map((n) => path.join(SRC, n));
  const r = dictionaries.importFiles(picked);
  assert.deepStrictEqual(r.failed.map((f) => f.file), ['junk.zip'],
                         'the bad one is reported by name');
  assert.deepStrictEqual(r.added.map((a) => a.file).sort(), ['one.zip', 'two.zip'],
                         'and the others still went in');

  await dictionaries.rebuildAsync(() => {});
  assert.ok(labelsIn(dictionaries.INDEX_PATH).includes('One'),
            'what was imported is in the index');
  assert.ok(!fs.existsSync(path.join(dictionaries.DICTS_DIR, 'junk.zip')),
            'and the archive that is not a dictionary was not kept');
});

test('every archive on disk is one the index knows about', () => {
  // A row is drawn per archive, so an archive the index never took would be a
  // row with nothing behind it.
  const onDisk = dictionaries.installed().map((d) => d.label).sort();
  assert.deepStrictEqual(onDisk, labelsIn(dictionaries.INDEX_PATH),
                         'no archive is present but unindexed');
});

test('a newer build that does not fit leaves the installed dictionary', () => {
  const real = fs.copyFileSync;
  fs.copyFileSync = (_src, dest) => {
    fs.rmSync(dest, { force: true });         // what libuv does when a copy fails
    throw new Error('ENOSPC: no space left on device');
  };
  let r;
  try { r = dictionaries.importFiles([path.join(SRC, 'one.zip')]); }
  finally { fs.copyFileSync = real; }
  assert.match(r.failed[0].error, /ENOSPC/);
  assert.ok(dictionaries.installed().some((d) => d.file === 'one.zip'),
            'importing over it deleted the dictionary that was there');
});

test('a build that fails leaves nothing of itself on the disk', async () => {
  const before = labelsIn(dictionaries.INDEX_PATH);
  // The app builds in a forked worker, so the failure is put there.
  const hook = path.join(SRC, 'disk-full.js');
  fs.writeFileSync(hook, `require('fs').renameSync = () => {
    throw new Error('ENOSPC: no space left on device'); };`);
  const opts = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `--require ${hook}`;
  try {
    await assert.rejects(dictionaries.rebuildAsync(() => {}), /ENOSPC/);
  } finally {
    if (opts === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = opts;
  }
  const left = fs.readdirSync(process.env.YOMI_USER_DIR).filter((f) => /building/.test(f));
  assert.deepStrictEqual(left, []);
  assert.deepStrictEqual(labelsIn(dictionaries.INDEX_PATH), before,
                         'the old index still answers');
});
