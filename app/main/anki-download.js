// Anki itself, from the project's own releases into Applications, for a Mac
// that has none. Nothing is copied that does not match the digest its release
// lists, carry a valid signature, and pass macOS's own check.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const RELEASE_URL = 'https://api.github.com/repos/ankitects/anki/releases/latest';
/** The download for a Mac, for saying so before it starts (26.11: 220). */
const ANKI_MB = 220;
const ASK_TIMEOUT_MS = 15000;
// A connection that dies without closing sends nothing, for ever.
const STALL_MS = 30000;
// Checking and copying ~600 MB of small files.
const TOOL_TIMEOUT_MS = 180000;
const HEADERS = { 'User-Agent': 'yomi-overlay' };

/** The newest release's disk image for this Mac: {url, size, sha256}. */
async function newest(url, arch, cancel) {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(ASK_TIMEOUT_MS)]);
  const res = await fetch(url, { headers: HEADERS, signal });
  if (!res.ok) throw new Error(`Anki's releases answered ${res.status}`);
  const name = arch === 'arm64' ? /^anki-[\d.]+-mac-apple\.dmg$/
    : /^anki-[\d.]+-mac-intel\.dmg$/;
  const asset = ((await res.json()).assets || []).find((a) => name.test(a.name));
  const [, sha256] = (asset && /^sha256:([0-9a-f]{64})$/.exec(asset.digest)) || [];
  if (!sha256) throw new Error('the newest release has no Mac download to check');
  return { url: asset.browser_download_url, size: asset.size, sha256 };
}

async function fetchTo(file, { url, size, sha256 }, report, cancel) {
  const stop = new AbortController();
  const signal = AbortSignal.any([cancel, stop.signal]);
  let stall;
  const alive = () => {
    clearTimeout(stall);
    stall = setTimeout(() => stop.abort(new Error('the download stalled')), STALL_MS);
  };
  const hash = crypto.createHash('sha256');
  let got = 0, told = 0;
  alive();
  try {
    const res = await fetch(url, { headers: HEADERS, signal });
    if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
    await pipeline(Readable.fromWeb(res.body), async function* (source) {
      for await (const chunk of source) {
        alive();
        hash.update(chunk);
        got += chunk.length;
        if (Date.now() - told > 100) {
          told = Date.now();
          report({ phase: 'downloading', got, total: size });
        }
        yield chunk;
      }
    }, fs.createWriteStream(file), { signal });
  } finally { clearTimeout(stall); }
  if (hash.digest('hex') !== sha256) throw new Error('the download is not what was released');
}

/** The first place an app can go: Applications, or the user's own. */
function placeFor(apps) {
  for (const app of apps) {
    try {
      fs.accessSync(path.dirname(app), fs.constants.W_OK);
      return app;
    } catch { /* not this user's to write in, or not there */ }
  }
  const last = apps[apps.length - 1];
  fs.mkdirSync(path.dirname(last), { recursive: true });
  return last;
}

/**
 * Download Anki and put it in the first of `apps` that can be written. `run`
 * runs a program: (bin, args, timeout) -> {ok}. `report` gets {phase, got, total}.
 * `signal` ends it while it is still downloading.
 */
async function installAnki({
  run, apps, report, signal = new AbortController().signal,
  url = RELEASE_URL, arch = process.arch,
}) {
  const tool = async (what, bin, ...args) => {
    if (!(await run(bin, args, TOOL_TIMEOUT_MS)).ok) throw new Error(`could not ${what}`);
  };
  report({ phase: 'downloading', got: 0, total: 0 });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-anki-'));
  const mount = path.join(tmp, 'image');
  let mounted = false;
  // Quitting the app skips the `finally` below.
  const sweep = () => fs.rmSync(tmp, { recursive: true, force: true });
  process.on('exit', sweep);
  try {
    const image = path.join(tmp, 'anki.dmg');
    await fetchTo(image, await newest(url, arch, signal), report, signal);
    process.off('exit', sweep);
    report({ phase: 'installing' });
    fs.mkdirSync(mount);
    await tool('open the disk image', '/usr/bin/hdiutil', 'attach', '-nobrowse', '-readonly',
               '-noautoopen', '-mountpoint', mount, image);
    mounted = true;
    const from = path.join(mount, 'Anki.app');
    await tool('verify its signature', '/usr/bin/codesign', '--verify', '--deep',
               '--strict', from);
    await tool('have macOS accept it', '/usr/sbin/spctl', '--assess', '--type',
               'execute', from);
    // Copied beside its place and renamed, so half an app is never opened.
    const to = placeFor(apps), next = `${to}.new`;
    fs.rmSync(next, { recursive: true, force: true });
    try {
      await tool('copy it', '/usr/bin/ditto', from, next);
      fs.renameSync(next, to);
    } finally { fs.rmSync(next, { recursive: true, force: true }); }
    return to;
  } finally {
    process.off('exit', sweep);
    if (mounted) await run('/usr/bin/hdiutil', ['detach', '-force', mount], TOOL_TIMEOUT_MS);
    // Not while it is still mounted: the removal would walk into the image.
    if (!fs.existsSync(path.join(mount, 'Anki.app'))) sweep();
  }
}

module.exports = { installAnki, ANKI_MB };
