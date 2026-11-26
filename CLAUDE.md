# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

ConvoLens — Electron desktop app (v6.0.0) for searching, analyzing, and archiving AI chat conversations imported from Claude Code, OpenCode, BoltAI, and arbitrary JSON/JSONL/txt/md/pdf files.

## Commands

```bash
npm install              # installs + electron-rebuild (better-sqlite3 native module)
npm start                # launches Electron (production mode)
npm run dev              # launches with NODE_ENV=development + DevTools open
npm run build:linux      # electron-builder → AppImage + deb in dist/
npm run build:mac        # dmg (x64 + arm64)
npm run build:win        # nsis installer
./run-source-linux.sh    # npm install if needed, then `npx electron . --no-sandbox`
./run-source-mac.sh      # macOS equivalent

# Headless import CLI (no AI by default; refuses the live DB unless --live-i-am-sure)
ELECTRON_RUN_AS_NODE=1 npx electron scripts/import-cli.js --db <path> \
  --list <files.tsv> [--dry-run] [--ai] [--report <out.json>] [--create]
# --list TSV rows: "path<TAB>format" (claude-code-jsonl, chatgpt-export,
# chat-json, transcript, chat-html, sqlite-chat-db, leveldb-chat, opencode,
# codex-jsonl, gemini-cli, hermes, generic-jsonl; anything else = unknown)
```

Tests: `npm test` runs `node:test` suites under Electron's Node runtime (`ELECTRON_RUN_AS_NODE=1`) plus the ingest daemon's own tests. No linter configured. `electron-rebuild` runs as `postinstall` — required for `better-sqlite3` against the installed Electron ABI.

### Runtime prerequisites

- **Ollama at `localhost:11434`** with `nomic-embed-text` pulled — required for semantic search / embeddings. App runs without it; embeddings + historian semantic tool degrade.
- **API keys in `.env`** at repo root (loaded by `main.js` on boot): `ZAI_API_KEY` (Z.ai GLM), `MINIMAX_API_KEY`. Missing keys → that provider disabled.
- **Linux Electron sandbox**: `main.js` auto-appends `--no-sandbox` + `--disable-setuid-sandbox`. If launching manually without the wrapper script and hitting `credentials.cc: Permission denied`, either use the script or `sudo sysctl -w kernel.unprivileged_userns_clone=1`.

## Architecture

Three-tier Electron app: **main process** (Node) ↔ **preload bridge** (contextIsolation) ↔ **renderer** (vanilla JS, no framework).

### Main process (`main.js`, ~1500 lines)

Single-file orchestrator. Lazy-loads `lib/*` modules inside `app.whenReady()` via `loadModules()` so Electron is fully bootstrapped before native modules touch the runtime. Owns:

- Frameless transparent `BrowserWindow` (1400×1473, custom window controls in renderer)
- Menu, tray (opt-in via `app_config.tray_enabled`), auto-updater stub
- All `ipcMain.handle(...)` routes — naming convention matches preload: `db-*`, `ai-*`, `historian-*`, `chat-sessions-*`, `analytics-*`, `goals-*`, `settings-*`, `api-keys-*`, `imports-*`, `updater-*`, `import-*`
- Local HTTP API server on `127.0.0.1:18792` (used by external tools to query the DB without opening the UI)
- Import pipeline (see below)
- Path allowlist: `isPathAllowed()` restricts `get-file-content` IPC reads to `userData`, `temp`, `downloads`, `documents`, `desktop` roots

Database file: `{userData}/convo-lens.db` (SQLite + WAL).

### Preload (`preload.js`)

Exposes `window.electronAPI` via `contextBridge`. Every renderer → main call goes through this surface. When adding an IPC route, update **both** `preload.js` (expose) and `main.js` (`ipcMain.handle`) — renderer cannot reach `ipcRenderer` directly.

### Renderer (`renderer/`)

`index.html` + `app.js` (~120KB, vanilla JS) + `styles.css`. No build step, no bundler, no framework. Chart.js and marked are `require()`d via a small loader in `index.html`. Window controls (min/max/close) call `window-minimize|maximize|close` IPC.

### `lib/` — business logic modules

| File | Role |
|------|------|
| `database.js` | `ConvoLensDB` — all SQL, schema init (idempotent `CREATE TABLE IF NOT EXISTS`), prepared statements. Tables: `conversations`, `messages`, `ai_analysis`, `duplicate_pairs`, `embeddings`, `insights`, `threads`, `tags`, `collections`, `app_config`, `sentiment_data`, `extracted_skills`, `extracted_achievements`, `conversation_imports`, `goals`. |
| `ai-client.js` | Provider registry (`minimax`, `zai`). `complete()` tries primary provider, falls back to the other on failure. 5-min fetch timeout (reasoning models). |
| `import-agent.js` | AI-driven schema detection + extraction for unknown JSON/JSONL files. Caches mapping per file format across a batch. Also runs post-import summary / category / duplicate detection. |
| `source-adapters.js` | Direct parsers for known sources: Claude Code (`~/.claude/projects/*.jsonl`), OpenCode (`~/.local/share/opencode/opencode.db`, SQLite), BoltAI (macOS). Skips AI for these. |
| `parsers.js` | Format-specific message parsers. |
| `historian.js` | Tool-calling agent loop. Model: `glm-5-turbo` via Z.ai. Tools: `search_text`, `search_semantic`, `get_conversation`, etc. Max 10 tool rounds. |
| `embeddings.js` | Chunks conversations (2000 chars, 400 overlap), embeds via Ollama `nomic-embed-text` (768-dim), 4-way concurrency. Stored as BLOBs; cosine similarity in JS. |
| `insights.js` | Local heuristic engine (no API calls) — open-thread detection via regex patterns, topic clustering via Jaccard word overlap, abandoned-thread detection. |
| `sentiment.js` | Lexicon fallback + optional `@xenova/transformers` DistilBERT pipeline (marked `optionalDependencies` — absence = lexicon only). |
| `skills.js` | 14-category regex skill extractor, ~200 patterns. |
| `achievements.js` | Action-verb + impact-pattern achievement sentence detector. |
| `device.js` | GPU detection (nvidia-smi, Apple MPS). |
| `search.js` | Search helpers. |

### Import pipeline (9 steps)

`importFilesToDB()` in `main.js` runs each file through:

1. **Read** (`processFile`) — respects 200MB `MAX_FILE_SIZE`, parses JSON/JSONL/PDF up-front.
2. **Skip heuristics** — empty arrays, config objects (`darkMode`/`mcpServers`), pure `summary`/`debug` logs, `SKIP_FILENAMES` blacklist.
3. **Extract** — known format → `source-adapters.js` direct parser; unknown → `importAgent.detectAndExtract()` (AI schema detection).
4. **DB insert** — dedupe by content hash; collects `newConvIds`.
5. **AI analysis queue** — `importAgent.enqueue(newConvIds)` runs summary + category + duplicate check per conversation in background.
6. **Embeddings** — `embeddingsPipeline.embedAll()` chunks + embeds via Ollama.
7-9. **Sentiment / Skills / Achievements** — parallel post-import passes.

**Large-batch guard**: imports >100 conversations skip steps 6-9 automatically (prevents UI freeze / API flood). User reprocesses manually via Settings → Reprocess All.

### Key integration contracts

- **Adding a new import source**: add entry to `SOURCES` in `source-adapters.js`, write an `extract*Sessions(path)` function returning canonical conversation objects (`{id, title, source, messages[], createdAt, ...}`), wire it into the `ipcMain.handle('import-source', ...)` switch in `main.js`.
- **Adding a renderer→main IPC call**: add to `preload.js` `electronAPI` object, add matching `ipcMain.handle()` in `main.js`.
- **Adding a DB column**: edit `_init()` in `database.js`. Schema uses `CREATE TABLE IF NOT EXISTS` so fresh DBs get it; **existing user DBs need an explicit `ALTER TABLE` migration** added to `_init()` — check existing migrations in that method before adding new ones.
- **Adding an AI provider**: extend `PROVIDERS` map in `ai-client.js` with `baseUrl`, `envKey`, `models[]`, `defaultModel`, wire any provider-specific handling in `_dispatch()`.

## Gotchas

- The `.env` loader in `main.js` runs before Electron is ready so keys are available to all modules. Only sets vars that aren't already in `process.env` (so shell-exported keys win).
- `better-sqlite3` must match the Electron ABI. If you change the Electron version in `package.json`, `electron-rebuild` runs via `postinstall`; if builds crash on native modules, run `npx electron-rebuild` manually.
- The Historian agent uses `glm-5-turbo` specifically (see `HISTORIAN_MODEL` in `historian.js`) — it is separate from the user-selectable analysis model. Changing the user's provider does not change the historian's.
- GLM-5.1+ responses may contain `<think>...</think>` reasoning blocks. `tryParseJSON()` in `import-agent.js` strips these before parsing.
- `renderer/app.js` is ~120KB vanilla JS. There is no module system — functions are global. Search for function names by string rather than assuming imports.
- Frameless + transparent window means CSS controls *all* chrome; breaking `-webkit-app-region: drag` regions makes the window unmovable.
