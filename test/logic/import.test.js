// Importing several archives at once (the picker allows multiSelections): one job,
// one rebuild. importFiles() is the real one; only the dialog is missing.

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const mk = require('../fixtures/make-dictionary.js');

process.env.YOMI_USER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-imp-'));
const dictionaries = require(path.join(ROOT, 'app/main/dictionaries.js'));
const store = require(path.join(ROOT, 'app/main/dict-store.js'));

assert.ok(dictionaries.DICTS_DIR.startsWith(process.env.YOMI_USER_DIR),
          `refusing to run: would write to ${dictionaries.DICTS_DIR}`);

/** Somewhere to pick files FROM, which is not the dictionaries directory. */
const SRC = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-picked-'));
mk.termDictionary(path.join(SRC, 'one.zip'), { title: 'One', entries: 6 });
mk.termDictionary(path.join(SRC, 'two.zip'), { title: 'Two', entries: 6 });
mk.kanjiDictionary(path.join(SRC, 'three.zip'), { title: 'Three' });
mk.notADictionary(path.join(SRC, 'junk.zip'));

const built = () => store.readManifest().map((entry) => entry.label).sort();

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
  assert.ok(builds > 0, 'the store was built');
  assert.deepStrictEqual(built(), ['One', 'Three', 'Two']);
  const labels = path.join(process.env.YOMI_USER_DIR, 'dictionaries.json');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(labels, 'utf8')).sort(),
                         ['One', 'Three', 'Two'], 'and all three are listed');
});

test('one bad archive does not strand the good ones', async () => {
  // A whole folder selected with a non-dictionary in it: the others must still
  // be built, not left on disk and out of the store.
  const picked = ['one.zip', 'junk.zip', 'two.zip'].map((n) => path.join(SRC, n));
  const r = dictionaries.importFiles(picked);
  assert.deepStrictEqual(r.failed.map((f) => f.file), ['junk.zip'],
                         'the bad one is reported by name');
  assert.deepStrictEqual(r.added.map((a) => a.file).sort(), ['one.zip', 'two.zip'],
                         'and the others still went in');

  await dictionaries.rebuildAsync(() => {});
  assert.ok(built().includes('One'), 'what was imported is in the store');
  assert.ok(!fs.existsSync(path.join(dictionaries.DICTS_DIR, 'junk.zip')),
            'and the archive that is not a dictionary was not kept');
});

test('every archive on disk is one the store knows about', () => {
  // A row is drawn per archive, so an archive the store never took would be a
  // row with nothing behind it.
  const onDisk = dictionaries.installed().map((d) => d.label).sort();
  assert.deepStrictEqual(onDisk, built(), 'no archive is present but not built');
  assert.strictEqual(dictionaries.needsRebuild(), false);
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
  const before = built();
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
  assert.deepStrictEqual(built(), before, 'the old store still answers');
});

test('archives with no store behind them ask for a rebuild, and an old index goes', () => {
  // The first start after an update from the SQLite index.
  const userDir = process.env.YOMI_USER_DIR;
  fs.writeFileSync(path.join(userDir, 'index.db'), 'an index from 0.7');
  fs.rmSync(store.STORE_DIR, { recursive: true, force: true });
  assert.strictEqual(dictionaries.needsRebuild(), true);
  assert.ok(!fs.existsSync(path.join(userDir, 'index.db')), 'the old index is deleted');
});
