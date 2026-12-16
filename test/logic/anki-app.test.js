// Anki as setup finds it (app/main/anki-app.js): an app folder and an add-ons
// folder of the test's own, and a local AnkiWeb. Nothing here touches a real
// Anki: what would start, quit or configure it is recorded instead.

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const BOX = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-anki-app-'));
process.env.YOMI_USER_DIR = BOX;
const { createAnkiApp, pointVersion, inside, ADDON } =
  require(path.join(ROOT, 'app', 'main', 'anki-app.js'));
const { installAnki } = require(path.join(ROOT, 'app', 'main', 'anki-download.js'));
const { writeZip } = require('../fixtures/make-dictionary.js');

let server, base, body, asked, status;
before(async () => {
  // AnkiWeb answers with a redirect; the address it ends at names the build.
  server = http.createServer((req, res) => {
    asked.push(req.url);
    if (req.url.startsWith('/shared')) {
      const build = 't=1735000000&minpt=45&maxpt=0&bidx=1';
      res.writeHead(302, { location: `/file/a.ankiaddon?${build}` });
      res.end();
      return;
    }
    res.writeHead(status);
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/shared`;
});
after(() => { server.close(); fs.rmSync(BOX, { recursive: true, force: true }); });

let n = 0;
/** A home with, unless told otherwise, an Anki 25.09.2 in its Applications. */
function desk({ installed = true, running = false, files, code = 200 } = {}) {
  const home = path.join(BOX, `home${++n}`);
  const app = path.join(home, 'Applications', 'Anki.app');
  if (installed) {
    fs.mkdirSync(path.join(app, 'Contents'), { recursive: true });
    fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), `<?xml version="1.0"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.anki</string>
<key>CFBundleShortVersionString</key><string>25.09.2</string></dict></plist>`);
  }
  const zip = path.join(BOX, `addon${n}.zip`);
  writeZip(zip, files || { '__init__.py': 'import anki', 'web.py': 'x', 'sub/util.py': 'y' });
  body = fs.readFileSync(zip);
  status = code;
  asked = [];
  const ran = [];
  const run = async (bin, args) => {
    const name = path.basename(bin);
    // Read here: CI runs this lane on Linux, which has no plutil.
    if (name === 'plutil') {
      const [, key, , plist] = args;
      const at = `<key>${key}</key><string>`;
      const rest = fs.readFileSync(plist, 'utf8').split(at)[1];
      return { ok: !!rest, out: rest ? rest.split('<')[0] : '' };
    }
    if (name === 'pgrep') return { ok: running, out: '' };
    ran.push([name, ...args].join(' '));
    return { ok: true, out: '' };
  };
  const addon = path.join(home, 'Library', 'Application Support', 'Anki2', 'addons21', ADDON);
  const anki = createAnkiApp({ helper: '/x/yomi', home, url: base, run,
                               apps: [path.join(home, 'Applications', 'Anki.app')] });
  return { anki, app, addon, ran };
}
const meta = (d) => JSON.parse(fs.readFileSync(path.join(d.addon, 'meta.json'), 'utf8'));

test('a version the way AnkiWeb counts them', () => {
  assert.strictEqual(pointVersion('25.09.2'), 250902);
  assert.strictEqual(pointVersion('24.11'), 241100);
  assert.strictEqual(pointVersion('2.1.66'), 66);
  assert.strictEqual(pointVersion(''), 0);
});

test('no Anki on this Mac', async () => {
  const d = desk({ installed: false });
  const s = await d.anki.status();
  assert.deepStrictEqual([s.installed, s.addon, s.running, s.getting],
                         [false, false, false, null]);
  assert.ok(s.mb > 100, 'no size to say');
});

test('the add-on lands where Anki loads it, and Anki is started', async () => {
  const d = desk();
  assert.deepStrictEqual(await d.anki.prepare(), { ok: true, first: false });
  assert.strictEqual(asked[0], '/shared?v=2.1&p=250902');
  assert.strictEqual(fs.readFileSync(path.join(d.addon, 'sub', 'util.py'), 'utf8'), 'y');
  // What Anki needs to offer its updates later.
  const written = { name: 'AnkiConnect', mod: 1735000000, min_point_version: 45,
                    max_point_version: 0, branch_index: 1, disabled: false };
  assert.deepStrictEqual(meta(d), written);
  assert.deepStrictEqual(d.ran, ['defaults write test.anki NSAppSleepDisabled -bool true',
                                 `open ${d.app}`]);
  assert.strictEqual((await d.anki.status()).addon, true);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(d.addon)), [ADDON], 'leftovers');
});

test('an Anki already open is not touched: it has to restart', async () => {
  const d = desk({ running: true });
  assert.deepStrictEqual(await d.anki.prepare(), { ok: true, restart: true });
  assert.ok(!d.ran.some((l) => l.startsWith('open')));
  assert.deepStrictEqual(await d.anki.restart(), { ok: true });
  assert.deepStrictEqual(d.ran.slice(-2), ['yomi --quit-anki', `open ${d.app}`]);
});

test('an add-on that is there is left alone; one switched off comes back on', async () => {
  const d = desk();
  fs.mkdirSync(d.addon, { recursive: true });
  fs.writeFileSync(path.join(d.addon, '__init__.py'), 'mine');
  await d.anki.prepare();
  assert.strictEqual(asked.length, 0, 'downloaded over an add-on that works');
  const settings = { disabled: true, config: { apiKey: 'k' } };
  fs.writeFileSync(path.join(d.addon, 'meta.json'), JSON.stringify(settings));
  assert.strictEqual((await d.anki.status()).addon, false);
  await d.anki.prepare();
  assert.strictEqual(meta(d).disabled, false);
  assert.deepStrictEqual(meta(d).config, { apiKey: 'k' }, "the user's settings were lost");
});

test('what is not the add-on changes nothing', async () => {
  for (const over of [{ code: 500 }, { files: { 'readme.txt': 'hi' } }]) {
    const d = desk(over);
    fs.mkdirSync(d.addon, { recursive: true });
    fs.writeFileSync(path.join(d.addon, 'old.py'), 'old');
    const r = await d.anki.prepare();
    assert.strictEqual(r.ok, false);
    assert.ok(r.error);
    assert.deepStrictEqual(fs.readdirSync(d.addon), ['old.py']);
    assert.deepStrictEqual(d.ran, [], 'Anki was started anyway');
  }
});

test('an archive cannot write outside its folder', async () => {
  assert.strictEqual(inside('/a/b', '../c.py'), null);
  assert.strictEqual(inside('/a/b', '/etc/x'), null);
  const d = desk({ files: { '__init__.py': 'x', '../evil.py': 'no' } });
  await d.anki.prepare();
  assert.ok(!fs.existsSync(path.join(path.dirname(d.addon), 'evil.py')));
});

// --- getting Anki itself ----------------------------------------------------------

/** A Mac without Anki, and a release to get it from; `sick` is the tool that fails. */
async function bare({ sick, digest, dmg = 'the disk image', names } = {}) {
  const d = desk({ installed: false });
  const sha = digest || 'sha256:' + crypto.createHash('sha256').update(dmg).digest('hex');
  const site = http.createServer((req, res) => {
    if (req.url !== '/latest') { res.end(dmg); return; }
    const file = (name) => ({
      name, size: dmg.length, digest: sha,
      browser_download_url: `http://127.0.0.1:${site.address().port}/${name}` });
    res.end(JSON.stringify({ assets:
      (names || ['anki-26.11-mac-apple.dmg', 'anki-26.11-mac-intel.dmg']).map(file) }));
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const said = [], ran = [];
  let mount = null;
  const run = async (bin, args) => {
    const name = path.basename(bin);
    if (name === 'pgrep' || name === 'plutil') return { ok: false, out: '' };
    ran.push(`${name} ${args[0]}`);
    if (name === sick) return { ok: false, out: '' };
    if (args[0] === 'attach') {
      mount = args[args.indexOf('-mountpoint') + 1];
      fs.mkdirSync(path.join(mount, 'Anki.app', 'Contents'), { recursive: true });
    }
    if (args[0] === 'detach') fs.rmSync(path.join(mount, 'Anki.app'), { recursive: true });
    if (name === 'ditto') fs.cpSync(args[0], args[1], { recursive: true });
    return { ok: true, out: '' };
  };
  const options = { run, apps: [d.app], report: (p) => said.push(p),
                    url: `http://127.0.0.1:${site.address().port}/latest` };
  return { ...d, ran, said, options, close: () => site.close(),
           cleaned: () => !mount || !fs.existsSync(path.dirname(mount)) };
}

test('Anki is downloaded, checked, copied in, and nothing is left behind', async () => {
  const b = await bare();
  assert.strictEqual(await installAnki(b.options), b.app);
  assert.ok(fs.existsSync(path.join(b.app, 'Contents')));
  assert.deepStrictEqual(b.ran.map((l) => l.split(' ')[0]),
                         ['hdiutil', 'codesign', 'spctl', 'ditto', 'hdiutil']);
  assert.strictEqual(b.said.at(-1).phase, 'installing');
  assert.ok(b.said.some((p) => p.got > 0 && p.got === p.total), 'no progress');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(b.app)), ['Anki.app']);
  assert.ok(b.cleaned(), 'the download was left');
  b.close();
});

test('an Anki that fails a check is not installed', async () => {
  const bad = [{ digest: 'sha256:' + '0'.repeat(64) }, { digest: 'none' },
               { sick: 'codesign' }, { sick: 'spctl' }, { sick: 'ditto' },
               { names: ['anki-26.12b1-mac-apple.dmg', 'anki-26.12b1-mac-intel.dmg'] }];
  for (const over of bad) {
    const b = await bare(over);
    await assert.rejects(installAnki(b.options), undefined, JSON.stringify(over));
    assert.ok(!fs.existsSync(b.app), JSON.stringify(over));
    assert.ok(b.cleaned(), 'the download was left');
    b.close();
  }
});

test('with no Anki, one call gets it, its add-on, and starts it', async () => {
  const b = await bare();
  const home = path.dirname(path.dirname(b.app));
  const anki = createAnkiApp({ helper: '/x/yomi', home, url: base, releases: b.options.url,
                               run: b.options.run, apps: [b.app] });
  const [once, twice] = await Promise.all([anki.prepare(), anki.prepare()]);
  assert.deepStrictEqual(once, { ok: true, first: true });
  assert.strictEqual(twice, once, 'asked twice, installed twice');
  const s = await anki.status();
  assert.deepStrictEqual([s.installed, s.addon, s.getting], [true, true, null]);
  assert.strictEqual(b.ran.at(-1), `open ${b.app}`);
  b.close();
});

test('cancelled while it downloads: nothing installed, and it can go again', async () => {
  const b = await bare();
  const home = path.dirname(path.dirname(b.app));
  const anki = createAnkiApp({ helper: '/x/yomi', home, url: base, releases: b.options.url,
                               run: b.options.run, apps: [b.app],
                               report: () => { if (!b.ran.length && !gone) anki.cancel(); } });
  let gone = false;
  assert.deepStrictEqual(await anki.prepare(), { ok: false, cancelled: true });
  assert.ok(!fs.existsSync(b.app));
  assert.deepStrictEqual(b.ran, [], 'a cancelled download was opened');
  assert.strictEqual((await anki.status()).getting, null);
  gone = true;
  assert.deepStrictEqual(await anki.prepare(), { ok: true, first: true });
  b.close();
});

test('the app quit while it downloads: the download does not stay', async () => {
  const site = http.createServer((req, res) => {
    const url = `http://127.0.0.1:${site.address().port}/dmg`;
    if (req.url === '/dmg') { res.write('some of it'); return; }
    res.end(JSON.stringify({ assets: ['apple', 'intel'].map((cpu) => (
      { name: `anki-26.11-mac-${cpu}.dmg`, size: 99, digest: 'sha256:' + '0'.repeat(64),
        browser_download_url: url })) }));
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const temp = fs.mkdtempSync(path.join(BOX, 'temp'));
  const file = path.join(ROOT, 'app', 'main', 'anki-download.js');
  const code = `
    const { installAnki } = require(${JSON.stringify(file)});
    const report = (p) => { if (p.got) process.exit(0); };
    installAnki({ run: null, apps: ['/nowhere/Anki.app'], report,
                  url: 'http://127.0.0.1:${site.address().port}/latest' });`;
  const env = { ...process.env, TMPDIR: temp };
  const child = spawn(process.execPath, ['-e', code], { env });
  const exit = await new Promise((r) => child.on('exit', r));
  site.closeAllConnections();
  site.close();
  assert.strictEqual(exit, 0);
  assert.deepStrictEqual(fs.readdirSync(temp), []);
});
