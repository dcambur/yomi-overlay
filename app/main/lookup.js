// Word and kanji lookup through yomi-dict (hoshidicts): Yomitan's scan, text
// variants and deinflection, with word-class checks. This module opens the
// dictionaries Settings shows, in its order, and shapes results for the popup.

const path = require('path');
const { DICT_BIN } = require('../paths.js');
const cfg = require('./config.js');
const store = require('./dict-store.js');
const { DictChild } = require('./dict-child.js');

/** Yomitan's own limit: こう alone is the reading of fifty words. */
const MAX_CARDS = 32;
const NAMES = /^(Names|JMnedict)/;
const MAX_PITCHES = 4;
// JPDB ranks a word a second time by its kana spelling, marked ㋕.
const KANA_RANK = '㋕';

const child = new DictChild(DICT_BIN, (line) => console.error(line));
let storeDir = store.STORE_DIR;
let manifest = null;
let labelByTitle = new Map();
let openedAs = null;
const tagCache = new Map();

// Read once per lookup, since rank() runs inside a sort comparator.
let orderCache = null;
function refreshOrder() {
  const list = cfg.enabledDictionaries();
  // Every name the config knows, enabled or not, so unknown names can stay visible.
  const known = new Set((cfg.load().dictionaries || []).map((d) => d.name));
  orderCache = { list, known, index: new Map(list.map((n, i) => [n, i])) };
  return orderCache;
}
function rank(d) {
  const o = orderCache || refreshOrder();
  const i = o.index.get(d);
  return i === undefined ? o.list.length : i;
}
function visible(d) {
  const o = orderCache || refreshOrder();
  // Hidden only if switched off; a name the config has not seen yet is shown.
  return o.index.has(d) || !o.known.has(d);
}

// Forget the store, so the next lookup reads a rebuilt one. The child goes
// too: it holds the old files open.
function close() {
  child.stop();
  manifest = null;
  openedAs = null;
  tagCache.clear();
}

/** Whether there is anything to look up in. `at` overrides the store; only tests pass it. */
function open(at) {
  if (at && at !== storeDir) {
    storeDir = at;
    close();
  }
  if (!manifest) {
    manifest = store.readManifest(storeDir);
    labelByTitle = new Map(manifest.map((entry) => [entry.title, entry.label]));
  }
  return manifest.length > 0;
}

// yomi-dict names a dictionary by its title; Settings by its label.
const labelOf = (title) => labelByTitle.get(title) || title;

// Opens the visible dictionaries in Settings order, which yomi-dict ranks by.
// Sent again only when that set changes or the child was restarted.
async function ready() {
  if (!open()) return false;
  refreshOrder();
  const dicts = manifest
    .filter((entry) => visible(entry.label))
    .sort((a, b) => rank(a.label) - rank(b.label))
    .map((entry) => ({ path: path.join(storeDir, entry.folder), kind: entry.kind }));
  const wanted = `${child.ensure()}:${JSON.stringify(dicts)}`;
  if (wanted !== openedAs) {
    await child.request({ op: 'open', dicts });
    openedAs = wanted;
  }
  return true;
}

// OCR's look-alike codepoints (full-width ！, the radical ⼈) fold to the
// ordinary ones. A glyph that would become several stays, so lengths still count source glyphs.
const fold = (glyph) => {
  const folded = glyph.normalize('NFKC');
  return Array.from(folded).length === 1 ? folded : glyph;
};

/** Up to two entries per dictionary first, so one big dictionary cannot fill the screen. */
function spreadByDict(entries) {
  const seen = new Map();
  const first = [], rest = [];
  for (const entry of entries) {
    const count = (seen.get(entry.dict) || 0) + 1;
    seen.set(entry.dict, count);
    (count <= 2 ? first : rest).push(entry);
  }
  return first.concat(rest);
}

/** One rank per frequency list: the plain one, not the kana-spelling one. */
function ranks(found) {
  const bySource = new Map();
  for (const { dict, value, display } of found) {
    const source = labelOf(dict);
    const kana = display.includes(KANA_RANK);
    const held = bySource.get(source);
    if (!held || (held.kana && !kana)) bySource.set(source, { source, value, kana });
  }
  return [...bySource.values()]
    .map(({ source, value }) => ({ source, value }))
    .sort((a, b) => rank(a.source) - rank(b.source));
}

/** One yomi-dict result as a popup group, or null if it has nothing to show. */
function toGroup(found) {
  const entries = found.glossaries
    // A gloss that only repeats the reading says nothing.
    .filter(({ glossary }) => !(glossary.length === 1 && glossary[0] === found.reading))
    .map(({ dict, glossary }) => ({
      reading: found.reading, dict: labelOf(dict), glosses: glossary, score: found.score,
    }));
  if (!entries.length) return null;
  const positions = [...new Set(found.pitch.map((p) => p.position))].slice(0, MAX_PITCHES);
  return {
    surface: found.matched,
    base: found.expression !== found.matched ? found.expression : null,
    // The form looked up, after undoing the conjugation.
    lemma: found.deinflected,
    // How the surface form was reached, outermost step first.
    route: found.trace,
    // Counted in glyphs, so the caller can highlight exactly this many spans.
    matchLength: Array.from(found.matched).length,
    entries: spreadByDict(entries),
    pitch: positions.map((position) => ({ reading: found.reading, position })),
    freq: ranks(found.freq),
    score: found.score,
    names: entries.every((entry) => NAMES.test(entry.dict)),
  };
}

// yomi-dict's order, with two of ours on top: names after words of the same
// length, and among one word's readings, those in the page's furigana first.
function order(groups, hint) {
  const byWord = new Map();
  for (const group of groups) {
    const word = `${group.matchLength}|${group.base || group.surface}`;
    if (!byWord.has(word)) byWord.set(word, []);
    byWord.get(word).push(group);
  }
  const inHint = (group) => (hint && hint.includes(group.entries[0].reading) ? 0 : 1);
  const words = [...byWord.values()].map((readings) =>
    readings.sort((a, b) => inHint(a) - inHint(b)));
  words.sort((a, b) => b[0].matchLength - a[0].matchLength || a[0].names - b[0].names);
  return words.flat();
}

/** Which kanji in each group's word have a kanji entry, so the popup can link them. */
async function markKanji(groups) {
  // A close() since the lookup leaves a child with nothing open.
  if (!(await ready())) return;
  const han = (text) => [...new Set(Array.from(text))]
    .filter((char) => /\p{Script=Han}/u.test(char));
  const asked = [...new Set(groups.flatMap((group) => han(group.base || group.surface)))];
  const { chars } = asked.length
    ? await child.request({ op: 'kanji_in', chars: asked }) : { chars: [] };
  const known = new Set(chars);
  for (const group of groups) {
    group.kanjiIn = han(group.base || group.surface).filter((char) => known.has(char));
  }
}

// Pass per-glyph strings so `matchLength` counts glyphs, not UTF-16 units (𠮟).
async function lookup(input, maxLen = 12, hint = null) {
  if (!input || !input.length || !(await ready())) return null;
  const glyphs = (Array.isArray(input) ? input : Array.from(input)).slice(0, maxLen).map(fold);
  // A lone surrogate is not text yomi-dict can read.
  if (!glyphs.join('').isWellFormed()) return null;
  const { results } = await child.request({
    op: 'lookup', text: glyphs.join(''), max: MAX_CARDS, scan: maxLen,
  });
  const groups = order(results.map(toGroup).filter(Boolean), hint);
  if (groups.length) {
    await markKanji(groups);
    // The top group's fields stay at the top level; groups carries the full list.
    return { ...groups[0], groups };
  }

  // No word matched: fall back to the single kanji.
  const entries = await kanji(glyphs[0]);
  if (!entries.length) return null;
  const group = { surface: glyphs[0], base: null, matchLength: 1, kanji: true,
                  entries, pitch: [], freq: [] };
  return { ...group, groups: [group] };
}

/** A kanji dictionary's tags and stat names, read once per store. */
function tagsOf(label) {
  if (!tagCache.has(label)) {
    const entry = (manifest || []).find((candidate) => candidate.label === label);
    tagCache.set(label, entry ? store.readTags(storeDir, entry.folder) : new Map());
  }
  return tagCache.get(label);
}

// Stats grouped by the dictionary's tag categories, as Yomitan does, each group
// in the dictionary's own tag order. A Map: a category may be named `constructor`.
function groupStats(stats, describe) {
  const groups = new Map();
  for (const [name, value] of Object.entries(stats)) {
    const tag = describe(name);
    const category = tag.category || 'misc';
    if (!groups.has(category)) groups.set(category, []);
    const stat = { name, notes: tag.notes, place: tag.place, value: String(value) };
    groups.get(category).push(stat);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.place - b.place || a.name.localeCompare(b.name));
  }
  return Object.fromEntries(groups);
}

/** Every visible kanji dictionary's entry for one character, in Settings order. */
async function kanji(char) {
  if (typeof char !== 'string' || !char.isWellFormed() || !(await ready())) return [];
  const { entries } = await child.request({ op: 'kanji', text: char });
  return entries.map((entry) => {
    const dict = labelOf(entry.dict);
    const tags = tagsOf(dict);
    const describe = (name) => tags.get(name)
      || { name, category: '', notes: '', place: Infinity };
    return {
      dict,
      on: entry.onyomi,
      kun: entry.kunyomi,
      reading: [entry.onyomi, entry.kunyomi].filter(Boolean).join(' / '),
      glosses: entry.meanings,
      tags: entry.tags.split(' ').filter(Boolean)
        .map((name) => ({ name, notes: describe(name).notes })),
      stats: groupStats(entry.stats, describe),
    };
  }).sort((a, b) => rank(a.dict) - rank(b.dict));
}

module.exports = { lookup, kanji, open, close, MAX_CARDS };
