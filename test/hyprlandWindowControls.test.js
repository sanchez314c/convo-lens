'use strict';
// Tests for lib/hyprlandWindowControls.js (fake exec, no real hyprctl).
// Run: ELECTRON_RUN_AS_NODE=1 npx electron --test test/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const { HyprlandWindowControls } = require('../lib/hyprlandWindowControls');

function harness(options) {
  options = options || {};
  const calls = [];
  const exec = async (file, args) => {
    calls.push([file, ...args]);
    if (file === 'hyprctl' && args[0] === 'clients') {
      return JSON.stringify([
        { address: '0xother', pid: 1 },
        { address: '0xabc', pid: 4242 },
      ]);
    }
    if (file === 'omarchy-hyprland-window-minimize') {
      if (!options.omarchy) {
        throw Object.assign(new Error('not found'), { code: 'ENOENT' });
      }
      return '';
    }
    return options.dispatchReply !== undefined ? options.dispatchReply : 'ok';
  };
  return { calls, controls: new HyprlandWindowControls(exec, 4242) };
}

test('toggles maximize on its own window by address', async () => {
  const t = harness();
  assert.strictEqual(await t.controls.toggleMaximize(), true);
  assert.ok(t.calls.some(c => JSON.stringify(c) === JSON.stringify([
    'hyprctl', 'dispatch',
    'hl.dsp.window.fullscreen({ mode = "maximized", action = "toggle", window = "address:0xabc" })',
  ])));
});

test('falls back to the classic dispatcher on Hyprland without the Lua API', async () => {
  const t = harness({ dispatchReply: 'Invalid dispatcher' });
  await t.controls.toggleMaximize();
  assert.ok(t.calls.some(c => JSON.stringify(c) === JSON.stringify(['hyprctl', 'dispatch', 'fullscreen', '1'])));
});

test("minimizes through Omarchy's dock script when present", async () => {
  const t = harness({ omarchy: true });
  assert.strictEqual(await t.controls.minimize(), true);
  assert.ok(t.calls.some(c => JSON.stringify(c) === JSON.stringify(['omarchy-hyprland-window-minimize', '0xabc'])));
});

test('parks the window on a special workspace on plain Hyprland', async () => {
  const t = harness();
  assert.strictEqual(await t.controls.minimize(), true);
  assert.ok(t.calls.some(c => JSON.stringify(c) === JSON.stringify([
    'hyprctl', 'dispatch',
    'hl.dsp.window.move({ workspace = "special:minimized", follow = false, window = "address:0xabc" })',
  ])));
});

test('reports false when its window is not found', async () => {
  const controls = new HyprlandWindowControls(async () => '[]', 4242);
  assert.strictEqual(await controls.toggleMaximize(), false);
  assert.strictEqual(await controls.minimize(), false);
});

test('reports false when hyprctl is missing or fails', async () => {
  const controls = new HyprlandWindowControls(async () => { throw new Error('ENOENT'); }, 4242);
  assert.strictEqual(await controls.toggleMaximize(), false);
  assert.strictEqual(await controls.minimize(), false);
});
