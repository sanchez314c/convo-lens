'use strict';

const { execSync } = require('child_process');

class DeviceDetector {
  constructor() {
    this._cached = null;
  }

  detect() {
    if (this._cached) return this._cached;

    this._cached = {
      hasNvidiaGPU: this._checkNvidia(),
      hasAppleMPS: this._checkAppleMPS(),
      platform: process.platform,
      arch: process.arch,
    };

    return this._cached;
  }

  _checkNvidia() {
    try {
      execSync('nvidia-smi', { timeout: 3000, stdio: 'ignore' });
      return true;
    } catch (_) {
      return false;
    }
  }

  _checkAppleMPS() {
    return process.platform === 'darwin' && process.arch === 'arm64';
  }

  reset() {
    this._cached = null;
  }
}

module.exports = DeviceDetector;
