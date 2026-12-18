// Where the glyph layer sits over the target, and which windows cover it.
(() => {
  const layer = document.getElementById('layer');

  // Offset = target frame minus this panel's real screenX/Y. macOS can clamp
  // or refuse moves, so the position main asked for is not reliable.
  let targetOrigin = null;   // {fx, fy} — target frame origin, screen coords

  function applyPlacement() {
    if (!targetOrigin) return;
    const dx = targetOrigin.fx - window.screenX;
    const dy = targetOrigin.fy - window.screenY;
    // Log on change: on a fullscreen Space screenX/Y can be wrong.
    const sig = `${targetOrigin.fx},${targetOrigin.fy}|${window.screenX},${window.screenY}`;
    if (sig !== applyPlacement._last) {
      applyPlacement._last = sig;
      console.log(`place: target=${targetOrigin.fx},${targetOrigin.fy} ` +
                `panel.screenXY=${window.screenX},${window.screenY} ` +
                `inner=${window.innerWidth}x${window.innerHeight} -> dx,dy=${dx},${dy}`);
    }
    layer.style.transform = `translate(${dx}px, ${dy}px)`;
    window.hud.element.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  // Sent every capture pass: the window can move while its text stays the same.
  window.overlay.onOffset(o => { targetOrigin = o; applyPlacement(); });
  // macOS can move the panel with no event, so recheck on a slow tick.
  setInterval(applyPlacement, 1000);

  // --- what is on top of the target -------------------------------------------
  // Capture ignores other windows, so covering rects (frame-local) block lookups.
  let covers = [];

  /** Client point to frame-local coordinates. */
  function toFrame(x, y) {
    if (!targetOrigin) return null;
    return { x: x - (targetOrigin.fx - window.screenX),
             y: y - (targetOrigin.fy - window.screenY) };
  }

  function isCovered(p) {
    return !!p && covers.some(c => p.x >= c.x && p.x <= c.x + c.w &&
                                 p.y >= c.y && p.y <= c.y + c.h);
  }

  window.placement = {
    toFrame,
    isCovered,
    apply: applyPlacement,
    setOrigin(o) { targetOrigin = o; applyPlacement(); },
    setCovers(list) { covers = Array.isArray(list) ? list : []; },
    get covers() { return covers; },
    reset() {
      targetOrigin = null;
      covers = [];
      layer.style.transform = '';
      window.hud.element.style.transform = '';
    },
  };
})();
