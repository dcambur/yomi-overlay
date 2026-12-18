// Builds or prunes the index in a child process so the overlay never freezes.
// Forked with ELECTRON_RUN_AS_NODE, so no separate Node is needed.

const { build } = require('./index-builder.js');

// Exit in send's callback so 'done' is not dropped, and the index file is released.
const finish = (msg) => process.send(msg, () => process.exit(0));

process.on('message', (msg) => {
  if (!msg) return;
  const report = (p) => process.send({ type: 'progress', ...p });
  try {
    if (msg.type === 'build') {
      finish({ type: 'done', result: build(msg.dictsDir, msg.outPath, report) });
    } else if (msg.type === 'prune') {
      const { prune } = require('./dictionaries.js');
      finish({ type: 'done', result: prune(msg.label, report) });
    }
  } catch (e) {
    finish({ type: 'error', message: e && e.message ? e.message : String(e) });
  }
});
