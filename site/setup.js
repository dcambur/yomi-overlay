// The Setup window from the app (app/setup/), working on the page. Nothing here is installed.
(() => {
  const root = document.getElementById('setup-demo');
  if (!root || !window.yomiCard) return;
  const { el, card } = window.yomiCard;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const touch = matchMedia('(hover: none)');
  const links = [...document.querySelectorAll('.setup-link')];
  const stage = root.querySelector('.sw-stage');
  const page = root.querySelector('.sw-page');
  const popup = root.querySelector('.sw-pop');
  const step = root.querySelector('.sw-step');
  const key = root.querySelector('.sw-key');

  const STEPS = ['access', 'dictionary', 'window', 'anki', 'finish'];
  const WORDS = {
    wagahai: { hw: '吾輩', rd: 'わがはい', gl: ['I; me (archaic, self-important)'] },
    neko: { hw: '猫', rd: 'ねこ', gl: ['cat'] },
    namae: { hw: '名前', rd: 'なまえ', gl: ['name; full name', 'given name; first name'] },
    nai: { hw: '無い', rd: 'ない', gl: ['nonexistent; not being there', 'lacking; without'] },
    umareta: { hw: '生まれる', rd: 'うまれる', from: '生まれた', steps: 'Plain Past', gl: ['to be born'] },
    kentou: { hw: '見当', rd: 'けんとう', gl: ['guess; estimate; idea', 'direction; aim'] },
  };
  const APPS = [
    { name: 'Active window', sub: 'Whichever window is in front, in any app', front: true },
    { name: 'Kindle', sub: '吾輩は猫である' },
    { name: 'Preview', sub: 'manga.pdf' },
  ];

  let at = 0;
  let timers = [];
  let done, picked, app, tried, hovered = null;

  // --- the page on the left ------------------------------------------------------

  // Each glyph gets its own box, as the text recognition finds them.
  page.querySelectorAll('[data-g]').forEach((run) => {
    run.replaceChildren(...[...run.textContent].map((char) => el('span', 'sw-g', char)));
  });
  page.querySelectorAll('.sw-g').forEach((glyph, i) => glyph.style.setProperty('--i', i));

  function place(word) {
    const area = stage.getBoundingClientRect();
    const box = word.getClientRects()[0];
    const left = box.left - area.left - popup.offsetWidth - 10;
    // Clear of the drawn key, when it shows.
    const floor = area.height - (stage.dataset.key === 'true' ? 78 : 12);
    const top = Math.min(box.top - area.top, floor - popup.offsetHeight);
    popup.style.left = `${Math.max(10, left)}px`;
    popup.style.top = `${Math.max(12, top)}px`;
  }

  function lookUp(word, anki) {
    page.querySelectorAll('.is-on').forEach((lit) => lit.classList.remove('is-on'));
    popup.hidden = !word;
    if (!word) return;
    word.classList.add('is-on');
    popup.replaceChildren(card(WORDS[word.dataset.word], anki));
    place(word);
  }

  function drawStage() {
    const name = STEPS[at];
    const sample = page.querySelector('[data-word="umareta"]');
    stage.dataset.lit = at > 0 || done;
    stage.dataset.ring = name === 'window' && !!app;
    stage.dataset.key = name === 'finish' && !touch.matches;
    page.querySelectorAll('[data-word]').forEach((word) => {
      word.tabIndex = name === 'finish' ? 0 : -1;
    });
    if (name === 'finish') { if (!tried) lookUp(null); return; }
    if (name === 'anki' || (name === 'dictionary' && done)) { lookUp(sample, name === 'anki' && done); return; }
    lookUp(null);
    if (name === 'dictionary') {
      popup.replaceChildren(el('i', 'sw-blank'), el('i', 'sw-blank'), el('i', 'sw-blank'));
      popup.hidden = false;
      place(sample);
    }
  }

  // --- the step on the right ------------------------------------------------------

  const TICK = '<svg class="sw-ok" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="Done"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const button = (act, text, main, off) => `<button type="button" class="sw-btn${main ? ' sw-btn--main' : ''}" data-act="${act}"${off ? ' disabled' : ''}>${text}</button>`;
  const row = (title, sub, end = '') => `<li class="sw-row"><span class="sw-txt"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span>${end}</li>`;
  const list = (...rows) => `<ul class="sw-rows">${rows.join('')}</ul>`;
  const BAR = '<span class="sw-bar" role="progressbar" aria-label="Downloading"><i></i></span>';
  const BACK = '<button type="button" class="sw-back" data-act="back">Back</button>';

  const VIEW = {
    access: () => ({
      title: 'Allow access',
      body: list(row('Screen Recording', 'Reads the window you choose', done ? TICK : button('do', 'Allow', true))),
      foot: button('next', 'Continue', true, !done),
    }),
    dictionary() {
      const size = (picked.base ? 37 : 0) + (picked.extra ? 48 : 0);
      const choice = (id, title, sub, mb) => {
        if (done && picked[id]) return row(title, sub, TICK);
        if (busy && picked[id]) return row(title, 'Downloading…', BAR);
        return `<li><label class="sw-row"><input type="checkbox" data-pick="${id}"${picked[id] ? ' checked' : ''}${busy || done ? ' disabled' : ''}><span class="sw-txt"><b>${title}</b><small>${sub}</small></span><span class="sw-num">${mb} MB</span></label></li>`;
      };
      return {
        title: 'Add a dictionary',
        body: list(choice('base', 'Jitendex', 'Japanese to English', 37),
                   choice('extra', 'Extras', 'Names, kanji, stroke order and word frequency', 48)),
        foot: done || busy || !size ? button('next', 'Continue', true, !done) : button('do', `Download ${size} MB`, true),
      };
    },
    window: () => ({
      title: 'Choose a window',
      body: `<ul class="sw-rows sw-picks">${APPS.map((a) => `<li><button type="button" class="sw-row sw-pick" data-app="${a.name}" aria-pressed="${app === a.name}"><span class="${a.front ? 'sw-front' : 'sw-tile'}" aria-hidden="true">${a.front ? '' : a.name[0]}</span><span class="sw-txt"><b>${a.name}</b><small>${a.sub}</small></span></button></li>`).join('')}</ul>`,
      foot: button('next', app ? 'Continue' : 'Skip', !!app),
    }),
    anki: () => ({
      title: 'Save words to Anki',
      sub: done || busy ? '' : 'Optional',
      body: list(row('Anki', done ? '' : busy ? 'Downloading…' : 'The flashcard app', done ? TICK : busy ? BAR : '<span class="sw-num">220 MB</span>'),
                 row('AnkiConnect', done ? '' : 'Lets the app add cards', done ? TICK : ''),
                 row('Lapis cards', done ? '' : 'The card layout', done ? TICK : '')),
      foot: done ? button('next', 'Continue', true) : button('next', 'Skip', false, busy) + (busy ? '' : button('do', 'Set up', true)),
    }),
    finish() {
      if (!tried) return { title: touch.matches ? 'Tap a word' : 'Hold Shift and point at a word', sub: 'Try it on the page.', body: '', foot: '' };
      return { title: 'You’re ready', sub: 'Settings are under 読 in the menu bar.', body: '', foot: '<a class="sw-btn sw-btn--main" href="#install">Start reading</a>' };
    },
  };

  let busy = false;
  function draw(moved) {
    const view = VIEW[STEPS[at]]();
    const focused = step.contains(document.activeElement);
    step.innerHTML = `<div class="sw-dots" aria-hidden="true">${STEPS.map((_, i) => `<i class="${i < at || tried ? 'is-done' : i === at ? 'is-on' : ''}"></i>`).join('')}</div>`
      + `<h3 tabindex="-1">${view.title}</h3>${view.sub ? `<p class="sw-sub">${view.sub}</p>` : ''}<div class="sw-body">${view.body}</div>`
      + `<div class="sw-foot">${at ? BACK : ''}<span></span>${view.foot}</div>`;
    step.classList.toggle('is-new', !!moved);
    if (focused) step.querySelector('h3').focus({ preventScroll: true });
    links.forEach((link, i) => {
      if (i === at) link.setAttribute('aria-current', 'step'); else link.removeAttribute('aria-current');
    });
    drawStage();
  }

  /** Opens a step as Setup would show it: everything before it done, itself not. */
  function go(to) {
    timers.forEach(clearTimeout);
    timers = [];
    at = to;
    done = false; busy = false; tried = false; app = null;
    picked = { base: true, extra: false };
    stage.classList.remove('is-scanning');
    draw(true);
  }

  function finishStep() { busy = false; done = true; draw(); }

  const ACT = {
    back: () => go(at - 1),
    next: () => go(at + 1),
    do() {
      if (STEPS[at] === 'access') {
        finishStep();
        stage.classList.add('is-scanning');
        return;
      }
      busy = true;
      draw();
      timers.push(setTimeout(finishStep, calm.matches ? 0 : 1500));
    },
  };

  links.forEach((link, i) => link.addEventListener('click', () => go(i)));
  step.addEventListener('click', (ev) => {
    const act = ev.target.closest('[data-act]');
    const pick = ev.target.closest('[data-app]');
    if (act) ACT[act.dataset.act]();
    if (pick) {
      app = pick.dataset.app;
      draw();
      step.querySelector(`[data-app="${app}"]`).focus({ preventScroll: true });
    }
  });
  step.addEventListener('change', (ev) => {
    const { pick } = ev.target.dataset;
    picked[pick] = ev.target.checked;
    draw();
    step.querySelector(`[data-pick="${pick}"]`).focus({ preventScroll: true });
  });

  // --- the last step: a real lookup --------------------------------------------------

  function tryWord(word) {
    if (STEPS[at] !== 'finish' || !word) return;
    lookUp(word);
    if (!tried) timers.push(setTimeout(() => { tried = true; draw(); }, calm.matches ? 0 : 900));
  }
  const press = (down) => key.classList.toggle('is-down', down);
  page.addEventListener('pointermove', (ev) => {
    hovered = ev.target.closest('[data-word]');
    press(ev.shiftKey);   // a system shortcut can swallow the key's release
    if (ev.shiftKey) tryWord(hovered);
  });
  page.addEventListener('pointerleave', () => { hovered = null; });
  page.addEventListener('click', (ev) => tryWord(ev.target.closest('[data-word]')));
  page.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    ev.preventDefault();
    tryWord(ev.target.closest('[data-word]'));
  });
  window.addEventListener('keydown', (ev) => { if (ev.key === 'Shift') { press(true); tryWord(hovered); } });
  window.addEventListener('keyup', (ev) => { if (ev.key === 'Shift') press(false); });
  window.addEventListener('blur', () => press(false));

  new ResizeObserver(() => {
    const word = page.querySelector('.is-on') || page.querySelector('[data-word="umareta"]');
    if (!popup.hidden) place(word);
  }).observe(stage);
  go(0);
})();
