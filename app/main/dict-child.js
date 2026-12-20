// `yomi-dict serve` as a request/reply child: one JSON line each way, matched
// by id. Started on the first request and again after it exits. It exits
// by itself when the app does, since its stdin closes.

const { spawn } = require('child_process');
const { lineSplitter } = require('./ndjson.js');

class DictChild {
  constructor(bin, log = () => {}) {
    this.bin = bin;
    this.log = log;
    this.proc = null;
    // Each child's own unanswered requests: a stopped child's late exit must
    // not fail what was already sent to its successor.
    this.pending = null;
    this.nextId = 1;
    // Counts starts, so a caller can tell a restarted child that has nothing open.
    this.generation = 0;
  }

  /** Start the child if it is not running; returns which start this is. */
  ensure() {
    if (!this.proc) this.start();
    return this.generation;
  }

  request(message) {
    this.ensure();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ ...message, id }) + '\n');
    });
  }

  start() {
    const proc = spawn(this.bin, ['serve'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const pending = new Map();
    this.proc = proc;
    this.pending = pending;
    this.generation++;

    proc.stdout.on('data', lineSplitter((message) => answer(pending, message)));
    proc.stderr.on('data', (chunk) => this.log('[yomi-dict] ' + String(chunk).trim()));
    // A write to a child that just died must not crash the app.
    proc.stdin.on('error', () => {});
    const failed = (why) => {
      if (this.proc === proc) this.proc = null;
      for (const { reject } of pending.values()) reject(new Error(why));
      pending.clear();
    };
    proc.on('error', (e) => failed(`yomi-dict did not start: ${e.message}`));
    proc.on('exit', (code, signal) => failed(`yomi-dict stopped (${signal || code})`));
  }

  stop() {
    if (this.proc) this.proc.kill();
    this.proc = null;
  }
}

// yomi-dict answers in order, and a line it could not read has no id to send
// back, so that reply settles the oldest request.
function answer(pending, message) {
  const id = pending.has(message.id) ? message.id : pending.keys().next().value;
  const waiting = pending.get(id);
  if (!waiting) return;
  pending.delete(id);
  if (message.ok === false) waiting.reject(new Error(message.error));
  else waiting.resolve(message);
}

module.exports = { DictChild };
