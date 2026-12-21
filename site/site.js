(() => {
  const root = document.documentElement;
  const css = getComputedStyle(root);
  const tok = (name) => css.getPropertyValue(name).trim();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const rnd = (a, b) => a + Math.random() * (b - a);

  // A 160px noise tile, set once as --grain for the night and the lit page.
  (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 160;
    const g = c.getContext('2d');
    const img = g.createImageData(160, 160);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = Math.random() * 255;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    root.style.setProperty('--grain', `url(${c.toDataURL()})`);
  })();

  // The night: rain, a lit horizon, and columns of glyph boxes the way the OCR finds them.
  (() => {
    const cv = document.getElementById('night');
    if (!cv || !cv.getContext) return null;
    const ctx = cv.getContext('2d');
    const C = {
      top: tok('--night-top'), hor: tok('--night-horizon'), land: tok('--night-land'),
      rain: tok('--night-rain'), box: tok('--night-box'), lamp: tok('--night-lamp'), lit: tok('--color-accent'),
    };
    let w = 0, h = 0, horizon = 0, drops = [], cols = [], lamps = [], ridge = [], nextCol = 0, last = 0, raf = 0;
    const state = { seen: true };

    function ridgeY(x) {
      const i = Math.min(ridge.length - 2, Math.max(0, Math.floor(x / 48)));
      const t = (x - i * 48) / 48;
      return ridge[i] + (ridge[i + 1] - ridge[i]) * (t * t * (3 - 2 * t));
    }

    function seed() {
      horizon = h * 0.865;
      ridge = Array.from({ length: Math.ceil(w / 48) + 2 }, (_, i) => horizon - 6 - Math.abs(Math.sin(i * 0.37) * 7 + Math.sin(i * 0.11 + 1.3) * 9));
      drops = Array.from({ length: Math.round((w * h) / 9500) }, () => ({
        x: rnd(-40, w), y: rnd(-h, horizon), len: rnd(10, 32), v: rnd(70, 160), a: rnd(0.04, 0.14),
      }));
      lamps = Array.from({ length: Math.round(w / 22) }, (_, i, all) => {
        const x = rnd(0, w);
        return { x, y: ridgeY(x) + rnd(3, 18), r: rnd(0.6, 1.5), a: rnd(0.2, 0.75), p: rnd(6, 16), ph: rnd(0, 6.3), lit: i < 4 };
      });
      cols = [];
      nextCol = 0;
    }

    function size() {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      w = window.innerWidth;
      h = window.innerHeight;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      seed();
    }

    function spawn(t) {
      const s = rnd(11, 19);
      cols.push({
        x: rnd(w * 0.04, w * 0.96), y: rnd(h * 0.08, h * 0.42), s, n: Math.floor(rnd(6, 15)), gap: s * 0.38,
        born: t, lit: Math.random() < 0.6 ? Math.floor(rnd(1, 6)) : -1,
      });
    }

    function frame(t, dt) {
      const sky = ctx.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, C.top);
      sky.addColorStop(0.34, C.top);
      sky.addColorStop(0.85, C.hor);
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);

      // Glyph columns: drawn in box by box, held, then let go.
      if (t > nextCol && cols.length < (w > 900 ? 5 : 3)) { spawn(t); nextCol = t + rnd(1400, 3000); }
      cols = cols.filter((c) => t - c.born < c.n * 90 + 4200);
      for (const c of cols) {
        const age = t - c.born;
        const fade = Math.max(0, Math.min(1, 1 - (age - (c.n * 90 + 1400)) / 2800));
        for (let i = 0; i < c.n; i++) {
          const on = Math.min(1, Math.max(0, (age - i * 90) / 260));
          if (!on) break;
          const y = c.y + i * (c.s + c.gap);
          ctx.globalAlpha = 0.17 * on * fade;
          ctx.strokeStyle = C.box;
          ctx.lineWidth = 1;
          ctx.strokeRect(c.x + 0.5, y + 0.5, c.s, c.s);
          if (i === c.lit && age > c.n * 90) {
            ctx.globalAlpha = 0.32 * fade;
            ctx.fillStyle = C.lit;
            ctx.fillRect(c.x + 0.5, y + 0.5, c.s, c.s);
          }
        }
      }

      // Rain, stopped by the hills.
      ctx.strokeStyle = C.rain;
      ctx.lineWidth = 1;
      for (const d of drops) {
        d.y += d.v * dt;
        d.x += d.v * 0.12 * dt;
        if (d.y > horizon || d.x > w + 40) { d.y = rnd(-80, -10); d.x = rnd(-40, w); }
        ctx.globalAlpha = d.a;
        ctx.beginPath();
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x + d.len * 0.12, d.y + d.len);
        ctx.stroke();
      }

      // The far hills and their lit windows.
      ctx.globalAlpha = 1;
      ctx.fillStyle = C.land;
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w + 48; x += 24) ctx.lineTo(x, ridgeY(x));
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();
      for (const l of lamps) {
        ctx.globalAlpha = l.a * (0.65 + 0.35 * Math.sin(t / 1000 / l.p * 6.283 + l.ph));
        ctx.fillStyle = l.lit ? C.lit : C.lamp;
        ctx.beginPath();
        ctx.arc(l.x, l.y, l.lit ? l.r + 0.6 : l.r, 0, 6.283);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    function still() {
      const t = 6000;
      cols = [];
      for (let k = 0; k < 4; k++) { spawn(t - k * 300); cols[k].born = t - cols[k].n * 90 - 600; }
      nextCol = Infinity;
      frame(t, 0);
    }

    function loop(now) {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      frame(now, dt);
      raf = requestAnimationFrame(loop);
    }

    function sync() {
      const run = state.seen && !document.hidden && !reduce.matches;
      cancelAnimationFrame(raf);
      raf = 0;
      if (run) { last = performance.now(); raf = requestAnimationFrame(loop); }
      return run;
    }

    size();
    still();
    let resizeTimer = 0;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { size(); still(); sync(); }, 150);
    });
    document.addEventListener('visibilitychange', sync);
    reduce.addEventListener('change', () => { if (!sync()) still(); });

    // Runs only while the hero or the install band shows the night.
    const windows = new Set();
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => (e.isIntersecting ? windows.add(e.target) : windows.delete(e.target)));
      state.seen = windows.size > 0;
      sync();
    });
    document.querySelectorAll('.hero, .install').forEach((el) => io.observe(el));

  })();

  // The app's word card, shared with setup.js and kanji.js.
  window.yomiCard = (() => {
    const el = (tag, cls, text, lang) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text) n.textContent = text;
      if (lang) n.lang = lang;
      return n;
    };

    // Same shape as app/renderer/popup.js: a card, its headword line, the route, one entry.
    function card(entry, inAnki) {
      const box = el('div', 'word');
      const head = el('div', 'hd');
      head.append(el('span', 'term', entry.hw, 'ja'));
      if (entry.rd) head.append(el('span', 'pitch', entry.rd, 'ja'));
      if (inAnki) {
        const chips = el('span', 'chips');
        const mark = el('span', 'anki');
        mark.append(el('span', 'anki-box'));
        mark.setAttribute('role', 'img');
        mark.setAttribute('aria-label', 'in Anki');
        chips.append(mark);
        head.append(chips);
      }
      box.append(head);
      if (entry.from) {
        const route = el('div', 'route');
        const arrow = el('span', 'arr', '\u2192');
        arrow.setAttribute('aria-hidden', 'true');
        route.append(el('span', 'ja', entry.from, 'ja'), arrow, el('span', 'ja', entry.hw, 'ja'), el('span', 'steps', `\u2039${entry.steps}\u203a`));
        box.append(route);
      }
      const body = el('div', 'ent bi');
      const source = el('div', 'ent-hd');
      source.append(el('span', 'src bi', 'Jitendex'));
      const glosses = el('ul', 'gl');
      entry.gl.forEach((gloss) => glosses.append(el('li', '', gloss)));
      body.append(source, glosses);
      box.append(body);
      return box;
    }
    return { el, card };
  })();

  // Lookups on the hero page: the popup opens beside the word, like the app's.
  const dictEl = document.getElementById('dict');
  const reader = document.querySelector('.reader--hero');
  const pop = document.getElementById('pop');
  if (dictEl && reader && pop) {
    const dict = JSON.parse(dictEl.textContent);
    const narrow = matchMedia('(max-width: 40rem)');
    let current = reader.querySelector('.w.is-on');

    function place(word) {
      if (narrow.matches) { pop.style.transform = ''; return; }
      const s = reader.getBoundingClientRect();
      const r = word.getClientRects()[0] || word.getBoundingClientRect();
      const pw = pop.offsetWidth;
      const ph = pop.offsetHeight;
      // The app's own rule for vertical text: left of the word's column, level with
      // the word's top; to the right only when there is no room on the left.
      let x = r.left - s.left - pw - 10;
      if (x < 8) x = r.right - s.left + 10;
      if (x + pw > s.width - 8) x = Math.max(8, s.width - pw - 8);
      const y = Math.max(8, Math.min(r.top - s.top, s.height - ph - 8));
      pop.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    }

    function show(word) {
      if (!word || word === current) return;
      const e = dict[word.dataset.k];
      if (!e) return;
      if (current) current.classList.remove('is-on');
      current = word;
      word.classList.add('is-on');
      pop.classList.add('is-swapping');
      pop.replaceChildren(window.yomiCard.card(e));
      place(word);
      requestAnimationFrame(() => pop.classList.remove('is-swapping'));
    }

    reader.querySelectorAll('.w').forEach((word) => {
      word.addEventListener('pointerenter', (ev) => { if (ev.pointerType === 'mouse') show(word); });
      word.addEventListener('click', () => show(word));
      word.addEventListener('focus', () => show(word));
      word.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); show(word); }
      });
    });

    // On a phone the popup sits under the page: hold room for the tallest entry.
    function reserve() {
      reader.style.minHeight = '';
      if (!narrow.matches) return;
      const shown = pop.offsetHeight;
      const rest = reader.offsetHeight - shown;
      const card = pop.firstElementChild;
      const heights = Object.values(dict).map((entry) => {
        pop.replaceChildren(window.yomiCard.card(entry));
        return pop.offsetHeight;
      });
      pop.replaceChildren(card);
      reader.style.minHeight = `${rest + Math.max(...heights) + 1}px`;
    }

    const replace = () => { reserve(); if (current) place(current); };
    (document.fonts ? document.fonts.ready : Promise.resolve()).then(replace);
    window.addEventListener('resize', replace);
    narrow.addEventListener('change', replace);
  }


  // A damped spring. Passing the old one's velocity on lets an interrupted move continue.
  function spring(from, to, { stiffness, damping, velocity, onUpdate }) {
    const x = from.slice();
    const v = velocity ? velocity.slice() : from.map(() => 0);
    const k = Array.isArray(stiffness) ? stiffness : from.map(() => stiffness);
    let last = performance.now();
    let id = 0;
    const tick = (now) => {
      const h = Math.min(0.032, (now - last) / 1000) / 4;
      last = now;
      for (let s = 0; s < 4; s++) {
        for (let i = 0; i < x.length; i++) {
          v[i] += (-k[i] * (x[i] - to[i]) - damping * v[i]) * h;
          x[i] += v[i] * h;
        }
      }
      const done = x.every((xi, i) => Math.abs(xi - to[i]) < 0.05 && Math.abs(v[i]) < 0.5);
      onUpdate(done ? to : x);
      if (!done) id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return { x, v, stop: () => cancelAnimationFrame(id) };
  }
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  // The Anki switcher. Each pill edge is its own spring; the leading one is stiffer,
  // so the pill stretches and then catches up.
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  if (tabs.length) {
    const list = tabs[0].parentElement;
    const thumb = list.querySelector('.thumb');
    let current = null;
    let run = null;
    let at = null;
    const edges = (t) => {
      const pad = parseFloat(getComputedStyle(list).paddingLeft);
      const l = t.offsetLeft - pad;
      return [l, thumb.clientWidth - (l + t.offsetWidth)];
    };
    const draw = ([l, r], rest) => {
      at = [l, r];
      // Clamp at the track ends.
      l = Math.max(0, l);
      r = Math.max(0, r);
      const stretch = Math.max(0, (thumb.clientWidth - l - r) / rest - 1);
      thumb.style.clipPath = `inset(0 ${r}px 0 ${l}px round 999px)`;
      thumb.style.transform = `scaleY(${1 - Math.min(0.14, stretch * 0.2)})`;
    };
    const move = (tab) => {
      const to = edges(tab);
      const rest = tab.offsetWidth;
      if (run) run.stop();
      if (!at || calm.matches) { draw(to, rest); return; }
      const right = to[0] > at[0];
      run = spring(at, to, {
        stiffness: right ? [170, 420] : [420, 170],
        damping: 20,
        velocity: run ? run.v : null,
        onUpdate: (x) => draw(x, rest),
      });
    };
    const select = (tab, focus) => {
      tabs.forEach((t) => {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        // Kept in place unseen, so the panel is as tall as the taller of the two.
        document.getElementById(t.getAttribute('aria-controls')).classList.toggle('is-off', !on);
      });
      current = tab;
      move(tab);
      if (focus) tab.focus();
    };
    tabs.forEach((t, i) => {
      t.addEventListener('click', () => select(t));
      t.addEventListener('keydown', (ev) => {
        const step = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
        if (step) { ev.preventDefault(); select(tabs[(i + step + tabs.length) % tabs.length], true); }
      });
    });
    new ResizeObserver(() => { if (current) { if (run) run.stop(); at = null; move(current); } }).observe(list);
    select(tabs[0]);
    list.classList.add('has-thumb');
  }

  // Buttons give under a press and spring back.
  document.querySelectorAll('.btn').forEach((btn) => {
    let run = null;
    let s = [1];
    const to = (target, stiffness, damping) => {
      if (calm.matches) return;
      if (run) run.stop();
      run = spring(s, [target], {
        stiffness, damping, velocity: run ? run.v : null,
        onUpdate: (x) => { s = x.slice(); btn.style.transform = `scale(${x[0]})`; },
      });
    };
    btn.addEventListener('pointerdown', () => to(0.95, 600, 30));
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((e) => btn.addEventListener(e, () => to(1, 380, 14)));
  });

  // Copy the build-from-source commands.
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    const label = btn.querySelector('span');
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(document.getElementById(btn.dataset.copy).textContent);
        label.textContent = 'Copied';
      } catch {
        label.textContent = 'Select and copy';
      }
      setTimeout(() => { label.textContent = 'Copy'; }, 1800);
    });
  });

  // Point the download buttons at the newest release's DMG.
  fetch('https://api.github.com/repos/dcambur/yomi-overlay/releases/latest', { headers: { Accept: 'application/vnd.github+json' } })
    .then((r) => (r.ok ? r.json() : null))
    .then((rel) => {
      if (!rel) return;
      const dmg = (rel.assets || []).find((a) => /arm64\.dmg$/.test(a.name));
      if (dmg) document.querySelectorAll('[data-download]').forEach((a) => { a.href = dmg.browser_download_url; });
      document.querySelectorAll('[data-version]').forEach((n) => { n.textContent = `Version ${rel.tag_name.replace(/^v/, '')}. `; });
    })
    .catch(() => {});
})();
