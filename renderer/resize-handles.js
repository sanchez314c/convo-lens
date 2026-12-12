// =============================================================================
// ConvoLens - Resize grab strips + compositor chrome class (window fix)
// Where the app draws its own shadow (app chrome: GNOME, KDE, Windows), the real
// window edge sits in the transparent 40px margin, so the system resize border is
// off and these strips grab the visible panel edge instead. On Hyprland
// (compositor chrome) the window IS the panel and the compositor resizes it, so
// nothing is drawn here.
// =============================================================================

(function () {
  'use strict';

  var api = window.electronAPI;

  // Hyprland owns the edge and shadow: the window is exactly the panel.
  if (api && api.windowChrome === 'compositor') {
    document.documentElement.classList.add('compositor-chrome');
    return;
  }

  function usesAppDrawnResize() {
    return !!api && api.windowChrome === 'app' &&
      (api.platform === 'linux' || api.platform === 'win32');
  }

  // Must match body padding (the shadow margin) in styles.css.
  var PANEL_INSET = 40;
  var EDGE = 8;
  var CORNER = 18;
  var MIN_SIZE = { width: 900, height: 600 };

  var EDGES = ['top', 'right', 'bottom', 'left', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];

  var CURSORS = {
    top: 'ns-resize', bottom: 'ns-resize',
    left: 'ew-resize', right: 'ew-resize',
    'top-left': 'nwse-resize', 'bottom-right': 'nwse-resize',
    'top-right': 'nesw-resize', 'bottom-left': 'nesw-resize'
  };

  function placement(edge) {
    var near = PANEL_INSET - EDGE / 2;
    var cornerNear = PANEL_INSET - CORNER / 2;
    switch (edge) {
      case 'top': return { top: near, left: PANEL_INSET + CORNER / 2, right: PANEL_INSET + CORNER / 2, height: EDGE };
      case 'bottom': return { bottom: near, left: PANEL_INSET + CORNER / 2, right: PANEL_INSET + CORNER / 2, height: EDGE };
      case 'left': return { left: near, top: PANEL_INSET + CORNER / 2, bottom: PANEL_INSET + CORNER / 2, width: EDGE };
      case 'right': return { right: near, top: PANEL_INSET + CORNER / 2, bottom: PANEL_INSET + CORNER / 2, width: EDGE };
      case 'top-left': return { top: cornerNear, left: cornerNear, width: CORNER, height: CORNER };
      case 'top-right': return { top: cornerNear, right: cornerNear, width: CORNER, height: CORNER };
      case 'bottom-left': return { bottom: cornerNear, left: cornerNear, width: CORNER, height: CORNER };
      case 'bottom-right': return { bottom: cornerNear, right: cornerNear, width: CORNER, height: CORNER };
    }
  }

  // New bounds after dragging `edge` by (dx, dy) from `start` (pure math; mirrors
  // lib/windowResize.js for the renderer — the main process re-validates via IPC).
  function resizedBounds(start, edge, dx, dy) {
    var x = start.x, y = start.y;
    var width = start.width, height = start.height;
    if (edge.indexOf('right') !== -1) width = Math.max(MIN_SIZE.width, start.width + dx);
    if (edge.indexOf('bottom') !== -1) height = Math.max(MIN_SIZE.height, start.height + dy);
    if (edge.indexOf('left') !== -1) {
      width = Math.max(MIN_SIZE.width, start.width - dx);
      x = start.x + start.width - width;
    }
    if (edge.indexOf('top') !== -1) {
      height = Math.max(MIN_SIZE.height, start.height - dy);
      y = start.y + start.height - height;
    }
    return { x: x, y: y, width: width, height: height };
  }

  var drag = null;

  function onPointerDown(edge, event) {
    if (!api || event.button !== 0) return;
    if (event.preventDefault) event.preventDefault();
    var state = {
      edge: edge,
      startX: event.screenX,
      startY: event.screenY,
      start: null,
      frame: null,
      lastX: event.screenX,
      lastY: event.screenY
    };
    drag = state;
    if (event.currentTarget.setPointerCapture) {
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch (_) {}
    }
    api.windowGetBounds().then(function (bounds) {
      if (drag === state) state.start = bounds;
    });
  }

  function onPointerMove(event) {
    var state = drag;
    if (!api || !state) return;
    state.lastX = event.screenX;
    state.lastY = event.screenY;
    if (state.frame !== null || !state.start) return;
    state.frame = window.requestAnimationFrame(function () {
      state.frame = null;
      if (!state.start) return;
      var next = resizedBounds(
        state.start, state.edge,
        state.lastX - state.startX,
        state.lastY - state.startY
      );
      api.windowSetBounds(next);
    });
  }

  function onPointerUp(event) {
    var state = drag;
    if (state && state.frame !== null) window.cancelAnimationFrame(state.frame);
    drag = null;
    if (event.currentTarget && event.currentTarget.hasPointerCapture &&
        event.currentTarget.hasPointerCapture(event.pointerId)) {
      try { event.currentTarget.releasePointerCapture(event.pointerId); } catch (_) {}
    }
  }

  function init() {
    if (!usesAppDrawnResize()) return;
    EDGES.forEach(function (edge) {
      var el = document.createElement('div');
      el.setAttribute('data-resize-edge', edge);
      var style = placement(edge);
      el.style.position = 'fixed';
      el.style.zIndex = '2147483647';
      el.style.cursor = CURSORS[edge];
      el.style.webkitAppRegion = 'no-drag';
      for (var key in style) el.style[key] = style[key] + 'px';
      el.style.pointerEvents = 'auto';
      el.addEventListener('pointerdown', function (e) { onPointerDown(edge, e); });
      el.addEventListener('pointermove', onPointerMove);
      el.addEventListener('pointerup', onPointerUp);
      el.addEventListener('pointercancel', onPointerUp);
      document.body.appendChild(el);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
