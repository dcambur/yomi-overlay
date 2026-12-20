// Builds the lookup store in a child process so the overlay never freezes.
// Forked with ELECTRON_RUN_AS_NODE, so no separate Node is needed.

const { build } = require('./index-builder.js');

// Exit in send's callback so 'done' is not dropped.
const finish = (msg) => process.send(msg, () => process.exit(0));

process.on('message', (msg) => {
  if (!msg || msg.type !== 'build') return;
  const report = (p) => process.send({ type: 'progress', ...p });
  try {
    finish({ type: 'done', result: build(msg.dictsDir, msg.storeDir, report) });
  } catch (e) {
    finish({ type: 'error', message: e && e.message ? e.message : String(e) });
  }
});
