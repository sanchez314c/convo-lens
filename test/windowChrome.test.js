'use strict';
// Tests for lib/windowChrome.js. Run: ELECTRON_RUN_AS_NODE=1 npx electron --test test/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const { detectWindowChrome, usesAppDrawnResize, needsX11ForAppResize } = require('../lib/windowChrome');

test('Hyprland owns the window edge and shadow', () => {
  assert.strictEqual(detectWindowChrome('linux', { HYPRLAND_INSTANCE_SIGNATURE: 'abc_1_2' }), 'compositor');
  assert.strictEqual(detectWindowChrome('linux', { XDG_CURRENT_DESKTOP: 'Hyprland' }), 'compositor');
  assert.strictEqual(detectWindowChrome('linux', { XDG_CURRENT_DESKTOP: 'wlroots-Hyprland' }), 'compositor');
});

test('desktops that do not shadow frameless windows keep the app-drawn shadow', () => {
  assert.strictEqual(detectWindowChrome('linux', { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }), 'app');
  assert.strictEqual(detectWindowChrome('linux', { XDG_CURRENT_DESKTOP: 'KDE' }), 'app');
  assert.strictEqual(detectWindowChrome('linux', {}), 'app');
});

test('never uses compositor chrome off Linux', () => {
  assert.strictEqual(detectWindowChrome('darwin', { HYPRLAND_INSTANCE_SIGNATURE: 'x' }), 'app');
  assert.strictEqual(detectWindowChrome('win32', {}), 'app');
});

test('app-drawn resize on Linux and Windows with app chrome; not macOS, not Hyprland', () => {
  assert.strictEqual(usesAppDrawnResize('linux', 'app'), true);
  assert.strictEqual(usesAppDrawnResize('win32', 'app'), true);
  assert.strictEqual(usesAppDrawnResize('darwin', 'app'), false);
  assert.strictEqual(usesAppDrawnResize('linux', 'compositor'), false);
});

test('XWayland only for non-Hyprland Linux', () => {
  assert.strictEqual(needsX11ForAppResize('linux', { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }), true);
  assert.strictEqual(needsX11ForAppResize('linux', { HYPRLAND_INSTANCE_SIGNATURE: 'x' }), false);
  assert.strictEqual(needsX11ForAppResize('win32', {}), false);
  assert.strictEqual(needsX11ForAppResize('darwin', {}), false);
});
