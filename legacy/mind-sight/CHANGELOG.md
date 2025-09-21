# MindSight Changelog

## [1.0.4] - 2026-03-14 - Neo-Noir Glass Monitor Design System Restyle

### Changed

- **ImportPage.tsx**: Fully restyled to Neo-Noir Glass Monitor. Replaced all Tailwind slate/blue classes with `drop-zone`, `glass-card`, `btn-neo-primary`, `list-item-card`, and CSS variable color tokens. Platform cards now use `glass-card` with teal/green/blue accent left-borders.
- **InsightsPage.tsx**: Replaced Tailwind utility soup with `glass-card`, `btn-neo-primary`, `btn-neo-secondary`, `neo-progress-track/fill`, and design token colors. Confidence bars now use the Neo-Noir progress component.
- **GoalsPage.tsx**: Replaced `bg-blue-600` filter buttons with `neo-tab`/`neo-tabs`. GoalCard uses `glass-card` with Neo-Noir progress bar. Completion state uses `--success` token instead of hard green.
- **AnalyticsPage.tsx**: Replaced `card` + Tailwind color classes with `glass-card`, `stat-card`, and CSS token accents. Chart colors updated to Neo-Noir palette (teal, purple, cyan, amber, emerald). Chart grid/tick colors use design-system opacity values.
- **SettingsPage.tsx**: Replaced all `card`, toggle, `InfoRow`, `SettingRow`, `StatusIndicator` Tailwind implementations with `glass-card`, `neo-toggle-track/thumb`, `info-row`, `setting-row`, `neo-select` CSS classes. Tab bar uses `neo-tabs`/`neo-tab` with teal active state. Data management uses `btn-neo-danger` for destructive action.
- **Header.tsx**: Cleaned up remaining slate classes to use CSS variables and inline Neo-Noir styles (component is not rendered in App.tsx but kept for compatibility).

## [1.0.3] - 2026-03-14 - Forensic Security & Quality Audit

### Security — CRITICAL

- **C-01** `electron/ipc-handlers/database.ts` + `preload.ts`: Removed `db:query` and `db:execute` from contextBridge. Raw SQL execution from renderer was a direct injection vector.
- **C-02** `electron/ipc-handlers/file-ops.ts`: Added `isPathAllowed()` containment check to `file:readFile`. Paths outside userData/temp/downloads/documents/desktop are now rejected.

### Security — HIGH

- **H-01** `file-ops.ts`: Added same path containment check to `file:writeFile`. Prevents renderer from overwriting arbitrary files.
- **H-02** `electron/ipc-handlers/window.ts`: `window:toggleDevTools` now blocked in production (`app.isPackaged === true`).
- **H-03** `electron/services/python-manager.ts`: Renamed `_isRunning` private field; added `isRunning()` method satisfying the `PythonManager` interface declared in `python-service.ts`. Previous mismatch caused `TypeError` at runtime.
- **H-04** `python-manager.ts`: Rewrote `start()` with single-settle guard. Exit before readiness now correctly rejects the original Promise; restart logic runs independently and cannot double-settle.
- **H-05** `backend-python/app/services/faiss_service.py`: Replaced bare `except:` with `except Exception as e:` in `save_index()`. Added nested error logging; re-raises on total failure to prevent silent index data loss.
- **H-06** `backend-python/main.py`: Moved `import json` to module level. Was only imported inside a route handler; `_run_analysis_pipeline` would raise `NameError` if called from other paths.
- **H-07** `renderer/src/components/conversations/ConversationsPage.tsx`: Moved `MessageSquare` import to file top.

### Fixed — MEDIUM

- **M-02** `backend-python/app/services/device_manager.py`: `DeviceManager.__init__` now sets the class-level `_force_cpu` flag and resets cached device detection. Previously `force_cpu=True` on instance init had no effect.
- **M-04** `backend-python/main.py`: Fixed `_extract_messages(data: any)` → `_extract_messages(data: Any)`. `any` is not a valid Python type annotation.
- **M-05** `renderer/src/components/settings/SettingsPage.tsx`: Corrected NLP service port display from hardcoded `"8765"` to `"61188"`.
- **M-07** `backend-python/app/services/swarm_service.py`: Added `SWARM_HISTORY_MAX = 100` cap to prevent unbounded in-memory history growth.

### Fixed — LOW / INFO

- **L-01** `electron/ipc-handlers/file-ops.ts`: `generateId()` now uses `crypto.randomUUID()` instead of `Date.now() + Math.random()`.
- **L-06** `backend-python/main.py`: Wrapped synchronous `sentiment_analyzer.analyze_messages()`, `skill_extractor.extract()`, and `achievement_detector.detect()` calls in `asyncio.to_thread()` to prevent event loop blocking during analysis.
- **I-02** `electron/ipc-handlers/database.ts`: Added numeric coercion and range clamping (`1–500`) for `limit` and `offset` parameters in `db:getConversations` and `db:getInsights`.
- **I-03** `electron/package.json`: Added `electron-log` to dependencies (was imported in `auto-updater.ts` but missing from manifest).
- **I-04** `backend-python/requirements.txt`: Removed unused `loguru` dependency.

### Added

- `AUDIT_REPORT.md`: Full forensic code quality audit report with all findings, severity ratings, and remediation notes.

## [1.0.2] - 2026-03-14 - Repository Compliance Audit

### Changed

- Ports randomized: Vite=55579, Python=61188, Electron=60207 (was 5173/8765)
- Updated all port references across Electron main, python-service.ts, python-manager.ts, backend-python/main.py, CORS config, docs, AGENTS.md
- Author field updated to J. Michaels (sanchez314c) in root and electron package.json
- GitHub URLs corrected from mastercontrol to sanchez314c across all files
- .nvmrc updated to Node 24
- Electron main process: injected Linux platform flags (enable-transparent-visuals, disable-gpu-compositing, no-sandbox) before app.whenReady()
- Electron dev script: added --no-sandbox flag
- run-source-linux.sh, run-source-mac.sh, run-source-windows.bat, scripts/dev.sh, scripts/run-source-linux.sh: port env vars, wait-for-service health checks
- scripts/dev.sh: reads VITE_PORT/PYTHON_PORT env vars for port management
- .gitignore: added .\_\* and legacy/\*\* exclusion pattern

### Added

- .gitkeep to all empty active project directories (backend-node/, renderer/, backend-python/)
- .gitkeep to electron/renderer scaffold placeholder directories

## [1.0.1] - 2026-03-14 -- Documentation Standardization

### Added

- CODE_OF_CONDUCT.md, SECURITY.md, CLAUDE.md
- .github/ISSUE_TEMPLATE/bug_report.md, feature_request.md
- .github/PULL_REQUEST_TEMPLATE.md
- docs/README.md (index), docs/DEVELOPMENT.md, docs/API.md, docs/BUILD_COMPILE.md
- docs/DEPLOYMENT.md, docs/FAQ.md, docs/TROUBLESHOOTING.md, docs/TECHSTACK.md
- docs/WORKFLOW.md, docs/QUICK_START.md, docs/LEARNINGS.md, docs/PRD.md, docs/TODO.md

### Moved

- docs/DOCUMENTATION_INDEX.md to archive/ (replaced by docs/README.md)
- docs/VERSION_MAP.md to archive/ (root VERSION_MAP.md is canonical)

## [1.0.0] - 2026-02-08 - COMPLETE IMPLEMENTATION

### ✅ ALL 18 PHASES COMPLETE

MindSight is now a fully functional desktop application combining ALL features from LifeLens and AlignedMindMirror.

### Complete Feature Matrix

| Phase | Feature                      | Status      |
| ----- | ---------------------------- | ----------- |
| 1     | Project Structure & Monorepo | ✅ Complete |
| 2     | Electron Main Process & IPC  | ✅ Complete |
| 3     | React Renderer with Vite     | ✅ Complete |
| 4     | Unified SQLite Database      | ✅ Complete |
| 5     | Claude/ChatGPT Parsers       | ✅ Complete |
| 6     | Python CUDA NLP Service      | ✅ Complete |
| 7     | GPU Sentiment (DistilBERT)   | ✅ Complete |
| 8     | GPU Skills (spaCy)           | ✅ Complete |
| 9     | Achievement Detection        | ✅ Complete |
| 10    | FAISS Semantic Search        | ✅ Complete |
| 11    | SWARM Multi-Agent            | ✅ Complete |
| 12    | Conversation UI              | ✅ Complete |
| 13    | Analytics Charts             | ✅ Complete |
| 14    | Insights & Goals             | ✅ Complete |
| 15    | File Import UI               | ✅ Complete |
| 16    | System Integration           | ✅ Complete |
| 17    | Development Scripts          | ✅ Complete |
| 18    | Documentation                | ✅ Complete |

### Technology Stack

| Layer      | Technology                     |
| ---------- | ------------------------------ |
| Desktop    | Electron 28                    |
| Frontend   | React 18 + Vite + Tailwind CSS |
| Charts     | Chart.js 4.4                   |
| Database   | SQLite + better-sqlite3        |
| Python     | FastAPI                        |
| GPU        | PyTorch + spaCy + FAISS        |
| Sentiment  | DistilBERT                     |
| Embeddings | SentenceTransformer            |
| Search     | FAISS (384 dims)               |

### Quick Start

```bash
cd /home/user/Desktop/Projects/00_github-INPROCESS/mind-sight

# Install dependencies
npm install

# Start development
./scripts/dev.sh
```

**END OF LINE.**

---

## [1.0.0-audit] - 2026-02-08 - REPOSITORY COMPLIANCE AUDIT

### ✅ REPOAUDIT FULL MODE COMPLETE

All repository compliance issues have been automatically fixed.

### Audit Fixes

| Category      | Action                                                                           | Status      |
| ------------- | -------------------------------------------------------------------------------- | ----------- |
| Directories   | Created archive/, docs/, resources/icons/, tests/                                | ✅ Complete |
| Files         | Created AGENTS.md, LICENSE, .editorconfig, .nvmrc, .python-version               | ✅ Complete |
| Run Scripts   | Created run-source-linux.sh, run-source-mac.sh, run-source-windows.bat           | ✅ Complete |
| Documentation | Created VERSION_MAP.md, ARCHITECTURE.md, INSTALLATION.md, DOCUMENTATION_INDEX.md | ✅ Complete |
| Configuration | Updated .gitignore with missing patterns                                         | ✅ Complete |
| Package JSON  | Added repository metadata and keywords                                           | ✅ Complete |
| Permissions   | Set executable permissions on shell scripts                                      | ✅ Complete |

### New Files Added

- `AGENTS.md` - AI agents and services documentation
- `LICENSE` - MIT License
- `.editorconfig` - Editor configuration
- `.nvmrc` - Node.js version specification (20)
- `.python-version` - Python version specification (3.11)
- `run-source-linux.sh` - Linux run script
- `run-source-mac.sh` - macOS run script
- `run-source-windows.bat` - Windows run script
- `docs/VERSION_MAP.md` - Component version mapping
- `docs/ARCHITECTURE.md` - System architecture documentation
- `docs/INSTALLATION.md` - Installation guide
- `docs/DOCUMENTATION_INDEX.md` - Documentation index

### Repository Structure

```
mind-sight/
├── archive/          # Timestamped backups
├── docs/             # Documentation suite
├── resources/icons/  # Application icons
├── tests/            # Test files
├── legacy/           # Legacy applications
├── electron/         # Electron main process
├── renderer/         # React frontend
├── backend-node/     # Node.js backend
└── backend-python/   # Python microservice
```

**END OF LINE.**
