// Yomitan structured content -> DOM. Unknown tags become a neutral span or div
// and their children are still rendered.

(() => {
  // Only these properties are copied: glossaries are untrusted user-supplied files.
  const STYLE = new Set([
    'verticalAlign', 'marginRight', 'marginLeft', 'fontSize', 'fontWeight',
    'listStyleType', 'fontStyle', 'textDecorationLine',
  ]);
  const BLOCK = new Set(['div', 'ul', 'ol', 'li', 'table', 'tr', 'td', 'th', 'br']);
  const KNOWN = new Set([
    'span', 'div', 'li', 'ruby', 'rt', 'rp', 'a', 'img', 'ul', 'ol',
    'table', 'tr', 'td', 'th', 'br', 'em', 'strong', 'sup', 'sub',
  ]);

  // A marker's name from its filename: only short, non-latin basenames like 「㉑」,
  // never "stroke-order".
  function fromPath(p) {
    if (typeof p !== 'string') return '';
    const base = p.split('/').pop()
      .replace(/\.[a-z0-9]+$/i, '')        // .svg
      .replace(/[-_][a-z0-9]+$/i, '');     // 一-fill, 一-bluefill, red_（
    if (!base || Array.from(base).length > 2 || /[a-z0-9_-]/i.test(base)) return '';
    return base;
  }

  /** URL of an image inside a dictionary's archive, served by media.js. */
  function mediaURL(dict, imgPath) {
    return `yomi-media://media/${encodeURIComponent(dict)}/`
      + String(imgPath).split('/').map(encodeURIComponent).join('/');
  }

  // Each dictionary's node names -> one set of roles the stylesheet knows.
  // Names not listed here get no role and render as plain text.
  const ROLES = {
    // Jitendex / JMdict (data.content, data.class)
    'sense': 'sense', 'glossary': 'glossary', 'sense-group': 'sense-group',
    'example-sentence': 'example', 'example-sentence-a': 'example-ja',
    'example-sentence-b': 'example-en', 'example-keyword': 'keyword',
    'part-of-speech-info': 'tag', 'misc-info': 'tag', 'tag': 'tag',
    'sense-note-label': 'note-label', 'sense-note-content': 'note',
    'xref': 'xref', 'reference-label': 'xref-label',
    'xref-content': 'xref', 'xref-glossary': 'xref',
    'attribution': 'meta', 'forms': 'meta', 'forms-label': 'meta',
    'attribution-footnote': 'meta', 'graphic-attribution': 'meta',
    'extra-info': 'extra', 'extra-box': 'extra',
    // 三省堂国語辞典 (data.name)
    '語釈': 'sense', '語義': 'sense-group', '語義番号': 'sense-num',
    '大語義': 'division', '用例': 'example', '用例G': 'example',
    '品詞': 'tag', '品詞G': 'tag', '品詞subG': 'tag', '語構成': 'tag',
    '表記': 'note', '表記G': 'note', '注記': 'note', '補説G': 'note',
    '参照': 'xref', '参照G': 'xref', '参照矢印': 'xref', '対義語G': 'xref',
    'アクセント': 'meta', '平板': 'meta', '分書': 'wordsep',
    'ルビG': 'furigana', 'ルビ': 'furigana',
    '見出部': 'headword', '見出仮名': 'headword', '見出相当部': 'headword',
    '最重要語': 'core', 'homophone': 'homophone',
    // 明鏡国語辞典 (data.meikyo)
    'furigana': 'furigana',
  };

  /** Roles a node claims through the image it stands in for, not by name. */
  const BY_SRC = [['最重要語', 'core'], ['重要語', 'core'], ['筆順', 'meta'],
                  ['アクセント', 'meta'], ['stroke', 'meta']];

  /** The role of a node, from whichever vocabulary its dictionary speaks. */
  function roleOf(data) {
    if (!data || typeof data !== 'object') return '';
    for (const v of [data.content, data.name, data.meikyo, data.class]) {
      if (typeof v === 'string' && ROLES[v]) return ROLES[v];
    }
    // 三省堂 names these nodes "img" and puts the meaning in the filename
    // (svg-logo/最重要語.svg).
    const src = typeof data.src === 'string' ? data.src : '';
    if (src) {
      const hit = BY_SRC.find(([needle]) => src.includes(needle));
      if (hit) return hit[1];
    }
    return '';
  }

  // Copy the node's `data` to data-sc-* attributes so CSS can tell lists apart.
  // Set via dataset with keys reduced to letters and digits: this is untrusted text.
  function applyData(el, data) {
    if (!data || typeof data !== 'object') return;
    for (const [k, v] of Object.entries(data)) {
      if (typeof v !== 'string' && typeof v !== 'number') continue;
      const key = String(k).replace(/[^a-zA-Z0-9]/g, '');
      if (!key) continue;
      el.dataset['sc' + key[0].toUpperCase() + key.slice(1)] = String(v);
    }
  }

  function applyStyle(el, style) {
    if (!style || typeof style !== 'object') return;
    for (const [k, v] of Object.entries(style)) {
      if (STYLE.has(k) && (typeof v === 'string' || typeof v === 'number')) {
        el.style[k] = typeof v === 'number' ? String(v) : v;
      }
    }
  }

  function image(doc, node, dict) {
    const label = node.title || node.alt;
    // A named monochrome mark (三省堂's 一 二 三, part-of-speech tags) reads better
    // as text. Images turned off in settings also fall back to the label.
    const wanted = !window.viewOptions || window.viewOptions.images !== false;
    const named = label || fromPath(node.path);
    if (!node.path || !wanted || (named && node.appearance === 'monochrome')) {
      if (!named) return doc.createDocumentFragment();
      const span = doc.createElement('span');
      span.className = 'sc-label';
      span.textContent = String(named);
      return span;
    }
    const el = doc.createElement('img');
    el.className = 'sc-img';
    if (node.path) el.src = mediaURL(dict, node.path);
    // Sizes are in em so an inline glyph scales with the surrounding text.
    const unit = node.sizeUnits === 'em' ? 'em' : 'px';
    if (typeof node.height === 'number') el.style.height = node.height + unit;
    if (typeof node.width === 'number') el.style.width = node.width + unit;
    // Unnamed black line art; the stylesheet inverts it to stay visible on a dark panel.
    if (node.appearance === 'monochrome') el.classList.add('sc-mono');
    // Shown if the file is missing from the archive.
    el.alt = String(named || '');
    return el;
  }

  /** One node (or list, or bare string) as DOM; `dict` resolves its images. */
  function render(doc, node, dict) {
    if (node === null || node === undefined) return doc.createTextNode('');
    // Collapse runs of blank lines, which a dropped image can leave behind.
    if (typeof node === 'string') {
      return doc.createTextNode(node.replace(/\n[ \t\n]*\n/g, '\n'));
    }
    if (typeof node === 'number' || typeof node === 'boolean') {
      return doc.createTextNode(String(node));
    }
    if (Array.isArray(node)) {
      const frag = doc.createDocumentFragment();
      for (const child of node) frag.appendChild(render(doc, child, dict));
      return frag;
    }

    // A whole glossary entry, or a nested one.
    if (node.type === 'structured-content') {
      return render(doc, node.content, dict);
    }
    if (node.type === 'text') return doc.createTextNode(String(node.text ?? ''));
    if (node.type === 'image' || node.tag === 'img') return image(doc, node, dict);

    const tag = typeof node.tag === 'string' ? node.tag.toLowerCase() : '';
    // Links become spans: the popup has nowhere to navigate.
    let name = tag === 'a' ? 'span' : tag;
    if (!KNOWN.has(name)) name = BLOCK.has(name) ? 'div' : 'span';
    const el = doc.createElement(name || 'span');
    if (tag && !KNOWN.has(tag)) el.dataset.tag = tag;
    applyData(el, node.data);
    const role = roleOf(node.data);
    if (role) el.dataset.role = role;
    if (role === 'core') {
      // Its inline style sizes a logo, but the content is plain ＊＊, so drop the style.
      if (!el.title) el.title = 'core vocabulary';
    } else {
      applyStyle(el, node.style);
    }
    // The tooltip is the only place a tag's abbreviation is spelled out.
    if (typeof node.title === 'string' && node.title) el.title = node.title;
    if (node.content !== undefined) el.appendChild(render(doc, node.content, dict));
    return el;
  }

  /** The text a reader would see, without ruby readings. */
  function textOf(node) {
    if (node === null || node === undefined) return '';
    if (typeof node === 'string') return node;
    if (typeof node === 'number' || typeof node === 'boolean') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (node.tag === 'rt' || node.tag === 'rp') return '';
    if (node.type === 'text') return String(node.text ?? '');
    // A labelled image is text: 三省堂 sets sense markers (ⓑ) as SVG with the
    // character in `title`.
    if (node.type === 'image' || node.tag === 'img') {
      return String(node.title || node.alt || '');
    }
    return textOf(node.content);
  }

  window.structured = { render, textOf };
})();
