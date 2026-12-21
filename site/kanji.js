// The kanji card (app/renderer/popup.js) for one word: its kanji are links, ‹ goes back.
(() => {
  const pop = document.getElementById('kanji-pop');
  if (!pop || !window.yomiCard) return;
  const { el, card } = window.yomiCard;
  const WORD = { hw: '名前', rd: 'なまえ', gl: ['name; full name', 'given name; first name'] };
  const KANJI = JSON.parse(document.getElementById('kanji-data').textContent);
  const SVG = 'http://www.w3.org/2000/svg';

  function button(cls, text, label, act) {
    const node = el('button', cls, text);
    node.type = 'button';
    node.setAttribute('aria-label', label);
    node.addEventListener('click', act);
    return node;
  }

  /** A line of readings; the kana after the dot is dimmed, as okurigana. */
  function readings(kind, list) {
    const line = el('div', 'kv', '', 'ja');
    line.append(el('b', '', kind));
    list.forEach((reading, i) => {
      const [stem, okurigana] = reading.split('.');
      if (i) line.append('、');
      line.append(stem);
      if (okurigana) line.append(el('span', 'oku', okurigana));
    });
    return line;
  }

  /** Frame n shows strokes 1..n, with stroke n lit. */
  function strip(paths) {
    const frames = el('div', 'kstrip');
    paths.forEach((_, newest) => {
      const frame = document.createElementNS(SVG, 'svg');
      frame.setAttribute('viewBox', '0 0 109 109');
      paths.slice(0, newest + 1).forEach((d, i) => {
        const path = document.createElementNS(SVG, 'path');
        path.setAttribute('d', d);
        if (i === newest) path.setAttribute('class', 'new');
        frame.append(path);
      });
      frames.append(frame);
    });
    frames.setAttribute('role', 'img');
    frames.setAttribute('aria-label', `Stroke order, ${paths.length} strokes`);
    return frames;
  }

  function showWord(from) {
    const word = card(WORD);
    const links = [...WORD.hw].map((char) => button('kj', char, `Show ${char}`, () => showKanji(char)));
    word.querySelector('.term').replaceChildren(...links);
    pop.replaceChildren(word);
    if (from) links[[...WORD.hw].indexOf(from)].focus({ preventScroll: true });
  }

  function kanjiCard(char) {
    const { tag, meanings, on, kun, stats, paths } = KANJI[char];
    const box = el('div', 'word');
    const head = el('div', 'hd khd');
    const back = button('kj-back', '‹', 'Back to the word', () => showWord(char));
    const chips = el('span', 'chips');
    chips.append(el('span', 'ktag', tag));
    head.append(back, el('span', 'kglyph', char, 'ja'), chips);
    const entry = el('div', 'ent kanji');
    entry.append(el('span', 'src kanji', 'KANJIDIC'), el('div', 'kmean', meanings), readings('音', on), readings('訓', kun));
    const numbers = el('div', 'kstats');
    Object.entries(stats).forEach(([name, value]) => {
      const stat = el('span', '', '');
      stat.append(el('span', 'kstat-l', name), value);
      numbers.append(stat);
    });
    entry.append(numbers);
    const order = el('div', 'kstrokes', 'Stroke order');
    order.append(strip(paths));
    box.append(head, entry, order);
    return box;
  }

  function showKanji(char, quiet) {
    pop.replaceChildren(kanjiCard(char));
    if (!quiet) pop.querySelector('.kj-back').focus({ preventScroll: true });
  }

  // Unseen copies that hold the panel at the height of the tallest card.
  Object.keys(KANJI).forEach((char) => {
    const sizer = el('div', 'pop pop--card is-sizer');
    sizer.inert = true;
    sizer.append(kanjiCard(char));
    pop.after(sizer);
  });
  showKanji('前', true);
})();
