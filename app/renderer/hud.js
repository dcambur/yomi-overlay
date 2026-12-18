// The transient status line; placement.js moves it with the glyph layer.
(() => {
  const hud = document.getElementById('hud');

  function showHud(msg, ms = 2600) {
    hud.innerHTML = msg;
    hud.classList.add('show');
    clearTimeout(showHud._t);
    showHud._t = setTimeout(() => hud.classList.remove('show'), ms);
  }

  window.hud = {
    element: hud,
    show: showHud,
  };
})();
