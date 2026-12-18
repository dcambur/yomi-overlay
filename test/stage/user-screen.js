// Watches the user's screen during a lane: our windows on a real display or our
// taking focus fail the lane; a Space switch is only reported (the user may do it).

const { screen } = require('electron');
const { execFile } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const { OCR_BIN } = require(path.join(ROOT, 'app', 'paths.js'));

// Every window a test opens is an Electron's: the stage's and the app's.
const OURS = 'com.github.Electron';
const SAMPLE_MS = 500;

const FRONT = ['-c', 'lsappinfo info -only bundleid "$(lsappinfo front)"'];
// The guard running now, so a test can say it is about to take focus.
let current = null;

const run = (bin, args) => new Promise((resolve) =>
  execFile(bin, args, { timeout: 3000 }, (e, out) => resolve(e ? null : String(out))));

/** Watch until stop(); `stage` is the invisible display, which is ours. */
function guardUserScreen(stage) {
  // Theirs: every display but the stage. A window counts as on one only past a
  // sliver: the panel can overlap the user's display by a point or two.
  const known = new Set(screen.getAllDisplays().map((d) => d.id));
  const theirDisplays = () => screen.getAllDisplays()
    .filter((d) => d.id !== stage.id && known.has(d.id)).map((d) => d.bounds);
  const span = (a, al, b, bl) => Math.max(0, Math.min(a + al, b + bl) - Math.max(a, b));
  const overlap = (w, b) =>
    span(w.x, w.width, b.x, b.width) * span(w.y, w.height, b.y, b.height);
  const onTheirs = (w) => theirDisplays().some((b) => overlap(w, b) > 16);
  const seen = { ours: [], focus: [], left: [], declared: [], locked: null };
  let before = null;
  let busy = false;
  let expecting = null;          // what a test said it is taking focus for
  let userFront = null;          // the user's frontmost app, last seen
  async function sample() {
    if (busy) return;
    busy = true;
    try {
      const list = await run(OCR_BIN, ['--list-all']);
      const front = await run('/bin/sh', FRONT);
      if (!list) return;
      const all = JSON.parse(list);
      if (!seen.locked && isLocked(all)) seen.locked = new Date().toISOString();
      const shown = all.filter((w) => w.onScreen && onTheirs(w));
      for (const w of shown.filter((x) => x.bundle === OURS)) {
        seen.ours.push(`${w.id} "${w.title}" at ${w.x},${w.y} ${w.width}x${w.height}`);
      }
      if (front && front.includes(OURS)) {
        if (expecting) expecting.samples++;
        else seen.focus.push(new Date().toISOString());
      } else if (front) {
        // macOS 15 prints "CFBundleIdentifier"="id", 26 and later bundleID="id".
        userFront = (front.match(/="([^"]+)"/) || [])[1] || userFront;
      }
      const theirs = new Map(shown.filter((w) => w.bundle !== OURS).map((w) => [w.id, w.app]));
      if (before && before.size && ![...before.keys()].some((id) => theirs.has(id))) {
        const apps = [...new Set(before.values())].join(', ');
        seen.left.push({ at: new Date().toISOString(), ids: [...before.keys()], apps });
      }
      before = theirs;
    } finally { busy = false; }
  }
  const timer = setInterval(sample, SAMPLE_MS);
  sample();
  current = {
    /** A test that must take focus says so, for how long, and gives it back. */
    async takingFocus(why, fn) {
      expecting = { why, samples: 0, t0: Date.now() };
      try { return await fn(); } finally {
        const back = await run('/bin/sh', FRONT);
        if (back && back.includes(OURS) && userFront) {
          const activate = `tell application id "${userFront}" to activate`;
          await run('/usr/bin/osascript', ['-e', activate]);
        }
        // Declared until focus is really back: activation lands a moment late.
        const until = Date.now() + 2000;
        for (;;) {
          const f = await run('/bin/sh', FRONT);
          if (!f || !f.includes(OURS) || Date.now() > until) break;
          await new Promise((r) => setTimeout(r, 100));
        }
        const e = expecting;
        expecting = null;
        seen.declared.push(`${e.why}: ${((Date.now() - e.t0) / 1000).toFixed(1)} s`
                           + (userFront ? `, then given back to ${userFront}` : ''));
      }
    },
  };
  return {
    /** What was seen: `ours` and `focus` fail a lane; `left` is for a note. */
    stop() {
      clearInterval(timer);
      current = null;
      // Back by the last sample: an app switch or redraw, not a lasting Space switch.
      const now = before || new Map();
      const left = seen.left.map((l) => `${l.at}: ${l.apps} left the screen`
        + (l.ids.some((id) => now.has(id)) ? ', and came back' : ''));
      return { ours: [...new Set(seen.ours)], focus: seen.focus, left,
               declared: seen.declared, locked: seen.locked };
    },
  };
}

/**
 * Whether the screen is locked (the login window lists on-screen windows the size
 * of every display). Locked, nothing composites as a lane expects.
 */
const isLocked = (windows) => windows.some((w) => w.bundle === 'com.apple.loginwindow'
  && w.onScreen && w.width >= 1000 && w.height >= 600);

/** Run `fn`, which must take focus (a real fullscreen does), and give it back. */
function takingFocus(why, fn) {
  return current ? current.takingFocus(why, fn) : fn();
}

module.exports = { guardUserScreen, takingFocus, isLocked };
