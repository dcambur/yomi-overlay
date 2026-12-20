// Settings sanitisation. These values reach the capture child's argv, so a
// malformed one must be caught here, not as a child that fails for no clear reason.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Its own user directory, so a checkout's real data/config.json is never read.
process.env.YOMI_USER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-config-'));
const cfg = require(path.resolve(__dirname, '..', '..', 'app', 'main', 'config.js'));
const { sanitize, load } = cfg;

const cur = load();

test('a non-string bundle becomes null rather than reaching --bundle', () => {
  const out = sanitize({ target: { bundle: 123, app: 7, windowId: 'abc' } }, cur);
  assert.strictEqual(out.target.bundle, null);
  assert.strictEqual(out.target.app, null);
  assert.strictEqual(out.target.windowId, null);
});

test('a valid target survives untouched', () => {
  const target = { bundle: 'com.amazon.Lassen', app: null, windowId: 42, label: 'Kindle' };
  const out = sanitize({ target }, cur);
  assert.deepStrictEqual(out.target, target);
});

test('an app with no bundle id is kept by name, and the name labels it', () => {
  // What the picker sends for a CrossOver .exe: --list-all reports bundle "".
  const out = sanitize({ target: { bundle: '', app: 'Game.exe', windowId: null } }, cur);
  assert.deepStrictEqual(out.target,
                         { bundle: null, app: 'Game.exe', windowId: null, label: 'Game.exe' });
});

test('an unknown modifier or mode falls back instead of reaching --modifier', () => {
  const trigger = { modifier: 'evil', mode: 'nonsense', hoverDelayMs: 99999 };
  const out = sanitize({ trigger }, cur);
  assert.strictEqual(out.trigger.modifier, cur.trigger.modifier);
  assert.strictEqual(out.trigger.mode, cur.trigger.mode);
  assert.strictEqual(out.trigger.hoverDelayMs, cur.trigger.hoverDelayMs);
});

test('every real modifier is accepted', () => {
  for (const m of ['shift', 'control', 'option', 'command']) {
    assert.strictEqual(sanitize({ trigger: { modifier: m } }, cur).trigger.modifier, m);
  }
});

test('engine and interval are clamped to what yomi accepts', () => {
  const out = sanitize({ engine: 'rm -rf /', interval: -5 }, cur);
  assert.strictEqual(out.engine, cur.engine);
  assert.strictEqual(out.interval, cur.interval);
  assert.strictEqual(sanitize({ engine: 'vision' }, cur).engine, 'vision');
});

test('voting counts stay in range', () => {
  const out = sanitize({ voting: { passes: 'a', everyN: 0 } }, cur);
  assert.strictEqual(out.voting.passes, cur.voting.passes);
  assert.strictEqual(out.voting.everyN, cur.voting.everyN);
});

test('dictionary entries are normalised, junk dropped', () => {
  const out = sanitize({ dictionaries: [
    { name: 'Jitendex', enabled: 'yes' }, { name: '', enabled: true }, null, { enabled: true },
  ] }, cur);
  assert.deepStrictEqual(out.dictionaries, [{ name: 'Jitendex', enabled: true }]);
});

test('anki settings are normalised and merged over what was there', () => {
  const out = sanitize({ anki: { enabled: 1, deck: '  Mining ', tags: ['a', ' b ', 7, ''],
                                 url: 'ftp://x', key: '' } }, cur);
  assert.deepStrictEqual(out.anki, {
    enabled: true, deck: 'Mining', tags: ['a', 'b'], picture: true,
    url: cur.anki.url, key: null,
  });
  // A partial save keeps the rest: the settings window sends one key at a time.
  const partial = sanitize({ anki: { deck: 'Other' } }, { ...cur, anki: out.anki });
  assert.strictEqual(partial.anki.enabled, true);
  assert.strictEqual(partial.anki.deck, 'Other');
  assert.strictEqual(sanitize({ anki: { deck: '' } }, cur).anki.deck, null);
});

test('a pinned window is passed along with the app it belongs to', (t) => {
  // The id alone dies with the window; the app is what finds it again.
  const conf = load();
  const was = conf.target;
  t.after(() => { conf.target = was; });
  const args = (target) => { conf.target = target; return cfg.targetArgs(); };
  assert.deepStrictEqual(args({ bundle: 'com.apple.Safari', app: null, windowId: 42 }),
                         ['--window', '42', '--bundle', 'com.apple.Safari']);
  assert.deepStrictEqual(args({ bundle: null, app: 'Game.exe', windowId: 42 }),
                         ['--window', '42', '--app', 'Game.exe']);
  assert.deepStrictEqual(args({ bundle: 'com.apple.Safari', app: null, windowId: null }),
                         ['--bundle', 'com.apple.Safari']);
});

test('the window in front is a target of its own, with nothing else to match', (t) => {
  const conf = load();
  const was = conf.target;
  t.after(() => { conf.target = was; });
  const front = sanitize({ target: { front: true, bundle: 'x', app: 'y', windowId: 4,
                                     label: 'Active window' } }, cur).target;
  assert.deepStrictEqual(front, { front: true, bundle: null, app: null, windowId: null,
                                  label: 'Active window' });
  assert.ok(!('front' in sanitize({ target: { front: 'yes', bundle: 'b' } }, cur).target),
            'only a real true turns it on');
  conf.target = front;
  assert.deepStrictEqual(cfg.targetArgs(), ['--front']);
  assert.ok(!cfg.sameApp(front, { bundle: null, app: null }), 'not just any target');
  assert.ok(cfg.sameApp(front, { front: true }));
});

test('unknown keys pass through, so settings can grow', () => {
  assert.strictEqual(sanitize({ somethingNew: 7 }, cur).somethingNew, 7);
});

test('a save writes what was chosen, not every default', () => {
  cfg.save({ anki: { enabled: true, deck: 'Mining' } });
  const onDisk = JSON.parse(fs.readFileSync(cfg.CONFIG_PATH, 'utf8'));
  assert.deepStrictEqual(Object.keys(onDisk), ['anki'],
                         'defaults written out are frozen for this install');
  assert.strictEqual(cfg.load().engine, 'auto', 'unchosen settings still come from defaults');
  assert.strictEqual(cfg.load().anki.deck, 'Mining');
});

test('saving anything but the target keeps the first-run prompt', () => {
  assert.strictEqual(cfg.targetChosen(), false);
  cfg.save({ target: { bundle: 'com.apple.Safari', windowId: null, label: 'Safari' } });
  assert.strictEqual(cfg.targetChosen(), true);
  const onDisk = JSON.parse(fs.readFileSync(cfg.CONFIG_PATH, 'utf8'));
  assert.deepStrictEqual(Object.keys(onDisk).sort(), ['anki', 'recentTargets', 'target']);
});

test('apps read from are remembered for the menu, newest first, each app once', () => {
  cfg.save({ target: { bundle: 'com.amazon.Lassen', windowId: null, label: 'Kindle' } });
  cfg.save({ target: { bundle: 'com.apple.Safari', windowId: 7, label: 'Safari — 小説' } });
  const recent = cfg.load().recentTargets;
  assert.deepStrictEqual(recent.map((app) => app.label), ['Safari', 'Kindle'],
                         'a pinned window is remembered as its app');
  assert.strictEqual(recent[0].windowId, null);
  for (let i = 0; i < 8; i++) {
    cfg.save({ target: { bundle: `app.${i}`, windowId: null, label: `App ${i}` } });
  }
  assert.strictEqual(cfg.load().recentTargets.length, 5);
});

test('a config that does not parse is kept when the next save replaces it', () => {
  const edited = '{ "target": { "bundle": "com.apple.Safari" }, "engine": "vision", }';
  fs.writeFileSync(cfg.CONFIG_PATH, edited);
  cfg.refreshDictionaries();              // what makes the app read it again
  cfg.save({ images: false });
  const holding = fs.readdirSync(process.env.YOMI_USER_DIR)
    .filter((f) => fs.statSync(path.join(process.env.YOMI_USER_DIR, f)).isFile())
    .filter((f) => fs.readFileSync(path.join(process.env.YOMI_USER_DIR, f), 'utf8') === edited);
  assert.deepStrictEqual(holding, ['config.json.bad'], 'the settings in it are gone');
});
