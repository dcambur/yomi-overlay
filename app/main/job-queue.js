// Runs dictionary jobs one at a time: downloads and removals all write the lookup store.

// `report` gets every progress event stamped with its `job`.
function createQueue(report = () => {}) {
  let chain = Promise.resolve();
  let running = 0;

  // Run `work` after everything queued; the returned promise is this job's own.
  return function enqueue(job, work, about = {}) {
    // Tell the window it is waiting.
    if (running) report({ ...about, job, phase: 'queued' });
    running++;
    const run = chain.then(() => work((p) => report({ ...about, ...p, job })));
    // A failed job must not break the chain; its rejection goes to its own caller.
    chain = run.then(() => {}, () => {});
    return run.finally(() => { running--; });
  };
}

module.exports = { createQueue };
