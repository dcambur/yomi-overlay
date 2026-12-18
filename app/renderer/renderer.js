// When things happen in the overlay: payloads, lookups, popup pin/dismiss.
// Drives glyph-layer.js, placement.js, popup.js and hud.js.

(() => {
  const { glyphLayer, placement, popupView, hud } = window;

  console.log('renderer script started');

  let pendingPayload = null;

  let turnCandidate = null;   // line texts of the unconfirmed turn-like payload

  window.overlay.onCapture(payload => {
    if (pinned) {
      // Jitter can wait for the popup to close; a confirmed page turn cannot.
      if (glyphLayer.isPageTurn(payload)) {
        const texts = (payload.lines || []).map(l => l.text);
        if (turnCandidate && glyphLayer.sameTurn(texts, turnCandidate)) {
          console.log('popup: page turn confirmed — dismissing');
          turnCandidate = null;
          pendingPayload = null;      // superseded by this payload
          dismiss();
          applyPayload(payload);
          return;
        }
        turnCandidate = texts;
        pendingPayload = payload;
        console.log('popup: turn-like payload parked, awaiting confirmation');
        return;
      }
      turnCandidate = null;
      pendingPayload = payload;
      return;
    }
    turnCandidate = null;
    pendingPayload = null;    // superseded: applying it later would revert this
    applyPayload(payload);
  });

  // Target changed: drop the old spans and placement.
  window.overlay.onReset(() => {
    pendingPayload = null;
    dismiss();
    glyphLayer.reset();
    placement.reset();
  });

  window.overlay.onCovers(list => {
    placement.setCovers(list);
    // Dismiss a popup whose word is now covered by another window.
    const run = glyphLayer.current;
    if (!placement.covers.length || !popupView.visible() || !run || !run.length) return;
    const r = run[0].getBoundingClientRect();
    const mid = placement.toFrame(r.left + r.width / 2, r.top + r.height / 2);
    if (placement.isCovered(mid)) dismiss();
  });

  window.overlay.onDismiss(() => dismiss());

  let pageVertical = false;   // tategaki page: popup goes left of the column
  let lastHit = null;         // {li, ci} of the glyph the open popup answers for
  let lastAnswer = null;      // the lookup the open popup shows, for a re-check
  let ankiSeq = 0;            // discards Anki replies for a popup since replaced
  // Removing a note takes a second click within this window; it loses history.
  const ANKI_CONFIRM_MS = 3000;

  function applyPayload(payload) {
    if (payload.frame) placement.setOrigin({ fx: payload.frame.x, fy: payload.frame.y });
    pageVertical = !!payload.vertical;
    const outcome = glyphLayer.apply(payload);
    if (outcome === 'rebuilt') {
      // Indices changed: reset the key, drop in-flight replies, close the popup.
      lastKey = '';
      lookupSeq++;
      if (popupView.visible()) dismiss();
      hud.show(`${glyphLayer.lineCount} lines · ${glyphLayer.glyphCount} characters — ` +
               (trigger.mode === 'hover' ? 'hover to look up'
                 : `<b>${MODIFIER_LABEL[trigger.modifier] || 'Shift'}</b> + point`));
    }
    return outcome;
  }

  // --- hover lookup -----------------------------------------------------------
  // The modifier is read off mousemove: the window is not focusable, so no keydown.
  // The popup stays pinned until the cursor moves well clear or a new lookup fires.
  const DISMISS_PX = 90;
  let pinned = false;
  let lookupSeq = 0;              // discards out-of-order lookup replies
  // The glyph the popup shows, so pointing at it again does not re-query.
  let lastKey = '';
  let interactiveState = false;   // mirrors main; avoids an IPC call per mousemove

  // Trigger settings, replaced by main on load and whenever settings are saved.
  let trigger = { modifier: 'shift', mode: 'hold', hoverDelayMs: 250 };
  let hoverTimer = null;

  const MODIFIER_PROP = {
    shift: 'shiftKey', control: 'ctrlKey', option: 'altKey', command: 'metaKey',
  };
  const MODIFIER_LABEL = {
    shift: 'Shift', control: 'Control', option: 'Option', command: 'Command',
  };

  function modifierHeld(e) {
    return !!e[MODIFIER_PROP[trigger.modifier] || 'shiftKey'];
  }

  // View options; structured.js reads `images` to decide whether to draw <img>.
  window.overlay.onViewConfig((v) => {
    window.viewOptions = { ...(window.viewOptions || {}), ...(v || {}) };
  });

  window.overlay.onTriggerConfig(t => {
    trigger = { ...trigger, ...t };
    if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
  });

  function setInteractive(v) {
    if (v === interactiveState) return;
    interactiveState = v;
    window.overlay.setInteractive(v);
  }

  function dismiss() {
    popupView.hide();
    glyphLayer.clearHighlight();
    lastKey = '';
    pinned = false;
    turnCandidate = null;
    lastHit = null;
    lastAnswer = null;
    ankiSeq++;
    lookupSeq++;              // a reply still in flight must not reopen it
    setInteractive(false);
    if (pendingPayload) {           // page changed while the popup was open
      const p = pendingPayload;
      pendingPayload = null;
      applyPayload(p);
    }
  }

  function distanceOutside(r, x, y) {
    const dx = Math.max(r.left - x, 0, x - r.right);
    const dy = Math.max(r.top - y, 0, y - r.bottom);
    return Math.hypot(dx, dy);
  }

  // The lookup key from the native helper: look up at the cursor without movement.
  window.overlay.onTrigger(ev => {
    lastKey = '';                      // an explicit trigger always re-queries
    doLookup(ev.x, ev.y);
  });

  document.addEventListener('mousemove', (e) => {
    const visible = popupView.visible();

    if (visible) {
      const p = popupView.bounds();
      const inside = e.clientX >= p.left && e.clientX <= p.right &&
                     e.clientY >= p.top && e.clientY <= p.bottom;
      // Take the mouse only over the popup; elsewhere clicks fall through.
      setInteractive(inside);
      if (inside) {
        // A dwell armed on the last sample outside would replace this popup.
        if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
        return;
      }
    }

    if (!modifierHeld(e)) {
      if (visible && pinned &&
          distanceOutside(popupView.bounds(), e.clientX, e.clientY) > DISMISS_PX) {
        dismiss();
      }
      // Hover mode: wait for the cursor to settle, not a lookup per frame.
      if (trigger.mode === 'hover') {
        if (hoverTimer) clearTimeout(hoverTimer);
        const { clientX: x, clientY: y } = e;
        hoverTimer = setTimeout(() => { hoverTimer = null; doLookup(x, y); },
                                trigger.hoverDelayMs);
      }
      return;
    }

    if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
    doLookup(e.clientX, e.clientY);
  });

  /**
   * The glyph under the point whose center is nearest. Interpolated glyph boxes
   * can overlap, so the topmost span is not always the one aimed at.
   */
  function pickGlyph(px, py) {
    const hits = document.elementsFromPoint(px, py)
      .filter(e => e.classList.contains('g'));
    let best = null, bestD = Infinity;
    for (const e of hits) {
      const r = e.getBoundingClientRect();
      const d = Math.hypot(px - (r.left + r.width / 2),
                           py - (r.top + r.height / 2));
      if (d < bestD) { bestD = d; best = e; }
    }
    return best;
  }

  async function doLookup(px, py) {
    placement.apply();
    // Another window covers this point; the spans under it are not on screen.
    if (placement.isCovered(placement.toFrame(px, py))) return;
    // Ignore triggers over the popup, or a click on it would look up the page.
    if (popupView.visible() && distanceOutside(popupView.bounds(), px, py) === 0) return;
    // A parked payload means the layer is stale; apply it before hit-testing.
    if (pendingPayload) {
      const p = pendingPayload;
      pendingPayload = null;
      applyPayload(p);
    }
    const el = pickGlyph(px, py);
    if (!el) return;
    // Furigana are reading hints, not text.
    if (el.dataset.ruby) return;

    const li = Number(el.dataset.li), ci = Number(el.dataset.ci);
    const line = glyphLayer.lineAt(li);
    if (!line) return;

    const key = li + ':' + ci;
    if (key === lastKey) return;
    lastKey = key;

    // Cursor to end of line, one entry per glyph, so matchLength counts glyphs
    // rather than UTF-16 units.
    const tail = line.chars.slice(ci).map(c => c.c);
    const seq = ++lookupSeq;
    // line.hint is the furigana beside this line, used to rank readings.
    const res = await window.overlay.lookup(tail, line.hint || null);
    // A slow lookup must not overwrite a newer one the cursor has moved on to.
    if (seq !== lookupSeq) return;

    glyphLayer.clearHighlight();
    if (!res) {
      popupView.hide();
      pinned = false;
      // Keep lastKey, or the failing query reruns on every mousemove.
      setInteractive(false);   // never leave capture latched
      return;
    }

    glyphLayer.highlight(li, ci, res.matchLength);

    // Place by the hit line's orientation; vertical pages have horizontal titles.
    const lineVertical = line.vertical !== undefined ? !!line.vertical : pageVertical;
    popupView.render(res, el.getBoundingClientRect(), lineVertical);
    strokesFor();
    pinned = true;
    lastHit = { li, ci };
    lastAnswer = res;
    ankiMarks(res);
  }

  // --- Anki -------------------------------------------------------------------
  // Timing only: one deck query per popup, click state changes, stale replies dropped.

  const ankiOn = () => !!(window.viewOptions && window.viewOptions.anki
                          && window.viewOptions.anki.enabled);

  // main/anki.js blocker reason -> mark state. Anything else is 'error'.
  const ANKI_BLOCKED = { offline: 'offline', model: 'nolapis', deck: 'nodeck' };

  function ankiFailed(gi, r) {
    const state = (r && ANKI_BLOCKED[r.reason]) || 'error';
    popupView.setAnkiState(gi, state, r ? r.error : 'Anki did not answer');
  }

  /** Which of the popup's words are already in the deck, in one round trip. */
  async function ankiMarks(res) {
    if (!ankiOn()) return;
    const groups = res.groups || [res];
    const cards = groups.map((g, gi) => ({ g, gi })).filter(({ g }) => !g.kanji);
    if (!cards.length) return;
    const seq = ++ankiSeq;
    const r = await window.overlay.ankiFind(cards.map(({ g }) => g.base || g.surface));
    if (seq !== ankiSeq) return;
    for (let k = 0; k < cards.length; k++) {
      const { gi } = cards[k];
      if (!r || !r.ok) ankiFailed(gi, r);
      else popupView.setAnkiState(gi, r.ids[k] ? 'present' : 'absent', r.ids[k]);
    }
  }

  /** The layer's lines in payload order, for sentence.js. */
  function layerLines() {
    return Array.from({ length: glyphLayer.lineCount }, (_, i) => glyphLayer.lineAt(i));
  }

  async function ankiAdd(b, gi) {
    const note = popupView.noteFor(gi);
    if (!note || !lastHit) return;
    const lines = layerLines();
    const s = window.sentence.around(lines, lastHit.li, lastHit.ci, pageVertical);
    if (s) {
      note.sentence = window.sentence.markup(lines, s, { ...lastHit, n: note.matchLength });
      note.region = window.sentence.region(lines, s);
    }
    delete note.matchLength;
    const seq = ankiSeq;
    popupView.setAnkiState(gi, 'adding');
    const r = await window.overlay.ankiAdd(note);
    if (seq !== ankiSeq) return;
    if (r && r.ok) popupView.setAnkiState(gi, 'present', r.noteId);
    else ankiFailed(gi, r);
  }

  async function ankiRemove(b, gi) {
    const noteId = Number(b.dataset.note);
    if (!noteId) { popupView.setAnkiState(gi, 'absent'); return; }
    const seq = ankiSeq;
    popupView.setAnkiState(gi, 'removing');
    const r = await window.overlay.ankiRemove(noteId);
    if (seq !== ankiSeq) return;
    if (r && r.ok) popupView.setAnkiState(gi, 'absent');
    else popupView.setAnkiState(gi, 'error', r ? r.error : 'Anki did not answer');
  }

  // Kanji links: the card replaces the words; ‹ brings them back with fresh Anki marks.
  async function showKanji(ch) {
    const seq = lookupSeq;
    const entries = await window.overlay.kanji(ch);
    if (seq !== lookupSeq || !popupView.visible()) return;
    ankiSeq++;              // marks from the word cards must not land on this one
    popupView.showKanji(ch, entries || []);
    strokesFor();
  }

  /** Fill the kanji card's stroke box, if it has one and stroke data is installed. */
  async function strokesFor() {
    const box = document.querySelector('#popup .kdraw');
    if (!box || box.childNodes.length) return;
    const seq = lookupSeq;
    const data = await window.overlay.strokes(box.dataset.k);
    if (seq !== lookupSeq || !box.isConnected || !data || !data.p.length) return;
    popupView.drawStrokes(box, data);
  }

  document.getElementById('popup').addEventListener('click', (e) => {
    const draw = e.target.closest('button.kdraw');
    if (draw) {
      e.stopPropagation();
      popupView.replayStrokes(draw);
      return;
    }
    const k = e.target.closest('button.kj');
    if (k) {
      e.stopPropagation();
      showKanji(k.dataset.k);
      return;
    }
    if (e.target.closest('button.kj-back')) {
      e.stopPropagation();
      popupView.back();
      if (lastAnswer) ankiMarks(lastAnswer);
      return;
    }
    const b = e.target.closest('button.anki');
    if (!b) return;
    e.stopPropagation();
    const gi = Number(b.dataset.gi);
    switch (b.dataset.state) {
      case 'absent':
      case 'error':
        ankiAdd(b, gi);
        break;
      case 'present':
        popupView.setAnkiState(gi, 'confirm');
        // One timer per card, so a click on another card does not cancel it.
        setTimeout(() => {
          // Skip if the popup was replaced: marks are found by card index.
          if (b.isConnected && b.dataset.state === 'confirm') {
            popupView.setAnkiState(gi, 'present', b.dataset.note);
          }
        }, ANKI_CONFIRM_MS);
        break;
      case 'confirm':
        ankiRemove(b, gi);
        break;
      case 'offline':
        // Anki may be open now: check every card again.
        if (lastAnswer) {
          for (const m of document.querySelectorAll('#popup .anki')) {
            popupView.setAnkiState(Number(m.dataset.gi), 'unknown');
          }
          ankiMarks(lastAnswer);
        }
        break;
      case 'nolapis':
      case 'nodeck':
        window.overlay.openSettings('anki');
        break;
      default:   // unknown, adding, removing: a click while waiting means nothing
        break;
    }
  });
})();
