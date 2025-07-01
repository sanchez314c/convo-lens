#!/bin/bash
# MindSight Run from Source (Linux)
# Runs the Electron app directly from source without building
# Ports: Vite=55579 | Python=61188 | Electron=60207

set -e

MINDSIGHT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$MINDSIGHT_ROOT"

echo "Starting MindSight from source (Linux)..."

# Port configuration
export VITE_PORT=55579
export PYTHON_PORT=61188
export ELECTRON_PORT=60207

# Fix for Electron sandbox on Linux
sudo sysctl -w kernel.unprivileged_userns_clone=1 2>/dev/null || export ELECTRON_DISABLE_SANDBOX=1

# Start Python microservice first
echo "Starting Python NLP microservice on port $PYTHON_PORT..."
cd backend-python

if [ ! -d "venv" ]; then
    python3 -m venv venv
fi

source venv/bin/activate
pip install -q -r requirements.txt

# Download spaCy model if needed
python -c "import spacy; spacy.load('en_core_web_sm')" 2>/dev/null || {
    echo "Downloading spaCy model..."
    python -m spacy download en_core_web_sm
}

PYTHON_SERVICE_PORT=$PYTHON_PORT python main.py &
PYTHON_PID=$!

cd "$MINDSIGHT_ROOT"

# Wait for Python service to start
echo "Waiting for Python service to start..."
for i in $(seq 1 10); do
    if curl -s "http://127.0.0.1:$PYTHON_PORT/health" > /dev/null 2>&1; then
        echo "Python service ready."
        break
    fi
    sleep 1
done

# Build and run Electron
cd electron
npm run build
NODE_ENV=development electron dist/main.js --no-sandbox &
ELECTRON_PID=$!
cd "$MINDSIGHT_ROOT"

echo ""
echo "MindSight running from source!"
echo "Python PID: $PYTHON_PID"
echo "Electron PID: $ELECTRON_PID"
echo ""
echo "Press Ctrl+C to stop"

# Handle shutdown
trap "echo 'Stopping...'; kill $PYTHON_PID $ELECTRON_PID 2>/dev/null; exit 0" INT TERM

wait
