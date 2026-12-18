// Crops of the watch process's last frame, asked for over its stdin: a second
// ScreenCaptureKit session would stall against the first.

const fs = require('fs');

/** onCropReply takes the child's {crop} lines; requestCrop asks for one. */
function createCropChannel({ ocrChild }) {
  let cropSeq = 0;
  const cropWaiters = new Map();

  // Writes a frame-relative crop to `file`; resolves false (no file left) on any
  // failure. The command is split on spaces, so `file` cannot contain one.
  function requestCrop(rect, file, waitMs) {
    return new Promise((resolve) => {
      if (!ocrChild.running || /\s/.test(file)) { resolve(false); return; }
      const id = ++cropSeq;
      const r = [rect.x, rect.y, rect.w, rect.h].map((v) => Math.round(v)).join(' ');
      // The PNG may be written even if the reply is lost, so delete it too.
      const timer = setTimeout(() => {
        cropWaiters.delete(id);
        fs.unlink(file, () => {});
        resolve(false);
      }, waitMs);
      cropWaiters.set(id, (ok) => { clearTimeout(timer); resolve(ok); });
      if (!ocrChild.write(`crop ${id} ${r} ${file}\n`)) {
        clearTimeout(timer);
        cropWaiters.delete(id);
        resolve(false);
      }
    });
  }

  function onCropReply(c) {
    const waiter = cropWaiters.get(c.id);
    if (waiter) { cropWaiters.delete(c.id); waiter(!!c.ok); return; }
    // A late reply: the asker timed out, so nothing else will delete the file.
    if (c.ok && c.path) fs.unlink(c.path, () => {});
  }

  return { onCropReply, requestCrop };
}

module.exports = { createCropChannel };
