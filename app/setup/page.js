// The left side of setup: a printed page that can be read once the app can read
// one. Draws what it is told and looks words up; which step that belongs to is
// setup.js's business.
(() => {
  const $ = (id) => document.getElementById(id);
  const stage = $('stage'), pop = $('pop'), key = $('key');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // One span per glyph, as the overlay lays them, so the light can pass over
  // the page in reading order. Furigana are not text (renderer.js).
  let n = 0;
  (function wrap(node) {
    for (const c of [...node.childNodes]) {
      if (c.nodeName === 'RT') continue;
      if (c.nodeType !== Node.TEXT_NODE) { wrap(c); continue; }
      const glyphs = [...c.data.trim()].map((ch) => {
        const g = document.createElement('span');
        g.className = 'g';
        g.style.setProperty('--i', n++);
        g.textContent = ch;
        return g;
      });
      c.replaceWith(...glyphs);
    }
  })($('page'));

  const glyphsOf = (word) => [...word.querySelectorAll('.g')].map((g) => g.textContent);

  /** The text of a gloss: a string, or Yomitan's structured content. */
  function textOf(node) {
    if (node == null) return '';
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node !== 'object') return String(node);
    if (node.tag === 'rt' || node.tag === 'rp') return '';
    return node.type === 'text' ? String(node.text ?? '') : textOf(node.content);
  }

  /** The list items a structured gloss marks as its meanings, in order. */
  function meanings(node, out = []) {
    if (Array.isArray(node)) node.forEach((c) => meanings(c, out));
    else if (node && typeof node === 'object') {
      if (node.data && node.data.content === 'glossary') {
        for (const li of [].concat(node.content)) out.push(textOf(li));
      } else meanings(node.content, out);
    }
    return out;
  }

  /** A card of the popup's, cut to the first two meanings of one dictionary. */
  function card(result, anki) {
    const word = (result.groups || [result])[0];
    const entry = word.entries[0];
    const found = meanings(entry.glosses);
    const glosses = (found.length ? found : entry.glosses.map(textOf))
      .map((g) => g.trim()).filter(Boolean).slice(0, 2);
    const reading = entry.reading && entry.reading !== word.surface ? entry.reading : '';
    return '<div class="card"><div class="hd">'
      + `<span class="term" lang="ja">${esc(word.base || word.surface)}</span>`
      + (reading ? `<span class="read" lang="ja">${esc(reading)}</span>` : '')
      + (anki ? '<span class="mark in"><i></i>in Anki</span>' : '')
      + `</div><span class="src">${esc(entry.dict)}</span><ul class="gl">`
      + glosses.map((g) => `<li>${esc(g)}</li>`).join('') + '</ul></div>';
  }
  const BLANK = '<div class="card"><span class="bar"></span><span class="bar"></span>'
    + '<span class="bar"></span></div>';

  let lit = null;
  let seq = 0;

  function hide() {
    seq++;
    if (lit) lit.classList.remove('on');
    lit = null;
    pop.classList.remove('show');
  }

  function show(word, html) {
    if (lit && lit !== word) lit.classList.remove('on');
    lit = word;
    word.classList.add('on');
    pop.innerHTML = html;
    // Beside the word, left first, as popup.js places it; under or over it in
    // the middle of the page, where neither side has the room.
    const a = stage.getBoundingClientRect(), r = word.getClientRects()[0];
    const w = pop.offsetWidth, h = pop.offsetHeight;
    const left = r.left - a.left - w - 10, right = r.right - a.left + 10;
    const low = a.height - h - 76;
    let x = left, y = r.top - a.top;
    if (left < 8 && right + w <= a.width - 8) x = right;
    else if (left < 8) {
      x = Math.min(Math.max(8, r.left - a.left - w / 2), a.width - w - 8);
      y = r.bottom - a.top + 8 <= low ? r.bottom - a.top + 8 : y - h - 8;
    }
    y = Math.max(12, Math.min(y, low));
    pop.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    pop.classList.add('show');
  }

  /** Look `word` up and show what came back; false if nothing did. */
  async function open(word, anki) {
    const mine = ++seq;
    const result = await window.setup.lookup(glyphsOf(word));
    if (mine !== seq || !result) return false;
    show(word, card(result, anki));
    return true;
  }

  window.page = {
    /** The page can be read: the light passes over it once, the first time. */
    light(on) {
      const was = stage.dataset.lit;
      stage.dataset.lit = on ? 'yes' : 'no';
      if (was !== 'no' || !on) return;
      stage.classList.add('scan');
      setTimeout(() => stage.classList.remove('scan'), 2600);
    },
    ring(on) { stage.dataset.ring = on ? 'yes' : 'no'; },
    /** The key to hold: its caption, or null for none. */
    key(caption) {
      stage.dataset.key = caption ? 'yes' : 'no';
      if (caption) key.textContent = caption;
    },
    press(down) { key.classList.toggle('down', down); },
    blank() { seq++; show($('mark'), BLANK); },
    sample: (anki) => open($('mark'), anki),
    open,
    hide,
    /** The word at a point of the window, if one is there. */
    wordAt(x, y) {
      const el = document.elementFromPoint(x, y);
      return el && stage.contains(el) ? el.closest('.w') : null;
    },
    shown: () => lit,
  };
})();
