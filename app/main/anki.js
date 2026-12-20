// The AnkiConnect client and the Lapis note it builds (design in docs/ANKI.md).
// Main process only: AnkiConnect allows requests with no Origin header.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { logf } = require('./log.js');

/** The note type, by name. */
const MODEL = 'Lapis';
/** Lapis's fields in its own order (build/anki_fields.yaml at 1.7.0). */
const LAPIS_FIELDS = [
  'Expression', 'ExpressionFurigana', 'ExpressionReading', 'ExpressionAudio',
  'SelectionText', 'MainDefinition', 'DefinitionPicture', 'Sentence',
  'SentenceFurigana', 'SentenceAudio', 'Picture', 'Glossary', 'Hint',
  'IsWordAndSentenceCard', 'IsClickCard', 'IsSentenceCard', 'IsAudioCard',
  'PitchPosition', 'PitchCategories', 'Frequency', 'FreqSort', 'MiscInfo',
];
// The source files the Lapis release is built from, pinned by digest. Not
// Lapis.apkg: its legacy collection holds no Lapis for importPackage to read.
const LAPIS_SOURCE = {
  tag: '1.7.0',
  base: 'https://raw.githubusercontent.com/donkuri/lapis/1.7.0/src/',
  sha256: {
    'front.html': '7bb9993df961d35e7f49b3edec9f7b0f43987f114f3cfdc627a10219c62aef49',
    'back.html': '1d92182a7626b8a14fd80bc82ee07e71a7a387533be3a4124d25fe8b3090a137',
    'styling.css': '51590e7545d43896cb15e494db49b611a9c6e7bbf05c8e0debbf1f98f7ae8920',
  },
};
const SOURCE_TIMEOUT_MS = 15000;
/** Yomitan's rank for "no frequency list knows this word"; Lapis sorts on it. */
const NO_FREQUENCY = 9999999;
// addNote may read a picture off disk, so it gets longer.
const TIMEOUT_MS = 3000;
const ADD_TIMEOUT_MS = 10000;
// A crop comes on the next watch pass; past this the card goes without one.
const CROP_WAIT_MS = 3000;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Hiragana, katakana, half-width katakana, and the long-vowel mark.
const KANA = /[぀-ヿㇰ-ㇿｦ-ﾟ]/;
const toHiragana = (s) =>
  s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

// Yomitan's {furigana-plain}: 小遣い稼ぎ → `小遣[こづか]い 稼[かせ]ぎ`. If the kana
// can't be matched in the reading, the whole term takes the whole reading.
function furiganaPlain(term, reading) {
  const t = String(term), r = String(reading || '');
  if (!r || !Array.from(t).some((c) => !KANA.test(c))) return '';
  const whole = `${t}[${r}]`;
  const runs = [];
  for (const c of t) {
    const kana = KANA.test(c);
    const last = runs[runs.length - 1];
    if (last && last.kana === kana) last.text += c;
    else runs.push({ kana, text: c });
  }
  const rh = toHiragana(r);
  let pos = 0;
  const parts = [];
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (run.kana) {
      const k = toHiragana(run.text);
      if (!rh.startsWith(k, pos)) return whole;
      parts.push(run.text);
      pos += k.length;
      continue;
    }
    const next = runs[i + 1];
    const end = next ? rh.indexOf(toHiragana(next.text), pos + 1) : rh.length;
    if (end <= pos) return whole;
    parts.push(`${parts.length ? ' ' : ''}${run.text}[${r.slice(pos, end)}]`);
    pos = end;
  }
  return pos === rh.length ? parts.join('') : whole;
}

/** Yomitan's {frequency-harmonic-rank}: the floored harmonic mean of the ranks. */
function harmonicRank(values) {
  const ranks = values.filter((v) => Number.isFinite(v) && v > 0);
  if (!ranks.length) return NO_FREQUENCY;
  return Math.floor(ranks.length / ranks.reduce((s, v) => s + 1 / v, 0));
}

/** Escapes a value for a quoted Anki search term. */
function searchValue(s) {
  return String(s).replace(/[\\"*_:()]/g, (c) => '\\' + c).replace(/^-/, '\\-');
}

/** The Lapis fields for one card the popup described. */
function lapisFields(note) {
  const expression = String(note.expression);
  const reading = String(note.reading || '');
  const freq = (note.freq || []).filter((f) =>
    f && typeof f.source === 'string' && Number.isFinite(f.value));
  const pitch = (note.pitch || []).filter(Number.isInteger);
  const list = freq.map((f) => `<li>${esc(f.source)}: ${esc(f.value)}</li>`).join('');
  return {
    Expression: expression,
    ExpressionFurigana: furiganaPlain(expression, reading),
    ExpressionReading: reading,
    MainDefinition: String(note.mainDefinition || ''),
    Sentence: String(note.sentence || ''),
    Glossary: String(note.glossary || ''),
    IsWordAndSentenceCard: '1',
    // Lapis pulls the digits out with /\d+/; one bracket per accent.
    PitchPosition: pitch.map((p) => `[${p}]`).join(' '),
    Frequency: list ? `<ul style="text-align: left;">${list}</ul>` : '',
    FreqSort: String(harmonicRank(freq.map((f) => f.value))),
  };
}

const NO_MODEL = `the ${MODEL} note type is not in Anki — install it in Settings → Anki`;
const noDeck = (deck) => `deck "${deck}" is not in Anki`;

// Maps an error to the popup mark's reason: offline, model, deck, off or error.
function failure(e, deck) {
  if (e.reason) return { ok: false, reason: e.reason, error: e.message };
  if (/model was not found/.test(e.message)) return { ok: false, reason: 'model', error: NO_MODEL };
  if (/deck was not found/.test(e.message)) {
    return { ok: false, reason: 'deck', error: noDeck(deck) };
  }
  return { ok: false, reason: 'error', error: e.message };
}

// cfg.anki() is read per call, so Settings changes apply to the next request.
// requestCrop is crop.js's channel and may be absent in tests.
function createAnki({ cfg, requestCrop, lapisSource = LAPIS_SOURCE }) {
  async function invoke(action, params, timeoutMs = TIMEOUT_MS) {
    const a = cfg.anki();
    const body = { action, version: 6, params: params || {} };
    if (a.key) body.key = a.key;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(a.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
    } catch (e) {
      if (e.name === 'AbortError') {
        throw new Error(`Anki did not answer within ${timeoutMs / 1000}s`);
      }
      const code = e.cause && e.cause.code;
      if (code === 'ECONNREFUSED') {
        throw Object.assign(new Error(`Anki is not running (nothing at ${a.url})`),
                            { reason: 'offline' });
      }
      throw new Error(`Anki: ${e.message}`);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new Error(`AnkiConnect answered ${res.status}`);
    const reply = await res.json();
    if (reply.error) throw new Error(reply.error);
    return reply.result;
  }

  /** Several actions in one round trip; each needs its own version and key. */
  async function multi(actions) {
    const a = cfg.anki();
    const replies = await invoke('multi', {
      actions: actions.map(([action, params]) => ({
        action, version: 6, params: params || {}, ...(a.key ? { key: a.key } : {}),
      })),
    });
    return replies.map((r) => {
      if (r && r.error) throw new Error(r.error);
      return r ? r.result : r;
    });
  }

  const query = (deck, expression) =>
    `"deck:${searchValue(deck)}" "note:${MODEL}" "expression:${searchValue(expression)}"`;

  /** Is Anki up, does it have Lapis, and which decks exist. */
  async function status() {
    const a = cfg.anki();
    const base = { enabled: a.enabled, deck: a.deck };
    try {
      const [version, models, decks] =
        await multi([['version'], ['modelNames'], ['deckNames']]);
      return { ...base, running: true, version, model: models.includes(MODEL), decks };
    } catch (e) {
      return { ...base, running: false, reason: e.reason, error: e.message };
    }
  }

  function gate() {
    const a = cfg.anki();
    if (!a.enabled) return 'Anki is off in Settings';
    if (!a.deck) return 'no deck chosen in Settings → Anki';
    return null;
  }
  const refusal = (why) =>
    ({ ok: false, reason: cfg.anki().enabled ? 'deck' : 'off', error: why });

  // The note id each word already has in the deck, or null. Also checks Lapis
  // exists: without it the search answers "none" and offers an add that fails.
  async function find(expressions) {
    const refused = gate();
    if (refused) return refusal(refused);
    const a = cfg.anki();
    try {
      const searches = expressions.map((x) => ['findNotes', { query: query(a.deck, x) }]);
      const [models, decks, ...lists] =
        await multi([['modelNames'], ['deckNames'], ...searches]);
      if (!models.includes(MODEL)) return { ok: false, reason: 'model', error: NO_MODEL };
      if (!decks.includes(a.deck)) return { ok: false, reason: 'deck', error: noDeck(a.deck) };
      return { ok: true, ids: lists.map((l) => (Array.isArray(l) && l.length ? l[0] : null)) };
    } catch (e) {
      return failure(e, a.deck);
    }
  }

  // Two crops can be in flight within a second; the counter keeps names apart.
  let pictureSeq = 0;

  /** The crop the watch process serves, as a file AnkiConnect can read. */
  async function pictureFor(region) {
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
    const tag = `${stamp}-${++pictureSeq}`;
    const file = path.join(os.tmpdir(), `yomi-anki-${process.pid}-${tag}.png`);
    const ok = await requestCrop(region, file, CROP_WAIT_MS);
    return ok ? { path: file, filename: `yomi-overlay-${tag}.png` } : null;
  }

  /** Add one Lapis note. Resolves to what happened; never rejects. */
  async function add(note) {
    const refused = gate();
    if (refused) return refusal(refused);
    const a = cfg.anki();
    const fields = lapisFields(note);
    const wantPicture = a.picture && note.region && requestCrop;
    const picture = wantPicture ? await pictureFor(note.region) : null;
    if (wantPicture && !picture) logf('[anki] no crop in time; adding without the picture');
    const body = {
      deckName: a.deck, modelName: MODEL, fields, tags: a.tags,
      // A duplicate is answered with the note that already exists.
      options: { allowDuplicate: false, duplicateScope: 'deck' },
    };
    if (picture) {
      body.picture = [{ path: picture.path, filename: picture.filename, fields: ['Picture'] }];
    }
    try {
      const noteId = await invoke('addNote', { note: body }, ADD_TIMEOUT_MS);
      logf(`[anki] added ${fields.Expression} → ${a.deck} (note ${noteId}`
           + `${picture ? ', with picture' : ''})`);
      return { ok: true, noteId, noPicture: !!wantPicture && !picture };
    } catch (e) {
      if (/duplicate/.test(e.message)) {
        const found = await find([fields.Expression]);
        if (found.ok && found.ids[0]) return { ok: true, noteId: found.ids[0], existed: true };
      }
      const why = failure(e, a.deck);
      logf(`[anki] add ${fields.Expression} failed: ${why.error}`);
      return why;
    } finally {
      // AnkiConnect copied it into the media folder while answering.
      if (picture) fs.unlink(picture.path, () => {});
    }
  }

  async function remove(noteId) {
    // A popup open since Anki was switched off must not reach the collection.
    const refused = gate();
    if (refused) return refusal(refused);
    try {
      await invoke('deleteNotes', { notes: [noteId] });
      logf(`[anki] removed note ${noteId}`);
      return { ok: true };
    } catch (e) {
      logf(`[anki] remove ${noteId} failed: ${e.message}`);
      return { ok: false, error: e.message };
    }
  }

  /** The three Lapis files at the pinned tag, each checked against its digest. */
  async function fetchLapis() {
    const out = {};
    for (const [name, digest] of Object.entries(lapisSource.sha256)) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), SOURCE_TIMEOUT_MS);
      let body;
      try {
        const res = await fetch(lapisSource.base + name, {
          headers: { 'User-Agent': 'yomi-overlay' }, signal: ctl.signal,
        });
        if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${name}`);
        body = Buffer.from(await res.arrayBuffer());
      } catch (e) {
        if (e.name === 'AbortError') throw new Error(`GitHub did not answer for ${name}`);
        if (e.message.startsWith('GitHub')) throw e;
        throw new Error(`could not download Lapis: ${e.message}`);
      } finally {
        clearTimeout(timer);
      }
      if (crypto.createHash('sha256').update(body).digest('hex') !== digest) {
        throw new Error(`${name} is not the one Lapis ${lapisSource.tag} released`);
      }
      out[name] = body.toString('utf8');
    }
    return out;
  }

  // Adds the Lapis note type only (no deck, no note); never rejects. Not gated:
  // it is an explicit Settings button.
  async function installLapis() {
    try {
      if ((await invoke('modelNames')).includes(MODEL)) return { ok: true, existed: true };
      const src = await fetchLapis();
      await invoke('createModel', {
        modelName: MODEL, inOrderFields: LAPIS_FIELDS, css: src['styling.css'], isCloze: false,
        cardTemplates: [{ Name: 'Mining', Front: src['front.html'], Back: src['back.html'] }],
      }, ADD_TIMEOUT_MS);
      logf(`[anki] installed the ${MODEL} note type (${lapisSource.tag})`);
      return { ok: true };
    } catch (e) {
      logf(`[anki] installing ${MODEL} failed: ${e.message}`);
      return failure(e);
    }
  }

  return { status, find, add, remove, installLapis };
}

module.exports = {
  createAnki, lapisFields, furiganaPlain, harmonicRank, searchValue, MODEL, NO_FREQUENCY,
  LAPIS_FIELDS, LAPIS_SOURCE,
};
