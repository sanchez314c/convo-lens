'use strict';

const { execFile } = require('child_process');

// Minimize and maximize on Hyprland.
//
// Electron's minimize()/maximize() do nothing there: Hyprland has no minimize, and
// desktops such as Omarchy suppress app maximize requests. So the window buttons send
// the same commands the desktop's own title bar uses, addressed to this window (matched
// by the main process pid). Only used when windowChrome detection reports Hyprland;
// every path resolves false on failure so callers fall back to Electron.

const TIMEOUT_MS = 5000;

/** Pluggable exec for tests. */
function execFilePort(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout: TIMEOUT_MS }, (error, stdout) =>
      error ? reject(error) : resolve(String(stdout))
    );
  });
}

class HyprlandWindowControls {
  constructor(execPort, pid) {
    this.exec = execPort || execFilePort;
    this.pid = pid || process.pid;
  }

  async toggleMaximize() {
    const address = await this.address();
    if (!address) return false;
    const reply = await this.dispatch(
      `hl.dsp.window.fullscreen({ mode = "maximized", action = "toggle", window = "address:${address}" })`
    );
    if (reply === 'ok') return true;
    // Hyprland before the Lua config API: focus the window, then the classic dispatcher.
    await this.exec('hyprctl', ['dispatch', 'focuswindow', `address:${address}`]).catch(() => '');
    return (
      (await this.exec('hyprctl', ['dispatch', 'fullscreen', '1']).catch(() => '')).trim() === 'ok'
    );
  }

  async minimize() {
    const address = await this.address();
    if (!address) return false;
    // Omarchy's own minimize parks the window where its dock can bring it back.
    try {
      await this.exec('omarchy-hyprland-window-minimize', [address]);
      return true;
    } catch (_) {
      // Not Omarchy: park it on a special workspace (Hyprland's stand-in for minimize).
    }
    const reply = await this.dispatch(
      `hl.dsp.window.move({ workspace = "special:minimized", follow = false, window = "address:${address}" })`
    );
    if (reply === 'ok') return true;
    return (
      (
        await this.exec('hyprctl', [
          'dispatch',
          'movetoworkspacesilent',
          `special:minimized,address:${address}`,
        ]).catch(() => '')
      ).trim() === 'ok'
    );
  }

  async dispatch(command) {
    return (await this.exec('hyprctl', ['dispatch', command]).catch(() => '')).trim();
  }

  async address() {
    try {
      const clients = JSON.parse(await this.exec('hyprctl', ['clients', '-j']));
      const own = clients.find((client) => client.pid === this.pid && typeof client.address === 'string');
      return own ? own.address : null;
    } catch (_) {
      return null;
    }
  }
}

module.exports = { HyprlandWindowControls, execFilePort };
