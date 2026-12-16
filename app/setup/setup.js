// Setup's steps, one thing to do on each. What is true — the permission, what
// is installed, what is downloading, what Anki answers — is the main process's
// and is asked for; this file keeps where the user is and what they ticked.
(() => {
  const api = window.setup, page = window.page;
  const step = document.getElementById('step');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const ORDER = ['access', 'dict', 'window', 'anki', 'finish'];
  const KEYS = { shift: ['⇧', 'Shift'], control: ['⌃', 'Control'],
                 option: ['⌥', 'Option'], command: ['⌘', 'Command'] };
  const FLAG = { shift: 'shiftKey', control: 'ctrlKey', option: 'altKey', command: 'metaKey' };
  // How often a thing that changes outside the app is asked about again, on
  // the step that shows it.
  const POLL_MS = { access: 1500, lost: 1500, window: 2000, anki: 2000 };
  // Anki starts in a few seconds; past this it is waiting for its user.
  const ANKI_START_MS = 30000;

  let at = null;                 // the step shown
  let main = null;               // setup:state, as last answered
  let anki = null;               // setup:anki, as last answered
  let apps = null;               // the open apps
  const ui = {
    asked: false,                // Screen Recording was asked for
    base: true, extra: false,    // what is ticked
    note: '',                    // why an import did not work
    target: null,                // the app picked
    ankiBusy: '', ankiError: '', ankiGo: false, ankiSince: 0,
    deck: null,
    tried: false,                // a word was looked up
  };

  // --- what is true -------------------------------------------------------------

  const have = (label) => main.dictionaries.includes(label);
  const extras = () => main.catalogue.filter((c) => c.id !== 'jitendex');
  const haveExtras = () => extras().every((c) => have(c.label));
  const haveAny = () => main.dictionaries.length > 0;
  const own = () =>
    main.dictionaries.filter((d) => !main.catalogue.some((c) => c.label === d));
  const size = (list) => list.filter((c) => !have(c.label)).reduce((mb, c) => mb + c.mb, 0);
  const job = (name) => main.jobs[name] || null;
  const busy = (j) => !!j && j.phase !== 'error';
  const jobText = (j) => (/fetch failed|network|ENOTFOUND/i.test(j.message || '')
    ? 'No internet connection' : 'Couldn’t download it');
  const part = (j) => (j.total ? Math.min(1, (j.phase === 'indexing' ? j.done || 0 : j.got)
                                             / j.total) : 0);
  const ankiReady = () => !!anki && anki.answers && anki.model;
  const sameApp = (a, b) => !!a && !!b && (a.bundle ? a.bundle === b.bundle : a.app === b.app);

  // --- pieces ---------------------------------------------------------------------

  const ticked = new Set();      // ticks already drawn once: drawn again, they stay still
  const tick = (id) => `<svg class="ok${ticked.has(id) ? '' : ' new'}" data-ok="${id}"`
    + ' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"'
    + ' stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="Done">'
    + '<path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const btn = (act, text, { primary, off } = {}) =>
    `<button type="button" class="btn${primary ? ' main' : ''}" data-act="${act}"`
    + `${off ? ' disabled' : ''}>${text}</button>`;
  const plain = (act, text) =>
    `<button type="button" class="plain" data-act="${act}">${text}</button>`;
  const num = (text) => `<span class="num">${text}</span>`;
  const bar = (name, wide) => `<span class="prog${wide ? ' wide' : ''}" role="progressbar"`
    + ` aria-label="${esc(name)}" data-job="${esc(name)}"><i></i></span>`;
  const row = (title, sub, end, { bad, dim } = {}) =>
    `<li class="row${dim ? ' dim' : ''}"><span class="txt"><b>${esc(title)}</b>`
    + (sub ? `<small${bad ? ' class="bad"' : ''}>${esc(sub)}</small>` : '')
    + `</span>${end || ''}</li>`;
  const rows = (...list) => `<ul class="rows">${list.join('')}</ul>`;
  const BACK = plain('back', 'Back');
  const GAP = '<span class="gap"></span>';

  function permissionRow() {
    if (main.screenRecording) {
      return row('Screen Recording', 'Reads the window you choose', tick('screen'));
    }
    return ui.asked
      ? row('Screen Recording', 'Turn on Yomi Overlay in the list', btn('allow', 'Open again'))
      : row('Screen Recording', 'Reads the window you choose',
            btn('allow', 'Allow', { primary: true }));
  }
  // macOS offers to quit and reopen the app itself; this is for who said Later.
  const reopen = () => (ui.asked && !main.screenRecording
    ? plain('reopen', 'Already on? Reopen the app') : '');

  /** One dictionary, or the extras: a box to tick, its progress, or done. */
  function dictionaryRow({ id, name, title, sub, done, mb }) {
    const j = job(name);
    if (done) return row(title, sub, tick(id));
    if (j && j.phase === 'error') {
      return row(title, jobText(j), btn(id, 'Try again'), { bad: true });
    }
    if (busy(j)) {
      return row(title, sub, j.phase === 'downloading' ? bar(name)
        : num(j.phase === 'indexing' ? 'Preparing…' : 'Waiting…'));
    }
    return `<li><label class="row"><input type="checkbox" data-check="${id}"`
      + `${ui[id] ? ' checked' : ''}><span class="txt"><b>${title}</b>`
      + `<small>${sub}</small></span>`
      + `${num(`${mb} MB`)}</label></li>`;
  }

  // --- the steps ------------------------------------------------------------------

  const VIEW = {
    access: () => ({
      h: 'Allow access',
      body: rows(permissionRow()) + reopen(),
      foot: GAP + btn('next', 'Continue', { primary: true, off: !main.screenRecording }),
    }),

    dict() {
      const mine = own();
      const base = { id: 'base', name: 'Jitendex', title: 'Jitendex',
                     sub: 'Japanese to English',
                     done: have('Jitendex'), mb: size(main.catalogue.slice(0, 1)) };
      const more = { id: 'extra', name: 'Extras', title: 'Extras',
                     sub: 'Names, kanji and word frequency', done: haveExtras(),
                     mb: size(extras()) };
      const open = [base, more].filter((d) => !d.done && !job(d.name) && ui[d.id]);
      const mb = open.reduce((sum, d) => sum + d.mb, 0);
      const started = [base, more].some((d) => busy(job(d.name))) || busy(job('import'));
      const forward = mb ? btn('download', `Download ${mb} MB`, { primary: true })
        : btn('next', 'Continue', { primary: true, off: !haveAny() && !started });
      const list = [];
      if (mine.length) {
        const name = mine.length > 1 ? `${mine.length} dictionaries` : mine[0];
        list.push(row(name, '', tick('own')));
      }
      if (busy(job('import'))) list.push(row('Your dictionary', '', num('Preparing…')));
      return {
        h: 'Add a dictionary',
        body: rows(...list, dictionaryRow(base), dictionaryRow(more))
          + plain('own', 'Use my own…')
          + (ui.note ? `<p class="note" role="alert">${esc(ui.note)}</p>` : ''),
        foot: BACK + GAP + forward,
      };
    },

    window() {
      const item = (a, i) => `<li><button type="button" class="pick row" data-app="${i}"`
        + ` aria-pressed="${sameApp(a, ui.target)}">`
        + (a.icon ? `<img src="${esc(a.icon)}" alt="">` : '')
        + `<span class="txt"><b>${esc(a.app)}</b>`
        + `${a.title && a.title !== a.app ? `<small>${esc(a.title)}</small>` : ''}`
        + '</span></button></li>';
      const list = !apps ? '' : apps.length
        ? `<ul class="rows picks">${apps.map(item).join('')}</ul>`
        : '<div class="empty">Open the app you read in</div>';
      return { h: 'Choose a window', body: list,
               foot: BACK + GAP + (ui.target ? btn('next', 'Continue', { primary: true })
                 : btn('later', 'Skip')) };
    },

    anki() {
      const skip = btn('next', 'Skip');
      const view = (body, foot, sub) =>
        ({ h: 'Save words to Anki', sub, body, foot: BACK + GAP + foot });
      const LAPIS = row('Lapis cards', 'The card layout');
      const CONNECT = 'Lets the app add cards';
      const connect = (sub, end, o) => row('AnkiConnect', sub, end, o);
      if (!anki) return view('', skip);
      if (ankiReady()) {
        const deck = ui.deck;
        return view(rows(connect('', tick('connect')), row('Lapis cards', '', tick('lapis')),
                         '<li><label class="row"><span class="txt"><b>Deck</b></span>'
          + '<select data-deck>'
          + anki.decks.map((d) =>
            `<option${d === deck ? ' selected' : ''}>${esc(d)}</option>`).join('')
          + '</select></label></li>'), btn('next', 'Continue', { primary: true }));
      }
      if (!anki.installed && !anki.answers) {
        const get = btn('anki-get', 'Get Anki', { primary: true });
        const later = (name) => row(name, '', '', { dim: true });
        return view(rows(row('Anki', 'Not installed', get), later('AnkiConnect'),
                         later('Lapis cards')), skip, 'Optional');
      }
      const app = row('Anki', '', tick('anki'));
      if (ui.ankiBusy) {
        const now = num(ui.ankiBusy);
        return view(rows(app, connect(CONNECT, anki.answers ? tick('connect') : now),
                         row('Lapis cards', 'The card layout', anki.answers ? now : '')), skip);
      }
      if (ui.ankiError) {
        const again = btn('anki-setup', 'Try again', { primary: true });
        return view(anki.answers
          ? rows(app, connect(CONNECT, tick('connect')),
                 row('Lapis cards', ui.ankiError, again, { bad: true }))
          : rows(app, connect(ui.ankiError, again, { bad: true }), LAPIS), skip);
      }
      // Its add-on is in place, and Anki does not answer for it.
      if (anki.addon && !anki.answers && (ui.ankiGo || anki.running)) {
        const [sub, end, o] = anki.refused ? [anki.refused, '', { bad: true }] : anki.running
          ? ['Restart Anki to finish', btn('anki-restart', 'Restart Anki', { primary: true })]
          : ['Open Anki to finish', btn('anki-setup', 'Open Anki', { primary: true })];
        return view(rows(app, connect(sub, end, o), LAPIS), skip);
      }
      return view(rows(app, connect(CONNECT, anki.answers ? tick('connect') : ''), LAPIS),
                  skip + btn('anki-setup', 'Set up', { primary: true }), 'Optional');
    },

    finish() {
      if (!haveAny()) {
        const [name, j] = Object.entries(main.jobs).find(([, v]) => busy(v))
          || Object.entries(main.jobs)[0] || ['Jitendex', null];
        if (busy(j)) {
          return { h: 'Almost ready', foot: BACK, body: bar(name, true),
                   sub: `Preparing ${name === 'import' ? 'your dictionary' : name}` };
        }
        const get = btn('base', j ? 'Try again' : 'Download', { primary: true });
        return {
          h: 'No dictionary yet',
          body: rows(row('Jitendex', j ? jobText(j) : 'Japanese to English', get,
                         { bad: !!j })),
          foot: BACK + GAP + btn('done', 'Later'),
        };
      }
      if (ui.tried) {
        return main.target
          ? { h: 'You’re ready', sub: 'Settings are under 読 in the menu bar.', body: '',
              foot: GAP + btn('done', 'Start reading', { primary: true }) }
          : { h: 'One thing left', sub: 'Choose a window under 読 in the menu bar.', body: '',
              foot: BACK + GAP + btn('done', 'Done', { primary: true }) };
      }
      return { h: main.trigger.mode === 'hover' ? 'Point at a word'
        : `Hold ${KEYS[main.trigger.modifier][1]} and point at a word`,
               sub: 'Try it on the page.', body: '', foot: BACK + GAP + btn('done', 'Skip') };
    },

    // Everything was set up, and then the permission went.
    lost: () => ({
      h: main.screenRecording ? 'Screen Recording is on' : 'Screen Recording is off',
      body: rows(permissionRow()) + reopen(),
      foot: GAP + btn('done', 'Done', { primary: true, off: !main.screenRecording }),
    }),
  };

  // --- drawing --------------------------------------------------------------------

  let drawn = '', drawnAt = '';
  // What to find again after the step is redrawn under the keyboard.
  const KEYED = '[data-act],[data-check],[data-app],[data-deck]';
  const focusKey = (el) =>
    (el && step.contains(el) && el.matches(KEYED) ? Object.entries(el.dataset)[0] : null);

  function draw() {
    if (!main) return;
    const v = VIEW[at](), i = ORDER.indexOf(at);
    const dots = i < 0 ? '' : `<ol class="dots" aria-label="Step ${i + 1} of ${ORDER.length}">`
      + ORDER.map((_, k) => `<li class="${k <= i ? 'on' : ''}"></li>`).join('') + '</ol>';
    const html = `${dots}<h1 tabindex="-1">${v.h}</h1>`
      + (v.sub ? `<p class="sub">${esc(v.sub)}</p>` : '')
      + `<div class="body">${v.body}</div><div class="foot">${v.foot}</div>`;
    const same = html.replace(/ok new"/g, 'ok"');
    const here = at + ui.tried;
    if (same !== drawn) {
      const kept = focusKey(document.activeElement);
      const scroll = step.querySelector('.body') ? step.querySelector('.body').scrollTop : 0;
      step.innerHTML = html;
      const moved = here !== drawnAt;
      step.classList.toggle('in', moved);
      if (moved && drawnAt) step.querySelector('h1').focus({ preventScroll: true });
      if (!moved) {
        step.querySelector('.body').scrollTop = scroll;
        const again = kept && [...step.querySelectorAll(`[data-${kept[0]}]`)]
          .find((el) => el.dataset[kept[0]] === kept[1]);
        if (again) again.focus({ preventScroll: true });
      }
      step.querySelectorAll('.ok').forEach((el) => ticked.add(el.dataset.ok));
      drawn = same;
      drawnAt = here;
    }
    progress();
    stage();
  }

  /** The bars alone: a download reports many times a second. */
  function progress() {
    for (const el of step.querySelectorAll('.prog')) {
      const j = job(el.dataset.job);
      if (!j) continue;
      // One bar for both halves at the end; a bar for the download on its row.
      const p = !el.classList.contains('wide') ? part(j)
        : j.phase === 'indexing' ? 0.6 + part(j) * 0.4 : part(j) * 0.6;
      el.style.setProperty('--p', p.toFixed(3));
      el.setAttribute('aria-valuenow', Math.round(p * 100));
    }
  }

  let stageNow = '';
  function stage() {
    const [sign, name] = KEYS[main.trigger.modifier];
    const ok = main.screenRecording;
    page.light(ok);
    page.key(ok && main.trigger.mode === 'hold' ? `${sign} ${name.toLowerCase()}` : null);
    page.ring(at === 'window' && !!ui.target);
    // The card beside the page: what the step is about to make possible.
    const card = !ok || (at !== 'dict' && at !== 'anki') ? 'none'
      : !haveAny() ? 'blank' : at === 'anki' && ankiReady() ? 'anki' : 'entry';
    const want = `${card}:${at === 'finish'}`;
    if (want === stageNow) return;
    stageNow = want;
    if (card === 'none') page.hide(); else if (card === 'blank') page.blank();
    else page.sample(card === 'anki');
  }

  // --- moving ---------------------------------------------------------------------

  let poll = null;
  async function look() {
    if (at === 'window') {
      apps = await api.apps();
      // The one saved from before may not be open: it stays picked.
      if (!ui.target && main.target) ui.target = { ...main.target };
    } else if (at === 'anki') await lookAtAnki();
    else main = await api.state();
    draw();
  }

  function go(to) {
    at = to;
    ui.tried = false;
    clearInterval(poll);
    poll = null;
    if (POLL_MS[at]) {
      look();
      poll = setInterval(look, POLL_MS[at]);
    }
    draw();
  }

  /** The first step with something left to do; the first of all if none has. */
  function first() {
    if (!main.screenRecording) return haveAny() && main.target ? 'lost' : 'access';
    if (!haveAny()) return 'dict';
    return main.target ? 'access' : 'window';
  }

  // --- Anki -----------------------------------------------------------------------

  async function lookAtAnki() {
    anki = await api.anki();
    const adding = ui.ankiBusy === 'Adding…';
    if (anki.answers && ui.ankiGo && !anki.model && !ui.ankiError && !adding) await addLapis();
    if (anki.answers) {
      if (ui.ankiBusy !== 'Adding…') ui.ankiBusy = '';
      if (!anki.decks.includes(ui.deck)) {
        ui.deck = anki.decks.includes(main.anki.deck) ? main.anki.deck
          : anki.decks.find((d) => d !== 'Default') || anki.decks[0];
      }
    } else if (ui.ankiBusy === 'Opening Anki…' && Date.now() - ui.ankiSince > ANKI_START_MS) {
      ui.ankiBusy = '';
    }
  }

  async function addLapis() {
    ui.ankiBusy = 'Adding…';
    draw();
    const r = await api.ankiInstall();
    ui.ankiBusy = '';
    if (r.ok) anki = await api.anki();
    else ui.ankiError = 'Couldn’t download it';
  }

  function opening() {
    ui.ankiBusy = 'Opening Anki…';
    ui.ankiSince = Date.now();
  }

  // --- what the buttons do ----------------------------------------------------------

  function fetchOne(id) {
    const name = id === 'base' ? 'Jitendex' : 'Extras';
    main.jobs[name] = { phase: 'queued' };
    api.download(id === 'base' ? ['jitendex'] : extras().map((c) => c.id));
  }

  const ACT = {
    allow() { ui.asked = true; api.allow(); },
    reopen() { api.reopen(); },
    back() { go(ORDER[ORDER.indexOf(at) - 1]); },
    async next() {
      if (at === 'window' && !sameApp(ui.target, main.target)) {
        const { bundle, app } = ui.target;
        const target = { bundle: bundle || null, app: bundle ? null : app,
                         windowId: null, label: app };
        await api.saveTarget(target);
        main.target = target;
      }
      if (at === 'anki' && ankiReady()) api.saveAnki({ enabled: true, deck: ui.deck });
      go(ORDER[ORDER.indexOf(at) + 1]);
    },
    // No window yet: setup stops opening by itself for it, and the menu offers it.
    later() {
      api.windowLater().catch(() => {});
      go('anki');
    },
    done() { api.close(); },
    base() { fetchOne('base'); },
    extra() { fetchOne('extra'); },
    download() {
      ui.note = '';
      if (ui.base && !have('Jitendex')) fetchOne('base');
      if (ui.extra && !haveExtras()) fetchOne('extra');
    },
    async own() {
      ui.note = '';
      const r = await api.importOwn();
      if (r.failed && r.failed.length) ui.note = 'That isn’t a Yomitan dictionary.';
      // Their own is enough to go on with: Jitendex is an offer again.
      if (r.ok) ui.base = false;
      main = await api.state();
    },
    'anki-get'() { api.ankiGet(); },
    async 'anki-setup'() {
      Object.assign(ui, { ankiGo: true, ankiError: '', ankiBusy: 'Adding…' });
      if (anki.answers) { await addLapis(); return; }
      draw();
      const r = await api.ankiPrepare();
      ui.ankiBusy = '';
      if (!r.ok) ui.ankiError = 'Couldn’t download it';
      else if (!r.restart) opening();
      anki = await api.anki();
    },
    async 'anki-restart'() {
      ui.ankiGo = true;
      opening();
      draw();
      const r = await api.ankiRestart();
      if (!r.ok) ui.ankiBusy = '';
      ui.ankiSince = Date.now();
    },
  };

  step.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]'), pick = e.target.closest('[data-app]');
    if (act) await ACT[act.dataset.act]();
    else if (pick) ui.target = apps[Number(pick.dataset.app)];
    else return;
    draw();
  });
  step.addEventListener('change', (e) => {
    if (e.target.dataset.check) ui[e.target.dataset.check] = e.target.checked;
    else if ('deck' in e.target.dataset) ui.deck = e.target.value;
    draw();
  });

  api.onProgress(async (p) => {
    if (!main) return;
    main.jobs[p.job] = p;
    if (p.phase === 'done') main = await api.state();
    draw();
  });
  api.onChanged(async () => { main = await api.state(); draw(); });

  // --- trying it --------------------------------------------------------------------

  let pointer = null;
  const held = (e) => main && (main.trigger.mode === 'hover' || e[FLAG[main.trigger.modifier]]);

  async function tryWord(e) {
    page.press(main && main.trigger.mode === 'hold' && held(e));
    if (at !== 'finish' || !haveAny() || !held(e) || !pointer) return;
    const word = page.wordAt(pointer.x, pointer.y);
    if (!word || word === page.shown()) return;
    if (!await page.open(word) || ui.tried) return;
    // Long enough to see it open before the step moves on.
    setTimeout(() => { if (at === 'finish') { ui.tried = true; draw(); } }, 900);
  }
  window.addEventListener('pointermove', (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    tryWord(e);
  });
  window.addEventListener('keydown', tryWord);
  window.addEventListener('keyup', tryWord);
  window.addEventListener('blur', () => page.press(false));

  api.state().then((s) => {
    main = s;
    // With a dictionary already here, nothing is picked for them.
    if (haveAny()) ui.base = false;
    go(first());
  });
})();
