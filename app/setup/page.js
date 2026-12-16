// The left side of setup: a page to look words up on, in the real dictionaries and
// the overlay's own popup (renderer/popup.js). When it may is setup.js's business.
(() => {
  const $ = (id) => document.getElementById(id);
  const stage = $('stage'), popup = $('popup'), key = $('key'), mark = $('mark');
  const { popupView } = window;
  // How far the mouse goes from a popup before it closes (renderer.js).
  const DISMISS_PX = 90;
  // Kept clear under a popup for the drawn key.
  const KEY_ROOM = 76;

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

  let shown = null;              // the glyph the open popup answers for
  let own = false;               // it was asked for with the mouse, not by a step
  let seq = 0;                   // drops an answer that something newer overtook

  function unmark() {
    for (const g of stage.querySelectorAll('.g.hit')) g.classList.remove('hit');
  }

  function hide() {
    seq++;
    shown = null;
    unmark();
    popupView.hide();
  }

  // Beside the glyphs it answers for, left first as popup.js has it, but inside the
  // page: under or over them where neither side has the room.
  function place(hit) {
    const a = stage.getBoundingClientRect(), r = hit[0].getBoundingClientRect();
    // Only as far down as this column: a match can run on into the next.
    const bottom = Math.max(...hit.map((g) => g.getBoundingClientRect())
      .filter((b) => Math.abs(b.left - r.left) < r.width / 2).map((b) => b.bottom));
    const w = popup.offsetWidth, h = popup.offsetHeight;
    const left = r.left - a.left - w - 10, right = r.right - a.left + 10;
    const low = a.height - h - KEY_ROOM;
    let x = left, y = r.top - a.top;
    if (left < 8 && right + w <= a.width - 8) x = right;
    else if (left < 8) {
      x = Math.min(Math.max(8, r.left - a.left - w / 2), a.width - w - 8);
      y = bottom - a.top + 8 <= low ? bottom - a.top + 8 : y - h - 8;
    }
    popup.style.left = `${Math.round(x)}px`;
    popup.style.top = `${Math.round(Math.max(12, Math.min(y, low)))}px`;
  }

  /** Look up what starts at glyph `g`; false if no dictionary has it. */
  async function open(g, anki = null) {
    const mine = ++seq;
    const text = g.closest('p');
    const all = [...text.querySelectorAll('.g')];
    const tail = all.slice(all.indexOf(g));
    const ruby = [...text.querySelectorAll('rt')].map((rt) => rt.textContent).join('');
    shown = g;
    const result = await window.setup.lookup(tail.map((t) => t.textContent), ruby);
    if (mine !== seq) return false;
    unmark();
    if (!result) { popupView.hide(); return false; }
    window.viewOptions = { ...window.viewOptions, anki };
    const hit = tail.slice(0, result.matchLength);
    for (const t of hit) t.classList.add('hit');
    popupView.render(result, g.getBoundingClientRect(), true);
    if (anki) popupView.setAnkiState(0, 'present', '');
    place(hit);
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
    /** Whether the popup draws a dictionary's pictures. */
    images(on) { window.viewOptions = { ...window.viewOptions, images: on }; },
    /** The popup with nothing to say yet. */
    blank() {
      hide();
      own = false;
      const word = [...mark.querySelectorAll('.g')];
      for (const g of word) g.classList.add('hit');
      popup.innerHTML = '<span class="blank"></span>'.repeat(3);
      popup.style.display = 'block';
      place(word);
    },
    /** The word a step shows by itself; `deck` draws it as a card already in Anki. */
    sample(deck) {
      own = false;
      return open(mark.querySelector('.g'), deck ? { enabled: true, deck } : null);
    },
    /** Look up the glyph at a point of the window; false if nothing new opened. */
    async lookAt(x, y) {
      const el = document.elementFromPoint(x, y);
      const g = el && el.closest('.g');
      if (!g || g === shown) return false;
      own = true;
      return open(g);
    },
    /** The mouse is here, with no key held: a popup left well behind closes. */
    leave(x, y) {
      if (!own || !popupView.visible()) return;
      const r = popupView.bounds();
      const dx = Math.max(r.left - x, 0, x - r.right);
      const dy = Math.max(r.top - y, 0, y - r.bottom);
      if (Math.hypot(dx, dy) > DISMISS_PX) hide();
    },
    hide,
  };
})();
