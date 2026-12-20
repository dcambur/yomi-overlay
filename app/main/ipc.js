// Everything the renderer can ask the main process to do. Payloads are checked
// to catch renderer bugs early; rejections are logged once per channel.

const { ipcMain } = require('electron');
const { logf } = require('./log.js');
const cfg = require('./config.js');
const { lookup, kanji, MAX_CARDS } = require('./lookup.js');
const { listApps } = require('./window-list.js');
const dictionaries = require('./dictionaries.js');
const strokes = require('./strokes.js');
const { createQueue } = require('./job-queue.js');
const media = require('./media.js');
const lookupModule = require('./lookup.js');
const { openSettings, closeSettings, sendSettings } = require('./settings-window.js');
const { sendSetup } = require('./setup-window.js');
const { registerSetup } = require('./setup-ipc.js');

// Guards against a runaway payload; lookup itself scans at most 12 glyphs.
const MAX_GLYPHS = 256;
const MAX_TEXT = 512;

const complained = new Set();
function reject(channel, why) {
  if (complained.has(channel)) return null;
  complained.add(channel);
  logf(`[ipc] ${channel}: ignoring a malformed payload — ${why}`);
  return null;
}

const isStr = (v, max) => typeof v === 'string' && v.length <= max;
const isChar = (value) => isStr(value, 4) && Array.from(value).length === 1;

/** The glyph array the renderer sends, or a plain string. */
function validGlyphs(v) {
  if (isStr(v, MAX_TEXT)) return true;
  return Array.isArray(v) && v.length > 0 && v.length <= MAX_GLYPHS &&
         v.every((g) => isStr(g, 8));
}

// Definitions are renderer-built HTML for the user's own collection, so only
// their size is bounded.
const MAX_FIELD = 256 * 1024;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
function validNote(n) {
  if (!n || typeof n !== 'object') return false;
  if (!isStr(n.expression, 64) || !n.expression) return false;
  if (n.reading != null && !isStr(n.reading, 64)) return false;
  if (n.sentence != null && !isStr(n.sentence, 8192)) return false;
  if (n.glossary != null && !isStr(n.glossary, MAX_FIELD)) return false;
  if (n.mainDefinition != null && !isStr(n.mainDefinition, MAX_FIELD)) return false;
  const shortList = (v, ok) => Array.isArray(v) && v.length <= 8 && v.every(ok);
  if (n.pitch != null && !shortList(n.pitch, Number.isInteger)) return false;
  if (n.freq != null &&
      !shortList(n.freq, (f) => f && isStr(f.source, 64) && finite(f.value))) return false;
  if (n.region != null) {
    const r = n.region;
    if (!r || typeof r !== 'object' || ![r.x, r.y, r.w, r.h].every(finite)) return false;
    if (!(r.w > 0 && r.h > 0 && r.w < 8000 && r.h < 8000)) return false;
  }
  return true;
}

function register({ overlayWindow, ocrChild, eventsChild, tray, anki }) {
  ipcMain.handle('lookup', (_e, text, hint) => {
    if (!validGlyphs(text)) return reject('lookup', 'text is not a glyph array');
    if (hint != null && !isStr(hint, MAX_TEXT)) return reject('lookup', 'bad hint');
    try { return lookup(text, 12, hint ?? null); } catch { return null; }
  });

  ipcMain.handle('kanji', (_e, ch) => {
    if (!isChar(ch)) return reject('kanji', 'not a character');
    try { return kanji(ch); } catch { return []; }
  });
  ipcMain.handle('strokes', (_e, ch) => {
    if (!isChar(ch)) return reject('strokes', 'not a character');
    if (!cfg.strokesShown()) return null;
    try { return strokes.strokes(ch); } catch { return null; }
  });

  ipcMain.on('set-interactive', (_e, want) => overlayWindow.setInteractive(!!want));

  ipcMain.handle('cfg:get', () => {
    // Re-read: the index can be rebuilt outside this process.
    cfg.refreshDictionaries();
    return cfg.load();
  });
  ipcMain.handle('cfg:windows', () => listApps());

  ipcMain.handle('cfg:save', (_e, next) => {
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      reject('cfg:save', 'not an object');
      return cfg.load();
    }
    cfg.save(next);
    tray.refresh();
    // Retarget: drop the stale glyph layer, then restart capture.
    overlayWindow.reset();
    ocrChild.restart();
    return cfg.load();
  });

  // Applies live; only a modifier change restarts the events child, whose argv
  // holds it.
  ipcMain.handle('cfg:trigger', (_e, next) => {
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      reject('cfg:trigger', 'not an object');
      return cfg.load();
    }
    const before = cfg.trigger();
    cfg.save({ trigger: next });
    tray.refresh();
    overlayWindow.sendTrigger();
    if (cfg.trigger().modifier !== before.modifier) eventsChild.restart();
    return cfg.load();
  });

  ipcMain.handle('cfg:view', (_e, next) => {
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      reject('cfg:view', 'not an object');
      return cfg.load();
    }
    cfg.save({ images: !!next.images });
    overlayWindow.sendTrigger();
    return cfg.load();
  });

  // Not cfg:save, which restarts capture. lookup.js re-reads the order per
  // lookup, so saving the file is enough.
  ipcMain.handle('cfg:dictionaries', (_e, list) => {
    if (!Array.isArray(list)) {
      reject('cfg:dictionaries', 'not an array');
      return cfg.load();
    }
    cfg.save({ dictionaries: list });
    return cfg.load();
  });

  // --- Anki -------------------------------------------------------------
  ipcMain.handle('cfg:anki', (_e, next) => {
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      reject('cfg:anki', 'not an object');
      return cfg.load();
    }
    cfg.save({ anki: next });
    overlayWindow.sendTrigger();
    return cfg.load();
  });
  ipcMain.handle('anki:status', () => anki.status());

  ipcMain.handle('anki:find', (_e, words) => {
    if (!Array.isArray(words) || !words.length || words.length > MAX_CARDS
        || !words.every((w) => isStr(w, 64) && w)) {
      return reject('anki:find', 'not a list of words');
    }
    return anki.find(words);
  });
  ipcMain.handle('anki:add', (_e, note) => {
    if (!validNote(note)) return reject('anki:add', 'not a note');
    return anki.add(note);
  });
  ipcMain.handle('anki:remove', (_e, noteId) => {
    if (!(Number.isSafeInteger(noteId) && noteId > 0)) {
      return reject('anki:remove', 'not a note id');
    }
    return anki.remove(noteId);
  });
  ipcMain.handle('anki:install', () => anki.installLapis());
  // A card mark that cannot make a card opens the tab that fixes it.
  ipcMain.on('settings:open', (_e, tab) => {
    if (tab !== 'anki') return reject('settings:open', 'unknown tab');
    openSettings(tab);
  });

  // --- dictionaries ---------------------------------------------------
  const { dialog } = require('electron');

  // Serialized, since every job writes one index. Progress is kept for a window
  // opened mid-job.
  const jobs = new Map();
  const enqueue = createQueue((p) => {
    if (p.phase === 'done') jobs.delete(p.job); else jobs.set(p.job, p);
    sendSettings('dict:progress', p);
    sendSetup('dict:progress', p);
  });

  async function rebuildAndReopen(what, report = () => {}) {
    report({ phase: 'indexing', name: what });
    const result = await dictionaries.rebuildAsync((p) => {
      report({ phase: 'indexing', name: p.name, done: p.done, total: p.total });
    });
    // Drop open handles to the old index and archives.
    lookupModule.close();
    cfg.refreshDictionaries();
    media.forget();
    report({ phase: 'done', labels: result.labels });
    return result;
  }

  ipcMain.handle('dict:catalogue', () => dictionaries.catalogue());
  ipcMain.handle('dict:installed', () => dictionaries.installed());

  ipcMain.handle('dict:download', async (_e, id) => {
    if (!isStr(id, 64)) return reject('dict:download', 'bad id');
    const entry = dictionaries.catalogue().find((c) => c.id === id);
    return enqueue(entry ? entry.label : id, async (report) => {
      try {
        const got = await dictionaries.download(id, (p) => {
          report({ phase: 'downloading', ...p });
        });
        await rebuildAndReopen(got.file, report);
        return { ok: true, file: got.file };
      } catch (e) {
        logf('[dict] download failed: ' + e.message);
        report({ phase: 'error', message: e.message });
        return { ok: false, error: e.message };
      }
    });
  });

  /** Several catalogue entries as one job: one progress bar, one index build. */
  // Setup's Extras also brings stroke order, which is a file of its own, not a dictionary.
  const fetchDictionaries = (job, ids, { withStrokes = false } = {}) =>
    enqueue(job, async (report) => {
      const mb = (id) => dictionaries.CATALOGUE.find((c) => c.id === id).mb;
      const strokesWanted = withStrokes && !strokes.available();
      const total = ids.reduce((sum, id) => sum + mb(id), 0) + (strokesWanted ? strokes.MB : 0);
      let before = 0, added = false, failure = null;
      report({ phase: 'downloading', got: 0, total });
      try {
        // Trying again keeps what a download that failed half-way had finished.
        const have = new Set(dictionaries.catalogue().filter((c) => c.installed)
          .map((c) => c.id));
        for (const id of ids) {
          const progress = (p) => report({
            phase: 'downloading', total,
            got: before + mb(id) * (p.total ? p.got / p.total : 0),
          });
          if (!have.has(id)) { await dictionaries.download(id, progress); added = true; }
          before += mb(id);
        }
        if (strokesWanted) {
          await strokes.download((p) => report({
            phase: 'downloading', total,
            got: before + strokes.MB * (p.total ? p.got / p.total : 0),
          }));
        }
      } catch (e) { failure = e; }
      // Index whatever did arrive, as an import does.
      try {
        if (added || !failure) await rebuildAndReopen(job, report);
      } catch (e) { failure = failure || e; }
      if (!failure) return;
      logf(`[dict] ${job} failed: ${failure.message}`);
      report({ phase: 'error', message: failure.message });
    });
  registerSetup({ anki, jobs, fetchDictionaries });

  // Stroke order is listed like a dictionary but has no index: only its own file changes.
  const STROKES_JOB = strokes.LABEL;
  ipcMain.handle('strokes:status', () => ({
    installed: strokes.available(), mb: strokes.MB, credit: strokes.CREDIT,
    label: strokes.LABEL,
  }));
  ipcMain.handle('strokes:download', () => enqueue(STROKES_JOB, async (report) => {
    try {
      const onProgress = (progress) => report({ phase: 'downloading', ...progress });
      const count = await strokes.download(onProgress);
      cfg.refreshDictionaries();
      report({ phase: 'done', labels: [STROKES_JOB] });
      return { ok: true, count };
    } catch (e) {
      logf('[strokes] download failed: ' + e.message);
      report({ phase: 'error', message: e.message });
      return { ok: false, error: e.message };
    }
  }));
  ipcMain.handle('strokes:remove', () => {
    try { strokes.remove(); cfg.refreshDictionaries(); return { ok: true }; }
    catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('dict:import', async (_e, job) => {
    const picked = await dialog.showOpenDialog({
      title: 'Import a Yomitan dictionary',
      filters: [{ name: 'Yomitan dictionary', extensions: ['zip'] }],
      properties: ['openFile', 'multiSelections'],
    });
    if (picked.canceled || !picked.filePaths.length) return { ok: false, cancelled: true };
    // The dialog opens before queueing; only the copy and rebuild wait.
    return enqueue(isStr(job, 64) ? job : 'import:1', async (report) => {
      const { added, failed } = dictionaries.importFiles(picked.filePaths);
      for (const f of failed) logf(`[dict] import failed: ${f.file}: ${f.error}`);
      // Index whatever did land, even if something else failed.
      if (added.length) {
        try {
          await rebuildAndReopen(added.map((a) => a.file).join(', '), report);
        } catch (e) {
          logf('[dict] import build failed: ' + e.message);
          report({ phase: 'error', message: e.message });
          return { ok: false, added, failed, error: e.message };
        }
      }
      if (failed.length) {
        const names = failed.map((f) => f.file).join(', ');
        const why = failed[0].error;
        report({ phase: 'error', message: `${names}: ${why}` });
        return { ok: added.length > 0, added, failed, error: `${names}: ${why}` };
      }
      return { ok: true, added };
    }, { names: dictionaries.namesOf(picked.filePaths) });
  });

  ipcMain.handle('dict:remove', async (_e, file) => {
    if (!isStr(file, 256)) return reject('dict:remove', 'bad file');
    // Get the label before deleting: it may come from the archive's own title.
    const entry = dictionaries.installed().find((d) => d.file === file);
    if (!entry) return { ok: false, error: `no such dictionary: ${file}` };
    const label = dictionaries.labelOf(file, entry.kind, entry.name);
    return enqueue(label, async (report) => {
      try { dictionaries.remove(file); }
      catch (e) { return { ok: false, error: e.message }; }

      // Pruning takes ~2.6s against ~80s for a rebuild; old indexes without
      // dict columns fall back to the rebuild.
      let result;
      try {
        result = await dictionaries.pruneAsync(label, report);
      } catch (e) {
        logf('[dict] prune failed, rebuilding: ' + e.message);
        result = { pruned: false };
      }
      if (!result.pruned) {
        try {
          await rebuildAndReopen(file, report);
        } catch (e) {
          logf('[dict] rebuild after remove failed: ' + e.message);
          report({ phase: 'error', message: e.message });
          return { ok: false, error: e.message };
        }
        return { ok: true, rebuilt: true };
      }
      const { labels } = result;       // the worker wrote the manifest
      lookupModule.close();
      cfg.refreshDictionaries();
      media.forget();
      report({ phase: 'done', labels });
      return { ok: true };
    });
  });

  ipcMain.on('cfg:close', () => closeSettings());
}

module.exports = { register, validNote };
