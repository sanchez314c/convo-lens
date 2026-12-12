'use strict';

// Who draws the frameless window's edge and shadow.
//
// - 'app': the renderer draws a rounded shadow inside a transparent margin. Works on
//   every desktop, but the true window edge sits out in the margin, so the app turns
//   off the system resize border and draws its own grab strips on the visible panel.
// - 'compositor': the window is exactly the panel; the compositor rounds the corners
//   and draws the shadow, so resizing grabs the visible edge. Only safe where the
//   compositor does this for frameless windows. Hyprland does; GNOME, KDE, macOS and
//   Windows do not, so they stay on 'app'.
//
// Mirrored inline in preload.js (sandboxed preloads cannot require local files);
// keep the two in sync — tests cover this copy.

/** @returns {'compositor'|'app'} */
function detectWindowChrome(platform, env) {
  if (platform !== 'linux') return 'app';
  if (env.HYPRLAND_INSTANCE_SIGNATURE) return 'compositor';
  if (/\bhyprland\b/i.test(env.XDG_CURRENT_DESKTOP || '')) return 'compositor';
  return 'app';
}

// True when the app must draw its own resize grab on the visible panel edge: it draws
// its own shadow (so the system border sits in the margin) and the OS lets apps move
// and resize their windows. macOS keeps its native resize.
function usesAppDrawnResize(platform, chrome) {
  return chrome === 'app' && (platform === 'linux' || platform === 'win32');
}

// Native Wayland does not let apps move their own window, so left/top resize cannot
// work there. On Linux desktops that need app-drawn resize, run through XWayland (X11)
// instead. Must be appended before app ready.
function needsX11ForAppResize(platform, env) {
  return platform === 'linux' && detectWindowChrome(platform, env) === 'app';
}

module.exports = { detectWindowChrome, usesAppDrawnResize, needsX11ForAppResize };
