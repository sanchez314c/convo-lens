# MindSight Installation Guide

## System Requirements

### Minimum Requirements

- **OS**: Linux (Ubuntu 22.04+), macOS 12+, Windows 10+
- **RAM**: 8 GB
- **Storage**: 2 GB free space
- **CPU**: 4 cores

### Recommended Requirements

- **OS**: Linux (Ubuntu 24.04), macOS 14+, Windows 11
- **RAM**: 16 GB
- **Storage**: 10 GB free space (for ML models)
- **CPU**: 8 cores
- **GPU**: NVIDIA (CUDA 11.8+) or Apple Silicon (MPS)

## Installation Methods

### Method 1: Pre-built Installer (Recommended)

#### Linux

```bash
# Download .AppImage or .deb package
wget https://github.com/sanchez314c/mind-sight/releases/download/v1.0.0/MindSight-1.0.0.AppImage

# Make executable and run
chmod +x MindSight-1.0.0.AppImage
./MindSight-1.0.0.AppImage
```

#### macOS

```bash
# Download and mount .dmg
open MindSight-1.0.0.dmg

# Drag to Applications folder
# Launch from Applications
```

#### Windows

```bash
# Download and run .exe installer
MindSight-Setup-1.0.0.exe

# Follow installation wizard
```

### Method 2: Run from Source

#### Prerequisites

1. **Node.js 20+**

```bash
# Install using nvm (recommended)
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.0/install.sh | bash
source ~/.bashrc
nvm install 20
nvm use 20
```

2. **Python 3.11+**

```bash
# Linux
sudo apt-get install python3.11 python3.11-venv

# macOS
brew install python@3.11

# Windows
# Download from python.org
```

3. **Build Dependencies**

**Linux:**

```bash
sudo apt-get install build-essential libgtk-3-dev libnotify-dev
```

**macOS:**

```bash
# No additional dependencies needed
```

**Windows:**

```bash
# Install Visual Studio Build Tools
# https://visualstudio.microsoft.com/downloads/
```

#### Clone and Install

```bash
# Clone repository
git clone https://github.com/sanchez314c/mind-sight.git
cd mind-sight

# Install dependencies
npm install

# Install Python dependencies
cd backend-python
python3 -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate
pip install -r requirements.txt

# Download spaCy model
python -m spacy download en_core_web_sm

# Return to root
cd ..

# Run from source
./run-source-linux.sh  # Linux
# or
./run-source-mac.sh    # macOS
# or
run-source-windows.bat # Windows
```

## GPU Setup (Optional but Recommended)

### NVIDIA GPUs

1. **Install CUDA Toolkit**

```bash
# Ubuntu
wget https://developer.download.nvidia.com/compute/cuda/repos/ubuntu2204/x86_64/cuda-keyring_1.0-1_all.deb
sudo dpkg -i cuda-keyring_1.0-1_all.deb
sudo apt-get update
sudo apt-get install cuda-toolkit-11-8
```

2. **Install PyTorch with CUDA**

```bash
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu118
```

### Apple Silicon (M1/M2/M3)

PyTorch with MPS support is included by default. No additional setup needed.

### Verify GPU Detection

```bash
cd backend-python
source venv/bin/activate
python -c "import torch; print(f'CUDA: {torch.cuda.is_available()}, MPS: {hasattr(torch.backends, \"mps\") and torch.backends.mps.is_available()}')"
```

## Troubleshooting

### Linux: Electron crashes on start

```bash
# Fix sandbox permissions
sudo sysctl -w kernel.unprivileged_userns_clone=1

# Or run with --no-sandbox flag
./MindSight --no-sandbox
```

### Python: Module not found errors

```bash
# Ensure virtual environment is activated
cd backend-python
source venv/bin/activate  # Linux/macOS
# or
venv\Scripts\activate     # Windows

# Reinstall dependencies
pip install -r requirements.txt
```

### GPU: CUDA out of memory

Reduce batch size in settings or use CPU-only mode.

### Port 61188 already in use

```bash
# Kill process using port 61188
lsof -ti:61188 | xargs kill -9  # Linux/macOS
netstat -ano | findstr :61188   # Windows, then taskkill /PID <pid> /F
```

## END OF FILE
