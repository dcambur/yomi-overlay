// The sentence around a glyph: its glyph runs, marked-up text and page box.
// Pure (no DOM, no IPC). See docs/ANKI.md §2.
(() => {
  const TERMINATORS = new Set(['。', '！', '？', '!', '?', '‼', '⁉']);
  // Fits a long novel sentence; stops an unpunctuated page sending everything.
  const MAX_SENTENCE_GLYPHS = 120;

  // --- where a sentence may cross a line break ------------------------------
  //
  // Headings and metadata rows have no 。, so a sentence never leaves its block.
  // A new block starts on a change of orientation, under 30% cross-axis overlap,
  // a gap over 1.8x the page median, or a line that is under half kana/kanji.
  // A short last line is not a boundary: every line of a centred bubble is short.

  const CJK = /[぀-ヿ㐀-䶿一-鿿ｦ-ﾟ々]/;
  const GAP_RATIO = 1.8;
  const OVERLAP_MIN = 0.3;

  /** A line's box, median glyph size and orientation. */
  function shape(line, pageVertical) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const sizes = [];
    for (const c of line.chars || []) {
      x0 = Math.min(x0, c.x); y0 = Math.min(y0, c.y);
      x1 = Math.max(x1, c.x + c.w); y1 = Math.max(y1, c.y + c.h);
      sizes.push(c.h);
    }
    sizes.sort((a, b) => a - b);
    const vertical = line.vertical !== undefined ? !!line.vertical : !!pageVertical;
    return { x0, y0, x1, y1, size: sizes[sizes.length >> 1] || 0, vertical };
  }

  /** Flow-axis gap from `a` to the line after it: down the page, or leftward. */
  function gapBetween(a, b) {
    return a.vertical ? a.x0 - b.x1 : b.y0 - a.y1;
  }

  /** Shared fraction of the cross axis; 0 for another column. */
  function overlap(a, b) {
    const [a0, a1, b0, b1] = a.vertical ? [a.y0, a.y1, b.y0, b.y1] : [a.x0, a.x1, b.x0, b.x1];
    const span = Math.min(a1 - a0, b1 - b0);
    return span > 0 ? Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)) / span : 0;
  }

  function prose(line) {
    let cjk = 0, n = 0;
    for (const c of line.chars || []) {
      if (/\s/.test(c.c)) continue;
      n++;
      if (CJK.test(c.c)) cjk++;
    }
    return n > 0 && cjk / n >= 0.5;
  }

  /**
   * Block id per line index; ruby lines get -1. A line continues the nearest
   * earlier line in its own column, since Vision interleaves columns.
   */
  function blocks(lines, pageVertical) {
    const ids = new Array(lines.length).fill(-1);
    const order = [];
    for (let li = 0; li < lines.length; li++) {
      if (lines[li] && !lines[li].ruby && (lines[li].chars || []).length) order.push(li);
    }
    const shapes = order.map((li) => shape(lines[li], pageVertical));
    const pred = order.map(() => -1);
    for (let i = 0; i < order.length; i++) {
      for (let j = i - 1; j >= 0; j--) {
        if (shapes[j].vertical === shapes[i].vertical &&
            overlap(shapes[j], shapes[i]) >= OVERLAP_MIN) { pred[i] = j; break; }
      }
    }
    const gaps = [];
    for (let i = 0; i < order.length; i++) {
      if (pred[i] >= 0) gaps.push(gapBetween(shapes[pred[i]], shapes[i]));
    }
    gaps.sort((p, q) => p - q);
    // Under three gaps there is no "typical" gap to compare against.
    const median = gaps.length >= 3 ? gaps[gaps.length >> 1] : 0;
    let next = 0;
    for (let i = 0; i < order.length; i++) {
      const j = pred[i];
      const split = j < 0 ||
        (median > 0 && gapBetween(shapes[j], shapes[i]) > GAP_RATIO * median) ||
        !prose(lines[order[j]]) || !prose(lines[order[i]]);
      ids[order[i]] = split ? next++ : ids[order[j]];
    }
    return ids;
  }

  /** Every non-ruby glyph with its block id, grouped block by block. */
  function flatten(lines, pageVertical) {
    const ids = blocks(lines, pageVertical);
    const out = [];
    const seen = new Set();
    for (const first of ids) {
      if (first < 0 || seen.has(first)) continue;
      seen.add(first);
      for (let li = 0; li < lines.length; li++) {
        if (ids[li] !== first) continue;
        const chars = lines[li].chars;
        for (let ci = 0; ci < chars.length; ci++) {
          out.push({ li, ci, c: chars[ci].c, b: first });
        }
      }
    }
    return out;
  }

  /**
   * The sentence containing glyph (li, ci), between terminators and within its
   * block. Returns { text, runs, glyphs }, or null if the glyph is not found.
   */
  function around(lines, li, ci, pageVertical) {
    const flat = flatten(lines, pageVertical);
    const at = flat.findIndex((g) => g.li === li && g.ci === ci);
    if (at < 0) return null;
    const b = flat[at].b;
    let start = at, end = at;
    while (start > 0 && flat[start - 1].b === b && !TERMINATORS.has(flat[start - 1].c)) start--;
    while (end < flat.length - 1 && flat[end + 1].b === b &&
           !TERMINATORS.has(flat[end].c)) end++;
    // Over the cap, keep the pointed-at glyph near the middle.
    if (end - start + 1 > MAX_SENTENCE_GLYPHS) {
      start = Math.max(start, at - (MAX_SENTENCE_GLYPHS >> 1));
      end = Math.min(end, start + MAX_SENTENCE_GLYPHS - 1);
    }
    const runs = [];
    for (let i = start; i <= end; i++) {
      const g = flat[i];
      const last = runs[runs.length - 1];
      if (last && last.li === g.li && last.ci + last.n === g.ci) last.n++;
      else runs.push({ li: g.li, ci: g.ci, n: 1 });
    }
    const text = flat.slice(start, end + 1).map((g) => g.c).join('');
    return { text, runs, glyphs: end - start + 1 };
  }

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /** Sentence HTML with the `hit` run ({li, ci, n}) in one <b>, which Lapis uses. */
  function markup(lines, sentence, hit) {
    let html = '', open = false;
    for (const r of sentence.runs) {
      const chars = lines[r.li].chars;
      for (let k = 0; k < r.n; k++) {
        const ci = r.ci + k;
        const inHit = r.li === hit.li && ci >= hit.ci && ci < hit.ci + hit.n;
        if (inHit && !open) { html += '<b>'; open = true; }
        if (!inHit && open) { html += '</b>'; open = false; }
        html += esc(chars[ci].c);
      }
    }
    return open ? html + '</b>' : html;
  }

  /** The sentence's frame-relative box, padded by one glyph size. */
  function region(lines, sentence) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const sizes = [];
    for (const r of sentence.runs) {
      const chars = lines[r.li].chars;
      for (let k = 0; k < r.n; k++) {
        const c = chars[r.ci + k];
        x0 = Math.min(x0, c.x); y0 = Math.min(y0, c.y);
        x1 = Math.max(x1, c.x + c.w); y1 = Math.max(y1, c.y + c.h);
        sizes.push(Math.max(c.w, c.h));
      }
    }
    if (!sizes.length) return null;
    sizes.sort((a, b) => a - b);
    const pad = sizes[sizes.length >> 1];
    return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
  }

  window.sentence = { around, markup, region, MAX_SENTENCE_GLYPHS };
})();
