'use strict';

// App-drawn window resize, used where the app draws its own shadow (see windowChrome.js).
// The real window edge sits in the transparent margin, so the system resize border is off
// and the renderer puts grab strips on the visible panel edge.

const RESIZE_EDGES = Object.freeze([
  'top', 'right', 'bottom', 'left',
  'top-left', 'top-right', 'bottom-left', 'bottom-right',
]);

// Matches minWidth/minHeight in main.js BrowserWindow options.
const MIN_WINDOW_SIZE = { width: 900, height: 600 };

// New bounds after dragging `edge` by (dx, dy) screen pixels from `start`.
function resizedBounds(start, edge, dx, dy, min) {
  let { x, y, width, height } = start;
  if (edge.includes('right')) width = Math.max(min.width, start.width + dx);
  if (edge.includes('bottom')) height = Math.max(min.height, start.height + dy);
  if (edge.includes('left')) {
    width = Math.max(min.width, start.width - dx);
    x = start.x + start.width - width;
  }
  if (edge.includes('top')) {
    height = Math.max(min.height, start.height - dy);
    y = start.y + start.height - height;
  }
  return { x, y, width, height };
}

// Validates bounds coming from the renderer; null when malformed. Clamps to the minimum.
function sanitizeBounds(value, min) {
  if (typeof value !== 'object' || value === null) return null;
  const keys = ['x', 'y', 'width', 'height'];
  const numbers = keys.map((key) => value[key]);
  if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const [x, y, width, height] = numbers.map(Math.round);
  return { x, y, width: Math.max(min.width, width), height: Math.max(min.height, height) };
}

module.exports = { RESIZE_EDGES, MIN_WINDOW_SIZE, resizedBounds, sanitizeBounds };
