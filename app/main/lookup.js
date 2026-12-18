// Dictionary lookup against the prebuilt SQLite index, with jp-verbs deinflection.
// Runs in the main process because node:sqlite is synchronous.

const { DatabaseSync } = require('node:sqlite');
const zlib = require('zlib');
const path = require('path');
const jpVerbs = require('../vendor/jp-verbs/index.js');

const { ASSET_DIR, USER_DIR } = require('../paths.js');
// A user-built index takes over from the bundled one.
const fs = require('fs');
const USER_DB = path.join(USER_DIR, 'index.db');
const BUNDLED_DB = path.join(ASSET_DIR, 'index.db');
// Checked on every open(): the first download creates USER_DB after this module loads.
const dbPath = () => (fs.existsSync(USER_DB) ? USER_DB : BUNDLED_DB);
const cfg = require('./config.js');
const { hasTable } = require('./db-util.js');

let db = null;
let structured = false;
let qTerm, qForms, qKanji, qKanjiTags, qPitch, qFreq;
const tagCache = new Map();

/** Yomitan's own limit: こう alone is the reading of fifty words. */
const MAX_CARDS = 32;
const NAMES = /^(Names|JMnedict)/;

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

/** Drop the handle so the next open() sees a newly imported index. */
function close() {
  if (db) { try { db.close(); } catch { /* already gone */ } }
  db = null;
  tagCache.clear();
  qTerm = qForms = qKanji = qKanjiTags = qPitch = qFreq = undefined;
}

/** `at` overrides the index path; only tests pass it. */
function open(at) {
  if (db) return true;
  try {
    db = new DatabaseSync(at || dbPath(), { readOnly: true });
    // Two schemas: deflated structured glosses in their own table, or the older
    // flattened strings on the row. Both are still read.
    structured = hasTable(db, 'glosses');
    // No LIMIT: it would apply before the visibility filter and ranking, and
    // starve dictionaries. The widest key is ~313 rows.
    qTerm = db.prepare(structured
      ? 'SELECT t.reading, g.blob AS gloss, t.dict, t.score, g.id FROM terms t'
        + ' JOIN glosses g ON g.id = t.gloss WHERE t.key = ?'
      : 'SELECT reading, gloss, dict, score FROM terms WHERE key = ?');
    // The spellings behind a reading share its gloss row. The old schema has no gloss ids.
    qForms = structured ? db.prepare('SELECT key, score FROM terms'
      + ' WHERE gloss = ? AND dict = ? AND reading = ? AND key <> reading') : null;
    // Older indexes lack kanji.dict, tags and stats; asking for them would fail open().
    const kanjiColumns = new Set(db.prepare('PRAGMA table_info(kanji)').all()
      .map((column) => column.name));
    const column = (name, fallback) => (kanjiColumns.has(name)
      ? name : `${fallback} AS ${name}`);
    qKanji = db.prepare(`SELECT on_yomi, kun_yomi, meanings, ${column('dict', "'KANJIDIC'")},`
      + ` ${column('tags', "''")}, ${column('stats', "'{}'")} FROM kanji WHERE char = ?`);
    qKanjiTags = hasTable(db, 'kanji_tags')
      ? db.prepare('SELECT name, category, notes FROM kanji_tags WHERE dict = ? ORDER BY rowid')
      : null;
    qPitch = db.prepare('SELECT reading, position FROM pitch WHERE term = ? LIMIT 4');
    qFreq = db.prepare('SELECT source, value FROM freq WHERE term = ?');
    return true;
  } catch (e) {
    console.error('lookup: cannot open index.db —', e.message);
    console.error('add a dictionary from the settings window'
                  + ' (\u8aad -> Settings -> Dictionaries)');
    return false;
  }
}

/** A step's name, short enough for the popup's one-line route. */
function shortStep(name) {
  if (name.charCodeAt(0) < 128) return name.replace(/ Form$/, '');
  const gloss = name.search(/ [A-Za-z]/);
  return gloss === -1 ? name : name.slice(0, gloss);
}

/** Candidate dictionary forms for a surface string, the surface itself first. */
function deinflect(surface) {
  const seen = new Set([surface]);
  const out = [{ text: surface, route: [], steps: 0 }];
  for (const r of jpVerbs.unconjugate(surface)) {
    if (seen.has(r.base)) continue;
    seen.add(r.base);
    // Adjacent repeats are dropped: polite forms stack "ます Stem" then "ます Polite".
    const route = (r.derivationSequence?.derivations || [])
      .map(shortStep)
      .filter((s, i, all) => s !== all[i - 1]);
    out.push({ text: r.base, route, steps: route.length });
    // 行く alone among the く verbs makes 行った and 行って, which jp-verbs
    // undoes as if they came from 行う.
    const stem = r.base.slice(0, -1);
    const iku = `${stem}く`;
    if (/(行|い|ゆ|逝)う$/.test(r.base) && surface.startsWith(`${stem}っ`)
        && !seen.has(iku)) {
      seen.add(iku);
      out.push({ text: iku, route, steps: route.length });
    }
  }
  // Fewest transformations first.
  out.sort((a, b) => a.steps - b.steps);
  return out;
}

// Split one candidate's rows by the word they belong to (たか -> 鷹, 高, 多寡).
// `inflected`: only spellings that keep the candidate's last kana can match.
function byWord(rows, cand, inflected) {
  const words = new Map();
  const put = (word, row) => {
    if (!words.has(word)) words.set(word, []);
    words.get(word).push(row);
  };
  const spelled = new Map();            // entry -> its spellings not yet put
  for (const r of rows) {
    if (!qForms || r.reading !== cand) { put(cand, r); continue; }
    const entry = `${r.dict}|${r.id}`;
    if (!spelled.has(entry)) {
      const forms = qForms.all(r.id, r.dict, r.reading);
      for (const f of forms) {
        if (inflected && f.key.at(-1) !== cand.at(-1)) continue;
        put(f.key, { ...r, score: f.score });
      }
      spelled.set(entry, forms.map((f) => f.score));
    }
    // A row with no spelling left to match it is the kana entry itself.
    const scores = spelled.get(entry);
    const i = scores.indexOf(r.score);
    if (i === -1) put(cand, r);
    else scores.splice(i, 1);
  }
  return words;
}

/** Rows for one candidate -> ordered entries, or null if none are visible. */
function buildEntries(rows, hint) {
  const seen = new Set();
  const entries = [];
  let score = -Infinity;
  for (const r of rows) {
    if (!visible(r.dict)) continue;      // hidden in settings
    const key = r.dict + '|' + r.reading + '|'
      + (structured ? r.gloss.toString('base64') : r.gloss);
    if (seen.has(key)) continue;
    seen.add(key);
    let g;
    try {
      g = structured
        ? JSON.parse(zlib.inflateSync(r.gloss).toString('utf8'))
        : JSON.parse(r.gloss);
    } catch { g = [String(r.gloss)]; }
    // Drop entries that are just a reading fragment with no real content.
    if (g.length === 1 && g[0].length <= 2 && g[0] === r.reading) continue;
    entries.push({ reading: r.reading, dict: r.dict, glosses: g,
                   score: typeof r.score === 'number' ? r.score : 0 });
    if (typeof r.score === 'number') score = Math.max(score, r.score);
  }
  if (!entries.length) return null;

  // Dictionary order, then the term bank's popularity score, as Yomitan does.
  entries.sort((a, b) => rank(a.dict) - rank(b.dict) || b.score - a.score);

  // Prefer readings the page's furigana contains. The hint covers the whole line,
  // so a false match only reorders, never removes.
  if (hint) {
    entries.sort((a, b) =>
      (hint.includes(b.reading) ? 1 : 0) - (hint.includes(a.reading) ? 1 : 0));
  }

  // Up to two entries per dictionary first, so one big dictionary cannot fill the screen.
  const perDict = new Map();
  const first = [], rest = [];
  for (const e of entries) {
    const n = (perDict.get(e.dict) || 0) + 1;
    perDict.set(e.dict, n);
    (n <= 2 ? first : rest).push(e);
  }
  return { entries: first.concat(rest), score: score === -Infinity ? 0 : score };
}

// Yomitan-style lookup over every prefix. Pass per-glyph strings so `matchLength`
// counts glyphs, not UTF-16 units (non-BMP kanji like 𠮟).
function lookup(input, maxLen = 12, hint = null) {
  if (!open() || !input || !input.length) return null;
  refreshOrder();          // pick up settings changes without a restart

  const glyphs = Array.isArray(input) ? input : Array.from(input);
  const limit = Math.min(maxLen, glyphs.length);

  const groups = [];
  const seenTerm = new Set();   // dictionary form -> keep longest-source hit
  for (let len = limit; len >= 1; len--) {
    // NFKC folds OCR's look-alike codepoints (full-width ！, half-width ｶ, radicals).
    // matchLength stays in source glyphs.
    const surface = glyphs.slice(0, len).join('').normalize('NFKC');

    const cands = deinflect(surface);
    for (let ci = 0; ci < cands.length; ci++) {
      const { text: cand, route, steps } = cands[ci];
      if (seenTerm.has(cand)) continue;   // found via a longer source already
      const rows = qTerm.all(cand);
      if (!rows.length) continue;
      seenTerm.add(cand);

      const cards = [];
      for (const [word, own] of byWord(rows, cand, cand !== surface)) {
        const built = buildEntries(own, hint);
        if (!built) continue;

        const pitch = qPitch.all(word)
          .map((p) => ({ reading: p.reading, position: p.position }));
        const freq = qFreq.all(word)
          .map((f) => ({ source: f.source, value: f.value }))
          .filter((f) => visible(f.source));
        // Settings order first, so reordering frequency lists changes which chips show.
        freq.sort((x, y) => rank(x.source) - rank(y.source) || x.value - y.value);

        cards.push({
          surface,
          base: word !== surface ? word : null,
          // The form looked up; for a word found by its reading, the kana.
          lemma: cand,
          // How the surface form was reached, outermost step first.
          route: cand !== surface ? route : [],
          // Counted in glyphs, so the caller can highlight exactly this many spans.
          matchLength: len,
          entries: built.entries,
          pitch,
          freq,
          steps,
          names: built.entries.every((e) => NAMES.test(e.dict)) ? 1 : 0,
          spelled: word === cand ? 0 : 1,
          dictRank: Math.min(...built.entries.map((e) => rank(e.dict))),
          score: built.score,
          minFreq: Math.min(...freq.map((f) => f.value)),
        });
      }
      // なった undoes to なう, なつ and なる alike: the likeliest word leads.
      const best = { score: Math.max(...cards.map((c) => c.score)),
                     freq: Math.min(...cards.map((c) => c.minFreq)) };
      for (const c of cards) groups.push({ ...c, form: ci, best });
    }
  }

  if (groups.length) {
    groups.sort((a, b) =>
      b.matchLength - a.matchLength ||
      a.steps - b.steps ||
      (a.form === b.form ? 0
        : b.best.score - a.best.score || a.best.freq - b.best.freq || a.form - b.form) ||
      a.names - b.names ||
      a.spelled - b.spelled ||
      a.dictRank - b.dictRank ||
      b.score - a.score ||
      a.minFreq - b.minFreq);
    groups.length = Math.min(groups.length, MAX_CARDS);
    for (const group of groups) group.kanjiIn = kanjiIn(group.base || group.surface);
    // The top group's fields stay at the top level; groups carries the full list.
    return { ...groups[0], groups };
  }

  // No word matched: fall back to the single kanji. Index the glyph array so a
  // surrogate pair stays whole.
  const ch = glyphs[0].normalize('NFKC');
  const entries = kanji(ch);
  if (entries.length) {
    const group = {
      surface: ch, base: null, matchLength: 1, kanji: true,
      entries, pitch: [], freq: [],
    };
    return { ...group, groups: [group] };
  }
  return null;
}

/** A kanji dictionary's tag and stat names, by name, each with its place in the bank. */
function tagsOf(dict) {
  if (!qKanjiTags) return new Map();
  if (!tagCache.has(dict)) {
    const rows = qKanjiTags.all(dict);
    tagCache.set(dict, new Map(rows.map((tag, order) => [tag.name, { ...tag, order }])));
  }
  return tagCache.get(dict);
}

function parse(json, fallback) {
  try { return JSON.parse(json) ?? fallback; } catch { return fallback; }
}

// Stats grouped by the dictionary's tag categories, as Yomitan does, each group
// in the dictionary's own tag order. A Map: a category may be named `constructor`.
function groupStats(json, describe) {
  const groups = new Map();
  for (const [name, value] of Object.entries(parse(json, {}))) {
    const tag = describe(name);
    const category = tag.category || 'misc';
    if (!groups.has(category)) groups.set(category, []);
    const stat = { name, notes: tag.notes, order: tag.order, value: String(value) };
    groups.get(category).push(stat);
  }
  for (const stats of groups.values()) {
    stats.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  }
  return Object.fromEntries(groups);
}

/** Every visible kanji dictionary's entry for one character, in settings order. */
function kanji(ch) {
  if (!open() || typeof ch !== 'string' || !ch) return [];
  refreshOrder();
  const entries = [];
  for (const row of qKanji.all(ch)) {
    if (!visible(row.dict)) continue;
    const tags = tagsOf(row.dict);
    const describe = (name) => tags.get(name)
      || { name, category: '', notes: '', order: Infinity };
    entries.push({
      dict: row.dict || 'kanji',
      on: row.on_yomi || '',
      kun: row.kun_yomi || '',
      reading: [row.on_yomi, row.kun_yomi].filter(Boolean).join(' / '),
      glosses: parse(row.meanings, []),
      tags: String(row.tags || '').split(' ').filter(Boolean)
        .map((name) => ({ name, notes: describe(name).notes })),
      stats: groupStats(row.stats, describe),
    });
  }
  entries.sort((a, b) => rank(a.dict) - rank(b.dict));
  return entries;
}

/** Which characters of `text` have a kanji entry, so the popup can link them. */
function kanjiIn(text) {
  if (!open() || typeof text !== 'string') return [];
  const hasEntry = (char) => qKanji.all(char).some((row) => visible(row.dict));
  const chars = new Set(Array.from(text));
  return [...chars].filter((char) => /\p{Script=Han}/u.test(char) && hasEntry(char));
}

module.exports = { lookup, kanji, kanjiIn, open, close, MAX_CARDS };
