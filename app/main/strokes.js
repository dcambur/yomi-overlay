// Stroke order from KanjiVG (CC BY-SA 3.0, Ulrich Apel, https://kanjivg.tagaini.net).
// The release zip holds one SVG per kanji; only the stroke paths are kept.

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { USER_DIR } = require('../paths.js');
const zip = require('./zip.js');

const STROKES_PATH = path.join(USER_DIR, 'strokes.db');
const RELEASE = 'https://api.github.com/repos/KanjiVG/kanjivg/releases/latest';
const ASSET = /^kanjivg-\d+-main\.zip$/;
const MB = 12;
const CREDIT = 'KanjiVG by Ulrich Apel, CC BY-SA 3.0';
// Its name in the dictionary list, where it is switched and ordered like one.
const LABEL = 'Kanji stroke order';

let db = null;
let selectStrokes = null;

const STROKE_PATH = /<path\b[^>]*\bid="kvg:[0-9a-f]+-s(?<number>\d+)"[^>]*\bd="(?<d>[^"]+)"/g;
const KANJI_FILE = /^kanji\/(?<hex>[0-9a-f]+)\.svg$/;

/** Stroke paths in drawing order, from one KanjiVG SVG. */
function fromSvg(svg) {
  const strokeList = [...svg.matchAll(STROKE_PATH)]
    .map((match) => ({ number: Number(match.groups.number), d: match.groups.d }));
  strokeList.sort((a, b) => a.number - b.number);
  return { paths: strokeList.map((stroke) => stroke.d) };
}

/** Write every kanji in the zip into a new database at `file`; returns how many. */
function writeStrokes(archive, file) {
  const out = new DatabaseSync(file);
  try {
    out.exec('CREATE TABLE strokes (cp INTEGER PRIMARY KEY, data TEXT)');
    const insert = out.prepare('INSERT OR REPLACE INTO strokes VALUES (?, ?)');
    let count = 0;
    out.exec('BEGIN');
    for (const name of archive.names()) {
      const kanjiFile = KANJI_FILE.exec(name);
      if (!kanjiFile) continue;
      const kanjiStrokes = fromSvg(archive.read(name).toString('utf8'));
      if (!kanjiStrokes.paths.length) continue;
      insert.run(parseInt(kanjiFile.groups.hex, 16), JSON.stringify(kanjiStrokes));
      count++;
    }
    out.exec('COMMIT');
    return count;
  } finally {
    out.close();
  }
}

/** Turn the release zip into strokes.db; written beside it first, so a failure leaves none. */
function convert(zipPath, dest = STROKES_PATH) {
  const partPath = dest + '.part';
  fs.rmSync(partPath, { force: true });
  const archive = zip.open(zipPath);
  let count;
  try {
    count = writeStrokes(archive, partPath);
    if (!count) throw new Error('the KanjiVG download held no strokes');
  } catch (e) {
    fs.rmSync(partPath, { force: true });
    throw e;
  } finally {
    archive.close();
  }
  close();
  fs.renameSync(partPath, dest);
  return count;
}

/** The newest release's main zip, streamed to a .part file and converted. */
async function download(onProgress = () => {}) {
  const request = { headers: { 'User-Agent': 'yomi-overlay' } };
  const release = await fetch(RELEASE, request);
  if (!release.ok) {
    throw new Error(`KanjiVG: could not find the latest version (${release.status})`);
  }
  const assets = (await release.json()).assets || [];
  const asset = assets.find((candidate) => ASSET.test(candidate.name));
  if (!asset) throw new Error('KanjiVG: no main zip in the latest release');

  const response = await fetch(asset.browser_download_url, request);
  if (!response.ok || !response.body) throw new Error(`download failed (${response.status})`);
  const total = Number(response.headers.get('content-length')) || 0;
  fs.mkdirSync(USER_DIR, { recursive: true });
  const zipPart = path.join(USER_DIR, 'kanjivg.zip.part');
  let got = 0;
  try {
    const counted = Readable.fromWeb(response.body).on('data', (chunk) => {
      got += chunk.length;
      onProgress({ got, total });
    });
    await pipeline(counted, fs.createWriteStream(zipPart));
    return convert(zipPart);
  } finally {
    fs.rmSync(zipPart, { force: true });
  }
}

function available() {
  return fs.existsSync(STROKES_PATH);
}

/** One kanji's strokes, or null without the download or the kanji. */
function strokes(ch) {
  if (!available()) return null;
  if (!db) {
    db = new DatabaseSync(STROKES_PATH, { readOnly: true });
    selectStrokes = db.prepare('SELECT data FROM strokes WHERE cp = ?');
  }
  const row = selectStrokes.get(ch.codePointAt(0));
  return row ? JSON.parse(row.data) : null;
}

function close() {
  if (db) { try { db.close(); } catch { /* already closed */ } }
  db = null;
  selectStrokes = null;
}

function remove() {
  close();
  fs.rmSync(STROKES_PATH, { force: true });
}

module.exports = {
  fromSvg, convert, download, available, strokes, remove, close,
  MB, CREDIT, LABEL, STROKES_PATH,
};
