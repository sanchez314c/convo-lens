#!/bin/bash
# ConvoLens - Run from source on Linux
# Usage: ./run-source-linux.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Check if node_modules exists
if [ ! -d "node_modules" ]; then
    echo "[ConvoLens] Installing dependencies..."
    npm install
fi

# Run with --no-sandbox for Linux compatibility
echo "[ConvoLens] Launching..."
npx electron . --no-sandbox "$@"
