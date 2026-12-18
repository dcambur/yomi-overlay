// Serving a dictionary's images straight out of its archive: right bytes, no
// path escapes to the filesystem, and a bounded number of archives held open.

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-media-'));
process.env.YOMI_USER_DIR = HOME;

const ROOT = path.resolve(__dirname, '../..');
const mk = require('../fixtures/make-dictionary.js');
const media = require(path.join(ROOT, 'app/main/media.js'));

const DICTS = path.join(HOME, 'dicts');
fs.mkdirSync(DICTS, { recursive: true });

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h9v9H0z"/></svg>';
/** A dictionary that ships an image, the way the monolinguals do. */
function withMedia(file, title) {
  mk.writeZip(path.join(DICTS, file), {
    'index.json': JSON.stringify({ title, format: 3, revision: 'test' }),
    'term_bank_1.json': JSON.stringify([['語', 'ご', '', '', 0, ['x'], 0, '']]),
    'icons/一.svg': SVG,
    'icons/big.png': Buffer.alloc(2048, 7),
  });
}
withMedia('a.zip', 'Alpha');
withMedia('b.zip', 'Beta');
withMedia('c.zip', 'Gamma');
withMedia('d.zip', 'Delta');
withMedia('e.zip', 'Eps/ilon');   // a title with a slash in it, as a label

// The handler asks the dictionaries module where an archive is; this is that
// module's shape, without an index or a config to build first.
const dictionaries = {
  DICTS_DIR: DICTS,
  installed: () => fs.readdirSync(DICTS).filter((f) => f.endsWith('.zip')).map((file) => ({
    file,
    label: { 'a.zip': 'Alpha', 'b.zip': 'Beta',
             'c.zip': 'Gamma', 'd.zip': 'Delta', 'e.zip': 'Eps/ilon' }[file],
  })),
};

const url = (dict, name) => 'yomi-media://media/' + encodeURIComponent(dict) + '/'
  + name.split('/').map(encodeURIComponent).join('/');

after(() => { media.forget(); fs.rmSync(HOME, { recursive: true, force: true }); });

test('an image comes back as itself', async () => {
  const res = media.serve(url('Alpha', 'icons/一.svg'), dictionaries);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('content-type'), 'image/svg+xml');
  assert.strictEqual(await res.text(), SVG, 'byte for byte, out of the archive');
});

test('the content type follows the file, not the dictionary', async () => {
  const res = media.serve(url('Alpha', 'icons/big.png'), dictionaries);
  assert.strictEqual(res.headers.get('content-type'), 'image/png');
  assert.strictEqual((await res.arrayBuffer()).byteLength, 2048);
});

test('a path that is not an entry cannot reach the filesystem', async () => {
  // The path comes from dictionary data, so it is untrusted. It is only looked
  // up inside the archive, never on disk.
  const secret = path.join(HOME, 'secret.txt');
  fs.writeFileSync(secret, 'do not serve me');
  for (const name of ['../secret.txt', '../../secret.txt', '/etc/hosts',
                      'icons/../../secret.txt']) {
    const res = media.serve(url('Alpha', name), dictionaries);
    // Refused by either guard: the URL parser drops ../, and what survives is
    // looked up in the archive. Which one fires does not matter.
    assert.notStrictEqual(res.status, 200, `${name} must not be served`);
    assert.ok(!(await res.text()).includes('do not serve me'),
              `${name} did not reach the filesystem`);
  }
});

test('a label with a slash in it still finds its archive', async () => {
  // Labels come from the archive's own title, which nobody sanitises. The
  // renderer encodes the label as one segment; the handler must not split it.
  const res = media.serve(url('Eps/ilon', 'icons/一.svg'), dictionaries);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(await res.text(), SVG);
});

test('a dictionary nobody has installed is a 404, not a crash', () => {
  assert.strictEqual(media.serve(url('Nope', 'icons/一.svg'), dictionaries).status, 404);
});

test('a malformed request is refused', () => {
  assert.strictEqual(media.serve('yomi-media://media/', dictionaries).status, 400);
  assert.strictEqual(media.serve('yomi-media://media/OnlyADictionary', dictionaries).status, 400);
});

test('the open archives stay bounded', async () => {
  // Each served dictionary holds a handle open; unbounded, a long scroll would
  // run out of file descriptors.
  const count = require('../fixtures/open-files.js').openFiles;
  media.forget();
  const before = count();
  for (let i = 0; i < 30; i++) {
    for (const d of ['Alpha', 'Beta', 'Gamma', 'Delta']) {
      await media.serve(url(d, 'icons/一.svg'), dictionaries).text();
    }
  }
  const held = count();
  assert.ok(held - before < 8,
            `${held - before} open files after 120 requests across four dictionaries`);
  media.forget();
  assert.ok(count() - before < 4, 'and forget() closes them');
});
