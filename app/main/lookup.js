// Dictionary lookup against the prebuilt SQLite index, using the vendored
// jp-verbs deinflection table (app/vendor/jp-verbs/) rather than a hand-rolled
// one — recursive, chained rules, so 信じられている resolves to 信じる and
// 高くなかった to 高い.
//
// It over-generates: 信じられている also yields 信じらる, which is not a word.
// That costs one indexed SQLite probe each and nothing else, because a
// candidate only becomes a group if the dictionary has it. Measured on
// 転生してきた僕は信じられている: 40 unique candidates per full prefix scan
// against Yomitan's 29, 0.19 ms vs 0.10 ms — both far under one OCR pass.
//
// Runs in the main process: node:sqlite is synchronous and the index is large,
// so keeping it out of the renderer avoids janking the overlay on every hover.

const { DatabaseSync } = require('node:sqlite');
const zlib = require('zlib');
const path = require('path');
const jpVerbs = require('../vendor/jp-verbs/index.js');

const { ASSET_DIR, USER_DIR } = require('../paths.js');
// The user's own index wins over the one that shipped. A release build carries
// only freely-licensed dictionaries; anyone who runs build-index.py over their
// own collection drops the result next to their config and it takes over, with
// no need to touch a signed bundle.
const fs = require('fs');
const USER_DB = path.join(USER_DIR, 'index.db');
const BUNDLED_DB = path.join(ASSET_DIR, 'index.db');
// Asked at every open(), not once at load: a release install starts with no
// index at all, and the one the first download builds lands under USER_DIR
// while this module is already loaded. Decided at load, every lookup after
// that download still opened the bundle's missing file until a restart.
const dbPath = () => (fs.existsSync(USER_DB) ? USER_DB : BUNDLED_DB);
const cfg = require('./config.js');

let db = null;
let structured = false;
let qTerm, qForms, qKanji, qPitch, qFreq;

/** Yomitan's own limit: こう alone is the reading of fifty words. */
const MAX_CARDS = 32;
const NAMES = /^(Names|JMnedict)/;

// Display order and visibility both come from settings, so the popup reflects
// whatever the user arranged without a rebuild.
// Read once per lookup, not once per comparison: rank() runs inside a sort
// comparator, and re-deriving the list there is O(n log n) config reads.
let orderCache = null;
function refreshOrder() {
  const list = cfg.enabledDictionaries();
  // Everything settings has an opinion about, enabled or not. A name it has
  // never heard of is a different thing from one that was switched off, and
  // conflating them hid data: the frequency filter added below reads this, and
  // an index built before frequency sources reached the manifest has JPDB in
  // it and not in the config — so every frequency chip silently vanished until
  // the next rebuild.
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
  // Switched off means hidden. Never heard of means shown: a dictionary the
  // config does not list yet is one the settings window has not caught up
  // with, and showing it is the honest degradation.
  return o.index.has(d) || !o.known.has(d);
}

/** Drop the handle so the next open() sees a newly imported index. */
function close() {
  if (db) { try { db.close(); } catch { /* already gone */ } }
  db = null;
  qTerm = qForms = qKanji = qPitch = qFreq = undefined;
}

/**
 * `at` overrides which index is opened. Production never passes it; the tests
 * do, because "reads both schemas" is only a claim until an old index and a new
 * one are both opened and asked the same question — and a module-level constant
 * cannot be constructed for a test.
 */
function open(at) {
  if (db) return true;
  try {
    db = new DatabaseSync(at || dbPath(), { readOnly: true });
    // Two schemas exist in the wild. The current one keeps each glossary's
    // STRUCTURE, deduplicated and deflated in its own table; the one before it
    // stored pre-flattened sense strings on the row. An index built by the old
    // Python builder is still a perfectly good dictionary, and telling someone
    // their words stopped working because the app updated is the worse
    // failure — so both are read, and which one this is is asked once.
    structured = db.prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='glosses'",
    ).get().n > 0;
    // No LIMIT here. A SQL limit is applied before the visibility filter and
    // before ranking, so it silently starves whole dictionaries: 「こう」has 313
    // rows and the first 40 are all Jitendex, which meant disabling Jitendex
    // returned nothing at all and reordering dictionaries had no effect.
    // The widest key in the index is 313 rows — cheap to filter in JS instead.
    qTerm = db.prepare(structured
      ? 'SELECT t.reading, g.blob AS gloss, t.dict, t.score, g.id FROM terms t'
        + ' JOIN glosses g ON g.id = t.gloss WHERE t.key = ?'
      : 'SELECT reading, gloss, dict, score FROM terms WHERE key = ?');
    // The spellings behind a reading: an entry is stored under both, and the
    // two rows share its gloss. The old schema has no gloss ids to follow.
    qForms = structured ? db.prepare('SELECT key, score FROM terms'
      + ' WHERE gloss = ? AND dict = ? AND reading = ? AND key <> reading') : null;
    // `dict` too, WHEN the index has it: the row itself says which dictionary
    // answered, so the fallback works for any kanji dictionary rather than one
    // named KANJIDIC. An index built by the Python builder has no such column,
    // and asking for it there threw inside open() — which failed the whole
    // index, not just its kanji, and is exactly the "your words stopped
    // working because the app updated" failure the two schemas exist to avoid.
    const kanjiHasDict = db.prepare('PRAGMA table_info(kanji)').all()
      .some((c) => c.name === 'dict');
    qKanji = db.prepare(kanjiHasDict
      ? 'SELECT on_yomi, kun_yomi, meanings, dict FROM kanji WHERE char = ?'
      : "SELECT on_yomi, kun_yomi, meanings, 'KANJIDIC' AS dict FROM kanji"
        + ' WHERE char = ?');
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

/**
 * A step's name, short enough for the popup's one-line route.
 *
 * jp-verbs names a step for a reader, not for a caption: "ている・でいる
 * Continuing State/Result", "て・で Form", "ない Negative". The Japanese in
 * front IS the name a learner recognises, so keep that and drop the English
 * gloss after it. Steps with no Japanese at all ("Plain Past", "Passive Form")
 * keep their English, minus a trailing "Form" that says nothing.
 *
 * Measured over the 111 step names that can actually reach the popup — the
 * rest of the 116 word types are silent or name an unconjugated form, and
 * jp-verbs never emits either: the longest result is 20 characters
 * ("Potential Or Passive", "なくて・なければ + いけない・ならない") and the median is 3.
 */
function shortStep(name) {
  if (name.charCodeAt(0) < 128) return name.replace(/ Form$/, '');
  const gloss = name.search(/ [A-Za-z]/);
  return gloss === -1 ? name : name.slice(0, gloss);
}

/**
 * Candidate dictionary forms for a surface string, best-effort ordered:
 * the surface itself first, then the deinflected forms.
 */
function deinflect(surface) {
  const seen = new Set([surface]);
  const out = [{ text: surface, route: [], steps: 0 }];
  for (const r of jpVerbs.unconjugate(surface)) {
    if (seen.has(r.base)) continue;
    seen.add(r.base);
    // The steps are kept, not just counted: how a word on the page reaches its
    // dictionary form is the thing a learner is trying to see, and the
    // deinflector is the only place that knows.
    //
    // Adjacent repeats are dropped because two word types can shorten to one
    // label: every polite form stacks "ます Stem" then "ます Polite", so
    // 始まりました read ます·ます·ました. Measured on fourteen common
    // conjugations, five hit it — all of them this same pair.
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
  // Fewest transformations first — the least tortured reading is usually right.
  out.sort((a, b) => a.steps - b.steps);
  return out;
}

/**
 * Rows for one candidate -> the same rows under each word they are an entry
 * for. たか is how 鷹, 高 and 多寡 are read, and Yomitan answers it with a card
 * for each; a word the dictionary writes in kana stays under the kana.
 * `inflected`: a form undone from the page, so only what conjugates can be
 * meant. 夏 is read なつ, but なった is no form of it: a verb or an adjective
 * keeps its last kana however it is written.
 */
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
    // Every spelling left a row here too. One with no spelling to match it is
    // the kana itself.
    const scores = spelled.get(entry);
    const i = scores.indexOf(r.score);
    if (i === -1) put(cand, r);
    else scores.splice(i, 1);
  }
  return words;
}

/**
 * Rows for one dictionary-form candidate -> displayable entries, ordered.
 * Returns null when nothing visible survives the filters.
 */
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

  // Dictionary order first, then the dictionary's own score. The score is the
  // popularity marker a Yomitan term bank carries — JMdict's news/ichi/spec
  // tags become a positive number — and ignoring it is why 神 led with しん
  // (score 0) instead of かみ (score 200): the tie fell through to rowid
  // order. Yomitan sorts on it too (translator.js, dictionaryOrder then
  // score desc).
  entries.sort((a, b) => rank(a.dict) - rank(b.dict) || b.score - a.score);

  // Furigana hint (Phase 4): the page itself printed this word's reading
  // beside it. Prefer entries whose reading it contains — the ruby beside
  // 生 decides between なま and せい at zero inference cost. Stable sort,
  // so dictionary rank still breaks ties. Substring containment is a
  // heuristic (the hint concatenates the whole line's ruby); short kana
  // may false-positive, which only reorders, never removes.
  if (hint) {
    entries.sort((a, b) =>
      (hint.includes(b.reading) ? 1 : 0) - (hint.includes(a.reading) ? 1 : 0));
  }

  // Give every enabled dictionary a shot at the first visible screenful.
  // Ranking alone lets the top one monopolise it — 「こう」has 54 Jitendex
  // senses, so a reader who also enabled 三省堂 would scroll a long way
  // before the first monolingual gloss.
  const perDict = new Map();
  const first = [], rest = [];
  for (const e of entries) {
    const n = (perDict.get(e.dict) || 0) + 1;
    perDict.set(e.dict, n);
    (n <= 2 ? first : rest).push(e);
  }
  return { entries: first.concat(rest), score: score === -Infinity ? 0 : score };
}

/**
 * Multi-length lookup, Yomitan's shape: every prefix of the scanned text is
 * deinflected and looked up, and every hit becomes a headword group — so
 * 転生してきた shows 転生 first AND the 転/てん entries after it, exactly
 * like Yomitan's popup. Group order follows Yomitan's comparator chain
 * (translator.js _sortTermDictionaryEntries — reimplemented, not ported):
 * source-text length desc -> fewest deinflection steps -> the likelier
 * dictionary form, by score and then frequency -> written as on the page ->
 * dictionary order -> term score desc. Among spellings of one reading,
 * frequency only breaks ties: the index keeps it per spelling, and 高 is
 * common for こう, not for たか.
 * Deviations: a card with only proper names goes after the words, and Yomitan
 * ranks a primary-reading match above everything, but our furigana hint is
 * line-level rather than word-level, so it stays an entry-level tiebreak — a
 * coarse hint must not outrank the longest match.
 *
 * Pass an array of per-glyph strings — one entry per span in the overlay's
 * layer. `matchLength` then comes back counted in glyphs, so the caller can
 * highlight exactly that many spans. A joined string cannot do this: JS slices
 * by UTF-16 code unit, so a non-BMP kanji (𠮟, 𩸽) would both split mid-surrogate
 * and report a length two units long for one span. A plain string is still
 * accepted for callers that don't care.
 */
function lookup(input, maxLen = 12, hint = null) {
  if (!open() || !input || !input.length) return null;
  refreshOrder();          // pick up settings changes without a restart

  const glyphs = Array.isArray(input) ? input : Array.from(input);
  const limit = Math.min(maxLen, glyphs.length);

  const groups = [];
  const seenTerm = new Set();   // dictionary form -> keep longest-source hit
  for (let len = limit; len >= 1; len--) {
    // NFKC before the query: OCR reads codepoint "twins" (full-width ！？,
    // half-width ｶﾅ, CJK radical variants like U+2F08 for 人) that render
    // identically but miss the index. matchLength stays counted in SOURCE
    // glyphs, so highlighting is unaffected even when NFKC merges ｶ+ﾞ.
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
        // Settings order first, then the rank itself. A frequency list is a
        // dictionary like any other in the priority list, and if its position
        // there changed nothing the arrows beside it would be a lie — the popup
        // shows two chips, so which two is exactly what the order decides.
        freq.sort((x, y) => rank(x.source) - rank(y.source) || x.value - y.value);

        cards.push({
          surface,
          base: word !== surface ? word : null,
          // What the route leads to: the form looked up, which for a word
          // found by its reading is the kana.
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
    // Primary fields stay at the top level so the highlight path keeps
    // reading the same shape as before; groups carries the full list.
    return { ...groups[0], groups };
  }

  // No word matched — fall back to the single kanji. Index the glyph array, not
  // the raw string: text[0] would hand a lone surrogate half to the query.
  const ch = glyphs[0].normalize('NFKC');
  // Whatever kanji dictionary holds the character, checked for visibility by
  // its own name. This used to be gated on the literal label "KANJIDIC", so a
  // reader who installed any other kanji dictionary got no fallback at all —
  // the index-builder recognises one by its kanji_bank files, and nothing else
  // should need to recognise it by name.
  const row = qKanji.get(ch);
  const k = row && visible(row.dict) ? row : null;
  if (k) {
    let meanings;
    try { meanings = JSON.parse(k.meanings); } catch { meanings = []; }
    const group = {
      surface: ch, base: null, matchLength: 1, kanji: true,
      entries: [{
        // Kept separate so the popup can label 音 and 訓 rows like a kanji
        // dictionary does, instead of one undifferentiated slash-run.
        reading: [k.on_yomi, k.kun_yomi].filter(Boolean).join(' / '),
        on: k.on_yomi || '', kun: k.kun_yomi || '',
        dict: k.dict || 'kanji',
        glosses: meanings.slice(0, 5),
      }],
      pitch: [], freq: [],
    };
    return { ...group, groups: [group] };
  }
  return null;
}

module.exports = { lookup, open, close, MAX_CARDS };
