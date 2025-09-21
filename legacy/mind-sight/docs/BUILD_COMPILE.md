# Build & Compile

## Build System

MindSight uses Turborepo to orchestrate builds across 4 workspaces.

## Build Commands

```bash
npm run build      # Build all workspaces
npm run package    # Package Electron app for distribution
```

## Workspace Builds

| Workspace      | Build Tool          | Output               |
| -------------- | ------------------- | -------------------- |
| electron       | TypeScript compiler | `electron/dist/`     |
| renderer       | Vite                | `renderer/dist/`     |
| backend-node   | TypeScript compiler | `backend-node/dist/` |
| backend-python | N/A (interpreted)   | Runs from source     |

## Electron Packaging

The `npm run package` command in the electron workspace creates platform-specific distributables.

## Python Dependencies

The Python backend requires a virtual environment with PyTorch, spaCy, FAISS, transformers, and sentence-transformers. See `backend-python/requirements.txt`.
