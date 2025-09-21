# MindSight - AI Assistant Context

## What This Is

MindSight is a desktop app for analyzing AI conversation exports (Claude, ChatGPT). It combines an Electron shell, React frontend, Node.js backend, and Python microservice with GPU-accelerated NLP.

## Tech Stack

- **Desktop**: Electron 28
- **Frontend**: React 18 + Vite + Tailwind CSS + Chart.js
- **Backend (Node)**: better-sqlite3 for database, parsers for Claude/ChatGPT JSON
- **Backend (Python)**: FastAPI + PyTorch + spaCy + FAISS + DistilBERT + SentenceTransformer
- **Build**: Turborepo monorepo with npm workspaces

## Project Structure

```
electron/          — Main process, IPC handlers, services (auto-updater, system-tray, python-manager)
renderer/          — React frontend (Vite + Tailwind)
backend-node/      — Node.js backend (SQLite, parsers, routes)
backend-python/    — FastAPI microservice (sentiment, skills, FAISS, SWARM)
shared/            — Shared TypeScript types
scripts/           — Dev and run scripts
legacy/            — Previous versions (LifeLens, AlignedMindMirror)
```

## Key Commands

```bash
npm install              # Install all workspace dependencies
./scripts/dev.sh         # Start all services for development
./scripts/run-source-linux.sh  # Run from source on Linux
npm run build            # Build all workspaces
npm run package          # Package Electron app
```

## Architecture Decisions

- **Monorepo with Turborepo**: Four workspaces (electron, renderer, backend-node, backend-python)
- **Python microservice**: GPU NLP requires PyTorch/CUDA which can't run in Node.js
- **FAISS for search**: 384-dimensional embeddings from SentenceTransformer (all-MiniLM-L6-v2)
- **SWARM agents**: 6 specialized analysis agents for insights generation
