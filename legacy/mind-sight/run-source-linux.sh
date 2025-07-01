#!/bin/bash
# MindSight - Run from Source (Linux)
# Ports: Vite=55579 | Python=61188 | Electron=60207

set -e

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$PROJECT_DIR"

echo "=========================================="
echo "MindSight - Run from Source (Linux)"
echo "=========================================="

# Port configuration
export VITE_PORT=55579
export PYTHON_PORT=61188
export ELECTRON_PORT=60207

# Check Node.js version
if ! command -v node &> /dev/null; then
    echo "ERROR: Node.js not found. Install Node.js 24+"
    exit 1
fi

NODE_VERSION=$(node -v | cut -d'v' -f2 | cut -d'.' -f1)
if [ "$NODE_VERSION" -lt 18 ]; then
    echo "ERROR: Node.js 18+ required. Current: $(node -v)"
    exit 1
fi

# Check Python
if ! command -v python3 &> /dev/null; then
    echo "ERROR: Python 3.11+ not found"
    exit 1
fi

# Fix Electron sandbox on Linux
echo "Configuring Electron sandbox..."
sudo sysctl -w kernel.unprivileged_userns_clone=1 2>/dev/null || true

# Install dependencies if needed
if [ ! -d "node_modules" ]; then
    echo "Installing dependencies..."
    npm install
fi

# Check Python virtual environment
if [ ! -d "backend-python/venv" ]; then
    echo "Creating Python virtual environment..."
    python3 -m venv backend-python/venv
    backend-python/venv/bin/pip install -r backend-python/requirements.txt
fi

# Start development
echo "Starting MindSight development environment..."
./scripts/dev.sh
