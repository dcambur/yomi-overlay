// A trigger press made while the overlay was hidden, kept until it is back.

// The overlay returns within ~1s of the target; longer, and a missed release
// could open a popup much later.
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
