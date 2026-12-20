// The setup window in a real hidden page, with a main process that answers what
// each test tells it to. Runs beside the other page suites (pages.js).
//
//   test/run.sh pages

const { BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..', '..');
const { CATALOGUE } = require(path.join(ROOT, 'app', 'main', 'dictionaries.js'));

const results = [];
async function test(name, fn) {
  try { await fn(); results.push([true, name]); }
  catch (e) { results.push([false, name, e.message]); }
}
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what, probe, ms = 5000) {
  for (const end = Date.now() + ms; ;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > end) throw new Error(`waited ${ms}ms for ${what}`);
    await settle(50);
  }
}

// What the main process says is true, and what the page asked of it.
let world;
let asked;
const li = (content) => ({ tag: 'li', content });
const GLOSS = { type: 'structured-content', content: [
  { tag: 'ul', data: { content: 'glossary' },
    content: [li('to be born'), li('to <b>appear</b>'), li('third')] }] };
const ENTRY = { surface: '生まれた', base: '生まれる', matchLength: 4,
                entries: [{ reading: 'うまれる', dict: 'Jitendex', glosses: [GLOSS] }] };
const APPS = [
  { bundle: 'com.example.reader', app: 'Reader', title: '吾輩は猫である', icon: '' },
  { bundle: null, app: 'Game.exe', title: '<img src=x>', icon: '' },
];

function fresh(over = {}) {
  world = {
    state: { screenRecording: false, trigger: { mode: 'hold', modifier: 'shift' }, target: null,
             dictionaries: [], jobs: {}, anki: { enabled: false, deck: null },
             catalogue: CATALOGUE.map(({ id, label, mb }) => ({ id, label, mb })),
             ...(over.state || {}) },
    apps: over.apps || APPS,
    anki: { installed: true, addon: false, running: false, answers: false, refused: null,
            mb: 220,
            ...(over.anki || {}) },
    prepare: over.prepare || { ok: true },
    imported: over.imported || { ok: true, added: [{}] },
    // Every word of the page is one the dictionary has; its punctuation is not.
    answer: (text) => (/^[。、]/.test(text) ? null
      : { ...ENTRY, matchLength: /^生まれた/.test(text) ? 4 : 1 }),
  };
  asked = { allow: 0, reopen: 0, close: 0, download: [], target: null, anki: null, get: 0,
            prepare: 0, restart: 0, lapis: 0, later: 0, cancel: 0, lookup: null };
}

function channels() {
  const on = { 'setup:allow': 'allow', 'setup:reopen': 'reopen', 'setup:close': 'close',
               'setup:anki-get': 'get', 'setup:anki-cancel': 'cancel' };
  for (const [ch, key] of Object.entries(on)) ipcMain.on(ch, () => { asked[key]++; });
  ipcMain.handle('setup:state', () => world.state);
  ipcMain.handle('setup:apps', () => world.apps);
  ipcMain.handle('setup:window-later', () => { asked.later++; });
  ipcMain.handle('setup:dictionaries', (_e, ids) => { asked.download.push(ids); });
  ipcMain.handle('setup:anki', () => world.anki);
  ipcMain.handle('setup:anki-prepare', () => { asked.prepare++; return world.prepare; });
  ipcMain.handle('setup:anki-restart', () => { asked.restart++; return { ok: true }; });
}

const consoleMessages = [];
const wins = [];
/** The page, opened on a world. */
async function open(over, size = {}) {
  fresh(over);
  for (const w of wins.splice(0)) w.destroy();
  const win = new BrowserWindow({
    show: false, width: 940, height: 600, useContentSize: true, ...size,
    webPreferences: { preload: path.join(ROOT, 'app', 'preload', 'setup.js'),
                      contextIsolation: true, nodeIntegration: false },
  });
  wins.push(win);
  win.webContents.on('console-message', ({ message }) => {
    consoleMessages.push(message);
    if (process.env.VERBOSE) console.log('    [setup] ' + message);
  });
  // Lookups and Lapis are the overlay's and Settings' channels, answered here for
  // this window alone: the other suites answer them for theirs.
  win.webContents.ipc.handle('lookup', (_e, glyphs, hint) => {
    asked.lookup = { text: glyphs.join(''), hint };
    return world.answer(glyphs.join(''));
  });
  win.webContents.ipc.handle('cfg:save', (_e, next) => { asked.target = next.target; });
  win.webContents.ipc.handle('cfg:anki', (_e, next) => { asked.anki = next; });
  win.webContents.ipc.handle('dict:import', () => world.imported);
  win.webContents.ipc.handle('anki:install', () => {
    asked.lapis++; world.anki.model = true; return { ok: true };
  });
  await win.loadFile(path.join(ROOT, 'app', 'setup', 'setup.html'));
  const js = (code) => win.webContents.executeJavaScript(code);
  const page = {
    win, js,
    h: () => js("document.querySelector('h1')?.textContent || ''"),
    text: () => js("document.getElementById('step').innerText"),
    lit: (k) => js(`document.getElementById('stage').dataset.${k}`),
    pop: () => js(`window.popupView.visible()
      ? document.getElementById('popup').innerText : ''`),
    at: (title) => waitFor(`"${title}"`, async () => (await page.h()) === title),
    /** Click the button that says `text`. */
    async click(text) {
      const hit = await js(`(() => { const b = [...document.querySelectorAll('#step button')]
        .find((x) => x.textContent.trim().startsWith(${JSON.stringify(text)}) && !x.disabled);
        if (b) b.click(); return !!b; })()`);
      assert.ok(hit, `no button "${text}" to click`);
      await settle();
    },
    enabled: (text) => js(`[...document.querySelectorAll('#step button')].some((x) =>
      x.textContent.trim().startsWith(${JSON.stringify(text)}) && !x.disabled)`),
    push: (p) => win.webContents.send('dict:progress', p),
    ankiPush: (p) => win.webContents.send('setup:anki-progress', p),
    /** The marks over the step: d(one), o(n it), or - for ahead. */
    marks: () => js(`[...document.querySelectorAll('.dots li')]
      .map((e) => e.className[0] || '-').join('')`),
    bar: () => js("document.querySelector('.prog').style.getPropertyValue('--p')"),
    /** The glyphs the open popup answers for. */
    hit: () => js(`[...document.querySelectorAll('.g.hit')]
      .map((g) => g.textContent).join('')`),
    /** The mouse over the glyph where `text` starts on the page. */
    async pointAt(text) {
      const [x, y] = await js(`(() => {
        const all = [...document.querySelectorAll('.g')];
        const i = all.map((g) => g.textContent).join('')
          .indexOf(${JSON.stringify(text)});
        const r = all[i].getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2].map(Math.round); })()`);
      win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      await settle(150);
    },
    async hold() {
      win.webContents.sendInputEvent(
        { type: 'keyDown', keyCode: 'Shift', modifiers: ['shift'] });
      await settle(150);
    },
  };
  await waitFor('the first step', page.h);
  return page;
}

const ON = { screenRecording: true };
const READY = { ...ON, dictionaries: ['Jitendex'] };
const CHOSEN = { bundle: 'com.example.reader', app: null, windowId: null, label: 'Reader' };

async function run() {
  await test('a fresh install: the permission first, and nothing past it', async () => {
    const p = await open({});
    assert.strictEqual(await p.h(), 'Allow access');
    assert.strictEqual(await p.lit('lit'), 'no', 'the page is readable before the app is');
    assert.ok(!await p.enabled('Continue'), 'Continue works without the permission');
    await p.click('Allow');
    assert.strictEqual(asked.allow, 1);
    assert.match(await p.text(), /Turn on Yomi Overlay in the list/);
    assert.match(await p.text(), /offers to quit the app, choose Later/);
    assert.match(await p.text(), /Already on\? Reopen the app/);
    await p.click('Already on?');
    assert.strictEqual(asked.reopen, 1);
  });

  await test('turned on in System Settings: the step notices by itself', async () => {
    const p = await open({});
    await p.click('Allow');
    world.state.screenRecording = true;
    await waitFor('Continue', () => p.enabled('Continue'));
    assert.strictEqual(await p.lit('lit'), 'yes', 'the page is still dark');
    assert.ok(!/Reopen the app/.test(await p.text()), 'it still says to reopen');
    await p.click('Continue');
    await p.at('Add a dictionary');
  });

  await test('once the permission is there, it is not asked about again', async () => {
    const p = await open({ state: { ...READY, target: CHOSEN } });
    assert.strictEqual(await p.h(), 'Allow access');
    let times = 0;
    ipcMain.removeHandler('setup:state');
    ipcMain.handle('setup:state', () => { times++; return world.state; });
    await settle(2000);
    assert.strictEqual(times, 0, `asked ${times} times in 2 s, a helper started for each`);
  });

  await test('reopened half-way, it picks up at the first step left', async () => {
    assert.strictEqual(await (await open({ state: ON })).h(), 'Add a dictionary');
    assert.strictEqual(await (await open({ state: READY })).h(), 'Choose a window');
    const p = await open({ state: { ...READY, target: CHOSEN } });
    assert.strictEqual(await p.h(), 'Allow access', 'all done, opened from the menu');
  });

  await test('Jitendex is ticked, extras are not, and the button says the size', async () => {
    const p = await open({ state: ON });
    assert.ok(await p.enabled('Download 37 MB'));
    await p.js(`(() => { const box = document.querySelector('[data-check="extra"]');
      box.focus(); box.click(); })()`);
    await settle();
    assert.ok(await p.enabled('Download 73 MB'), await p.text());
    assert.strictEqual(await p.js('document.activeElement.dataset.check'), 'extra',
                       'ticking a box lost the keyboard focus');
    await p.click('Download');
    assert.deepStrictEqual(asked.download,
                           [['jitendex'], ['jmnedict', 'kanjidic', 'jpdb', 'bccwj']]);
    assert.ok(!await p.enabled('Continue'), 'on past a dictionary that is not there yet');
    world.state.dictionaries = ['Jitendex'];
    p.push({ job: 'Jitendex', phase: 'done' });
    await settle();
    assert.ok(!await p.enabled('Continue'), 'on while the extras are still coming');
    p.push({ job: 'Extras', phase: 'error', message: 'fetch failed' });
    await settle();
    assert.ok(await p.enabled('Continue'), 'extras that failed keep the step shut');
  });

  await test('extras added while Jitendex is coming: asked for once each', async () => {
    const p = await open({ state: ON });
    await p.click('Download 37 MB');
    p.push({ job: 'Jitendex', phase: 'downloading', got: 5, total: 37 });
    await settle();
    await p.js("document.querySelector('[data-check=\"extra\"]').click()");
    await settle();
    await p.click('Download 36 MB');
    assert.deepStrictEqual(asked.download,
                           [['jitendex'], ['jmnedict', 'kanjidic', 'jpdb', 'bccwj']]);
    assert.match(await p.text(), /Jitendex\s+Downloading…/);
  });

  await test('the keyboard is not left nowhere when its button goes', async () => {
    const p = await open({ state: ON });
    await p.js("document.querySelector('[data-act=\"download\"]').focus()");
    await p.click('Download');
    assert.strictEqual(await p.js('document.activeElement.tagName'), 'H1');
  });

  await test('a first dictionary without the word: the next one draws the card', async () => {
    const p = await open({ state: ON });
    const known = world.answer;
    world.answer = () => null;
    world.state.dictionaries = ['JPDB'];
    p.push({ job: 'import', phase: 'done' });
    await settle();
    assert.strictEqual(await p.pop(), '');
    world.answer = known;
    world.state.dictionaries = ['JPDB', 'Jitendex'];
    p.push({ job: 'Jitendex', phase: 'done' });
    await waitFor('the card', async () => /うまれる/.test(await p.pop()));
  });

  await test('a download shows how far it is, then that it is done', async () => {
    const p = await open({ state: ON });
    await p.click('Download');
    p.push({ job: 'Jitendex', phase: 'downloading', got: 18.5, total: 37 });
    await settle();
    assert.strictEqual(await p.bar(), '0.300');
    p.push({ job: 'Jitendex', phase: 'indexing', done: 1, total: 4 });
    await settle();
    assert.strictEqual(await p.bar(), '0.700', 'the bar went back for the second half');
    assert.match(await p.text(), /Preparing…/);
    assert.strictEqual(await p.pop(), '', 'a card with no dictionary to answer');
    world.state.dictionaries = ['Jitendex'];
    p.push({ job: 'Jitendex', phase: 'done' });
    await waitFor('the entry', async () => /うまれる/.test(await p.pop()));
    assert.strictEqual(await p.hit(), '生まれた');
    assert.ok(!/<b>/.test(await p.js("document.getElementById('popup').innerHTML")),
              'a gloss became markup');
    assert.match(await p.pop(), /third/, 'a meaning is missing');
  });

  await test('no internet: it says so, and trying again asks again', async () => {
    const p = await open({ state: ON });
    await p.click('Download');
    p.push({ job: 'Jitendex', phase: 'error', message: 'fetch failed' });
    await settle();
    assert.match(await p.text(), /No internet connection/);
    assert.ok(!await p.enabled('Continue'), 'Continue with no dictionary and none coming');
    await p.click('Try again');
    assert.strictEqual(asked.download.length, 2);
  });

  await test('a file that is not a dictionary: said, in words', async () => {
    const p = await open({ state: ON, imported: { ok: false, failed: [{ file: 'x.zip' }] } });
    await p.click('Use my own');
    assert.match(await p.text(), /x\.zip isn’t a Yomitan dictionary\./);
    const both = [{ file: 'x.zip' }, { file: '<b>.zip' }];
    const q = await open({ state: ON, imported: { ok: true, failed: both } });
    await q.click('Use my own');
    assert.match(await q.text(), /These aren’t Yomitan dictionaries: x\.zip, <b>\.zip/);
  });

  await test('their own, being added: which, and how far, from the start', async () => {
    const p = await open({ state: ON });
    p.push({ job: 'import', phase: 'indexing', names: ['明鏡国語辞典'], done: 1, total: 4 });
    await settle();
    assert.match(await p.text(), /明鏡国語辞典\s+Preparing…/);
    assert.strictEqual(await p.bar(), '0.250');
    const names = ['明鏡国語辞典', '<i>大辞林</i>', 'NHK'];
    p.push({ job: 'import', phase: 'queued', names });
    await settle();
    assert.match(await p.text(), /3 dictionaries\s+明鏡国語辞典, <i>大辞林<\/i>, NHK\s+Waiting…/);
    p.push({ job: 'import', phase: 'indexing', names, done: 3, total: 4 });
    await settle();
    assert.strictEqual(await p.bar(), '0.750');
    world.state.dictionaries = names;
    p.push({ job: 'import', phase: 'done' });
    await waitFor('the end', async () => !/Preparing|Waiting/.test(await p.text()));
    assert.match(await p.text(), /3 dictionaries\s+明鏡国語辞典/);
  });

  await test('the page answers at every step once there is a dictionary', async () => {
    const p = await open({ state: ON });
    await p.pointAt('吾輩');
    await p.hold();
    assert.strictEqual(asked.lookup, null, 'a word with no dictionary to look in');
    world.state.dictionaries = ['Jitendex'];
    p.push({ job: 'Jitendex', phase: 'done' });
    for (const step of ['Add a dictionary', 'Choose a window', 'Save words to Anki']) {
      await p.at(step);
      await p.pointAt('猫');
      await p.hold();
      await waitFor(`a card at "${step}"`, async () => await p.hit() === '猫');
      assert.match(asked.lookup.text, /^猫である。名前/, 'not the text from there on');
      assert.strictEqual(asked.lookup.hint, 'わがはい', 'the furigana was not passed on');
      assert.strictEqual(await p.h(), step, 'a look-up moved the step on');
      if (step !== 'Save words to Anki') {
        await p.click(step === 'Choose a window' ? 'Skip' : 'Continue');
      }
    }
  });

  await test('with a dictionary of their own, Jitendex is no longer in the way', async () => {
    const p = await open({ state: ON });
    p.push({ job: 'import', phase: 'indexing', names: ['三省堂国語辞典'] });
    await settle();
    assert.ok(!await p.enabled('Continue') && !await p.enabled('Download'));
    world.state.dictionaries = ['三省堂国語辞典'];
    await p.click('Use my own');
    assert.match(await p.text(), /三省堂国語辞典/);
    assert.ok(await p.enabled('Continue'), await p.text());
  });

  await test('ticks they chose stay when their own is added', async () => {
    const p = await open({ state: ON });
    await p.js('document.querySelector(\'[data-check="extra"]\').click()');
    await settle();
    p.push({ job: 'import', phase: 'indexing', names: ['三省堂国語辞典'] });
    await settle();
    assert.strictEqual(await p.js('document.querySelector(\'[data-check="base"]\').checked'),
                       true, 'Jitendex was unticked');
    assert.ok(/Download 73 MB/.test(await p.text()), await p.text());
  });

  await test('an app is picked and followed by name, its window not pinned', async () => {
    const p = await open({ state: READY });
    await waitFor('the apps', async () => /Game\.exe/.test(await p.text()));
    assert.strictEqual(await p.js("document.querySelectorAll('#step img').length"), 0,
                       'a window title became markup');
    assert.ok(!await p.enabled('Continue'));
    await p.click('Game.exe');
    assert.strictEqual(await p.lit('ring'), 'yes');
    await p.click('Continue');
    const game = { bundle: null, app: 'Game.exe', windowId: null, label: 'Game.exe' };
    assert.deepStrictEqual(asked.target, game);
    await p.at('Save words to Anki');
  });

  await test('Continue pressed twice goes on one step', async () => {
    const p = await open({ state: READY });
    await waitFor('the apps', async () => /Reader/.test(await p.text()));
    await p.click('Reader');
    await p.js(`(() => { const b = document.querySelector('[data-act="next"]');
      b.click(); b.click(); })()`);
    await settle(200);
    assert.strictEqual(await p.h(), 'Save words to Anki');
  });

  await test('many apps open: the list scrolls, the window and its buttons stay', async () => {
    const apps = Array.from({ length: 20 }, (_, i) => (
      { bundle: `com.example.${i}`, app: `App ${i}`, title: `App ${i}`, icon: '' }));
    const p = await open({ state: READY, apps });
    await waitFor('the apps', async () => /App 19/.test(await p.text()));
    const at = await p.js(`(() => {
      const box = (q) => document.querySelector(q).getBoundingClientRect().bottom;
      const body = document.querySelector('.body');
      return { foot: box('.foot'), stage: box('.stage'), high: innerHeight,
               scrolls: body.scrollHeight > body.clientHeight + 200,
               subs: document.querySelectorAll('.pick:not([data-app=front]) small')
                 .length }; })()`);
    assert.ok(at.foot <= at.high && at.stage <= at.high, JSON.stringify(at));
    assert.ok(at.scrolls, 'the list does not scroll');
    assert.strictEqual(at.subs, 0, "an app's name is said twice");
  });

  await test('the window can wait: Skip, and the end says where to choose it', async () => {
    const p = await open({ state: READY });
    await waitFor('the apps', async () => /Reader/.test(await p.text()));
    await p.click('Skip');
    await p.at('Save words to Anki');
    assert.strictEqual(asked.later, 1);
    assert.strictEqual(asked.target, null, 'a window was saved');
    await waitFor('what Anki has', async () => /AnkiConnect/.test(await p.text()));
    await p.click('Skip');
    await p.at('Hold Shift and point at a word');
    await p.pointAt('猫');
    await p.hold();
    await p.at('One thing left');
    assert.match(await p.text(), /Choose a window under 読/);
    assert.ok(!await p.enabled('Start reading'));
    await p.click('Done');
    assert.strictEqual(asked.close, 1);
  });

  await test('nothing open: it says what to do, and sees the app arrive', async () => {
    const p = await open({ state: READY, apps: [] });
    await waitFor('the hint', async () => /Open the app you read in/.test(await p.text()));
    world.apps = APPS;
    await waitFor('the app', async () => /Reader/.test(await p.text()));
  });

  const toAnki = async (anki, over = {}) => {
    const p = await open({ state: READY, anki, ...over });
    await waitFor('the apps', async () => /Reader/.test(await p.text()));
    await p.click('Reader');
    await p.click('Continue');
    await p.at('Save words to Anki');
    await waitFor('what Anki has', async () => /AnkiConnect/.test(await p.text()));
    return p;
  };

  await test('no Anki: its size, and Skip', async () => {
    const p = await toAnki({ installed: false });
    assert.match(await p.text(), /220 MB/);
    await p.click('Skip');
    await p.at('Hold Shift and point at a word');
    assert.strictEqual(asked.anki, null, 'skipping turned Anki on');
  });

  await test('Anki: one button adds the add-on, the restart and the cards', async () => {
    const p = await toAnki({ running: true }, { prepare: { ok: true, restart: true } });
    world.anki.addon = false;
    // The add-on lands while Anki runs, so Anki has to start again to load it.
    ipcMain.removeHandler('setup:anki-prepare');
    ipcMain.handle('setup:anki-prepare', () => {
      world.anki.addon = true;
      return world.prepare;
    });
    await p.click('Set up');
    await waitFor('the restart', () => p.enabled('Restart Anki'));
    await p.click('Restart Anki');
    assert.strictEqual(asked.restart, 1);
    assert.match(await p.text(), /Opening Anki…/);
    Object.assign(world.anki, { answers: true, model: false, decks: ['Default', 'Mining'] });
    await waitFor('the deck', async () => /Deck/.test(await p.text()));
    assert.strictEqual(asked.lapis, 1);
    assert.match(await p.pop(), /in Anki/);
    await p.click('Continue');
    assert.deepStrictEqual(asked.anki, { enabled: true, deck: 'Mining' });
  });

  await test('no Anki: one button installs it, says how far, then its language', async () => {
    const p = await toAnki({ installed: false });
    let finish;
    ipcMain.removeHandler('setup:anki-prepare');
    ipcMain.handle('setup:anki-prepare', () => new Promise((r) => { finish = r; }));
    await p.click('Set up');
    assert.match(await p.text(), /Downloading…/);
    const getting = { phase: 'downloading', got: 55, total: 220 };
    world.anki.getting = getting;
    p.ankiPush(getting);
    await settle();
    assert.strictEqual(await p.bar(), '0.250');
    assert.ok(!await p.enabled('Skip'), 'on while Anki is coming');
    await p.click('Cancel');
    assert.strictEqual(asked.cancel, 1);
    p.ankiPush({ phase: 'installing' });
    await settle();
    assert.match(await p.text(), /Installing…/);
    assert.ok(!await p.enabled('Skip') && !await p.enabled('Cancel'));
    Object.assign(world.anki, { installed: true, addon: true, running: true, getting: null });
    finish({ ok: true, first: true });
    await waitFor('the language', async () => /Choose a language/.test(await p.text()));
    assert.ok(await p.enabled('Skip'), 'no way past an Anki waiting for its user');
    Object.assign(world.anki, { answers: true, model: false, decks: ['Default'] });
    await waitFor('the cards', () => p.enabled('Continue'));
    assert.strictEqual(asked.lapis, 1);
    assert.ok(!/Deck/.test(await p.text()), 'one deck, and it asks which');
    await p.click('Continue');
    assert.deepStrictEqual(asked.anki, { enabled: true, deck: 'Default' });
  });

  await test('a cancelled Anki leaves the step as it was', async () => {
    const p = await toAnki({ installed: false }, { prepare: { ok: false, cancelled: true } });
    ipcMain.removeHandler('setup:anki-prepare');
    ipcMain.handle('setup:anki-prepare', () => world.prepare);
    await p.click('Set up');
    await waitFor('the start again', () => p.enabled('Set up'));
    assert.ok(!/Couldn’t/.test(await p.text()) && await p.enabled('Skip'));
  });

  await test('Anki cannot be installed: again, or by hand', async () => {
    const p = await toAnki({ installed: false }, { prepare: { ok: false } });
    ipcMain.removeHandler('setup:anki-prepare');
    ipcMain.handle('setup:anki-prepare', () => world.prepare);
    await p.click('Set up');
    await waitFor('the reason', async () => /Couldn’t install it/.test(await p.text()));
    assert.ok(await p.enabled('Try again') && await p.enabled('Skip'));
    await p.click('Download it yourself');
    assert.strictEqual(asked.get, 1);
  });

  await test('AnkiConnect cannot be fetched: said, and Skip still works', async () => {
    const p = await toAnki({}, { prepare: { ok: false } });
    ipcMain.removeHandler('setup:anki-prepare');
    ipcMain.handle('setup:anki-prepare', () => world.prepare);
    await p.click('Set up');
    await waitFor('the reason', async () => /Couldn’t download it/.test(await p.text()));
    assert.ok(await p.enabled('Try again') && await p.enabled('Skip'));
  });

  await test('opened again while Anki is coming: how it ends is still said', async () => {
    let finish;
    ipcMain.removeHandler('setup:anki-prepare');
    ipcMain.handle('setup:anki-prepare', () => {
      asked.prepare++;
      return new Promise((r) => { finish = r; });
    });
    const getting = { phase: 'downloading', got: 55, total: 220 };
    const p = await toAnki({ installed: false, getting });
    await waitFor('the download', async () => /Downloading…/.test(await p.text()));
    assert.strictEqual(await p.bar(), '0.250');
    world.anki.getting = null;
    if (finish) finish({ ok: false, error: 'gone' });
    await waitFor('the reason', async () => /Couldn’t install it/.test(await p.text()));
    assert.strictEqual(asked.prepare, 1);
  });

  await test('Anki got by hand after a failure: its add-on is not blamed', async () => {
    const p = await toAnki({ installed: false }, { prepare: { ok: false } });
    ipcMain.removeHandler('setup:anki-prepare');
    ipcMain.handle('setup:anki-prepare', () => world.prepare);
    await p.click('Set up');
    await waitFor('the reason', async () => /Couldn’t install it/.test(await p.text()));
    world.anki.installed = true;
    await waitFor('Anki', async () => !/Couldn’t install it/.test(await p.text()));
    assert.ok(!/Couldn’t/.test(await p.text()), await p.text());
    assert.ok(await p.enabled('Set up'));
  });

  await test('a slow Anki is asked one question at a time', async () => {
    const p = await toAnki({ running: true, addon: true });
    let now = 0, most = 0;
    ipcMain.removeHandler('setup:anki');
    ipcMain.handle('setup:anki', async () => {
      most = Math.max(most, ++now);
      await settle(3000);              // what AnkiConnect is given to answer (anki.js)
      now--;
      return world.anki;
    });
    await settle(4300);
    ipcMain.removeHandler('setup:anki');
    ipcMain.handle('setup:anki', () => world.anki);
    assert.strictEqual(most, 1, `${most} at once`);
    assert.ok(await p.enabled('Skip'));
  });

  await test('a step done or skipped is marked so, and stays so on the way back', async () => {
    const p = await open({ state: ON });
    assert.strictEqual(await p.marks(), 'do---');
    world.state.dictionaries = ['Jitendex'];
    p.push({ job: 'Jitendex', phase: 'done' });
    await settle();
    await p.click('Continue');
    await p.click('Skip');
    await p.at('Save words to Anki');
    assert.strictEqual(await p.marks(), 'dddo-');
    await p.click('Back');
    assert.strictEqual(await p.marks(), 'ddo--');
    const all = await open({ state: { ...READY, target: CHOSEN } });
    assert.strictEqual(await all.marks(), 'odddd', 'opened again with everything done');
  });

  await test('holding the key over a word finishes it, with the mouse still', async () => {
    const p = await toAnki({ installed: false });
    await p.click('Skip');
    await p.pointAt('猫');
    assert.strictEqual(await p.pop(), '', 'a card without the key');
    await p.hold();
    await waitFor('the card', async () => /Jitendex/.test(await p.pop()));
    await p.at('You’re ready');
    assert.strictEqual(await p.marks(), 'ddddd');
    await p.click('Start reading');
    assert.strictEqual(asked.close, 1);
  });

  await test('a popup is inside the page with room to read, and covers no text', async () => {
    const p = await toAnki({ installed: false });
    await p.click('Skip');
    const bad = await p.js(`(async () => { const out = [];
      const s = document.getElementById('stage').getBoundingClientRect();
      const all = [...document.querySelectorAll('.g, .page rt')];
      const key = document.getElementById('key');
      for (const g of document.querySelectorAll('.g')) {
        const a = g.getBoundingClientRect();
        if (!await window.page.lookAt(a.left + a.width / 2, a.top + a.height / 2)) continue;
        const b = window.popupView.bounds();
        if (b.left < s.left || b.right > s.right || b.top < s.top || b.bottom > s.bottom) {
          out.push(g.textContent + ' outside');
        }
        if (b.height < 380) out.push(g.textContent + ' too short');
        for (const o of [...all, key]) {
          const r = o.getBoundingClientRect();
          if (r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top) {
            out.push(g.textContent + ' covers ' + o.textContent);
          }
        }
        window.page.hide();
      } return out; })()`);
    assert.deepStrictEqual(bad, []);
  });

  await test('the popup stays to be read, and closes once the mouse has left', async () => {
    const p = await toAnki({ installed: false });
    await p.click('Skip');
    await p.pointAt('猫');
    await p.hold();
    await p.at('You’re ready');
    const to = async (x, y) => {
      p.win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      await settle(150);
    };
    const r = await p.js('(({ left, top }) => ({ left, top }))(window.popupView.bounds())');
    await to(Math.round(r.left) + 40, Math.round(r.top) + 60);
    assert.match(await p.pop(), /うまれる/, 'it closed under the mouse');
    await to(900, 580);
    assert.strictEqual(await p.pop(), '', 'it is still open');
    assert.strictEqual(await p.hit(), '');
    await p.pointAt('。');
    await p.hold();
    assert.strictEqual(await p.pop(), '', 'a popup for a full stop');
  });

  await test('another key, or no key, is what the last step asks for', async () => {
    const all = { ...READY, target: CHOSEN };
    const last = async (trigger) => {
      const state = { ...all, target: null, trigger };
      const page = await toAnki({ installed: false }, { state });
      await page.click('Skip');
      return page;
    };
    const p = await last({ mode: 'hold', modifier: 'control' });
    assert.strictEqual(await p.h(), 'Hold Control and point at a word');
    const hover = await last({ mode: 'hover', modifier: 'shift' });
    assert.strictEqual(await hover.h(), 'Point at a word');
    assert.strictEqual(await hover.lit('key'), 'no', 'a key to hold, in hover mode');
  });

  await test('the permission turned off later: that alone, then Done', async () => {
    const p = await open({ state: { ...READY, screenRecording: false, target: CHOSEN } });
    assert.strictEqual(await p.h(), 'Screen Recording is off');
    assert.ok(!await p.enabled('Done'));
    world.state.screenRecording = true;
    await p.at('Screen Recording is on');
    await p.click('Done');
    assert.strictEqual(asked.close, 1);
  });

  await test('nothing is cut off, and nothing was blocked or thrown', async () => {
    const p = await toAnki({ running: true, addon: true });
    const cut = await p.js(`[...document.querySelectorAll('#step *')]
      .filter((e) => e.scrollWidth > e.clientWidth + 1
                     && getComputedStyle(e).overflowX !== 'visible')
      .map((e) => e.textContent)`);
    assert.deepStrictEqual(cut, []);
    const csp = await p.js(
      "document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]').content");
    assert.ok(!csp.includes('unsafe-inline'), csp);
    const bad = consoleMessages.filter((m) => /refus|violat|error|not allowed/i.test(m));
    assert.deepStrictEqual(bad, []);
  });
}

module.exports = async () => {
  channels();
  await run();
  for (const w of wins) w.destroy();
  const failed = results.filter(([ok]) => !ok);
  for (const [ok, name, why] of results) {
    console.log(ok ? `ok    ${name}` : `FAIL  ${name}\n        ${why}`);
  }
  console.log(`setup: ${results.length - failed.length}/${results.length} passed`);
  return failed.length;
};
