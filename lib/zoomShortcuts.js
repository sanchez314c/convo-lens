'use strict';

// Keyboard zoom: Ctrl+= in, Ctrl+- out, Ctrl+0 reset (Cmd on macOS). Matches the
// physical key code first because some Linux layouts report Ctrl+- with an odd key value.
const STEP = 0.5;
const MIN_LEVEL = -3;
const MAX_LEVEL = 4;

/** @returns {'in'|'out'|'reset'|null} */
function zoomActionFor(input, platform) {
  if (!input || input.type !== 'keyDown' || input.alt) return null;
  const mod = platform === 'darwin' ? input.meta : input.control;
  if (!mod) return null;
  switch (input.code) {
    case 'Equal': case 'NumpadAdd': return 'in';
    case 'Minus': case 'NumpadSubtract': return 'out';
    case 'Digit0': case 'Numpad0': return 'reset';
  }
  switch (input.key) {
    case '=': case '+': case 'Add': return 'in';
    case '-': case '_': case 'Subtract': return 'out';
    case '0': return 'reset';
  }
  return null;
}

function nextZoomLevel(level, action) {
  if (action === 'reset') return 0;
  const next = level + (action === 'in' ? STEP : -STEP);
  return Math.min(MAX_LEVEL, Math.max(MIN_LEVEL, next));
}

function attachZoomShortcuts(contents, platform) {
  contents.on('before-input-event', (event, input) => {
    const action = zoomActionFor(input, platform);
    if (!action) return;
    event.preventDefault();
    contents.setZoomLevel(nextZoomLevel(contents.getZoomLevel(), action));
  });
}

module.exports = { zoomActionFor, nextZoomLevel, attachZoomShortcuts, STEP, MIN_LEVEL, MAX_LEVEL };
