# Contributing to MindSight

Thanks for your interest. This document covers how to set up the dev environment, submit changes, and what the review process looks like.

## Development Setup

You'll need Node.js 20+, Python 3.11+, and optionally a CUDA-capable GPU.

```bash
# Clone and install
git clone https://github.com/sanchez314c/mind-sight.git
cd mind-sight
npm install

# Python environment
cd backend-python
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
python -m spacy download en_core_web_sm
cd ..

# Start development
./scripts/dev.sh
```

On Linux, the Electron sandbox needs a kernel setting:

```bash
sudo sysctl -w kernel.unprivileged_userns_clone=1
```

Or just use `./run-source-linux.sh`, which handles that automatically.

## Project Structure

The codebase is a monorepo with four workspaces:

- `electron/` - Electron main process (TypeScript). Entry point is `electron/main/main.ts`. IPC handlers live in `electron/ipc-handlers/`, services in `electron/services/`.
- `renderer/` - React 18 frontend (Vite + Tailwind). Entry is `renderer/src/main.tsx`, routes via `App.tsx` state.
- `backend-python/` - FastAPI microservice on port 61188. Entry is `backend-python/main.py`. Services in `app/services/`.
- `backend-node/` - Node.js parsers and database schema used by the Electron main process.

## How to Contribute

1. Fork the repo and create a feature branch from `main`.
2. Make your changes with clear, focused commits.
3. If you're adding a new NLP service, add it to `backend-python/app/services/` and register it in `main.py`'s lifespan context.
4. If you're adding a new IPC channel, define it in `electron/main/preload.ts` (inside `API_CHANNELS`) and register the handler in the appropriate `electron/ipc-handlers/` file.
5. Test your changes using `./scripts/dev.sh`.
6. Open a pull request against `main` with a description of what changed and why.

## Code Style

- TypeScript: use strict mode, prefer explicit return types on exported functions.
- Python: follow PEP 8, use type hints, keep services stateless where possible.
- All Python services use lazy model loading via `_load_model()` pattern to avoid startup cost.
- Progress updates to the Electron process use the `PROGRESS:{json}` stdout protocol defined in `AGENTS.md`.

## Reporting Issues

Open a GitHub issue with:

- OS and Python/Node versions
- Whether a GPU is present and which device was detected (check Python startup logs)
- The full error output
- Steps to reproduce

## Pull Request Checklist

- [ ] No hardcoded paths or credentials
- [ ] New Python dependencies added to `backend-python/requirements.txt`
- [ ] New IPC channels registered in both `preload.ts` and the relevant handler
- [ ] `docs/CHANGELOG.md` updated with the change

## License

By contributing, you agree your changes will be licensed under the MIT License.
