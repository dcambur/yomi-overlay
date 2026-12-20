// The lookup store: one folder per dictionary, imported by yomi-dict, and a
// manifest naming each folder's file, label and kind. Kanji dictionaries also
// keep their tag bank, which yomi-dict does not, for the kanji card.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { DICT_BIN, USER_DIR } = require('../paths.js');

const STORE_DIR = path.join(USER_DIR, 'lookup');
const MANIFEST = 'manifest.json';
const TAGS = 'tags.json';
const IMPORT_TIMEOUT_MS = 5 * 60 * 1000;

/** What yomi-dict reports counting, by kind. */
const COUNTED = { term: 'terms', kanji: 'kanji', freq: 'freq', pitch: 'pitch' };

// One archive into its own folder under `dir`. A bad archive is a zero count
// with the reason, not a failed build.
function importZip(zipPath, dir, kind) {
  const base = path.basename(zipPath).replace(/\.zip$/i, '');
  const into = path.join(dir, base);
  fs.mkdirSync(into, { recursive: true });
  let output;
  try {
    output = execFileSync(DICT_BIN, ['import', zipPath, into],
                          { encoding: 'utf8', timeout: IMPORT_TIMEOUT_MS });
  } catch (e) {
    // A failed import still prints its reply, with the reason.
    output = e.stdout ? String(e.stdout) : '';
    if (!output) return { count: 0, error: e.message };
  }
  const reply = JSON.parse(output);
  if (!reply.ok) return { count: 0, error: reply.error };
  // yomi-dict writes <into>/<title>; the folder name is read back, not rebuilt from the title.
  const made = fs.readdirSync(into, { withFileTypes: true }).find((d) => d.isDirectory());
  if (!made) return { count: 0, error: 'import wrote nothing' };
  return { count: reply[COUNTED[kind]] || 0, title: reply.title,
           folder: path.join(base, made.name) };
}

function writeTags(dir, folder, tags) {
  fs.writeFileSync(path.join(dir, folder, TAGS), JSON.stringify(tags));
}

/** A kanji dictionary's tags by name, each with its place in the bank. */
function readTags(dir, folder) {
  try {
    const tags = JSON.parse(fs.readFileSync(path.join(dir, folder, TAGS), 'utf8'));
    return new Map(tags.map((tag, place) => [tag.name, { ...tag, place }]));
  } catch {
    return new Map();
  }
}

function writeManifest(dir, entries) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify(entries, null, 2) + '\n');
}

/** Whether a build ever finished here, even one that imported nothing. */
const built = (dir = STORE_DIR) => fs.existsSync(path.join(dir, MANIFEST));

/** The labels file config.js reads, in build order, beside the store. */
function writeLabels(labels, dir = STORE_DIR) {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(dir), 'dictionaries.json'),
                   JSON.stringify(labels, null, 2) + '\n');
}

/** The manifest's entries in build order, or [] when nothing is built. */
function readManifest(dir = STORE_DIR) {
  try {
    const entries = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8'));
    return Array.isArray(entries) ? entries : [];
  } catch {
    return [];
  }
}

// The old store is renamed away before the new one takes its name. A running
// lookup keeps reading the files it has mapped until it reopens.
function swapIn(building, dir) {
  const old = dir + '.old';
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(dir)) fs.renameSync(dir, old);
  fs.renameSync(building, dir);
  fs.rmSync(old, { recursive: true, force: true });
}

// Take one archive's dictionary out of the store; returns the labels still in it.
// By file: two frequency lists can share a label.
function removeFile(file, dir = STORE_DIR) {
  const entries = readManifest(dir);
  const gone = entries.filter((entry) => entry.file === file);
  const kept = entries.filter((entry) => entry.file !== file);
  writeManifest(dir, kept);
  for (const entry of gone) {
    fs.rmSync(path.join(dir, path.dirname(entry.folder)), { recursive: true, force: true });
  }
  return kept.map((entry) => entry.label);
}

module.exports = {
  STORE_DIR, importZip, writeTags, readTags, writeManifest, readManifest, built, writeLabels,
  swapIn, removeFile,
};
