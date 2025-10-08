#!/bin/bash
# MindSight Development Script
# Starts all services in development mode
# Ports: Vite=55579 | Python=61188 | Electron=60207

set -e

MINDSIGHT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$MINDSIGHT_ROOT"

echo "Starting MindSight Development Environment..."
echo "Root: $MINDSIGHT_ROOT"

# Port configuration
VITE_PORT=${VITE_PORT:-55579}
PYTHON_PORT=${PYTHON_PORT:-61188}
ELECTRON_PORT=${ELECTRON_PORT:-60207}

echo "Ports: Vite=$VITE_PORT | Python=$PYTHON_PORT | Electron=$ELECTRON_PORT"

# Check if node_modules exists
if [ ! -d "node_modules" ]; then
    echo "Installing root dependencies..."
    npm install
fi

# Install workspace dependencies
echo "Installing workspace dependencies..."
npm install --workspace=electron --workspace=renderer --workspace=backend-node --workspace=shared 2>/dev/null || \
  npm install --workspace=electron --workspace=renderer --workspace=backend-node 2>/dev/null || true

# Check Python environment
echo "Setting up Python environment..."
cd backend-python
if [ ! -d "venv" ]; then
    echo "Creating Python virtual environment..."
    python3 -m venv venv
fi

source venv/bin/activate
pip install -q -r requirements.txt

# Download spaCy model if needed
python -c "import spacy; spacy.load('en_core_web_sm')" 2>/dev/null || {
    echo "Downloading spaCy language model..."
    python -m spacy download en_core_web_sm || echo "WARNING: spaCy model download failed - install manually if needed"
}

cd "$MINDSIGHT_ROOT"

# Build Electron preload
echo "Building Electron preload script..."
cd electron
npm run build
cd "$MINDSIGHT_ROOT"

# Start services in parallel
echo "Starting services..."

# Start Python microservice
echo "Starting Python NLP microservice on port $PYTHON_PORT..."
cd backend-python
source venv/bin/activate
PYTHON_SERVICE_PORT=$PYTHON_PORT python main.py &
PYTHON_PID=$!
cd "$MINDSIGHT_ROOT"

# Wait for Python service to be ready
echo "Waiting for Python service to start..."
for i in $(seq 1 10); do
    if curl -s "http://127.0.0.1:$PYTHON_PORT/health" > /dev/null 2>&1; then
        echo "Python service ready."
        break
    fi
    sleep 1
done

# Start Vite dev server
echo "Starting Vite dev server on port $VITE_PORT..."
cd renderer
VITE_PORT=$VITE_PORT npm run dev &
VITE_PID=$!
cd "$MINDSIGHT_ROOT"

# Wait for Vite to be ready
echo "Waiting for Vite dev server..."
for i in $(seq 1 15); do
    if curl -s "http://localhost:$VITE_PORT" > /dev/null 2>&1; then
        echo "Vite server ready."
        break
    fi
    sleep 1
done

# Start Electron app
echo "Starting Electron app..."
cd electron
NODE_ENV=development electron dist/main.js --no-sandbox &
ELECTRON_PID=$!
cd "$MINDSIGHT_ROOT"

echo ""
echo "MindSight development environment started!"
echo ""
echo "Services running:"
echo "  - Python NLP: http://127.0.0.1:$PYTHON_PORT (PID: $PYTHON_PID)"
echo "  - Vite Dev:   http://localhost:$VITE_PORT (PID: $VITE_PID)"
echo "  - Electron:   (PID: $ELECTRON_PID)"
echo ""
echo "Press Ctrl+C to stop all services"
echo ""

# Trap shutdown
trap "echo 'Stopping services...'; kill $PYTHON_PID $VITE_PID $ELECTRON_PID 2>/dev/null; exit 0" INT TERM

wait
