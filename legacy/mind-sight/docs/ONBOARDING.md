# Onboarding

Welcome to MindSight. This guide gets you from zero to a running development environment.

## Prerequisites

- Node.js 18+ (check with `node -v`)
- Python 3.10+ (check with `python3 --version`)
- npm 9+ (check with `npm -v`)
- Git

Optional:

- NVIDIA GPU with CUDA toolkit (for GPU acceleration)
- Apple Silicon Mac (for MPS acceleration)

## Clone and Install

```bash
git clone https://github.com/sanchez314c/mind-sight
cd mind-sight
npm install
```

## Python Setup

```bash
cd backend-python
python3 -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
python -m spacy download en_core_web_sm
```

## Run Development

```bash
./scripts/dev.sh
```

Or on Linux from source (bypasses Electron sandbox restrictions):

```bash
./scripts/run-source-linux.sh
```

## Verify It Works

1. Electron window opens
2. Dashboard shows zero conversations (no data imported yet)
3. Settings page shows Python service status

## Next Steps

- Read [docs/ARCHITECTURE.md](ARCHITECTURE.md) to understand the system design
- Read [docs/API.md](API.md) for the Python microservice API
- Import a Claude AI export from `docs/QUICK_START.md`

## Common Issues

| Issue                         | Fix                                              |
| ----------------------------- | ------------------------------------------------ |
| Python service fails to start | Check Python 3.10+ and venv activation           |
| GPU not detected              | Install CUDA toolkit or use MPS on Apple Silicon |
| Electron sandbox error        | Use `run-source-linux.sh` instead of `dev.sh`    |

For more, see [docs/TROUBLESHOOTING.md](TROUBLESHOOTING.md).

## END OF FILE
