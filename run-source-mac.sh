#!/bin/bash
# ConvoLens - Run from source on macOS
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Auto-install dependencies
if [ ! -d "node_modules" ]; then
  echo "[ConvoLens] Installing dependencies..."
  npm install
fi

echo "[ConvoLens] Launching on macOS..."
npx electron . "$@"
