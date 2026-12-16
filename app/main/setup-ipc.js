// What the setup window can ask for. Like ipc.js, payloads are checked here and
// nowhere later; what setup shares with Settings — saving the window, importing
// a file, installing Lapis — stays on ipc.js's own channels.

const { app, ipcMain, shell } = require('electron');
const { OCR_BIN } = require('../paths.js');
const cfg = require('./config.js');
const dictionaries = require('./dictionaries.js');
const { createAnkiApp } = require('./anki-app.js');
const permissions = require('./permissions.js');
const { closeSetup, sendSetup } = require('./setup-window.js');
const { listApps } = require('./window-list.js');

/**
 * `jobs` is what the dictionary queue is doing, by job; `fetchDictionaries(job,
 * ids)` queues downloads that share one index build.
 */
function registerSetup({ anki, jobs, fetchDictionaries, ankiApp }) {
  const desktop = ankiApp || createAnkiApp({
    helper: OCR_BIN, report: (p) => sendSetup('setup:anki-progress', p),
  });

  ipcMain.handle('setup:state', async () => {
    const screenRecording = await permissions.checkScreenRecording();
    cfg.refreshDictionaries();
    const conf = cfg.load();
    return {
      screenRecording,
      trigger: cfg.trigger(),
      target: cfg.targetChosen() ? conf.target : null,
      dictionaries: conf.dictionaries.map((d) => d.name),
      catalogue: dictionaries.CATALOGUE.map(({ id, label, mb }) => ({ id, label, mb })),
      jobs: Object.fromEntries(jobs),
      anki: { enabled: conf.anki.enabled, deck: conf.anki.deck },
      images: conf.images,
    };
  });
  ipcMain.on('setup:allow', () => permissions.requestScreenRecording());
  ipcMain.on('setup:reopen', () => { app.relaunch(); app.quit(); });
  ipcMain.handle('setup:apps', () => listApps());
  ipcMain.handle('setup:window-later', () => { cfg.save({ windowLater: true }); });
  ipcMain.on('setup:close', () => closeSetup());

  ipcMain.handle('setup:dictionaries', (_e, wanted) => {
    if (!Array.isArray(wanted) || wanted.length > 16) return { ok: false };
    const ids = dictionaries.CATALOGUE.map((c) => c.id).filter((id) => wanted.includes(id));
    // Jitendex by itself and first: lookups work from the moment it is indexed,
    // and the rest follow without holding that up.
    const first = ids.filter((id) => id === 'jitendex');
    const rest = ids.filter((id) => id !== 'jitendex');
    if (first.length) fetchDictionaries('Jitendex', first);
    if (rest.length) fetchDictionaries('Extras', rest);
    return { ok: true };
  });

  ipcMain.handle('setup:anki', async () => {
    const [here, answers] = await Promise.all([desktop.status(), anki.status()]);
    return { ...here, ...(answers.running
      ? { answers: true, model: answers.model, decks: answers.decks }
      : { answers: false, refused: answers.reason === 'offline' ? null : answers.error }) };
  });
  ipcMain.on('setup:anki-get', () => shell.openExternal(desktop.downloadPage));
  ipcMain.handle('setup:anki-prepare', () => desktop.prepare());
  ipcMain.on('setup:anki-cancel', () => desktop.cancel());
  ipcMain.handle('setup:anki-restart', () => desktop.restart());
}

module.exports = { registerSetup };
