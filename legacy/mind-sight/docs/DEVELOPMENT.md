# Development

## Monorepo Structure

MindSight uses npm workspaces with Turborepo. Four workspaces:

| Workspace      | Path              | Purpose                              |
| -------------- | ----------------- | ------------------------------------ |
| electron       | `electron/`       | Main process, IPC handlers, services |
| renderer       | `renderer/`       | React frontend (Vite + Tailwind)     |
| backend-node   | `backend-node/`   | SQLite database, parsers, API routes |
| backend-python | `backend-python/` | FastAPI NLP microservice             |

## Setup

```bash
npm install                    # Install all workspace dependencies
cd backend-python && python -m venv venv && source venv/bin/activate
pip install -r requirements.txt
python -m spacy download en_core_web_sm
```

## Running

```bash
./scripts/dev.sh               # Start all services concurrently
./scripts/run-source-linux.sh  # Linux with Electron sandbox fix
./run-source-mac.sh            # macOS
```

## Build Commands

| Command             | What It Does                              |
| ------------------- | ----------------------------------------- |
| `npm run dev`       | Start all workspaces in dev mode          |
| `npm run build`     | Build all workspaces                      |
| `npm run package`   | Package Electron app                      |
| `npm run typecheck` | Type check all TypeScript                 |
| `npm run clean`     | Remove all node_modules, dist, build dirs |

## Code Style

- TypeScript for Electron and renderer
- Python 3.10+ for backend with type hints
- React functional components with hooks
- Tailwind CSS for styling
