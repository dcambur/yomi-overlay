// The log file must not grow for as long as the app runs. Only Electron writes
// it, so this plays one, in its own process: log.js takes over the console.

const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');

/** Forty megabytes of log written by an Electron in `dir`, after `before` ran. */
function fill(dir, before = '') {
  execFileSync(process.execPath, ['-e', `
    Object.defineProperty(process, 'versions',
                          { value: { ...process.versions, electron: '0' } });
    const fs = require('fs');
    const { LOG, logf } = require(${JSON.stringify(path.join(ROOT, 'app/main/log.js'))});
    ${before}
    const line = 'x'.repeat(64 * 1024);
    for (let i = 0; i < 640; i++) logf(i, line);
    logf('the last line');
  `], { env: { ...process.env, YOMI_USER_DIR: dir }, stdio: 'ignore' });
  return fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile())
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
}

const inTemp = (fn) => () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yomi-log-'));
  try { fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};

test('the log stops growing, and keeps what was said last', inTemp((dir) => {
  const files = fill(dir);
  const mb = files.reduce((n, f) => n + f.length, 0) / 1048576;
  assert.ok(mb < 25, `${mb.toFixed(0)} MB of log`);
  for (const said of ['] 600 x', '] the last line']) {
    assert.ok(files.some((f) => f.includes(said)), `"${said}" is in no file`);
  }
}));

test('a log that cannot be moved aside is still written', inTemp((dir) => {
  const files = fill(dir, "fs.mkdirSync(LOG + '.1'); fs.writeFileSync(LOG + '.1/x', '');");
  assert.ok(files.some((f) => f.includes('] the last line')), 'it went silent');
}));
