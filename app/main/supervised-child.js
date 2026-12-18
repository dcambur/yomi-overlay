// A long-lived NDJSON child: restarts with backoff on a crash, never after a
// deliberate kill, with an optional silence watchdog.

const { spawn } = require('child_process');
const { lineSplitter } = require('./ndjson.js');

// A child that has not exited this long after SIGTERM is wedged, not busy.
const KILL_GRACE_MS = 1500;

class SupervisedChild {
  // o.args is built per start; o.watchdog is optional; o.onExit hears only
  // exits nobody asked for.
  constructor(o) {
    this.name = o.name;
    this.bin = o.bin;
    this.buildArgs = o.args || (() => []);
    this.backoffCfg = o.backoff || { initial: 1000, max: 30000, factor: 2 };
    this.watchdogCfg = o.watchdog || null;
    this.killGraceMs = o.killGraceMs || KILL_GRACE_MS;
    this.exitHint = o.exitHint || '';
    this.onLine = o.onLine || (() => {});
    this.onStderr = o.onStderr || (() => {});
    this.onSpawnError = o.onSpawnError || (() => {});
    this.onStart = o.onStart || (() => {});
    this.onExit = o.onExit || (() => {});
    this.log = o.log || (() => {});
    this.logError = o.logError || this.log;

    this.proc = null;
    // The kill in flight. A second stop() before exit replaces `then`, or two
    // live children would be spawned.
    this.stopping = null;
    this.restartTimer = null;
    this.backoff = this.backoffCfg.initial;
    this.silentChecks = 0;
    this.watchdogFired = false;
    this.watchdogTimer = null;
  }

  /** Spawn, or respawn after a backoff. Cancels a pending restart. */
  start() {
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    const args = this.buildArgs();
    const proc = spawn(this.bin, args);
    this.proc = proc;
    this.silentChecks = 0;
    this.watchdogFired = false;

    // Without an 'error' listener a spawn failure would crash the app.
    proc.on('error', (err) => {
      if (this.proc === proc) this.proc = null;
      this.onSpawnError(err);
    });

    const split = lineSplitter(this.onLine);
    proc.stdout.on('data', (chunk) => {
      // A stopped child's leftover output describes the old target.
      if (proc.deliberate) return;
      // Any stdout is proof of life.
      this.silentChecks = 0;
      this.watchdogFired = false;
      split(chunk);
    });

    proc.stderr.on('data', (d) => this.onStderr(d.toString()));

    proc.on('exit', (code, signal) => {
      // Skip a child we killed, or a stale one already replaced.
      if (proc.deliberate || this.proc !== proc) return;
      this.proc = null;
      this.onExit(code, signal);
      this.logError(`[${this.name}] exited (code=${code} signal=${signal}); ` +
                    `restarting in ${this.backoff}ms` +
                    (this.exitHint ? ` — ${this.exitHint}` : ''));
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        this.start();
      }, this.backoff);
      if (this.restartTimer.unref) this.restartTimer.unref();
      this.backoff = Math.min(this.backoff * this.backoffCfg.factor,
                              this.backoffCfg.max);
    });

    this._armWatchdog();
    // Only once it really runs: a failed spawn gets 'error' and never 'exit'.
    proc.once('spawn', () => this.onStart());
    return proc;
  }

  /** Kill the child without tripping its auto-restart. */
  stop(then) {
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    this._disarmWatchdog();
    const p = this.proc;
    this.proc = null;
    if (!p) {
      // Something may still be dying: the newest continuation wins.
      if (this.stopping) { this.stopping.then = then; return; }
      if (then) then();
      return;
    }
    p.deliberate = true;
    if (p.exitCode !== null || p.signalCode !== null) { if (then) then(); return; }
    const pending = { proc: p, then };
    this.stopping = pending;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (this.stopping === pending) this.stopping = null;
      if (pending.then) pending.then();
    };
    p.once('exit', finish);
    try { p.kill(); } catch { finish(); return; }
    // Don't let a wedged child block a retarget forever.
    const t = setTimeout(() => {
      try { p.kill('SIGKILL'); } catch { /* already gone */ }
      finish();
    }, this.killGraceMs);
    if (t.unref) t.unref();
  }

  /** Stop, then start again from a clean backoff. */
  restart() {
    this.resetBackoff();
    this.stop(() => this.start());
  }

  /** A healthy result means the process is working; stop backing off. */
  resetBackoff() {
    this.backoff = this.backoffCfg.initial;
  }

  /** Write a line to the child's stdin. False if there is nobody to write to. */
  write(text) {
    if (!this.proc || !this.proc.stdin) return false;
    try { this.proc.stdin.write(text); return true; } catch { return false; }
  }

  get running() {
    return !!this.proc;
  }

  // ---- watchdog ------------------------------------------------------------
  // Silence is counted in checks, not time: Node's clocks run on during sleep.

  _armWatchdog() {
    if (!this.watchdogCfg || this.watchdogTimer) return;
    const { silenceMs, checkMs } = this.watchdogCfg;
    this.watchdogTimer = setInterval(() => {
      if (!this.proc || this.restartTimer) return;
      if (++this.silentChecks * checkMs <= silenceMs) return;
      // Fires once per silence streak; any stdout resets the flag.
      if (!this.watchdogFired) {
        this.logError(`[${this.name}] no output for ${silenceMs}ms — restarting`);
      }
      this.watchdogFired = true;
      this.restart();
    }, checkMs);
    if (this.watchdogTimer.unref) this.watchdogTimer.unref();
  }

  _disarmWatchdog() {
    if (!this.watchdogTimer) return;
    clearInterval(this.watchdogTimer);
    this.watchdogTimer = null;
  }
}

module.exports = { SupervisedChild };
