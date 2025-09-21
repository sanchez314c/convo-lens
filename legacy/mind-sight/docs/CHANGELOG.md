# Changelog

All notable changes are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/).

## [1.0.0] — 2026-03-14

### Added

- MindSight unified desktop app combining LifeLens and AlignedMindMirror
- Electron 28 desktop shell with IPC bridge
- React 18 + Vite + Tailwind CSS renderer
- SQLite database with unified schema (better-sqlite3)
- Python FastAPI microservice for GPU-accelerated NLP
- DistilBERT sentiment analysis with CUDA/MPS/CPU fallback
- spaCy GPU-accelerated skill extraction (200+ patterns, 15 categories)
- Achievement detection with action verb patterns and sentiment scoring
- SentenceTransformer embeddings (all-MiniLM-L6-v2, 384 dims)
- FAISS vector similarity search with GPU support
- SWARM multi-agent analysis (6 specialized agents)
- Claude AI and ChatGPT JSON import parsers
- Turborepo monorepo with 4 workspaces
- System tray support and auto-updater scaffolding
- Cross-platform run scripts (Linux, macOS, Windows)
- Comprehensive documentation (14 docs files)

### Fixed

- Audit findings (see AUDIT_REPORT.md for full list)
- Python startup race condition
- FAISS bare except swallowing errors
- Missing `electron-log` dependency
- `DeviceManager._force_cpu` not working correctly
- Hardcoded wrong port in SettingsPage

## [0.0.0] — 2026-02-08

### Added

- Initial project scaffold from legacy LifeLens and AlignedMindMirror

## END OF FILE
