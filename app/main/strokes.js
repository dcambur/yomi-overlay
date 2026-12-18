// Stroke order from KanjiVG (CC BY-SA 3.0, Ulrich Apel, https://kanjivg.tagaini.net).
// The release zip holds one SVG per kanji; only the paths and number positions are kept.

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { USER_DIR } = require('../paths.js');
const zip = require('./zip.js');

const STROKES_PATH = path.join(USER_DIR, 'strokes.db');
const RELEASE = 'https://api.github.com/repos/KanjiVG/kanjivg/releases/latest';
const ASSET = /^kanjivg-\d+-main\.zip$/;
const MB = 12;
const CREDIT = 'KanjiVG by Ulrich Apel, CC BY-SA 3.0';

let db = null;
let get = null;

/** Strokes in drawing order and where each number goes, from one KanjiVG SVG. */
function fromSvg(svg) {
  const paths = [];
  for (const m of svg.matchAll(/<path\b[^>]*\bid="kvg:[0-9a-f]+-s(\d+)"[^>]*\bd="([^"]+)"/g)) {
    paths.push([Number(m[1]), m[2]]);
  }
  paths.sort((a, b) => a[0] - b[0]);
  const nums = [];
  for (const m of svg.matchAll(/matrix\(1 0 0 1 ([\d.]+) ([\d.]+)\)">(\d+)</g)) {
    nums[Number(m[3]) - 1] = [Number(m[1]), Number(m[2])];
  }
  return { p: paths.map((s) => s[1]), n: paths.map((_, i) => nums[i] || null) };
}

/** Turn the release zip into strokes.db; written beside it first, so a failure leaves none. */
function convert(zipPath, dest = STROKES_PATH) {
  const tmp = dest + '.part';
  fs.rmSync(tmp, { force: true });
  const z = zip.open(zipPath);
  const out = new DatabaseSync(tmp);
  let count = 0;
  try {
    out.exec('CREATE TABLE strokes (cp INTEGER PRIMARY KEY, data TEXT)');
    const ins = out.prepare('INSERT OR REPLACE INTO strokes VALUES (?, ?)');
    out.exec('BEGIN');
    for (const name of z.names()) {
      const m = /^kanji\/([0-9a-f]+)\.svg$/.exec(name);
      if (!m) continue;
      const s = fromSvg(z.read(name).toString('utf8'));
      if (!s.p.length) continue;
      ins.run(parseInt(m[1], 16), JSON.stringify(s));
      count++;
    }
    out.exec('COMMIT');
  } finally {
    out.close();
    z.close();
  }
  if (!count) {
    fs.rmSync(tmp, { force: true });
    throw new Error('the KanjiVG download held no strokes');
  }
  close();
  fs.renameSync(tmp, dest);
  return count;
}

/** The newest release's main zip, fetched to a .part file and converted. */
async function download(onProgress = () => {}) {
  const head = { headers: { 'User-Agent': 'yomi-overlay' } };
  const rel = await fetch(RELEASE, head);
  if (!rel.ok) throw new Error(`KanjiVG: could not find the latest version (${rel.status})`);
  const asset = ((await rel.json()).assets || []).find((a) => ASSET.test(a.name));
  if (!asset) throw new Error('KanjiVG: no main zip in the latest release');

  const res = await fetch(asset.browser_download_url, head);
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  fs.mkdirSync(USER_DIR, { recursive: true });
  const part = path.join(USER_DIR, 'kanjivg.zip.part');
  const chunks = [];
  let got = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    got += chunk.length;
    onProgress({ got, total });
  }
  fs.writeFileSync(part, Buffer.concat(chunks));
  try { return convert(part); } finally { fs.rmSync(part, { force: true }); }
}

function available() {
  return fs.existsSync(STROKES_PATH);
}

/** One kanji's strokes, or null without the download or the kanji. */
function strokes(ch) {
  if (!available()) return null;
  if (!db) {
    db = new DatabaseSync(STROKES_PATH, { readOnly: true });
    get = db.prepare('SELECT data FROM strokes WHERE cp = ?');
  }
  const row = get.get(ch.codePointAt(0));
  return row ? JSON.parse(row.data) : null;
}

function close() {
  if (db) { try { db.close(); } catch { /* already closed */ } }
  db = null;
  get = null;
}

function remove() {
  close();
  fs.rmSync(STROKES_PATH, { force: true });
}

module.exports = {
  fromSvg, convert, download, available, strokes, remove, close, MB, CREDIT, STROKES_PATH,
};
