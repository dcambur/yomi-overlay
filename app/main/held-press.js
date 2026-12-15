// A trigger press made while the overlay was hidden, kept until it is back.

// The overlay is back up to a second after the target (measured). Twice that
// and no longer: a missed release must not open a popup much later.
const HELD_PRESS_MS = 2000;

function createHeldPress(now = Date.now) {
  let at = 0;
  return {
    press() { at = now(); },
    release() { at = 0; },
    /** Is a recent press still held down? Answers yes once per press. */
    take() {
      const held = at > 0 && now() - at < HELD_PRESS_MS;
      at = 0;
      return held;
    },
  };
}

module.exports = { createHeldPress };
