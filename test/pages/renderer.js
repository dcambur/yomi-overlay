// The overlay renderer driven as a black box in a hidden Electron window, with
// the real preload, real IPC channels and real captured payloads.
//
// markSpan()/spanSurvived(): a rebuild does `layer.innerHTML = ''`, so a tag on a
// live span survives only if the layer was kept or patched, not rebuilt.
//
//   test/run.sh pages

const { BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..', '..');
const FIX = path.join(__dirname, '..', 'fixtures');
// The limit comes from main itself, so the two cannot drift apart.
const { validNote } = require(path.join(ROOT, 'app', 'main', 'ipc.js'));
const load = (n) => JSON.parse(fs.readFileSync(path.join(FIX, n), 'utf8'));

let win;
let lookupReply = null;          // what ipcMain.handle('lookup') returns
let held = null;                 // a promise the answer waits for, while one is set
/** Keep main from answering; the function returned lets it, and waits a moment. */
function holdLookups() {
  let release;
  held = new Promise((done) => { release = done; });
  return async () => { held = null; release(); await settle(); };
}
const ipcSeen = { interactive: [], ankiFind: [], ankiAdd: [], ankiRemove: [],
                  lookups: 0, settingsOpen: [], kanji: [] };
// Set to answer anki:find / anki:add with a refusal instead ({ok:false, reason}).
let ankiFindRefusal = null;
let ankiAddRefusal = null;
// What main/anki.js answers: nothing in the deck yet, then note 42 once added.
let ankiIds = [];
// What main answers for a kanji: set by the kanji tests.
let KANJI_REPLY = [];
let STROKES_REPLY = null;

const results = [];
async function test(name, fn) {
  try { await fn(); results.push([true, name]); }
  catch (e) { results.push([false, name, e.message]); }
}

const js = (expr) => win.webContents.executeJavaScript(expr);
const send = (ch, ...a) => win.webContents.send(ch, ...a);

/** Let the renderer's own async work settle before asserting. */
const settle = (ms = 60) => new Promise(r => setTimeout(r, ms));

/** Wait until it holds, up to a limit a slow machine does not reach. */
async function until(cond, limit = 5000) {
  for (const end = Date.now() + limit; Date.now() < end; await settle(20)) {
    if (await cond()) return;
  }
}

const glyphCount = () => js('document.querySelectorAll(\'.g\').length');
const hitCount = () => js('document.querySelectorAll(\'.g.hit\').length');
const popupShown = () =>
  js("getComputedStyle(document.getElementById('popup')).display !== 'none'");
const layerTransform = () => js('document.getElementById(\'layer\').style.transform');

/** Tag a live span. A rebuild wipes the layer, so the tag cannot survive one. */
const markSpan = () => js(
  `(() => { const s = document.querySelector('.g'); if (!s) return false;
            s.dataset.mark = 'x'; return true; })()`);
const spanSurvived = () => js(
  '!!document.querySelector(\'.g[data-mark="x"]\')');
const markedText = () => js(
  '(document.querySelector(\'.g[data-mark="x"]\') || {}).textContent || null');

// ---- payload shaping -------------------------------------------------------

/** Same page, one line's text altered — stays above the 85% similarity gate. */
function nudged(p, n = 1) {
  const q = JSON.parse(JSON.stringify(p));
  for (let i = 0; i < n && i < q.lines.length; i++) q.lines[i].text += '　';
  return q;
}

/** Same text, every glyph shifted — the "resize / scroll" case. */
function moved(p, dx = 40) {
  const q = JSON.parse(JSON.stringify(p));
  for (const l of q.lines) for (const c of l.chars) c.x += dx;
  return q;
}

/** A voted refinement: identical structure, one character corrected. */
function voted(p, vote = 2) {
  const q = JSON.parse(JSON.stringify(p));
  q.vote = vote;
  const c = q.lines[0].chars[0];
  c.c = c.c === '零' ? '一' : '零';
  q.lines[0].text = q.lines[0].chars.map(x => x.c).join('');
  for (const l of q.lines) for (const x of l.chars) x.f = 0.67;
  return q;
}

/** One line's glyphs displaced, as a re-read of an unchanged page can come back
 *  (19–21px measured under an animated background). */
function jittered(p, li = 0, d = 20) {
  const q = JSON.parse(JSON.stringify(p));
  for (const c of q.lines[li].chars) { c.x += d; c.y += d; }
  return q;
}

/** Every line with one character misread: the same page, and by exact line
 *  match a different one. */
function noisy(p) {
  const q = JSON.parse(JSON.stringify(p));
  for (const l of q.lines) {
    if (!l.chars.length) continue;
    const c = l.chars[l.chars.length >> 1];
    c.c = c.c === '零' ? '一' : '零';
    l.text = l.chars.map(x => x.c).join('');
  }
  return q;
}

async function run() {
  const A = load('page-a.json');
  const B = load('page-b.json');

  await test('first payload builds the glyph layer', async () => {
    send('capture', A);
    // The first message to the page can land after a fixed wait on a busy machine.
    await until(glyphCount);
    const n = await glyphCount();
    assert.strictEqual(n, A.lines.reduce((s, l) => s + l.chars.length, 0),
      `expected one span per glyph, got ${n}`);
  });

  await test('identical payload does not rebuild', async () => {
    assert.ok(await markSpan(), 'no span to mark');
    send('capture', A);
    await settle();
    assert.ok(await spanSurvived(), 'layer was rebuilt on an identical payload');
  });

  await test('a >85% similar payload is refused (spans kept)', async () => {
    send('capture', nudged(A));
    await settle();
    assert.ok(await spanSurvived(), 'layer rebuilt on a near-identical payload');
  });

  await test('three consecutive refusals force a rebuild (ARCHITECTURE 5)', async () => {
    // Two more refusals: the streak is bounded at three, so the layer must
    // stop refusing and adopt the new content.
    send('capture', nudged(A, 1)); await settle();
    send('capture', nudged(A, 1)); await settle();
    assert.ok(!(await spanSurvived()),
              'layer never rebuilt — the bounded-refusal escape is gone');
  });

  await test('a page turn rebuilds', async () => {
    send('capture', A); await settle();
    assert.ok(await markSpan());
    send('capture', B); await settle();
    assert.ok(!(await spanSurvived()), 'page turn did not rebuild');
    assert.strictEqual(await glyphCount(),
                       B.lines.reduce((s, l) => s + l.chars.length, 0));
  });

  await test('same text at moved coordinates rebuilds', async () => {
    send('capture', A); await settle();
    assert.ok(await markSpan());
    send('capture', moved(A)); await settle();
    assert.ok(!(await spanSurvived()),
              'a pure re-layout was treated as unchanged — spans would stay welded');
  });

  await test('a voted payload is patched in place, not rebuilt', async () => {
    send('capture', A); await settle();
    assert.ok(await markSpan());
    const before = await markedText();
    send('capture', voted(A)); await settle();
    assert.ok(await spanSurvived(),
              'voting rebuilt the layer instead of correcting in place');
    assert.notStrictEqual(await markedText(), before,
                          'voted correction did not reach the DOM');
  });

  await test('one line displaced by 20px is jitter, not a re-layout', async () => {
    send('capture', A); await settle();
    assert.ok(await markSpan());
    send('capture', jittered(A)); await settle();
    assert.ok(await spanSurvived(), 'one noisy line rebuilt the whole layer');
  });

  await test('one misread character per line is the same page', async () => {
    send('capture', A); await settle();
    assert.ok(await markSpan());
    send('capture', noisy(A)); await settle();
    assert.ok(await spanSurvived(), 'a noisy re-read was taken for a page turn');
  });

  await test('offset places the layer against the panel position', async () => {
    send('offset', { fx: 300, fy: 200 });
    await settle();
    const t = await layerTransform();
    assert.match(t, /translate\(/, `layer not transformed: ${t}`);
  });

  await test('reset clears the layer', async () => {
    send('capture', A); await settle();
    send('reset'); await settle();
    assert.strictEqual(await glyphCount(), 0, 'reset left spans behind');
  });

  await test('dismiss hides the popup', async () => {
    send('dismiss'); await settle();
    assert.strictEqual(await popupShown(), false);
  });

  await test('two noisy re-reads do not dismiss an open popup', async () => {
    send('capture', A); await settle();
    // page-a's glyphs sit past the viewport, where a click hits nothing. Place
    // the frame so the first glyph lands at (100,100).
    const c = A.lines[0].chars[0];
    const [sx, sy] = await js('[window.screenX, window.screenY]');
    send('offset', { fx: sx + 100 - c.x, fy: sy + 100 - c.y }); await settle();
    lookupReply = { surface: 'x', matchLength: 1, groups: [], entries: [] };
    send('trigger', { type: 'click', x: 100 + c.w / 2, y: 100 + c.h / 2 });
    await settle(120);
    assert.strictEqual(await popupShown(), true, 'no popup to protect');
    send('capture', noisy(A)); await settle();
    send('capture', noisy(A)); await settle();
    assert.strictEqual(await popupShown(), true,
                       'popup dismissed by two re-reads of the same page');
    send('dismiss'); await settle();
  });

  // --- what may and may not start a lookup ------------------------------------

  /** Page B's first glyph at (100,100), with a popup open on it. Dismisses
   *  anything an earlier, failed test left open. */
  async function openOn(reply) {
    send('dismiss');
    send('capture', B); await settle();
    const c = B.lines[0].chars[0];
    const [sx, sy] = await js('[window.screenX, window.screenY]');
    send('offset', { fx: sx + 100 - c.x, fy: sy + 100 - c.y }); await settle();
    lookupReply = reply;
    send('trigger', { type: 'click', x: 100 + c.w / 2, y: 100 + c.h / 2 });
    await settle(120);
    assert.strictEqual(await popupShown(), true, 'no popup');
  }
  const X = { surface: 'x', matchLength: 1, groups: [], entries: [] };
  const mouse = (x, y) => js(
    `document.dispatchEvent(new MouseEvent('mousemove', { clientX: ${x}, clientY: ${y} }))`);
  /** Centre of a glyph span the popup is drawn over. */
  const glyphUnderPopup = () => js(`(() => {
    const p = document.getElementById('popup').getBoundingClientRect();
    for (const g of document.querySelectorAll('.g')) {
      const r = g.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (x > p.left && x < p.right && y > p.top && y < p.bottom) return [x, y];
    }
    return null;
  })()`);

  await test('a lookup inside a covered region is refused', async () => {
    // Page B's first glyph at (100,100), inside the window; page A's own
    // coordinates fall outside it.
    send('dismiss');
    send('capture', B); await settle();
    const c = B.lines[0].chars[0];
    const [sx, sy] = await js('[window.screenX, window.screenY]');
    send('offset', { fx: sx + 100 - c.x, fy: sy + 100 - c.y }); await settle();
    lookupReply = X;
    const at = { type: 'click', x: 100 + c.w / 2, y: 100 + c.h / 2 };
    send('covers', [{ x: 0, y: 0, w: 10000, h: 10000 }]); await settle();
    const before = ipcSeen.lookups;
    send('trigger', at); await settle(120);
    assert.strictEqual(ipcSeen.lookups, before, 'a glyph behind another window was looked up');
    // The same point uncovered does look up, so the refusal above was the cover's.
    send('covers', []); await settle();
    send('trigger', at); await settle(120);
    assert.strictEqual(ipcSeen.lookups, before + 1, 'the uncovered glyph was not looked up');
    send('dismiss'); await settle();
  });

  await test('a click on the popup does not look up the glyph beneath it', async () => {
    await openOn(X);
    const at = await glyphUnderPopup();
    assert.ok(at, 'no glyph under the popup to be fooled by');
    const before = ipcSeen.lookups;
    // The native monitor reports every click, the popup's own included.
    send('trigger', { type: 'click', x: at[0], y: at[1] });
    await settle(120);
    assert.strictEqual(ipcSeen.lookups, before,
                       'the click looked up the page under the popup');
    send('dismiss'); await settle();
  });

  await test('a reply that lands after the layer was rebuilt is dropped', async () => {
    send('capture', A); await settle();
    const before = ipcSeen.lookups;
    const answer = holdLookups();
    await openOn(X).catch(() => {});        // the reply is still in flight
    assert.strictEqual(ipcSeen.lookups, before + 1, 'no lookup in flight to test with');
    send('capture', A); await settle();     // page turn while it is
    await answer();
    assert.strictEqual(await popupShown(), false, 'a stale reply opened a popup');
    assert.strictEqual(await hitCount(), 0, 'a stale reply highlighted the new page');
  });

  await test('a rebuild under an open popup closes it', async () => {
    // The popup answers for glyph indices of the layer it was opened on.
    await openOn(X);
    send('capture', A); await settle();       // turn-like: parked, pinned
    // A trigger applies the parked page first. (-1,-1) is off the page on any
    // display, unlike (5,5) on a main display wider than 1440.
    send('trigger', { type: 'click', x: -1, y: -1 }); await settle(120);
    assert.strictEqual(await popupShown(), false,
                       'the popup still answers for a page that is gone');
  });

  await test('a reply that lands after a dismiss does not reopen the popup', async () => {
    send('capture', A); await settle();
    const before = ipcSeen.lookups;
    const answer = holdLookups();
    await openOn(X).catch(() => {});
    assert.strictEqual(ipcSeen.lookups, before + 1, 'no lookup in flight to test with');
    send('dismiss'); await settle();
    await answer();
    assert.strictEqual(await popupShown(), false, 'the dismissed popup came back');
  });

  await test('in hover mode, a dwell armed on the way into the popup is dropped', async () => {
    send('trigger-config', { mode: 'hover', modifier: 'shift', hoverDelayMs: 60 });
    await settle();
    await openOn(X);
    // The glyph after the word: close enough to the popup not to dismiss it,
    // and a different word, so a dwell on it would look up again.
    const [gx, gy] = await js(`(() => {
      const r = document.querySelector('.g[data-li="0"][data-ci="1"]').getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    const p = await js(`(() => {
      const r = document.getElementById('popup').getBoundingClientRect();
      return [r.left + 5, r.top + 5]; })()`);
    const before = ipcSeen.lookups;
    await mouse(gx, gy);            // one sample on a glyph...
    await mouse(p[0], p[1]);        // ...then the cursor is on the popup
    await settle(150);
    assert.strictEqual(ipcSeen.lookups, before, 'the dwell replaced the popup being read');
    send('trigger-config', { mode: 'hold', modifier: 'shift', hoverDelayMs: 250 });
    send('dismiss'); await settle();
  });

  await test('a payload parked during a lookup is not applied over a newer one', async () => {
    await openOn(X);                         // pinned: payloads now park
    const answer = holdLookups();
    lookupReply = null;                      // this lookup finds nothing
    const c = B.lines[0].chars[1];
    const [sx, sy] = await js('[window.screenX, window.screenY]');
    const b0 = B.lines[0].chars[0];
    const ox = sx + 100 - b0.x, oy = sy + 100 - b0.y;
    send('trigger', { type: 'click',
                      x: ox - sx + c.x + c.w / 2, y: oy - sy + c.y + c.h / 2 });
    await settle(40);
    send('capture', moved(B)); await settle();      // parked; the reply unpins
    await answer();
    send('capture', A); await settle();             // newer, applied directly
    send('trigger', { type: 'click', x: -1, y: -1 }); await settle(120);
    assert.strictEqual(await glyphCount(), A.lines.reduce((n, l) => n + l.chars.length, 0),
                       'the layer went back to the parked, older payload');
    send('dismiss'); await settle();
  });

  // --- Anki ------------------------------------------------------------------
  // page-b, horizontal: 吾輩は猫である。… — the popup answers for 吾輩 at the
  // start of line 0, placed so the first glyph lands at (100,100).
  const ankiButtons = () => js("document.querySelectorAll('#popup .anki').length");
  const ankiState = () => js("document.querySelector('#popup .anki').dataset.state");
  const WAGAHAI = {
    surface: '吾輩', base: null, matchLength: 2,
    entries: [{ reading: 'わがはい', dict: 'Jitendex', glosses: ['I; me'] }],
    pitch: [{ reading: 'わがはい', position: 0 }], freq: [{ source: 'JPDB', value: 4321 }],
  };
  WAGAHAI.groups = [WAGAHAI];
  async function lookUpWagahai() {
    send('capture', B); await settle();
    const c = B.lines[0].chars[0];
    const [sx, sy] = await js('[window.screenX, window.screenY]');
    send('offset', { fx: sx + 100 - c.x, fy: sy + 100 - c.y }); await settle();
    lookupReply = WAGAHAI;
    send('trigger', { type: 'click', x: 100 + c.w / 2, y: 100 + c.h / 2 });
    await settle(120);
    assert.strictEqual(await popupShown(), true, 'no popup');
  }

  await test('with Anki off, no mark is drawn and the deck is not asked', async () => {
    send('view-config', { images: true, anki: { enabled: false, deck: null } }); await settle();
    await lookUpWagahai();
    assert.strictEqual(await ankiButtons(), 0);
    assert.strictEqual(ipcSeen.ankiFind.length, 0);
    send('dismiss'); await settle();
  });

  await test('with Anki on, the deck is asked once and the mark shows the answer', async () => {
    send('view-config', { images: true, anki: { enabled: true, deck: 'Mining' } });
    await settle();
    await lookUpWagahai();
    assert.strictEqual(await ankiButtons(), 1, 'one mark per card');
    assert.deepStrictEqual(ipcSeen.ankiFind, [['吾輩']]);
    assert.strictEqual(await ankiState(), 'absent');
  });

  await test('a click sends main the note, with the sentence and the word in <b>', async () => {
    ankiIds = [42];
    await js("document.querySelector('#popup .anki').click()");
    await settle(120);
    assert.strictEqual(ipcSeen.ankiAdd.length, 1, 'one note asked for');
    const note = ipcSeen.ankiAdd[0];
    assert.strictEqual(note.expression, '吾輩');
    assert.strictEqual(note.reading, 'わがはい');
    assert.strictEqual(note.sentence, '<b>吾輩</b>は猫である。');
    assert.deepStrictEqual(note.pitch, [0]);
    assert.deepStrictEqual(note.freq, [{ source: 'JPDB', value: 4321 }]);
    assert.match(note.glossary, /data-dictionary="Jitendex"/);
    assert.match(note.glossary, /I; me/);
    assert.strictEqual(note.mainDefinition, '', 'no monolingual dictionary answered');
    assert.ok(note.region && note.region.w > 0 && note.region.h > 0, 'a region to crop');
    assert.strictEqual(await ankiState(), 'present');
  });

  await test('removing takes two clicks, and the second asks main by note id', async () => {
    await js("document.querySelector('#popup .anki').click()");
    await settle();
    assert.strictEqual(await ankiState(), 'confirm');
    assert.strictEqual(ipcSeen.ankiRemove.length, 0, 'one click removes nothing');
    await js("document.querySelector('#popup .anki').click()");
    await settle(120);
    assert.deepStrictEqual(ipcSeen.ankiRemove, [42]);
    assert.strictEqual(await ankiState(), 'absent');
    send('dismiss'); await settle();
  });

  await test('arming one card and clicking another leaves neither armed for good', async () => {
    const two = { surface: '吾輩', matchLength: 2, entries: [], freq: [], pitch: [],
                  groups: [{ ...WAGAHAI, surface: '吾輩', matchLength: 2 },
                           { ...WAGAHAI, surface: '吾', matchLength: 1, entries: [
                             { reading: 'われ', dict: 'Jitendex', glosses: ['I'] }] }] };
    ankiIds = [42, 43];
    await openOn(two);
    await settle(120);
    const state = (i) => js(`document.querySelectorAll('#popup .anki')[${i}].dataset.state`);
    assert.strictEqual(await state(0), 'present');
    // The 3 s confirm window, shortened in this page only.
    await js(`(() => { const st = window.setTimeout;
      window.setTimeout = (f, ms, ...a) => st(f, Math.min(ms, 60), ...a); })()`);
    await js("document.querySelectorAll('#popup .anki')[0].click()");
    await js("document.querySelectorAll('#popup .anki')[1].click()");
    await settle(200);
    assert.strictEqual(await state(0), 'present',
                       'the first card stayed armed: one stray click deletes it');
    assert.strictEqual(ipcSeen.ankiRemove.filter((id) => id === 42).length, 1,
                       'only the earlier two-click removal reached main');
    send('dismiss'); await settle();
  });

  await test('a word with more frequency rows than main takes can still be added', async () => {
    // ipc.js takes at most 8 (validNote), and refuses the whole note beyond.
    const freq = Array.from({ length: 9 }, (_, i) => ({ source: `F${i}`, value: i + 1 }));
    ankiIds = [];
    await openOn({ ...WAGAHAI, freq, groups: [{ ...WAGAHAI, freq }] });
    await settle(120);
    await js("document.querySelector('#popup .anki').click()");
    await settle(120);
    const note = ipcSeen.ankiAdd[ipcSeen.ankiAdd.length - 1];
    assert.ok(validNote(note), `main refuses the note (${note.freq.length} frequency rows)`);
    assert.strictEqual(note.freq[0].source, 'F0', 'the rows the user ranked first are kept');
    send('dismiss'); await settle();
  });

  await test("a card's first reading group draws no divider above it", async () => {
    const two = { ...WAGAHAI, entries: [
      { reading: 'わがはい', dict: 'Jitendex', glosses: ['I; me'] },
      { reading: 'わがともがら', dict: 'Jitendex', glosses: ['we'] }] };
    await openOn({ ...two, groups: [two] });
    const tops = await js("[...document.querySelectorAll('#popup .card .rgroup')]"
                          + '.map((g) => getComputedStyle(g).borderTopStyle)');
    assert.deepStrictEqual(tops, ['none', 'solid'], `divider styles: ${tops}`);
    send('dismiss'); await settle();
  });

  await test('a word written in kana is not followed by itself as its reading', async () => {
    const head = async (base, reading, pitch = []) => {
      const one = { ...WAGAHAI, base, pitch, freq: [] };
      one.entries = [{ reading, dict: 'Jitendex', glosses: ['x'] }];
      await openOn({ ...one, groups: [one] });
      const text = await js("[...document.querySelectorAll('#popup .hd > :not(.chips)')]"
                            + ".map((n) => n.textContent).join(' ')");
      const high = await js("document.querySelectorAll('#popup .term .m.hi').length");
      send('dismiss'); await settle();
      return { text, high };
    };
    assert.deepStrictEqual(await head('たか', 'たか'), { text: 'たか', high: 0 });
    assert.deepStrictEqual(await head('ネコ', 'ねこ'), { text: 'ネコ', high: 0 });
    // Its accent is still news: drawn on the word itself.
    assert.deepStrictEqual(await head('たか', 'たか', [{ reading: 'たか', position: 0 }]),
                           { text: 'たか [0]', high: 1 });
    assert.deepStrictEqual(await head('鷹', 'たか'), { text: '鷹 たか', high: 0 });
  });

  await test('a kana look-up draws a card per word, each with its own Anki word', async () => {
    send('view-config', { images: true, anki: { enabled: true, deck: 'Mining' } });
    await settle();
    const card = (base, gloss) => {
      const entries = [{ reading: 'たか', dict: 'Jitendex', glosses: [gloss] }];
      return { ...WAGAHAI, surface: 'たか', lemma: 'たか', base, pitch: [], freq: [], entries };
    };
    const groups = [card('鷹', 'hawk'), card('多寡', 'quantity')];
    await openOn({ ...groups[0], groups });
    const heads = await js(`[...document.querySelectorAll('#popup .hd')].map((h) =>
      h.querySelector('.term').textContent + ' ' + h.querySelector('.pitch').textContent)`);
    const routes = await js("document.querySelectorAll('#popup .route').length");
    const words = await js('[0, 1].map((i) => window.popupView.noteFor(i).expression)');
    send('dismiss'); await settle();
    assert.deepStrictEqual(heads, ['鷹 たか', '多寡 たか']);
    assert.strictEqual(routes, 0, 'nothing was conjugated');
    assert.deepStrictEqual(words, ['鷹', '多寡']);
    assert.deepStrictEqual(ipcSeen.ankiFind.at(-1), ['鷹', '多寡']);
  });

  await test('the popup draws dictionaries in the order settings put them', async () => {
    const one = { ...WAGAHAI, entries: [
      { reading: 'わがはい', dict: '明鏡国語辞典', glosses: ['わが-はい【吾輩】自分をさす語。'] },
      { reading: 'わがはい', dict: 'Jitendex', glosses: ['I; me'] }] };
    await openOn({ ...one, groups: [one] });
    const order = await js("[...document.querySelectorAll('#popup .ent-hd .src')]"
                           + '.map((s) => s.textContent)');
    // Dismissed first: left open, a failure breaks the Anki tests below.
    send('dismiss'); await settle();
    assert.deepStrictEqual(order, ['明鏡国語辞典', 'Jitendex'], `drawn: ${order}`);
  });

  const ankiLabel = () => js("document.querySelector('#popup .anki .anki-label').textContent");
  // The strike across the card, as the page drew it — not the class name.
  const ankiStruck = () => js("getComputedStyle(document.querySelector('#popup .anki-card'),"
                              + " '::after').content !== 'none'");

  await test('no Lapis: the mark says so before a click; a click opens Settings', async () => {
    ankiFindRefusal = { ok: false, reason: 'model', error: 'no Lapis note type in Anki' };
    const adds = ipcSeen.ankiAdd.length;
    await lookUpWagahai();
    await settle();
    assert.strictEqual(await ankiState(), 'nolapis');
    assert.strictEqual(await ankiLabel(), 'no Lapis');
    assert.ok(await ankiStruck(), 'the card is struck through');
    await js("document.querySelector('#popup .anki').click()");
    await settle();
    assert.deepStrictEqual(ipcSeen.settingsOpen, ['anki']);
    assert.strictEqual(ipcSeen.ankiAdd.length, adds, 'nothing was added');
    ankiFindRefusal = null;
    send('dismiss'); await settle();
  });

  await test('Anki closed: the mark says so, and a click asks again', async () => {
    ankiIds = [];                      // the word is not in the deck
    ankiFindRefusal = { ok: false, reason: 'offline', error: 'Anki is not running' };
    await lookUpWagahai();
    await settle();
    assert.strictEqual(await ankiState(), 'offline');
    assert.strictEqual(await ankiLabel(), 'Anki closed');
    ankiFindRefusal = null;            // Anki was opened
    const asked = ipcSeen.ankiFind.length;
    await js("document.querySelector('#popup .anki').click()");
    await settle(120);
    assert.strictEqual(ipcSeen.ankiFind.length, asked + 1, 'asked once more');
    assert.strictEqual(await ankiState(), 'absent');
    assert.ok(!(await ankiStruck()), 'an addable card is not struck through');
    send('dismiss'); await settle();
  });

  await test('an add refused for its deck turns the mark to "no deck"', async () => {
    ankiAddRefusal = { ok: false, reason: 'deck', error: 'deck "Mining" is not in Anki' };
    await lookUpWagahai();
    await settle();
    await js("document.querySelector('#popup .anki').click()");
    await settle(120);
    assert.strictEqual(await ankiState(), 'nodeck');
    assert.strictEqual(await ankiLabel(), 'no deck');
    ankiAddRefusal = null;
    send('dismiss'); await settle();
  });

  // --- kanji cards -----------------------------------------------------------
  KANJI_REPLY = [{
    dict: 'KANJIDIC', on: 'ハイ', kun: 'やから ともがら', glosses: ['comrade', 'fellow'],
    tags: [{ name: 'jouyou', notes: 'regular-use' }],
    stats: {
      misc: [{ name: 'strokes', notes: 'Stroke count', value: '15' },
             { name: 'jlpt', notes: 'JLPT level', value: '1' }],
      code: [{ name: 'ucs', notes: 'Unicode hex code', value: '8f29' }],
    },
  }];

  await test('a headword kanji with an entry is a link; a click shows its card', async () => {
    send('view-config', { images: true, anki: { enabled: true, deck: 'Mining' } });
    await settle();
    const reply = { ...WAGAHAI, kanjiIn: ['輩'] };
    reply.groups = [reply];
    send('dismiss'); await settle();
    await openOn(reply);
    assert.deepStrictEqual(await js(
      "[...document.querySelectorAll('#popup .term .kj')].map((b) => b.dataset.k)"), ['輩'],
                           'only the kanji the lookup named are links');
    ipcSeen.kanji.length = 0;
    await js("document.querySelector('#popup .kj').click()");
    await settle(120);
    assert.deepStrictEqual(ipcSeen.kanji, ['輩'], 'main was asked for that one character');
    assert.strictEqual(await js("document.querySelector('#popup .kglyph').textContent"), '輩');
    const text = await js("document.getElementById('popup').textContent");
    for (const want of ['comrade', 'ハイ', 'Strokes', '15', 'jouyou']) {
      assert.ok(text.includes(want), `the card lacks ${want}`);
    }
    assert.strictEqual(await js("document.querySelector('#popup .oku')"), null,
                       'no okurigana dot, no okurigana span');
    assert.strictEqual(await ankiButtons(), 0, 'a kanji card has no Anki mark');
    assert.strictEqual(await js("document.querySelector('#popup .kstrokes').hidden"), true,
                       'without stroke data there is no empty stroke strip');
    assert.strictEqual(await popupShown(), true);
  });

  await test('back returns to the word cards, with the Anki mark asked again', async () => {
    const asked = ipcSeen.ankiFind.length;
    await js("document.querySelector('#popup .kj-back').click()");
    await settle(120);
    assert.strictEqual(await js("document.querySelector('#popup .term').textContent"), '吾輩');
    assert.strictEqual(await ankiButtons(), 1);
    assert.strictEqual(ipcSeen.ankiFind.length, asked + 1, 'the deck was not asked again');
    send('dismiss'); await settle();
  });

  await test('the single-kanji fallback is drawn as a kanji card, without back', async () => {
    const reply = { surface: '輩', base: null, matchLength: 1, kanji: true,
                    entries: KANJI_REPLY, pitch: [], freq: [] };
    reply.groups = [reply];
    await openOn(reply);
    assert.strictEqual(await js("document.querySelector('#popup .kglyph').textContent"), '輩');
    assert.strictEqual(await js("document.querySelector('#popup .kj-back')"), null);
    send('dismiss'); await settle();
  });

  await test('with stroke data, the strip has a frame per stroke, the newest lit', async () => {
    STROKES_REPLY = { paths: ['M54,10L54,100', 'M20,50L90,50'] };
    const reply = { surface: '輩', base: null, matchLength: 1, kanji: true,
                    entries: KANJI_REPLY, pitch: [], freq: [] };
    reply.groups = [reply];
    await openOn(reply);
    await settle(120);
    const strip = "document.querySelector('#popup .kstrokes')";
    assert.strictEqual(await js(`${strip}.hidden`), false);
    assert.strictEqual(await js(`${strip}.open`), true, 'a short strip starts open');
    assert.deepStrictEqual(await js("[...document.querySelectorAll('#popup .kstrip svg')]"
      + ".map((frame) => [frame.querySelectorAll('path').length,"
      + " frame.querySelectorAll('.new').length])"),
                           [[1, 1], [2, 1]]);
    send('dismiss'); await settle();

    STROKES_REPLY = { paths: Array.from({ length: 29 }, () => 'M10,10L90,90') };
    await openOn(reply);
    await settle(120);
    assert.strictEqual(await js(`${strip}.open`), false, 'a long strip starts folded');
    assert.match(await js(`${strip}.querySelector('summary').textContent`), /29/);
    STROKES_REPLY = null;
    send('dismiss'); await settle();
  });

  const failed = results.filter(r => !r[0]);
  console.log('== renderer ==');
  for (const [ok, name, err] of results) {
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${err ? '\n        ' + err : ''}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  return failed.length;
}

/** Run the suite in this (ready) Electron process; resolves to its failures. */
module.exports = async () => {
  ipcMain.handle('lookup', async () => {
    ipcSeen.lookups++;
    const reply = lookupReply;
    await held;
    return reply;
  });
  ipcMain.on('set-interactive', (_e, v) => ipcSeen.interactive.push(v));
  ipcMain.handle('kanji', (_e, ch) => {
    ipcSeen.kanji.push(ch);
    return KANJI_REPLY;
  });
  ipcMain.handle('strokes', () => STROKES_REPLY);
  ipcMain.handle('anki:find', (_e, words) => {
    ipcSeen.ankiFind.push(words);
    if (ankiFindRefusal) return ankiFindRefusal;
    return { ok: true, ids: words.map((_w, i) => ankiIds[i] || null) };
  });
  ipcMain.handle('anki:add', (_e, note) => {
    ipcSeen.ankiAdd.push(note);
    if (!validNote(note)) return { ok: false, error: 'main refused the note' };
    return ankiAddRefusal || { ok: true, noteId: 42 };
  });
  ipcMain.on('settings:open', (_e, tab) => ipcSeen.settingsOpen.push(tab));
  ipcMain.handle('anki:remove', (_e, id) => {
    ipcSeen.ankiRemove.push(id);
    return { ok: true };
  });

  win = new BrowserWindow({
    show: false, width: 1440, height: 900,
    webPreferences: {
      // The real preload and isolation settings, so the trust boundary is the app's.
      preload: path.join(ROOT, 'app', 'preload', 'overlay.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.on('console-message', ({ message }) => {
    if (process.env.VERBOSE) console.log('    [renderer]', message);
  });
  await win.loadFile(path.join(ROOT, 'app', 'renderer', 'index.html'));
  await settle(150);
  const failed = await run();
  win.destroy();
  return failed;
};

// Run through pages.js. Run directly, Electron would wait for a window that never
// comes. Checked by argv: under Electron, require.main is its own loader.
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  console.error('run the page suites with: test/run.sh pages');
  process.exit(2);
}
