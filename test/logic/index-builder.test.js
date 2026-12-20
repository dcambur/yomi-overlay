// The store builder, against generated archives (the real ones are commercial).
// Glossaries are stored verbatim, so what comes out must deep-equal what went in.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-idx-'));
process.env.YOMI_USER_DIR = HOME;

const ROOT = path.resolve(__dirname, '../..');
const zip = require(path.join(ROOT, 'app/main/zip.js'));
const { build, classify, discover } = require(path.join(ROOT, 'app/main/index-builder.js'));
const store = require(path.join(ROOT, 'app/main/dict-store.js'));
const lookup = require(path.join(ROOT, 'app/main/lookup.js'));
const mk = require('../fixtures/make-dictionary.js');

test.after(() => { lookup.close(); fs.rmSync(HOME, { recursive: true, force: true }); });

test('store builder', async (t) => {
  const dicts = path.join(HOME, 'dicts');
  fs.mkdirSync(dicts);
  mk.termDictionary(path.join(dicts, 'terms.zip'),
                    { title: 'Terms', entries: 40, banks: 3 });
  mk.kanjiDictionary(path.join(dicts, 'kanji.zip'),
                     { title: 'Kanji', chars: ['一', '二', '三', '四'] });
  mk.pitchDictionary(path.join(dicts, 'pitch_test.zip'), { title: 'Pitch' });
  mk.freqDictionary(path.join(dicts, 'freq_test.zip'), { title: 'Freq' });
  const out = path.join(HOME, 'lookup');
  const result = build(dicts, out);

  await t.test('writes one folder per dictionary, the manifest and the labels', () => {
    const entries = store.readManifest(out);
    assert.deepStrictEqual(entries.map((entry) => [entry.label, entry.kind]),
                           [['Terms', 'term'], ['Kanji', 'kanji'], ['pitch', 'pitch'],
                            ['freq', 'freq']], 'in build order, with their kinds');
    for (const entry of entries) {
      assert.ok(fs.existsSync(path.join(out, entry.folder)), `${entry.label} has its folder`);
    }
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(HOME, 'dictionaries.json'))),
                           result.labels);
  });

  await t.test('leaves no partial folder behind', () => {
    assert.ok(!fs.existsSync(out + '.building'));
    assert.ok(!fs.existsSync(out + '.old'));
  });

  await t.test('counts what each archive held', () => {
    assert.strictEqual(result.counts['terms.zip'], 40);
    assert.strictEqual(result.counts['kanji.zip'], 4);
    assert.ok(result.counts['pitch_test.zip'] > 0 && result.counts['freq_test.zip'] > 0);
  });

  await t.test('glossaries survive the round trip unchanged', async () => {
    lookup.open(out);
    const archive = zip.open(path.join(dicts, 'terms.zip'));
    let checked = 0;
    for (const bank of archive.names().filter((n) => n.startsWith('term_bank')).sort()) {
      for (const [expression, , , , , glossary] of archive.readJSON(bank)) {
        const found = await lookup.lookup(Array.from(expression));
        const glosses = found.groups.filter((g) => g.surface === expression)
          .flatMap((g) => g.entries.map((e) => JSON.stringify(e.glosses)));
        assert.ok(glosses.includes(JSON.stringify(glossary)), `${expression} round-tripped`);
        checked++;
      }
    }
    archive.close();
    assert.strictEqual(checked, 40, 'every entry checked');
  });

  await t.test('a plain-string glossary is stored as written', async () => {
    const dir = path.join(HOME, 'plain');
    mk.termDictionary(path.join(dir, 'plain.zip'),
                      { title: 'Plain', entries: 3, shape: 'plain' });
    const plainStore = path.join(HOME, 'plain-lookup');
    build(dir, plainStore);
    lookup.open(plainStore);
    const found = await lookup.lookup(['語', '0']);
    const [gloss] = found.groups[0].entries[0].glosses;
    assert.strictEqual(typeof gloss, 'string', 'kept as a string, not wrapped');
    assert.match(gloss, /meaning/);
  });

  await t.test('a bad CRC is tolerated, because real archives have them', () => {
    const dir = path.join(HOME, 'crc');
    mk.pitchDictionary(path.join(dir, 'nhkish_test.zip'),
                       { title: 'BadCRC', corruptCrc: true });
    const r = build(dir, path.join(HOME, 'crc-lookup'));
    assert.ok(r.counts['nhkish_test.zip'] > 0, 'imported despite the checksum');
  });

  await t.test('an archive that is not a dictionary is reported, not imported', () => {
    const junk = path.join(dicts, 'junk.zip');
    mk.notADictionary(junk);
    const found = discover(dicts);
    assert.ok(found.skipped.some((s) => s.name === 'junk.zip'));
    assert.ok(!found.term.includes('junk.zip'));
    fs.rmSync(junk);
  });

  await t.test('a file that is not a zip at all is reported too', () => {
    const bad = path.join(dicts, 'notazip.zip');
    fs.writeFileSync(bad, 'definitely not a zip');
    assert.strictEqual(classify(bad).kind, null);
    assert.ok(discover(dicts).skipped.some((s) => s.name === 'notazip.zip'));
    fs.rmSync(bad);
  });
});

test('progress starts at nothing and ends at everything', (t) => {
  // Progress counts finished banks, so the first report must not read 100%.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-prog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dicts = path.join(dir, 'dicts');
  for (const name of ['one', 'two', 'three']) {
    mk.termDictionary(path.join(dicts, `${name}.zip`), { title: name, entries: 4, banks: 2 });
  }
  const seen = [];
  build(dicts, path.join(dir, 'lookup'), (p) => seen.push(p));

  const pct = (p) => Math.round(100 * (p.done || 0) / p.total);
  assert.strictEqual(pct(seen[0]), 0, 'the first report is not "finished"');
  assert.strictEqual(pct(seen.at(-1)), 100, 'the last one is');
  for (let i = 1; i < seen.length; i++) {
    assert.ok(pct(seen[i]) >= pct(seen[i - 1]), 'progress never goes backwards');
  }
  assert.ok(seen.map(pct).some((n) => n > 0 && n < 100), 'there are steps in between');
});

test('reading an archive does not leave it open', () => {
  // installed() classifies every archive on each settings render, so a leaked
  // zip handle per call would run the process out of file descriptors.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-fd-'));
  for (const n of ['a', 'b', 'c']) {
    mk.termDictionary(path.join(dir, n + '.zip'), { title: n, entries: 2 });
  }
  const open = require('../fixtures/open-files.js').openFiles;
  const before = open();
  for (let i = 0; i < 20; i++) {
    for (const n of ['a', 'b', 'c']) classify(path.join(dir, n + '.zip'));
  }
  const after = open();
  fs.rmSync(dir, { recursive: true, force: true });
  // 60 classifications, with a small margin for whatever else the process opens.
  assert.ok(after - before < 10,
            `${after - before} more open files after 60 classifications`);
});

test('a build closes every archive it read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-fd2-'));
  const dicts = path.join(dir, 'dicts');
  fs.mkdirSync(dicts);
  mk.termDictionary(path.join(dicts, 'terms.zip'), { title: 'T', entries: 3 });
  mk.kanjiDictionary(path.join(dicts, 'kanji.zip'), { title: 'K' });
  mk.pitchDictionary(path.join(dicts, 'pitch_p.zip'), { title: 'P' });
  mk.freqDictionary(path.join(dicts, 'freq_f.zip'), { title: 'F' });
  const open = require('../fixtures/open-files.js').openFiles;
  const before = open();
  build(dicts, path.join(dir, 'lookup'));
  const after = open();
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(after - before < 8, `${after - before} files left open by one build`);
});
