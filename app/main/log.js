// Mirrors the console to a file, since a Spotlight launch has no terminal.
// Requiring this module installs the hooks.

const fs = require('fs');
const path = require('path');
const { LOG_FILE: LOG } = require('../paths.js');

// Only Electron mirrors; plain node is the unit tests.
const MIRROR = !!process.versions.electron;

// Past this the log rotates to <log>.1, so the pair stays under twice this.
const MAX_BYTES = 10 * 1024 * 1024;
let size = null;

/** Appends a line; a failing log never takes the app down. */
function write(line) {
  if (!MIRROR) return;
  try {
    if (size === null) {
      fs.mkdirSync(path.dirname(LOG), { recursive: true });
      size = fs.statSync(LOG, { throwIfNoEntry: false })?.size || 0;
    }
    if (size > MAX_BYTES) {
      // Counted again from the file: another process may have moved it on.
      size = fs.statSync(LOG, { throwIfNoEntry: false })?.size || 0;
      if (size > MAX_BYTES) {
        size = 0;                        // first, so a failed rename isn't retried per line
        fs.renameSync(LOG, LOG + '.1');
      }
    }
    fs.appendFileSync(LOG, line);
    size += Buffer.byteLength(line);
  } catch { /* /tmp full, or read-only */ }
}

// The unhooked console.log, so logf lines aren't written twice.
const print = console.log;

function logf(...a) {
  write(`[${new Date().toISOString()}] ${a.join(' ')}\n`);
  print(...a);
}
console.log = ((orig) => (...a) => {
  write(a.join(' ') + '\n');
  orig(...a);
})(console.log);
console.error = ((orig) => (...a) => {
  write('ERR ' + a.join(' ') + '\n');
  orig(...a);
})(console.error);
process.on('uncaughtException', e => logf('UNCAUGHT', e && e.stack || e));
process.on('unhandledRejection', e => logf('UNHANDLED', e && e.stack || e));
process.on('exit', c => logf('process exit code=' + c));

module.exports = { LOG, logf };
