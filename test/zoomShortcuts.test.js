'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { zoomActionFor, nextZoomLevel, MIN_LEVEL, MAX_LEVEL } = require('../lib/zoomShortcuts');

const k = (o) => ({ type: 'keyDown', control: true, ...o });

test('code-based zoom keys', () => {
  assert.equal(zoomActionFor(k({ code: 'Equal', key: '=' }), 'linux'), 'in');
  assert.equal(zoomActionFor(k({ code: 'Minus', key: 'Unidentified' }), 'linux'), 'out');
  assert.equal(zoomActionFor(k({ code: 'Digit0', key: '0' }), 'linux'), 'reset');
  assert.equal(zoomActionFor(k({ code: 'NumpadAdd' }), 'win32'), 'in');
});
test('key fallback', () => {
  assert.equal(zoomActionFor(k({ code: '', key: '+' }), 'linux'), 'in');
  assert.equal(zoomActionFor(k({ code: '', key: '_' }), 'linux'), 'out');
});
test('ignores keyUp, Alt, missing modifier, other keys', () => {
  assert.equal(zoomActionFor(k({ type: 'keyUp', code: 'Equal' }), 'linux'), null);
  assert.equal(zoomActionFor(k({ alt: true, code: 'Equal' }), 'linux'), null);
  assert.equal(zoomActionFor({ type: 'keyDown', code: 'Equal' }, 'linux'), null);
  assert.equal(zoomActionFor(k({ code: 'KeyA', key: 'a' }), 'linux'), null);
  assert.equal(zoomActionFor(null, 'linux'), null);
});
test('darwin uses meta, not control', () => {
  assert.equal(zoomActionFor(k({ code: 'Equal' }), 'darwin'), null);
  assert.equal(zoomActionFor({ type: 'keyDown', meta: true, code: 'Equal' }, 'darwin'), 'in');
});
test('levels step and clamp', () => {
  assert.equal(nextZoomLevel(0, 'in'), 0.5);
  assert.equal(nextZoomLevel(0, 'out'), -0.5);
  assert.equal(nextZoomLevel(2.5, 'reset'), 0);
  assert.equal(nextZoomLevel(MAX_LEVEL, 'in'), MAX_LEVEL);
  assert.equal(nextZoomLevel(MIN_LEVEL, 'out'), MIN_LEVEL);
});
