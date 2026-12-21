// What setup is told its dictionaries are doing (app/main/ipc.js, setup-ipc.js):
// the real handlers and the real queue, with Electron and the downloads stood in for.

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const BOX = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-setup-ipc-'));
process.env.YOMI_USER_DIR = BOX;

const handlers = {};
const electron = {
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; }, on() {} },
  app: {}, shell: {}, dialog: {}, nativeImage: {}, BrowserWindow: class {},
};
const load = Module._load;
Module._load = (id, ...rest) => (id === 'electron' ? electron : load(id, ...rest));

const main = (file) => require(path.join(ROOT, 'app', 'main', file));
const dictionaries = main('dictionaries.js');
const permissions = main('permissions.js');
permissions.checkScreenRecording = async () => true;
main('ipc.js').register({ anki: {}, tray: {}, overlayWindow: {}, ocrChild: {},
                          eventsChild: {} });
const { termDictionary } = require('../fixtures/make-dictionary.js');

const DICTS = dictionaries.DICTS_DIR;
after(() => { Module._load = load; fs.rmSync(BOX, { recursive: true, force: true }); });

const ask = (ch, ...args) => handlers[ch]({}, ...args);
const jobs = async () => (await ask('setup:state')).jobs;
const tick = () => new Promise((r) => setTimeout(r, 20));
// Up to 10 s: a forked index build is slow while other test lanes share the machine.
async function until(what, probe) {
  for (let i = 0; i < 500; i++) { if (await probe()) return; await tick(); }
  throw new Error(`never: ${what}`);
}
/** Downloads that put a small dictionary in place, or do what `odd` says for one. */
function downloads(odd = {}) {
  dictionaries.download = async (id) => {
    if (odd[id]) return odd[id]();
    const { file } = dictionaries.CATALOGUE.find((c) => c.id === id);
    fs.mkdirSync(DICTS, { recursive: true });
    termDictionary(path.join(DICTS, file), { title: id });
    return { file };
  };
}
const clean = () => fs.rmSync(DICTS, { recursive: true, force: true });

test('a download is in the list from the moment it starts', async () => {
  let fail;
  downloads({ jitendex: () => new Promise((_r, reject) => { fail = reject; }) });
  ask('setup:dictionaries', ['jitendex']);
  await tick();
  const early = await jobs();
  fail(new Error('fetch failed'));
  await until('the error', async () => (await jobs()).Jitendex?.phase === 'error');
  // Finding the address comes before the first byte, and setup may open in between.
  assert.strictEqual(early.Jitendex?.phase, 'downloading');
});

test('a dictionaries folder that cannot be read is an error, not a wait', async () => {
  clean();
  fs.writeFileSync(DICTS, 'not a folder');
  let lost = null;
  const onLost = (e) => { lost = e; };
  process.on('unhandledRejection', onLost);
  try {
    ask('setup:dictionaries', ['jitendex']);
    await tick();
    assert.strictEqual(lost, null, `nobody caught: ${lost}`);
    assert.strictEqual((await jobs()).Jitendex?.phase, 'error');
  } finally { process.off('unhandledRejection', onLost); clean(); }
});

test('extras that stop half-way: what did arrive can be looked up', async () => {
  downloads({ kanjidic: () => { throw new Error('fetch failed'); } });
  ask('setup:dictionaries', ['jmnedict', 'kanjidic']);
  await until('the error', async () => (await jobs()).Extras?.phase === 'error');
  assert.deepStrictEqual((await ask('setup:state')).dictionaries, ['Names']);
  clean();
});

test('Extras brings stroke order too, counted in its size and its bar', async () => {
  const strokes = main('strokes.js');
  const real = { download: strokes.download, available: strokes.available };
  let fetched = 0;
  strokes.available = () => fetched > 0;
  strokes.download = async (progress) => {
    progress({ got: 1, total: 1 });
    fetched++;
    return 1;
  };
  try {
    downloads();
    const before = await ask('setup:state');
    assert.deepStrictEqual(before.strokes, { installed: false, mb: strokes.MB });
    ask('setup:dictionaries', ['jmnedict']);
    await until('stroke order', async () => (await ask('setup:state')).strokes.installed);
    assert.strictEqual(fetched, 1, 'downloaded once');
    ask('setup:dictionaries', ['jitendex']);
    const named = async (label) => (await ask('setup:state')).dictionaries.includes(label);
    await until('Jitendex', () => named('Jitendex'));
    assert.strictEqual(fetched, 1, 'Jitendex alone does not bring it');
  } finally { Object.assign(strokes, real); clean(); }
});
