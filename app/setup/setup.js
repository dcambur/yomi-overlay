// Setup's steps. State (permission, dictionaries, Anki) comes from main; this
// file keeps only the current step and what the user ticked.
(() => {
  const api = window.setup, page = window.page;
  const step = document.getElementById('step');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const ORDER = ['access', 'dict', 'window', 'anki', 'finish'];
  const KEYS = { shift: ['⇧', 'Shift'], control: ['⌃', 'Control'],
                 option: ['⌥', 'Option'], command: ['⌘', 'Command'] };
  const FLAG = { shift: 'shiftKey', control: 'ctrlKey', option: 'altKey', command: 'metaKey' };
  // Poll interval per step for state that changes outside the app.
  const POLL_MS = { access: 1500, lost: 1500, window: 2000, anki: 2000 };
  // Anki starts in a few seconds; past this it is waiting for its user.
  const ANKI_START_MS = 30000;
  // On first run Anki asks for a language first.
  const ANKI_FIRST_MS = 600000;

  let at = null;                 // the step shown
  let main = null;               // setup:state, as last answered
  let anki = null;               // setup:anki, as last answered
  let apps = null;               // the open apps
  const ui = {
    asked: false,                // Screen Recording was asked for
    base: true, extra: false,    // what is ticked
    picked: false,               // they changed a tick themselves
    note: '',                    // why an import did not work
    target: null,                // the app picked
    ankiBusy: '', ankiError: '', ankiGo: false, ankiUntil: 0, ankiFirst: false,
    ankiMissing: false,          // it is Anki itself that ankiError is about
    deck: null,
    tried: false,                // a word was looked up
  };

  // --- what is true -------------------------------------------------------------

  const have = (label) => main.dictionaries.includes(label);
  const extras = () => main.catalogue.filter((c) => c.id !== 'jitendex');
  // Stroke order comes with Extras. Missing from the state, it is not asked for.
  const strokesMissing = () => !!main.strokes && !main.strokes.installed;
  const haveExtras = () => extras().every((c) => have(c.label)) && !strokesMissing();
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
  /** Bar progress; download and indexing share one bar. */
  function share(name) {
    if (name === 'Anki') return anki && anki.getting ? part(anki.getting) : 0;
    const j = job(name);
    if (!j) return 0;
    if (name === 'import') return j.phase === 'indexing' ? part(j) : 0;
    return j.phase === 'indexing' ? 0.6 + part(j) * 0.4 : part(j) * 0.6;
  }
  const JOB = { base: 'Jitendex', extra: 'Extras' };
  const done = (id) => (id === 'base' ? have('Jitendex') : haveExtras());
  /** What Download fetches: ticked, not installed, not already queued. */
  const wanted = () => Object.keys(JOB).filter((id) => ui[id] && !done(id) && !job(JOB[id]));
  /** One dictionary by its name, several by how many and which. */
  const named = (names) => (names.length > 1
    ? { title: `${names.length} dictionaries`, sub: names.join(', ') }
    : { title: names[0] || 'Your dictionary', sub: '' });
  const ankiReady = () => !!anki && anki.answers && anki.model;
  const sameApp = (a, b) => {
    if (!a || !b) return false;
    if (a.front || b.front) return !!a.front === !!b.front;
    return a.bundle ? a.bundle === b.bundle : a.app === b.app;
  };
  const FRONT = {
    front: true, bundle: null, app: null, windowId: null, label: 'Active window',
  };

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
  const bar = (name) => '<span class="prog" role="progressbar"'
    + ` aria-label="${esc(name)}" data-job="${esc(name)}"><i></i></span>`;
  const row = (title, sub, end, { bad, full } = {}) =>
    `<li class="row${full ? ' full' : ''}"><span class="txt"><b>${esc(title)}</b>`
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
  // macOS offers to quit the app after the grant; it doesn't need to.
  const reopen = () => (!ui.asked ? ''
    : '<p class="hint">If macOS offers to quit the app, choose Later.</p>'
      + (main.screenRecording ? '' : plain('reopen', 'Already on? Reopen the app')));

  /** A dictionary row: a checkbox, its progress, or done. */
  function dictionaryRow({ id, title, sub, mb }) {
    const name = JOB[id], j = job(name);
    if (done(id)) return row(title, sub, tick(id));
    if (j && j.phase === 'error') {
      return row(title, jobText(j), btn(id, 'Try again'), { bad: true });
    }
    if (busy(j)) {
      if (j.phase === 'queued') return row(title, sub, num('Waiting…'));
      return row(title, j.phase === 'indexing' ? 'Preparing…' : 'Downloading…', bar(name));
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
      const base = { id: 'base', title: 'Jitendex', sub: 'Japanese to English',
                     mb: size(main.catalogue.slice(0, 1)) };
      const more = { id: 'extra', title: 'Extras',
                     sub: 'Names, kanji, stroke order and word frequency',
                     mb: size(extras()) + (strokesMissing() ? main.strokes.mb : 0) };
      const get = wanted();
      const mb = [base, more].reduce((sum, d) => sum + (get.includes(d.id) ? d.mb : 0), 0);
      const started = [JOB.base, JOB.extra, 'import'].some((name) => busy(job(name)));
      const forward = mb ? btn('download', `Download ${mb} MB`, { primary: true })
        : btn('next', 'Continue', { primary: true, off: started || !haveAny() });
      const list = [];
      if (mine.length) {
        list.push(row(named(mine).title, named(mine).sub, tick('own'), { full: true }));
      }
      const adding = job('import');
      if (busy(adding)) {
        const { title, sub } = named(adding.names || []);
        list.push(row(title, sub || 'Preparing…',
                      adding.phase === 'queued' ? num('Waiting…') : bar('import'),
                      { full: true }));
      }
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
      const front = '<li><button type="button" class="pick row" data-app="front"'
        + ` aria-pressed="${sameApp(FRONT, ui.target)}"><span class="front-icon"></span>`
        + '<span class="txt"><b>Active window</b>'
        + '<small>Whichever window is in front, in any app</small></span></button></li>';
      // With no app open, Active window still works; the hint says how to pick one.
      const list = !apps ? '' : `<ul class="rows picks">${front}${apps.map(item).join('')}</ul>`
        + (apps.length ? '' : '<div class="empty">Open the app you read in</div>');
      return { h: 'Choose a window', body: list,
               foot: BACK + GAP + (ui.target ? btn('next', 'Continue', { primary: true })
                 : btn('later', 'Skip')) };
    },

    anki() {
      const skip = btn('next', 'Skip');
      // Locked while setup is at work; waiting for Anki's own window is not that.
      const wait = btn('next', 'Skip', { off: true });
      const view = (body, foot, sub) =>
        ({ h: 'Save words to Anki', sub, body, foot: BACK + GAP + foot });
      const LAPIS = row('Lapis cards', 'The card layout');
      const CONNECT = 'Lets the app add cards';
      const connect = (sub, end, o) => row('AnkiConnect', sub, end, o);
      if (!anki) return view('', skip);
      if (ankiReady()) {
        const option = (d) =>
          `<option${d === ui.deck ? ' selected' : ''}>${esc(d)}</option>`;
        const choice = anki.decks.length < 2 ? ''
          : '<li><label class="row"><span class="txt"><b>Deck</b></span><select data-deck>'
            + `${anki.decks.map(option).join('')}</select></label></li>`;
        return view(rows(connect('', tick('connect')), row('Lapis cards', '', tick('lapis')),
                         choice), btn('next', 'Continue', { primary: true }));
      }
      if (!anki.installed && !anki.answers) {
        const rest = [connect(CONNECT), LAPIS];
        if (anki.getting) {
          const early = anki.getting.phase === 'downloading';
          return view(rows(row('Anki', early ? 'Downloading…' : 'Installing…', bar('Anki')),
                           ...rest), early ? btn('anki-cancel', 'Cancel') : wait);
        }
        if (ui.ankiError) {
          const again = btn('anki-setup', 'Try again', { primary: true });
          return view(rows(row('Anki', 'Couldn’t install it', again, { bad: true }), ...rest)
                      + plain('anki-get', 'Download it yourself'), skip);
        }
        return view(rows(row('Anki', 'The flashcard app', num(`${anki.mb} MB`)), ...rest),
                    skip + btn('anki-setup', 'Set up', { primary: true }), 'Optional');
      }
      const app = row('Anki', '', tick('anki'));
      if (ui.ankiBusy) {
        const now = num(ui.ankiBusy);
        const opened = ui.ankiFirst && anki.running && !anki.answers
          ? row('Anki', 'Choose a language in its window', tick('anki')) : app;
        return view(rows(opened, connect(CONNECT, anki.answers ? tick('connect') : now),
                         row('Lapis cards', 'The card layout', anki.answers ? now : '')),
                    ui.ankiBusy === 'Adding…' ? wait : skip);
      }
      if (ui.ankiError && !ui.ankiMissing) {
        const again = btn('anki-setup', 'Try again', { primary: true });
        return view(anki.answers
          ? rows(app, connect(CONNECT, tick('connect')),
                 row('Lapis cards', ui.ankiError, again, { bad: true }))
          : rows(app, connect(ui.ankiError, again, { bad: true }), LAPIS), skip);
      }
      // The add-on is installed but Anki does not answer yet.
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

    // Shown when the permission is revoked after setup.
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
  const focusKey = (el) => (el.matches(KEYED) ? Object.entries(el.dataset)[0] : null);

  let reached = 0;               // the steps before this one are done, or were skipped
  const mark = (k, i) => (k === i && !ui.tried ? 'on' : k < reached || k === i ? 'done' : '');

  function draw() {
    if (!main) return;
    const v = VIEW[at](), i = ORDER.indexOf(at);
    const dots = i < 0 ? '' : `<ol class="dots" aria-label="Step ${i + 1} of ${ORDER.length}">`
      + ORDER.map((_, k) => `<li class="${mark(k, i)}"></li>`).join('') + '</ol>';
    const html = `${dots}<h1 tabindex="-1">${v.h}</h1>`
      + (v.sub ? `<p class="sub">${esc(v.sub)}</p>` : '')
      + `<div class="body">${v.body}</div><div class="foot">${v.foot}</div>`;
    const same = html.replace(/ok new"/g, 'ok"');
    const here = at + ui.tried;
    if (same !== drawn) {
      const focused = step.contains(document.activeElement);
      const kept = focused && focusKey(document.activeElement);
      const scroll = step.querySelector('.body') ? step.querySelector('.body').scrollTop : 0;
      step.innerHTML = html;
      const moved = here !== drawnAt;
      step.classList.toggle('in', moved);
      if (moved && drawnAt) step.querySelector('h1').focus({ preventScroll: true });
      if (!moved) {
        step.querySelector('.body').scrollTop = scroll;
        const again = kept && [...step.querySelectorAll(`[data-${kept[0]}]`)]
          .find((el) => el.dataset[kept[0]] === kept[1] && !el.disabled);
        if (focused) (again || step.querySelector('h1')).focus({ preventScroll: true });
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
      const p = share(el.dataset.job);
      el.style.setProperty('--p', p.toFixed(3));
      el.setAttribute('aria-valuenow', Math.round(p * 100));
    }
  }

  let stageNow = '', sampled = 0;   // and how many dictionaries its card was looked up in
  function stage() {
    const [sign, name] = KEYS[main.trigger.modifier];
    const ok = main.screenRecording;
    page.light(ok);
    page.images(main.images);
    page.key(ok && main.trigger.mode === 'hold' ? `${sign} ${name.toLowerCase()}` : null);
    page.ring(at === 'window' && !!ui.target);
    // The card beside the page: what the step is about to make possible.
    const card = !ok || (at !== 'dict' && at !== 'anki') ? 'none'
      : !haveAny() ? 'blank' : at === 'anki' && ankiReady() ? 'anki' : 'entry';
    const want = `${card}:${at === 'finish'}`;
    // A new dictionary can have the word the others did not.
    const more = card === 'entry' && main.dictionaries.length !== sampled
      && !window.popupView.visible();
    sampled = main.dictionaries.length;
    if (want === stageNow && !more) return;
    stageNow = want;
    if (card === 'none') page.hide(); else if (card === 'blank') page.blank();
    else page.sample(card === 'anki' ? ui.deck : null);
  }

  // --- moving ---------------------------------------------------------------------

  let poll = null, visit = 0;
  async function look() {
    if (at === 'window') {
      apps = await api.apps();
      // The one saved from before may not be open: it stays picked.
      if (!ui.target && main.target) ui.target = { ...main.target };
    } else if (at === 'anki') await lookAtAnki();
    else main = await api.state();
    draw();
  }

  /** Poll after each answer, so a slow answer is never asked over. */
  async function watch(mine) {
    try { await look(); } finally {
      // Once granted, main reports if the permission goes.
      const settled = (at === 'access' || at === 'lost') && main.screenRecording;
      if (mine === visit && !settled) poll = setTimeout(watch, POLL_MS[at], mine);
    }
  }

  function go(to) {
    at = to;
    reached = Math.max(reached, ORDER.indexOf(to));
    ui.tried = false;
    clearTimeout(poll);
    visit++;
    if (POLL_MS[at]) watch(visit);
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
    const opened = !anki;
    anki = await api.anki();
    // Setup was closed and opened again while Anki was on its way: asked for
    // again, the main process answers with how the one under way ends.
    if (opened && anki.getting) ACT['anki-setup']();
    const adding = ui.ankiBusy === 'Adding…';
    if (anki.answers && ui.ankiGo && !anki.model && !ui.ankiError && !adding) await addLapis();
    if (anki.answers) {
      if (ui.ankiBusy !== 'Adding…') ui.ankiBusy = '';
      if (!anki.decks.includes(ui.deck)) {
        ui.deck = anki.decks.includes(main.anki.deck) ? main.anki.deck
          : anki.decks.find((d) => d !== 'Default') || anki.decks[0];
      }
    } else if (ui.ankiBusy === 'Opening Anki…' && Date.now() > ui.ankiUntil) {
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

  function opening(firstTime) {
    ui.ankiBusy = 'Opening Anki…';
    ui.ankiFirst = !!firstTime;
    ui.ankiUntil = Date.now() + (firstTime ? ANKI_FIRST_MS : ANKI_START_MS);
  }

  // --- what the buttons do ----------------------------------------------------------

  function fetchOne(id) {
    main.jobs[JOB[id]] = { phase: 'queued' };
    api.download(id === 'base' ? ['jitendex'] : extras().map((c) => c.id));
  }

  /** What could not be added, by name: several files can be picked at once. */
  function refused({ ok, cancelled, failed = [] }) {
    const names = failed.map((f) => f.file).join(', ');
    if (!failed.length) return ok || cancelled ? '' : 'Couldn’t add it.';
    return failed.length > 1 ? `These aren’t Yomitan dictionaries: ${names}`
      : `${names} isn’t a Yomitan dictionary.`;
  }

  const ACT = {
    allow() { ui.asked = true; api.allow(); },
    reopen() { api.reopen(); },
    back() { go(ORDER[ORDER.indexOf(at) - 1]); },
    async next() {
      const from = at;
      if (at === 'window' && !sameApp(ui.target, main.target)) {
        const { bundle, app } = ui.target;
        const target = ui.target.front
          ? FRONT
          : { bundle: bundle || null, app: bundle ? null : app, windowId: null, label: app };
        await api.saveTarget(target);
        main.target = target;
      }
      if (at === 'anki' && ankiReady()) api.saveAnki({ enabled: true, deck: ui.deck });
      // Pressed twice, the second finds the step already left.
      if (at === from) go(ORDER[ORDER.indexOf(from) + 1]);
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
      wanted().forEach(fetchOne);
    },
    async own() {
      ui.note = '';
      const r = await api.importOwn();
      ui.note = refused(r);
      main = await api.state();
    },
    'anki-get'() { api.ankiGet(); },
    async 'anki-setup'() {
      Object.assign(ui, { ankiGo: true, ankiError: '', ankiMissing: false,
                          ankiBusy: 'Adding…' });
      if (anki.answers) { await addLapis(); return; }
      if (!anki.installed) anki.getting = anki.getting || { phase: 'downloading' };
      draw();
      const r = await api.ankiPrepare();
      anki = await api.anki();
      ui.ankiBusy = '';
      ui.ankiMissing = !anki.installed;
      if (r.cancelled) ui.ankiGo = false;
      else if (!r.ok) ui.ankiError = 'Couldn’t download it';
      else if (!r.restart) opening(r.first);
    },
    'anki-cancel'() { api.ankiCancel(); },
    async 'anki-restart'() {
      ui.ankiGo = true;
      opening();
      draw();
      const r = await api.ankiRestart();
      if (r.ok) opening(); else ui.ankiBusy = '';
    },
  };

  step.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]'), pick = e.target.closest('[data-app]');
    if (act) await ACT[act.dataset.act]();
    else if (pick) {
      ui.target = pick.dataset.app === 'front' ? FRONT : apps[Number(pick.dataset.app)];
    }
    else return;
    draw();
  });
  step.addEventListener('change', (e) => {
    if (e.target.dataset.check) {
      ui[e.target.dataset.check] = e.target.checked;
      ui.picked = true;
    } else if ('deck' in e.target.dataset) {
      ui.deck = e.target.value;
    }
    draw();
  });

  api.onProgress(async (p) => {
    if (!main) return;
    // Their own is enough to go on with, unless they chose the ticks themselves.
    const fresh = (job(p.job) || {}).phase !== p.phase;
    const imported = p.job === 'import' && p.phase === 'indexing' && fresh;
    if (imported && !ui.picked) ui.base = false;
    main.jobs[p.job] = p;
    if (p.phase === 'done') main = await api.state();
    draw();
  });
  api.onAnkiProgress((p) => {
    if (!anki) return;
    anki.getting = p;
    if (at === 'anki') draw();
  });
  api.onChanged(async () => { main = await api.state(); draw(); });

  // --- trying it --------------------------------------------------------------------

  let pointer = null;

  let dwell = null;

  async function lookUp() {
    if (!main || !main.screenRecording || !haveAny() || !pointer) return;
    if (!await page.lookAt(pointer.x, pointer.y) || at !== 'finish' || ui.tried) return;
    // Long enough to see it open before the step moves on.
    setTimeout(() => { if (at === 'finish') { ui.tried = true; draw(); } }, 900);
  }

  /** Mimic the overlay's trigger on mouse and key events. */
  function tryWord(e) {
    if (!main) return;
    const hover = main.trigger.mode === 'hover';
    const down = !!e[FLAG[main.trigger.modifier]];
    clearTimeout(dwell);
    page.press(!hover && down);
    if (down && !hover) { lookUp(); return; }
    if (e.type !== 'pointermove') return;
    page.leave(pointer.x, pointer.y);
    if (hover) dwell = setTimeout(lookUp, main.trigger.hoverDelayMs);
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
    const start = first();
    // Already set up: unlock every step.
    if (start === 'access' && main.screenRecording) reached = ORDER.length;
    go(start);
  });
})();
