// The invisible text layer: one span per recognised glyph, over the real one.
// Invariant: contentSig always describes what is actually in the DOM.

(() => {
  const layer = document.getElementById('layer');

  let lines = [];        // [{text, chars:[{c,x,y,w,h}]}]
  let spans = [];        // parallel DOM spans, flat
  const spanIndex = new Map();  // 'li:ci' -> span, avoids O(n) scans per hover
  let current = null;    // currently highlighted span run

  // Rebuild only when the recognised text changes (coordinates jitter), and
  // never while a popup is open.
  let contentSig = '';
  // Consecutive payloads the similarity gate refused.
  let rejectedStreak = 0;
  // First-glyph position per line text, to catch a resize or scroll of the same text.
  let layoutRef = new Map();
  let frameSig = '';

  // Per-line noise between re-reads reaches ~20px, but the median across lines
  // stays at 0-2px, so a median shift above this is a real re-layout.
  const LAYOUT_EPSILON_PX = 3;
  // Re-reads of one page share 0.95-1.0 of characters; a real change 0.04-0.09.
  const SAME_PAGE_SHARE = 0.85;
  // Below this it is a different page, or a bad read (hence sameTurn).
  const TURN_SHARE = 0.5;
  // Refusals in a row before rebuilding, so a static HUD can't pin a stale layer.
  const REFUSALS_BEFORE_REBUILD = 3;

  function firstCharOf(line) {
    return line.chars && line.chars.length ? line.chars[0] : null;
  }

  // Median first-glyph displacement among lines in both passes: one noisy line
  // is common, a scroll moves most of them.
  function layoutShift(incoming) {
    if (!layoutRef.size) return 0;
    const shifts = [];
    for (const line of incoming) {
      const prev = layoutRef.get(line.text);
      const c = firstCharOf(line);
      if (!prev || !c) continue;
      shifts.push(Math.max(Math.abs(c.x - prev.x), Math.abs(c.y - prev.y)));
    }
    if (!shifts.length) return 0;
    shifts.sort((a, b) => a - b);
    return shifts[shifts.length >> 1];
  }

  // Share of characters two reads have in common, in any order. Characters, not
  // lines: a noisy re-read gets one character wrong on most lines.
  function sharedText(a, b) {
    const count = (texts) => {
      const m = new Map();
      let n = 0;
      for (const t of texts) for (const ch of t) { m.set(ch, (m.get(ch) || 0) + 1); n++; }
      return [m, n];
    };
    const [ma, na] = count(a), [mb, nb] = count(b);
    if (!na || !nb) return 0;
    let shared = 0;
    for (const [ch, k] of ma) shared += Math.min(k, mb.get(ch) || 0);
    return shared / Math.max(na, nb);
  }

  // A turn-like payload can be a transient bad read, so renderer.js dismisses only
  // after two that agree (sameTurn).
  function isPageTurn(payload) {
    if (!contentSig) return true;
    const now = (payload.lines || []).map(l => l.text);
    if (!now.length) return false;
    return sharedText(now, contentSig.split('\u0001')) < TURN_SHARE;
  }

  function apply(payload) {
    const incoming = payload.lines || [];
    const fsig = payload.frame ? payload.frame.width + 'x' + payload.frame.height : '';

    // Same text re-laid-out (resize, scroll): rebuild so hit-testing uses the new coordinates.
    const moved = spans.length &&
    (fsig !== frameSig || layoutShift(incoming) > LAYOUT_EPSILON_PX);

    const sig = incoming.map(l => l.text).join('\u0001');
    if (!moved && sig === contentSig && spans.length) {
      rejectedStreak = 0;                    // content agrees with the DOM
      return 'identical';                    // nothing changed — keep the DOM
    }

    // A voted payload shares the spans' layout, so correct characters in place.
    if (!moved && payload.vote >= 2 && spans.length && contentSig) {
    // Equal glyph counts, or surplus spans would keep stale text.
      const incomingN = incoming.reduce((n, l) => n + (l.chars || []).length, 0);
      let ok = incoming.length > 0 && incomingN === spans.length;
      for (let li = 0; li < incoming.length && ok; li++) {
        const chars = incoming[li].chars || [];
        for (let ci = 0; ci < chars.length; ci++) {
          const el = spanIndex.get(li + ':' + ci);
          if (!el) { ok = false; break; }   // structure mismatch — full path
          const c = chars[ci];
          if (el.textContent !== c.c) el.textContent = c.c;
          if (c.f !== undefined) el.dataset.f = c.f;
        }
      }
      if (ok) {
      // Keep everything that describes the DOM in step with the patch.
        contentSig = sig;
        lines = incoming;
        layoutRef = new Map();
        for (const line of incoming) {
          const c = firstCharOf(line);
          if (c) layoutRef.set(line.text, { x: c.x, y: c.y });
        }
        rejectedStreak = 0;
        return 'patched';
      }
    }

    // Vision is not deterministic, so mostly-shared text counts as the same page.
    if (!moved && spans.length && contentSig) {
      const similarity = sharedText(sig.split('\u0001'), contentSig.split('\u0001'));
      // Keep the spans but not the new signature, so gradual changes add up to a
      // rebuild instead of drifting. REFUSALS_BEFORE_REBUILD bounds it.
      if (similarity > SAME_PAGE_SHARE) {
        rejectedStreak++;
        if (rejectedStreak < REFUSALS_BEFORE_REBUILD) {
          console.log(`layer: kept over payload ${(similarity * 100) | 0}% similar ` +
                    `(miss ${rejectedStreak}/${REFUSALS_BEFORE_REBUILD})`);
          return 'kept';
        }
        console.log(`layer: rebuild forced — ${REFUSALS_BEFORE_REBUILD} payloads ` +
                  `rejected in a row (last ${(similarity * 100) | 0}% similar)`);
      }
    }
    rejectedStreak = 0;
    contentSig = sig;
    frameSig = fsig;

    lines = incoming;
    // innerHTML beats removing ~2,200 nodes one at a time.
    layer.innerHTML = '';
    spans = [];
    spanIndex.clear();
    clearHighlight();

    layoutRef = new Map();

    const frag = document.createDocumentFragment();   // one reflow, not thousands
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const anchor = firstCharOf(line);
      if (anchor) layoutRef.set(line.text, { x: anchor.x, y: anchor.y });
      for (let ci = 0; ci < line.chars.length; ci++) {
        const c = line.chars[ci];
        const el = document.createElement('span');
        el.className = 'g';
        el.textContent = c.c;
        el.style.left = c.x + 'px';
        el.style.top = c.y + 'px';
        el.style.width = c.w + 'px';
        el.style.height = c.h + 'px';
        el.style.fontSize = Math.max(8, c.h) + 'px';
        el.dataset.li = li;
        el.dataset.ci = ci;
        if (c.f !== undefined) el.dataset.f = c.f;   // voting confidence
        if (line.ruby) el.dataset.ruby = 1;          // furigana: not a lookup target
        frag.appendChild(el);
        spans.push(el);
        spanIndex.set(li + ':' + ci, el);
      }
    }
    layer.appendChild(frag);
    // First glyph's absolute screen position; alignment tests assert on this log line.
    if (spans.length) {
      const r = spans[0].getBoundingClientRect();
      console.log(`layer@ ${Math.round(window.screenX + r.left)},` +
                `${Math.round(window.screenY + r.top)} ` +
                `'${spans[0].textContent}' (${lines.length} lines, ${spans.length} glyphs)`);
    }
    return 'rebuilt';
  }

  function clearHighlight() {
    if (!current) return;
    for (const el of current) el.classList.remove('hit');
    current = null;
  }

  /** Mark the run of spans a match covers, and remember it. */
  function highlight(li, ci, n) {
    const run = [];
    for (let k = 0; k < n; k++) {
      const sp = spanIndex.get(li + ':' + (ci + k));
      if (sp) { sp.classList.add('hit'); run.push(sp); }
    }
    current = run;
    return run;
  }

  /** Target changed: drop every span and signature from the old window. */
  function reset() {
    clearHighlight();
    contentSig = '';
    frameSig = '';
    rejectedStreak = 0;
    layoutRef = new Map();
    lines = [];
    spans = [];
    spanIndex.clear();
    layer.innerHTML = '';
  }

  window.glyphLayer = {
    apply, isPageTurn, highlight, clearHighlight, reset,
    /** Two turn-like payloads agree: the page really turned. */
    sameTurn: (a, b) => sharedText(a, b) >= TURN_SHARE,
    lineAt: (li) => lines[li],
    get current() { return current; },
    get glyphCount() { return spans.length; },
    get lineCount() { return lines.length; },
  };
})();
