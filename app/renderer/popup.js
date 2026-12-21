// How a lookup result looks: one card per matched prefix, Yomitan-style.
// Presentation only (no IPC, no timers); exposed as window.popupView.
(() => {
  const popup = document.getElementById('popup');

  // Known dictionaries by label prefix: an import is named "三省堂国語辞典　第八版",
  // not "三省堂".
  const DICT_KIND = [
    ['Jitendex', 'bi'], ['JMdict', 'bi'], ['Names', 'name'], ['JMnedict', 'name'],
    ['KANJIDIC', 'kanji'],
    ['三省堂', 'mono'], ['明鏡', 'mono'], ['旺文社', 'mono'], ['実用', 'mono'],
    ['DOJG', 'gram'], ['どんなとき', 'gram'], ['日本語文法辞典', 'gram'],
  ];

  /**
   * The entry's dictionary kind: kanji by its 音/訓 fields, then known names,
   * then the gloss script (Japanese = mono, else bi).
   */
  function dictKind(en) {
    if (en.on !== undefined || en.kun !== undefined) return 'kanji';
    const hit = DICT_KIND.find(([name]) => String(en.dict).startsWith(name));
    if (hit) return hit[1];
    const sample = (en.glosses || [])
      .map((g) => (typeof g === 'string' ? g : window.structured?.textOf(g) || ''))
      .join('');
    return /[぀-ヿ一-鿿]/.test(sample) ? 'mono' : 'bi';
  }

  /** Drop repeats: two readings often share one dictionary entry. */
  function distinctEntries(entries) {
    const seen = new Set();
    const out = [];
    for (const en of entries) {
      const key = en.dict + '\u0000' + JSON.stringify(en.glosses);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(en);
    }
    return out;
  }

  // A line opening with a sense marker. A bare digit needs a following ., 、 or )
  // so a line like 「2020年に…」 doesn't count.
  const NUMBERED = /^\s*(?:[\u2460-\u24ff\u2776-\u277f\u3220-\u3229\u3251-\u325f\u32b1-\u32bf]|[\d\uff10-\uff19]{1,2}[.、)）]\s?)/;

  // Plain-text dictionaries mark structure by line shape (「[例文A]」, 「読み方：」,
  // whole-line 「」 examples); classify lines so they style like structured ones.
  const LINE = [
    [/^\s*[[［〘【]([^\]］〙】]{1,14})[\]］〙】]\s*$/, 'head'],
    // A whole-line quotation is an example.
    [/^\s*[「『].{1,120}[」』]\s*$/, 'ex'],
    // A table row needs two separators; one is just punctuation. | or ｜.
    [/[|｜][^|｜]*[|｜]/, 'row'],
    [NUMBERED, 'numbered'],
  ];
  // 「読み方：ようき」
  const LABEL = /^\s*([^\s：:]{1,8})[：:]\s*/;

  // What a section heading makes of the lines under it.
  const SECTION = [[/例文|用例|^例$/, 'ex'], [/接続|活用/, 'table']];

  /** One plain-string gloss as classified lines. */
  function plainLines(text, dict) {
    const out = [];
    let section = '';
    for (const raw of String(text).split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      let kind = (LINE.find(([re]) => re.test(line)) || [])[1] || '';
      // A short label ending in a colon (旺文社's 「筆順：」) is a heading.
      if (!kind && /[：:]\s*$/.test(line) && Array.from(line).length <= 9) kind = 'head';
      if (!kind && section === 'ex') kind = 'ex';
      if (kind === 'row') {
        const cells = line.split(/[|｜]/).map((c) => c.trim()).filter(Boolean);
        out.push(`<div class="ln row">${
          cells.map((c) => `<span>${glossHtml(c, dict)}</span>`).join('')}</div>`);
        continue;
      }
      if (kind === 'head') {
        const label = line.replace(/^[\s[［〘【]+|[\]］〙】：:\s]+$/g, '');
        section = (SECTION.find(([re]) => re.test(label)) || [])[1] || '';
        out.push(`<div class="ln head">${esc(label)}</div>`);
        continue;
      }
      const m = !kind && LABEL.exec(line);
      const body = m
        ? `<span class="ln-label">${esc(m[1])}</span>`
          + glossHtml(line.slice(m[0].length), dict)
        : glossHtml(line, dict);
      out.push(`<div class="ln${kind ? ' ' + kind : ''}">${body}</div>`);
    }
    return out.join('');
  }

  /** Split kana into morae: small ゃゅょ etc. bind to the preceding kana. */
  function morae(kana) {
    const small = 'ゃゅょぁぃぅぇぉャュョァィゥェォヮ';
    const out = [];
    for (const ch of kana) {
      if (small.includes(ch) && out.length) out[out.length - 1] += ch;
      else out.push(ch);
    }
    return out;
  }

  /**
   * Pitch graph: high morae overlined, a fall after mora `position`.
   * 0 = heiban (LHHH…), 1 = atamadaka (HLLL…).
   */
  function pitchHtml(reading, position) {
    const ms = morae(reading);
    const spans = ms.map((m, i) => {
      const hi = position === 0 ? i > 0
               : position === 1 ? i === 0
               : i > 0 && i < position;
      const fall = position > 0 && i === position - 1;
      return `<span class="m${hi ? ' hi' : ''}${fall ? ' fall' : ''}">${esc(m)}</span>`;
    });
    return `<span class="pitch ja">${spans.join('')}</span>`;
  }

  /** Kana equal across scripts: ネコ = ねこ. */
  function sameKana(a, b) {
    const hira = (s) => s.replace(/[ァ-ヶ]/g, (c) =>
      String.fromCharCode(c.charCodeAt(0) - 0x60));
    return hira(a) === hira(b);
  }

  /** Dim quoted usage examples (「━政治」) inside a monolingual sense line. */
  function glossHtml(g) {
    return esc(g).replace(/「[^」]*」/g, (m) => `<span class="ex">${m}</span>`);
  }

  // Structured glosses are built as DOM by structured.js, so they are stubbed
  // here and filled in after innerHTML is set.
  let scSlots = [];
  // Shown groups in card order; an Anki mark's index points into this.
  let lastGroups = [];
  let shown = null;   // the last word result, for back()

  function glossItem(g, dict) {
    if (typeof g === 'string') return glossHtml(g);
    return `<span data-sc="${scSlots.push({ g, dict }) - 1}"></span>`;
  }

  /** Fill the stubs; run after innerHTML is set. */
  function fillStructured(root) {
    if (!window.structured) return;
    for (const slot of root.querySelectorAll('[data-sc]')) {
      const i = Number(slot.dataset.sc);
      const item = scSlots[i];
      if (!item) continue;
      slot.appendChild(window.structured.render(document, item.g, item.dict));
    }
    scSlots = [];
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  /** The deinflection route: 始まりました → 始まる, with its steps. */
  function routeHtml(g) {
    const lemma = g.lemma || g.base;
    if (!lemma || lemma === g.surface) return '';
    const steps = (g.route || []).map((s) => esc(s)).join('\u00b7');
    return `<div class="route">${esc(g.surface)}<span class="arr">\u2192</span>`
      + `<span class="ja">${esc(lemma)}</span>`
      + (steps ? `<span class="steps">\u2039${steps}\u203a</span>` : '')
      + '</div>';
  }

  // --- the Anki mark ----------------------------------------------------
  // One per card; fills when the word is in the deck (docs/ANKI.md). The last
  // three labels name the blocker visibly, since a title needs a hover.
  const ANKI_LABEL = {
    unknown: 'Anki', absent: 'Anki', adding: 'adding…', present: 'in Anki',
    confirm: 'remove?', removing: 'removing…', error: 'Anki',
    offline: 'Anki closed', nolapis: 'no Lapis', nodeck: 'no deck',
  };

  function ankiMarkHtml(gi) {
    return `<button class="anki" data-gi="${gi}" data-state="unknown"`
      + ' title="Checking the deck…"><span class="anki-card"></span>'
      + '<span class="anki-label">Anki</span></button>';
  }

  /** Set card `gi`'s mark state; `detail` is a note id or an error. `noPicture`:
   * added, but the page picture did not come in time. */
  function setAnkiState(gi, state, detail, noPicture) {
    const b = popup.querySelector(`.anki[data-gi="${gi}"]`);
    if (!b) return;
    const deck = (window.viewOptions && window.viewOptions.anki || {}).deck || 'the deck';
    b.dataset.state = state;
    if (state === 'present') b.dataset.note = String(detail);
    if (state !== 'present' && state !== 'confirm') delete b.dataset.note;
    b.querySelector('.anki-label').textContent = ANKI_LABEL[state] || state;
    b.title = {
      unknown: 'Checking the deck…',
      absent: `Add to ${deck}`,
      adding: `Adding to ${deck}…`,
      present: noPicture
        ? `In ${deck}, without the page picture — click to remove`
        : `In ${deck} — click to remove`,
      confirm: 'Click again to remove it from Anki',
      removing: 'Removing…',
      error: String(detail || 'Anki did not answer'),
      offline: 'Anki is not running — open it, then click to check again',
      nolapis: 'Anki has no Lapis note type — click to install it in Settings',
      nodeck: 'No deck to add to — click to choose one in Settings',
    }[state] || '';
  }

  const KINDS = new Set(['bi', 'mono', 'gram', 'kanji', 'name']);

  /** An entry's HTML for a card: no header, images as their alt text. */
  function entryBody(el) {
    const c = el.cloneNode(true);
    const hd = c.querySelector('.ent-hd');
    if (hd) hd.remove();
    for (const img of c.querySelectorAll('img')) img.replaceWith(img.alt || img.title || '');
    return c.innerHTML;
  }

  /** Yomitan's glossary shape, so Lapis's stylesheet applies to it. */
  function glossaryHtml(items) {
    if (!items.length) return '';
    const lis = items.map((e) => `<li data-dictionary="${esc(e.dict)}">`
      + `<i>(${esc(e.dict)})</i> <span>${e.html}</span></li>`);
    return '<div style="text-align: left;" class="yomitan-glossary">'
      + `<ol>${lis.join('')}</ol></div>`;
  }

  /**
   * Card `gi` as main/anki.js's note shape, minus the sentence (renderer.js
   * adds it). Null for a kanji fallback card.
   */
  function noteFor(gi) {
    const g = lastGroups[gi];
    const card = popup.children[gi];
    if (!g || g.kanji || !card) return null;
    const onlyKanji = g.entries.every((e) => dictKind(e) === 'kanji');
    const rd = onlyKanji ? '' : (g.entries[0] && g.entries[0].reading) || '';
    const pitch = (g.pitch || []).filter((x) => !rd || x.reading === rd).map((x) => x.position);
    const items = [];
    for (const el of card.querySelectorAll('.ent')) {
      const kind = [...el.classList].find((c) => KINDS.has(c));
      if (kind === 'name' || kind === 'kanji') continue;
      const src = el.querySelector('.src');
      items.push({ dict: src ? src.textContent : '', kind, html: entryBody(el) });
    }
    // The first monolingual leads; Lapis hides it from the glossary list.
    const mono = items.find((e) => e.kind === 'mono');
    const main = mono ? items.filter((e) => e.dict === mono.dict) : [];
    return {
      expression: g.base || g.surface,
      reading: rd,
      pitch,
      // main refuses a note with more than 8 rows.
      freq: (g.freq || []).slice(0, 8).map((f) => ({ source: f.source, value: f.value })),
      mainDefinition: glossaryHtml(main),
      glossary: glossaryHtml(items),
      // Glyphs of the hit line the word covers, for the <b>.
      matchLength: g.matchLength,
    };
  }

  /** The headword, with each character that has a kanji entry as a button. */
  function linkedKanji(word, kanjiWithEntry) {
    const linked = new Set(kanjiWithEntry || []);
    if (!linked.size) return esc(word);
    const link = (char) => `<button class="kj" data-k="${esc(char)}" title="Show kanji">`
      + `${esc(char)}</button>`;
    return Array.from(word).map((char) => (linked.has(char) ? link(char) : esc(char))).join('');
  }

  /** Headword block: dictionary form, reading, pitch, frequency. */
  function headerHtml(g, gi) {
    const parts = ['<div class="hd">'];
    const word = g.base || g.surface;
    // The dictionary form leads. A kanji-only card has no single reading.
    const onlyKanji = g.entries.length > 0 && g.entries.every((e) => dictKind(e) === 'kanji');
    const rd = onlyKanji ? null : g.entries[0]?.reading;
    // Only accents for the reading shown.
    const acc = (g.pitch || []).filter((x) => !rd || x.reading === rd);
    const read = (acc[0] && acc[0].reading) || rd || '';
    const drawn = (s) => (acc.length && read ? pitchHtml(s, acc[0].position) : esc(s));
    const kana = sameKana(word, read);
    const term = kana ? drawn(word) : linkedKanji(word, g.kanjiIn);
    parts.push(`<div class="term ja">${term}</div>`);
    if (read && !kana) {
      parts.push(acc.length ? drawn(read) : `<span class="pitch ja">${esc(read)}</span>`);
    }
    for (const x of read ? acc.slice(0, 4) : []) {
      parts.push(`<span class="pitch-num">[${x.position}]</span>`);
    }

    // Frequency and the Anki mark sit right-aligned on the headword line.
    const freq = (g.freq || []).slice(0, 2)
      .map((f) => `<span class="chip freq">${esc(f.source)} ${esc(String(f.value))}</span>`)
      .join('');
    const ankiOn = !!(window.viewOptions && window.viewOptions.anki
                      && window.viewOptions.anki.enabled);
    const anki = ankiOn && !g.kanji ? ankiMarkHtml(gi) : '';
    if (freq || anki) parts.push(`<span class="chips">${freq}${anki}</span>`);
    parts.push('</div>');
    parts.push(routeHtml(g));
    return parts.join('');
  }

  /** All name readings as one line at the foot of a card. */
  function namesHtml(entries) {
    const readings = [];
    for (const en of entries) {
      for (const g of en.glosses) {
        const t = typeof g === 'string' ? g : (window.structured?.textOf(g) || '');
        for (const part of t.split(/[、,]/)) {
          const w = part.trim();
          if (w && !readings.includes(w)) readings.push(w);
        }
      }
    }
    if (!readings.length) return '';
    return `<div class="names ja"><span class="names-label">名</span>${
      esc(readings.slice(0, 24).join('、'))}</div>`;
  }

  function entryHtml(en, headerReading) {
    const kind = dictKind(en);
    const parts = [`<div class="ent ${kind}">`, '<div class="ent-hd">'];
    parts.push(`<span class="src ${kind}">${esc(en.dict)}</span>`);
    if (en.reading && en.reading !== headerReading && kind !== 'kanji') {
      parts.push(`<span class="rd ja">${esc(en.reading)}</span>`);
    }
    parts.push('</div>');

    if (kind === 'name') {
      const items = en.glosses.map((g) => glossItem(g, en.dict)).join('、 ');
      parts.push(`<div class="ja">${items}</div>`);
    } else if (kind === 'bi') {
      // Structured glosses number themselves; the list adds no bullet.
      const structured = en.glosses.some((g) => typeof g !== 'string');
      parts.push(`<ul class="gl${structured ? ' sc' : ''}">`);
      for (const g of en.glosses) parts.push(`<li>${glossItem(g, en.dict)}</li>`);
      parts.push('</ul>');
    } else {   // mono, gram — lines carry their own numbering
      parts.push('<ul class="gl plain">');
      for (const g of en.glosses) {
        parts.push(typeof g === 'string'
          ? `<li class="ja">${plainLines(g, en.dict)}</li>`
          : `<li class="ja">${glossItem(g, en.dict)}</li>`);
      }
      parts.push('</ul>');
    }
    parts.push('</div>');
    return parts.join('');
  }

  /**
   * Render a result by the hovered glyph's viewport rect. `pageVertical`
   * places it left of the column (tategaki).
   */
  function render(res, anchorRect, pageVertical) {
    const groups = res.groups || [res];
    lastGroups = groups;
    shown = { res, anchorRect, pageVertical };
    if (groups.length === 1 && groups[0].kanji) {
      show(kanjiCardHtml(groups[0].surface, groups[0].entries, false));
      place(anchorRect, pageVertical);
      return;
    }
    const parts = [];
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      parts.push('<div class="card">');
      parts.push(headerHtml(g, gi));

      const entries = distinctEntries(g.entries);
      // Names go in one line at the foot, not ahead of the definitions.
      const names = entries.filter((en) => dictKind(en) === 'name');
      const rest = entries.filter((en) => dictKind(en) !== 'name');

      // Group by reading, not by dictionary.
      const byReading = new Map();
      for (const en of rest) {
        const k = en.reading || '';
        if (!byReading.has(k)) byReading.set(k, []);
        byReading.get(k).push(en);
      }
      for (const [reading, list] of byReading) {
        if (byReading.size > 1 && reading && !sameKana(reading, g.base || g.surface)) {
          parts.push(`<div class="rgroup ja">${esc(reading)}</div>`);
        }
        for (const en of list) parts.push(entryHtml(en, reading));
      }
      if (names.length) parts.push(namesHtml(names));
      parts.push('</div>');
    }
    show(parts.join(''));
    place(anchorRect, pageVertical);
  }

  function show(html) {
    popup.innerHTML = html;
    fillStructured(popup);
    popup.style.display = 'block';
    popup.scrollTop = 0;       // a fresh word must not inherit the old scroll
  }

  function place(anchorRect, pageVertical) {
    const r = anchorRect;
    popup.style.height = '';     // a short window may have shrunk the last one
    const pw = popup.offsetWidth, ph = popup.offsetHeight;
    let x, y;
    if (pageVertical) {
      // Prefer left of the column; flip right when there is no room.
      x = r.left - pw - 10;
      y = r.top;
      if (x < 8) x = r.right + 10;
      if (y + ph > window.innerHeight - 8) y = window.innerHeight - ph - 8;
    } else {
      // Place below the word, flipping up / clamping in as needed.
      x = r.left; y = r.bottom + 7;
      if (x + pw > window.innerWidth - 8) x = window.innerWidth - pw - 8;
      if (y + ph > window.innerHeight - 8) {
        // Above if it fits; else the roomier side, shrunk to fit, so a short
        // window never puts the popup over the word.
        const above = r.top - 7 - 8, below = window.innerHeight - 8 - y;
        if (ph <= above) y = r.top - ph - 7;
        else if (above > below) { popup.style.height = above + 'px'; y = 8; }
        else popup.style.height = below + 'px';
      }
    }
    popup.style.left = Math.max(8, x) + 'px';
    popup.style.top = Math.max(8, y) + 'px';
  }

  // --- the kanji card ----------------------------------------------------

  // KANJIDIC kun readings mark okurigana with a dot: つ.ぐ is つぐ, ぐ in kana.
  function readingsHtml(list, kun) {
    return list.split(/\s+/).filter(Boolean).map((reading) => {
      const dot = kun ? reading.indexOf('.') : -1;
      if (dot < 0) return `<span class="kr">${esc(reading)}</span>`;
      const stem = reading.slice(0, dot), okurigana = reading.slice(dot + 1);
      return `<span class="kr">${esc(stem)}<span class="oku">${esc(okurigana)}</span></span>`;
    }).join('');
  }

  // Short names for the stats a reader looks for; others use the dictionary's notes.
  const STAT_LABEL = { strokes: 'Strokes', grade: 'Grade', jlpt: 'JLPT', freq: 'Frequency' };
  const MORE = [
    ['class', 'Classifications'], ['code', 'Codepoints'], ['index', 'Dictionary indices'],
  ];

  function statChip(stat) {
    const label = STAT_LABEL[stat.name] || stat.notes || stat.name;
    return `<span class="kstat" title="${esc(stat.notes)}">`
      + `<span class="kstat-l">${esc(label)}</span>${esc(stat.value)}</span>`;
  }

  function statTable(title, stats) {
    const row = (stat) => `<tr><td>${esc(stat.notes || stat.name)}</td>`
      + `<td>${esc(stat.value)}</td></tr>`;
    return `<div class="kmore-h">${title}</div>`
      + `<table class="ktable">${stats.map(row).join('')}</table>`;
  }

  /** Everyday stats as chips; the rest folded under More. */
  function statsHtml(stats) {
    const chips = (stats.misc || []).map(statChip).join('');
    const tables = MORE.filter(([category]) => (stats[category] || []).length)
      .map(([category, title]) => statTable(title, stats[category])).join('');
    return (chips ? `<div class="kstats">${chips}</div>` : '')
      + (tables ? `<details class="kmore"><summary>More</summary>${tables}</details>` : '');
  }

  /** The glyph and every dictionary's tags, each tag once. */
  function kanjiHeaderHtml(ch, entries, withBack) {
    const parts = ['<div class="hd khd">'];
    if (withBack) parts.push('<button class="kj-back" title="Back to the word">‹</button>');
    parts.push(`<div class="kglyph ja">${esc(ch)}</div>`);
    const tags = new Map();
    for (const tag of entries.flatMap((entry) => entry.tags || [])) {
      if (!tags.has(tag.name)) tags.set(tag.name, tag);
    }
    const chip = (tag) => `<span class="chip ktag" title="${esc(tag.notes)}">`
      + `${esc(tag.name)}</span>`;
    const chips = [...tags.values()].map(chip).join('');
    if (chips) parts.push(`<span class="chips">${chips}</span>`);
    parts.push('</div>');
    return parts.join('');
  }

  /** One kanji dictionary's block: meanings, readings, stats. */
  function kanjiEntryHtml(entry) {
    const parts = ['<div class="ent kanji"><div class="ent-hd">'
      + `<span class="src kanji">${esc(entry.dict)}</span></div>`];
    const meanings = (entry.glosses || [])
      .map((gloss) => glossItem(gloss, entry.dict)).join(', ');
    if (meanings) parts.push(`<div class="kmean">${meanings}</div>`);
    if (entry.on) {
      parts.push(`<div class="kv ja"><b>音</b>${readingsHtml(entry.on, false)}</div>`);
    }
    if (entry.kun) {
      parts.push(`<div class="kv ja"><b>訓</b>${readingsHtml(entry.kun, true)}</div>`);
    }
    parts.push(statsHtml(entry.stats || {}), '</div>');
    return parts.join('');
  }

  /** Yomitan's kanji card: the glyph, then one block per kanji dictionary. */
  function kanjiCardHtml(ch, entries, withBack) {
    const body = entries.length
      ? entries.map(kanjiEntryHtml).join('')
      : '<div class="kempty">No kanji dictionary has this character.</div>';
    // The strip is filled by drawStrokes once main answers; hidden without stroke data.
    const strip = `<details class="kstrokes" data-k="${esc(ch)}" hidden></details>`;
    return `<div class="card kcard">${kanjiHeaderHtml(ch, entries, withBack)}`
      + `${body}${strip}</div>`;
  }

  const SVG = 'http://www.w3.org/2000/svg';
  const STRIP_OPEN_MAX = 12;   // longer strips start folded, so the card stays short

  function svgEl(name, attrs) {
    const node = document.createElementNS(SVG, name);
    for (const [attr, value] of Object.entries(attrs)) node.setAttribute(attr, value);
    return node;
  }

  /** KanjiVG strokes as a strip: frame n shows strokes 1..n, stroke n lit. */
  function drawStrokes(box, data) {
    const strip = document.createElement('div');
    strip.className = 'kstrip';
    data.paths.forEach((_, newest) => {
      const frame = svgEl('svg', { viewBox: '0 0 109 109', role: 'img',
                                   'aria-label': `Stroke ${newest + 1}` });
      data.paths.slice(0, newest + 1).forEach((d, stroke) => {
        const path = svgEl('path', { d });
        if (stroke === newest) path.classList.add('new');
        frame.appendChild(path);
      });
      strip.appendChild(frame);
    });
    const summary = document.createElement('summary');
    summary.textContent = 'Stroke order ';
    const count = document.createElement('span');
    count.className = 'kstrokes-n';
    count.textContent = String(data.paths.length);
    summary.appendChild(count);
    box.replaceChildren(summary, strip);
    box.open = data.paths.length <= STRIP_OPEN_MAX;
    box.hidden = false;
  }

  /** A kanji card in place of the words, at the same spot; back() returns. */
  function showKanji(ch, entries) {
    if (!shown) return;
    show(kanjiCardHtml(ch, entries, true));
  }

  /** The word cards the kanji card replaced, where they were. */
  function back() {
    if (shown) render(shown.res, shown.anchorRect, shown.pageVertical);
  }

  window.popupView = {
    render,
    showKanji,
    drawStrokes,
    back,
    setAnkiState,
    noteFor,
    hide() { popup.style.display = 'none'; },
    visible() { return popup.style.display === 'block'; },
    bounds() { return popup.getBoundingClientRect(); },
  };
})();
