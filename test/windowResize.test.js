'use strict';
// Tests for lib/windowResize.js. Run: ELECTRON_RUN_AS_NODE=1 npx electron --test test/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const { resizedBounds, sanitizeBounds, MIN_WINDOW_SIZE, RESIZE_EDGES } = require('../lib/windowResize');

const start = { x: 100, y: 100, width: 1200, height: 800 };
const min = { width: 900, height: 600 };

test('covers all 4 edges and 4 corners', () => {
  assert.deepStrictEqual([...RESIZE_EDGES].sort(), [
    'bottom', 'bottom-left', 'bottom-right', 'left', 'right', 'top', 'top-left', 'top-right',
  ]);
});

test('grows right and bottom edges without moving the window', () => {
  assert.deepStrictEqual(resizedBounds(start, 'right', 50, 0, min), { ...start, width: 1250 });
  assert.deepStrictEqual(resizedBounds(start, 'bottom', 0, 40, min), { ...start, height: 840 });
  assert.deepStrictEqual(resizedBounds(start, 'bottom-right', 10, 20, min), { ...start, width: 1210, height: 820 });
});

test('moves the origin when dragging left or top edges', () => {
  assert.deepStrictEqual(resizedBounds(start, 'left', -30, 0, min), { x: 70, y: 100, width: 1230, height: 800 });
  assert.deepStrictEqual(resizedBounds(start, 'top', 0, 25, min), { x: 100, y: 125, width: 1200, height: 775 });
  assert.deepStrictEqual(resizedBounds(start, 'top-left', -10, -10, min), { x: 90, y: 90, width: 1210, height: 810 });
  assert.deepStrictEqual(resizedBounds(start, 'top-right', 10, -10, min), { x: 100, y: 90, width: 1210, height: 810 });
  assert.deepStrictEqual(resizedBounds(start, 'bottom-left', -10, 10, min), { x: 90, y: 100, width: 1210, height: 810 });
});

test('stops at the minimum size and keeps the opposite edge anchored', () => {
  assert.strictEqual(resizedBounds(start, 'right', -900, 0, min).width, 900);
  const left = resizedBounds(start, 'left', 900, 0, min);
  assert.strictEqual(left.width, 900);
  assert.strictEqual(left.x + left.width, start.x + start.width);
  const top = resizedBounds(start, 'top', 0, 900, min);
  assert.strictEqual(top.height, 600);
  assert.strictEqual(top.y + top.height, start.y + start.height);
});

test('sanitizeBounds accepts finite numbers and rounds them', () => {
  assert.deepStrictEqual(sanitizeBounds({ x: 1.4, y: 2.6, width: 1000.2, height: 700 }, min), {
    x: 1, y: 3, width: 1000, height: 700,
  });
});

test('sanitizeBounds rejects malformed input and clamps to the minimum', () => {
  assert.strictEqual(sanitizeBounds(null, min), null);
  assert.strictEqual(sanitizeBounds({ x: 'a', y: 0, width: 1, height: 1 }, min), null);
  assert.strictEqual(sanitizeBounds({ x: 0, y: 0, width: Infinity, height: 700 }, min), null);
  assert.deepStrictEqual(sanitizeBounds({ x: 0, y: 0, width: 10, height: 10 }, min), {
    x: 0, y: 0, width: 900, height: 600,
  });
});

test('MIN_WINDOW_SIZE matches the BrowserWindow minWidth/minHeight', () => {
  assert.deepStrictEqual(MIN_WINDOW_SIZE, { width: 900, height: 600 });
});
