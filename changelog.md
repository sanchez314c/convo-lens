# ConvoLens Changelog

## v6.1.3 (window fix) - 2026-12-11 22:56

### Window Chrome by Desktop (Hyprland compositor vs app-drawn)
- New `lib/windowChrome.js`: `detectWindowChrome` (Hyprland via `HYPRLAND_INSTANCE_SIGNATURE` or `XDG_CURRENT_DESKTOP` → 'compositor'; everything else → 'app'), `usesAppDrawnResize` (Linux/Windows with app chrome), `needsX11ForAppResize`.
- `preload.js` exposes `windowChrome` (inline mirror of the detection — sandboxed preloads can't require local files).
- `renderer/resize-handles.js` (new) adds `html.compositor-chrome` on Hyprland; `renderer/styles.css` removes the margin/shadow under that class (the window IS the panel).
- App chrome (GNOME, KDE, Windows, macOS): 40px transparent body margin with a `body::before` rounded shadow (radius = `--nn-border-radius`, 12px), layered so it fades inside the margin and never clips square.

### App-drawn resize
- New `lib/windowResize.js`: `resizedBounds` (edge-drag math, min 900×600), `sanitizeBounds` (renderer IPC validation), `MIN_WINDOW_SIZE`.
- `renderer/resize-handles.js`: grab strips on all 4 edges + 4 corners at the visible panel edge, correct cursors, pointer-capture drag with rAF throttle, driving new IPC `window-get-bounds` / `window-set-bounds` (validated + clamped in main).
- `main.js`: `resizable: false` + `minWidth`/`minHeight` (900×600) where the app draws its own resize (Linux non-Hyprland, Windows); `ozone-platform=x11` (XWayland) appended before ready on non-Hyprland Linux; macOS keeps native resize.

### Hyprland window controls
- New `lib/hyprlandWindowControls.js`: minimize/maximize via the desktop's own commands addressed to this window (matched by main-process pid in `hyprctl clients -j`): `hl.dsp.window.fullscreen` Lua dispatcher with classic `fullscreen 1` fallback; Omarchy's `omarchy-hyprland-window-minimize` with `special:minimized` workspace fallback. All paths resolve false → Electron fallback.
- `main.js` `window-minimize`/`window-maximize` handlers try the compositor controls first on Hyprland.
- Tests: `test/windowChrome.test.js`, `test/windowResize.test.js`, `test/hyprlandWindowControls.test.js` (17 new tests, 77 total pass).

## v6.1.3 - 2026-04-21 22:08

### Dup Scan — Raised Default Threshold (0.95 → 0.99)
- User visual review of first scan surfaced many false positives at 0.95: "Dark Mode PC Dashboard UI Breakdown" vs "IQOON Beta Futuristic Dark Dashboard Theme" (sim 0.9634), "Server Sentience" vs "Cybersecurity Path for AI Hacker" (0.9627), "Cortana Voice Recognition Test" vs "Quantum AI: Cortana's Evolving Consciousness" (0.9625), "Prompt Compression" vs "SWARM Framework" (0.9607), etc. Topical overlap, not duplicates.
- Root cause: `nomic-embed-text` produces high base cosine similarity (~0.85-0.95) for well-formed technical English chats that share any domain terms. Centroid averaging over a full conversation further smooths out per-chunk specificity, so two unrelated convs in the same domain cluster sit above 0.95 by accident. Threshold 0.95 was too permissive for this embedding model on this corpus.
- Bumped default threshold from 0.95 to 0.99 across: `lib/embeddings.js` (both `findDuplicatesByCentroid` and `findDuplicatesForConversations` defaults, plus jsdoc), `main.js` (import auto-scan at line ~433, embed-all auto-scan at line ~1062, and IPC `dup-scan-embeddings` handler default at line ~804), `renderer/index.html` threshold input (`value="0.99"`, `step=0.005`, `min=0.90`, wider width and explanatory title tooltip).
- Rationale for 0.99: re-imports of the same conversation produce essentially identical centroids (floating-point rounding only) and score ~0.999+. 0.99 catches those without admitting topical neighbors. Lowering the UI input re-opens the softer near-dup zone for manual fishing.
- Cleaned the 53 polluted `duplicate_pairs` rows left over from the 0.95 scan (`DELETE FROM duplicate_pairs WHERE match_type='embedding_centroid'`). Next scan starts clean.

## v6.1.2 - 2026-04-21 22:04

### Dup Scan — Orphan Embedding FK Crash Fix
- Manual full scan crashed after writing 53 pairs with `SQLITE_CONSTRAINT_FOREIGNKEY` at `lib/database.js:1124` (`saveDuplicatePair`). Root cause: `embeddings` table had 13,631 distinct `conversation_id` values but `conversations` only had 12,617 — 1,014 orphan embedding IDs from pre-CASCADE deletions. Centroid builder blindly grouped by `conversation_id`, then tried to insert pairs where one side had no matching `conversations` row, tripping the FK on `duplicate_pairs.conversation_id_a/b`.
- Added `getValidConversationIdSet()` helper in `lib/database.js` returning a `Set<string>` of live conversation ids.
- `_buildConversationCentroids()` in `lib/embeddings.js` now fetches the valid-id set up front and skips any embedding chunk whose `conversation_id` isn't in it. Logs the skip count (`[Embeddings] Skipped N orphan embedding chunks`). Both the full scan and incremental `findDuplicatesForConversations` path get the fix for free since they share the centroid builder.
- Added `deleteOrphanEmbeddings()` helper for optional cleanup of the orphan rows (not auto-run — data-deleting, user's call).

## v6.1.1 - 2026-04-21 21:55

### Near-Duplicate Detection — Auto-Scan on Import / Embed Completion
- New `EmbeddingsPipeline.findDuplicatesForConversations(newConvIds, { threshold, onProgress })` in `lib/embeddings.js` — incremental O(K × N) scan comparing each new conversation's centroid against every other centroid. Skips pairs already present in `duplicate_pairs` (match_type='embedding_centroid') so append-only semantics hold across many import cycles. Does NOT clear existing rows (unlike the manual full-scan path).
- Added `_dupScanning` single-flight lock on the pipeline (guards both the full and incremental scans) and a public `isDupScanning()` probe.
- Import path hook in `main.js` Step 5b (~line 432): after `embedAll` resolves for a post-import batch, auto-trigger `findDuplicatesForConversations(newConvIds)`. Emits `dup-scan-progress` during the run and `dup-auto-scan-complete` with `{scanned, pairsFound, durationMs, trigger:'import'}` when done.
- Manual embed path (`historian-embed-all` IPC at main.js:1049-1081) now also snapshots embedded conv IDs pre/post, diffs to find newly-embedded convs, and fires the same auto-scan with `trigger:'embed-all'`.
- Preload bridge: new `onDupAutoScanComplete(callback)` event subscription in `preload.js`.
- Dashboard wiring in `renderer/app.js`: on `dup-auto-scan-complete` event, refresh the pair-count badge from DB, show per-trigger progress text ("auto-scan (import) · 12 new · 3 new pairs · 0.8s"), toast notification when new pairs are found.
- Validated via electron-node standalone: 3 new convs scanned against 3 existing, 3 pairs found (N1~X1, N1~N3 intra-batch, N3~X1), orthogonal N2 correctly excluded, re-run of the same IDs returns 0 new pairs (existing-skip), single-flight lock in place.
- **Why event-driven not polling**: a continuous background loop would rescan unchanged data forever. Centroids only change when embeddings change, which only happens on import. "Zero duplicates" is a user-resolution steady state (delete/dismiss pairs), not something a scanner can reach by running more often.
- Backups: `lib/embeddings.js.backup.20260421_214955`, `main.js.backup.20260421_214955`, `preload.js.backup.20260421_214955`, `renderer/app.js.backup.20260421_214955`.

## v6.1.0 - 2026-04-21 21:42

### Near-Duplicate Detection — Embedding Centroid Cosine Similarity
- New `EmbeddingsPipeline.findDuplicatesByCentroid({ threshold, clearExisting, onProgress })` in `lib/embeddings.js:400-501`. Builds one centroid per conversation by averaging its chunk embeddings, then does all-pairs cosine similarity via precomputed L2 norms. Pairs at or above the threshold (default 0.95) are written to `duplicate_pairs` with `match_type='embedding_centroid'`. `clearExisting=true` wipes prior rows of the same type first so re-runs are idempotent. Yields to the event loop every 200 outer iterations so UI progress paints.
- New DB helpers in `lib/database.js`: `clearDuplicatePairsByType(matchType)`, `getDuplicatePairStats()`, `getAllDuplicatePairsWithTitles(limit)`, `deleteDuplicatePair(pairId)` (lines ~1144-1200).
- IPC handlers in `main.js`: `dup-scan-embeddings` (runs the scan, streams progress via `dup-scan-progress`), `dup-list-pairs`, `dup-delete-pair`, `dup-clear-type`. Inserted before the existing `db-get-duplicates` handler.
- Preload bridge in `preload.js`: `dupScanEmbeddings`, `dupListPairs`, `dupDeletePair`, `dupClearType`, `onDupScanProgress`.
- Dashboard UI: new "Duplicate Detection" panel in `renderer/index.html` (pair count, progress bar, threshold input, Review Pairs button). Review modal at the same file lists all flagged pairs with titles/source/msg counts/similarity; actions are "Dismiss Pair" (remove from `duplicate_pairs`), "Delete A", "Delete B" (cascade-deletes the losing conversation via existing `db-delete-conversation`).
- Renderer wiring in `renderer/app.js` inside `bindDupUI` IIFE — threshold input clamped to 0.5–1.0, progress subscription, modal open/close, click delegation for pair actions, initial pair count load on page ready.
- Validated via electron-node standalone script: centroid math correct, near-dup found (sim ≈ 1.0), orthogonal conv excluded, clear-by-type returns 1, re-run is idempotent (total stays at 1), stricter threshold reduces hits, progress events stream correctly with `done` as final phase.
- Backups: `lib/embeddings.js.backup.20260421_213553`, `lib/database.js.backup.20260421_213553`, `main.js.backup.20260421_213553`, `preload.js` unchanged pre-existing state, `renderer/index.html.backup.20260421_213553`, `renderer/app.js.backup.20260421_213553`.
- **Cost note**: at 12,618 conversations × 768-dim centroids, full scan is ~80M dot products, expected ~2 minutes wall-clock. No LLM calls, runs entirely on CPU against already-computed embeddings.

## v6.0.2 - 2026-04-21 20:12

### Import Dedupe — id-collision crash fix
- `insertConversation` in `lib/database.js` previously deduped only by `content_hash`, then blindly `INSERT`ed with `conv.id` as PK. A conversation already in the DB under the same id but with different content (e.g. skeleton row from prior `parseGrokIndex` vs full `parseRawGrokExport` content) slipped past hash-dedupe and crashed the insert with `UNIQUE constraint failed: conversations.id`.
- Added `_stmts.findById` prepared statement (`lib/database.js:322-324`) and an id-existence pre-check right after the hash check (`lib/database.js:681-688`). Id collision → `{ inserted: false, duplicateOf, reason: 'id_collision' }`, same semantics as hash collision.
- Validated via standalone electron-node script: fresh insert OK, same-id different-content returns duplicate with `reason: 'id_collision'`, same-content different-id still caught by hash dedupe.
- Triggered by Grok xAI export import (1094 convs, 1 errored on `76c27f24-…` "Audio Connection Check" which already existed in DB as a partial from an earlier index-style import).
- Backup: `lib/database.js.backup.20260421_201200`, DB `archive/db-backups/20260421_201200-pre-dedupe-fix.db`.

## v6.0.1 - 2026-04-16 23:55

### Historian — Model Upgrade + Query Decomposition + Parallel Tool Execution
- Historian model upgraded `glm-5-turbo` → `glm-5.1` (`lib/historian.js:11`) — stronger planning/decomposition, fewer broad greedy searches
- System prompt now explicitly instructs decomposition: "one distinct sub-question = one tool call, prefer 5-8 narrow parallel queries over 1-2 broad ones" with worked example and search_text-vs-search_semantic guidance (`lib/historian.js:_buildSystemPrompt`)
- Tool execution loop parallelized: `for...of await` → `Promise.all` over all tool_calls in a single assistant message (`lib/historian.js:315-344`). Each tool failure isolated via per-call catch so one bad tool can't tank the batch. Assistant tool_calls message preserves OpenAI contract; tool_call_id keeps tool result association order-independent.
- Backup: `lib/historian.js.backup.20260416_*`

## v6.0.0 - 2026-03-27 21:30

### mind-sight Feature Port — Analysis Engine, Analytics, Goals, System Tray

**New Analysis Modules (ported from mind-sight):**
- New `lib/sentiment.js` — SentimentAnalyzer with 32-word positive + 33-word negative lexicon fallback, optional @xenova/transformers DistilBERT pipeline, per-message POSITIVE/NEGATIVE/NEUTRAL scoring, post-import hook
- New `lib/skills.js` — SkillExtractor with 14 categories, ~200 regex patterns (programming, ai-ml, genai-llm, nlp, computer-vision, data-science, ml-frameworks, mlops, web-mobile, devops-cloud, database, security, big-data, soft-skills), 21-entry normalization map, confidence scoring
- New `lib/achievements.js` — AchievementDetector with 25 action verb patterns, 7 impact patterns (%/$, user counts, awards), first-person pronoun bonus, sentiment-enhanced scoring, post-import hook
- New `lib/device.js` — GPU detection utility (NVIDIA via nvidia-smi, Apple MPS via platform check)

**Database Schema Extensions (6 new tables):**
- `app_config` — Key-value settings persistence (system tray toggle, etc.)
- `sentiment_data` — Per-message sentiment scores with label, confidence, method
- `extracted_skills` — Skills per conversation with category, frequency, confidence
- `extracted_achievements` — Achievement sentences with score, verb matches, impact detection
- `conversation_imports` — Import audit trail with status lifecycle and error tracking
- `goals` — Personal goal tracking with target/current values, deadline, status

**Analytics View:**
- New sidebar nav item "Analytics" with bar chart icon
- 4 stat cards: Total Messages, Avg Sentiment, Top Skill, Achievement Count
- 4 Chart.js visualizations: Sentiment Timeline (line), Top Skills (horizontal bar), Activity by Source (doughnut), Conversations Over Time (line)
- Neo-Noir Glass Monitor styling with teal/purple accent colors

**Goal Tracking:**
- 4th panel in Historian dashboard (grid now 4-column)
- Full CRUD: create, edit, update progress, complete, delete goals
- Modal form with title, description, target value, unit, deadline, status
- Progress bars with teal fill, status badges (amber=open, green=completed, gray=paused)

**System Tray:**
- Default OFF — toggle in Settings modal
- When enabled: close minimizes to tray instead of quitting
- Context menu: Show, Import Files, Settings, Quit
- 16x16 teal chat bubble tray icon

**Import Audit Trail:**
- Every import creates a tracking record (source type, file path, status, counts)
- Import history displayed in Settings modal with status dots

**Path Security:**
- `isPathAllowed()` function validates file paths against allowlist (userData, temp, downloads, documents, desktop)
- Applied to `get-file-content` IPC handler

**Auto-Updater Scaffold:**
- `electron-updater` integration (only runs in packaged builds)
- IPC channels: updater-check, updater-download, updater-install
- Push events: update-available, update-downloaded, update-error

**Packaging & Distribution:**
- electron-builder config for Linux (AppImage, deb), macOS (dmg), Windows (nsis)
- `npm run build:linux|mac|win` scripts
- Cross-platform run scripts: `run-source-mac.sh`, `run-source-windows.bat`

**Settings Enhancements:**
- System Tray toggle section
- Analysis reprocessing button (runs sentiment + skills + achievements on all conversations)
- Import History section with status-colored dots

**About Modal Enhancement:**
- GitHub link with external URL opening
- Electron/Node version display

**Post-Import Pipeline (3 new steps):**
- Step 7: Sentiment analysis (fire-and-forget, guards with isProcessing)
- Step 8: Skill extraction (fire-and-forget)
- Step 9: Achievement detection (fire-and-forget, uses sentiment for scoring)

**IPC Additions:** 15 new handlers (analytics, goals CRUD, settings, tray, import history, versions)
**Preload Additions:** 20 new API methods + 5 event listeners

## v5.0.0 - 2026-03-20 22:30

### Historian Agent — AI-Powered Conversation Intelligence

**Backend (Phases 1-5):**
- New `lib/historian.js` — Full agent loop with Z.ai GLM-5Turbo brain, 13 tools (search_text, search_semantic, get_conversation, get_summary, filter_by_date, filter_by_source, get_stats, get_threads, get_tags, tag_conversation, create_thread, update_thread, star_conversation), session management, citation extraction
- New `lib/embeddings.js` — Embedding pipeline: chunks conversations (~2000 chars, 400 overlap), generates 768-dim vectors via ollama nomic-embed-text, lazy-loaded in-memory cache for cosine similarity search
- New `lib/insights.js` — Heuristic insight engine (6 types: open_thread, topic_cluster, recurring_question, cross_provider, evolution, abandoned), runs post-import + manual full scan, no API cost
- Extended `lib/ai-client.js` — Added `completeWithTools()` and `streamWithTools()` methods, GLM-5Turbo/GLM-4.7 models in Z.ai registry
- Extended `lib/database.js` — 4 new tables (embeddings, insights, threads, tags), 20+ CRUD methods, historian stats, embedding batch operations
- Extended `main.js` — Historian + embeddings + insights initialization, 12 new IPC handlers, post-import embedding + insight hooks
- Extended `preload.js` — 12 new bridge methods + 5 event listeners for historian, embeddings, and insights

**Frontend (Phase 6):**
- New `#historian-view` landing page — Historian chat panel with markdown rendering, tool call indicators, citation links
- Dashboard: embedding status panel, insight counts, thread tracker
- Insight cards feed: color-coded by type, confidence bar, dismiss button, linked conversation count
- View switching: historian home shown when conversations exist, welcome screen for empty database
- Glass panel aesthetic matching Neo-Noir design system

## v4.1.0 - 2026-03-20 01:05

### BoltAI Proper Adapter (replaced placeholder)
- Replaced placeholder BoltAI adapter with full direct parser in `lib/source-adapters.js`
- Apple Core Data timestamp handling: converts seconds-since-2001-01-01 to ISO 8601
- Role mapping: user → human, assistant → assistant, boltai/function roles filtered out
- System prompts captured from `systemInstruction` field into `metadata.systemPrompt`
- Per-message model and provider tracking with chat-level model fallback
- Image detection from `isImage`, `imageURLs`, and `remoteImageURL` fields
- Starred/favorited and archived flags preserved
- Web search/browsing flags captured from chat-level settings
- BoltAI format auto-detection (`isBoltAIExport`) for drag-and-drop imports
- Generic import pipeline (`importFilesToDB` in `main.js`) now detects BoltAI format before falling back to AI agent
- Source adapter import path (`import-source` IPC) uses direct parser, no AI agent needed
- Validated against 166MB export: 2,654 chats, 75,696 messages, 84 models, 11 providers in 1.8s

## v4.0.0 - 2026-03-14

### Neo-Noir Glass Monitor Design System Restyle
- Complete visual restyle to the Neo-Noir Glass Monitor design system
- Frameless transparent window with custom title bar (frame:false, transparent:true)
- Custom title bar: app icon + "ConvoLens" in teal (#00e5ff) + tagline, flat About/Settings icons, circular 28px window controls (minimize/maximize/close)
- Added window control IPC handlers in main.js (window-minimize, window-maximize, window-close)
- Added window control methods in preload.js (windowMinimize, windowMaximize, windowClose)
- Linux transparency flags added (enable-transparent-visuals, disable-gpu-compositing)
- Status bar at bottom: green dot + "Status: Ready | N conversations" on left, "v1.0.0" in teal on right
- About modal with app icon, name, version (teal), description, license/author, close button
- Dark glass panel aesthetic: rgba backgrounds, layered shadows, teal accent color
- CSS custom properties fully replaced: --mfp-* tokens replaced with --nn-* Neo-Noir tokens
- Sidebar: no logo section, nav items flush to top, darker glass background
- All 33+ element IDs preserved for app.js compatibility
- All existing IPC handlers, event listeners, and functionality preserved intact
- Settings modal, import panel, drag-and-drop, search, filtering all still functional
- Backup created in archive/ before changes

## v3.0.0 - 2026-03-14

### AI-First Import Pipeline + Provider Stack + Source Adapters
- Rewrote import pipeline: AI agent now analyzes JSON structure before import (no static parsers)
- AI detects conversation/message field locations in any JSON format and unifies to DB schema
- Added text/markdown/PDF AI detection for conversation boundaries
- Provider stack: Anthropic (Opus 4.6, Sonnet 4.6) + Z.ai (GLM-5)
- Default ingest model: Claude Opus 4.6 via OAuth (BetterClaw method)
- Settings UI: provider dropdown + model dropdown with connection test
- Auth: Anthropic uses OAuth from ~/.claude/.credentials.json, Z.ai uses env var
- Chunked message rendering (25/frame via rAF) to prevent UI lockup
- Markdown render cache (500 entries) for repeated views
- 200KB message render cap with truncation notice for oversized messages
- Fixed analysis data structure (array to keyed object by analysis_type)
- Fixed analysis ordering (newest wins via first-match on DESC query)
- Purged corrupted 290MB database with 153MB single-message conversation
- Source adapters: one-click import from Claude Code, OpenCode, BoltAI (placeholder)
- Claude Code adapter: reads JSONL sessions from ~/.claude/projects/, extracts user/assistant turns
- OpenCode adapter: reads SQLite DB from ~/.local/share/opencode/, extracts sessions/messages/parts
- BoltAI adapter: placeholder, routes through AI agent for format detection
- Welcome screen shows available source import buttons with auto-detection
- Mapping cache for batch imports (1 AI call per format, reused across files)

## v2.2.0 - 2026-03-14

### Exact Mighty Magento Visual Port
- Complete rewrite of `renderer/index.html` to use MM's `.mm-sidebar`, `.mighty-fp-*` class structure
- Complete rewrite of `renderer/styles.css` as a precise port of MM's `chat-fullpage.css`
- HTML now uses MM sidebar nav structure (`.mm-sidebar-nav`, `.mm-nav-item`) instead of custom ConvoLens classes
- Sidebar search input uses MM's `.mm-search-input-wrapper` pattern with matching border radius and spacing
- Filter bar uses `.mm-filter-bar` with custom dropdown arrows matching MM's visual language
- Sidebar footer uses `.mm-sidebar-user` structure with stats bar and AI status indicator
- Header uses exact MM `.mighty-fp-header` with 56px height, icon buttons, title
- Empty state uses MM's `.mighty-fp-welcome` centered layout with suggestion pills (20px border-radius)
- Conversation view uses MM's `.mighty-fp-messages-container` with 768px max-width centered layout
- Messages use exact MM styling: user = right-aligned bubble (#2a2b32, 18px 18px 4px 18px radius), assistant = full-width no bg
- Thinking blocks use MM's left-accent-border design with collapsible content
- Code block wrappers match MM's language label + copy button positioning
- All 33 required element IDs preserved for app.js compatibility
- All 56 dynamic CSS classes from app.js have complete style definitions
- Settings modal, overlays, toast notifications styled to match MM surface/border/shadow patterns
- Backups created: `index.html.backup.20260314_044549`, `styles.css.backup.20260314_044549`

## v2.1.0 - 2026-03-14

### Theme Rewrite: ConvoLens x Mighty Magento Blend
- Complete rewrite of `renderer/styles.css` (1501 -> 1699 lines)
- Replaced Grok Dark color palette with Mighty Magento deep blacks (#101113 base, #050505 sidebar)
- New accent color: blue-purple #7e95ec replacing pure purple #a78bfa
- Typography switched to Inter font stack, 16px base, 1.75 line-height
- Sidebar: darker #050505 bg, rounded conversation items (8px), ghost hover effect, 7px/12px padding
- User messages: right-aligned bubble style with rounded corners (18px 18px 4px 18px), #2a2b32 bg
- Assistant messages: full-width, no background, 16px font, 1.75 line-height
- Code blocks: Mighty Magento #1a1b26 bg, 14px font, cleaner borders
- Search input: pill-shaped with 24px border-radius, #313234 bg
- Section headers: 11px uppercase, 700 weight, 0.6px letter-spacing
- Scrollbar: 6px width, rgba(252,252,252,0.12) thumb matching MM spec
- All accent references updated (thinking blocks, badges, spinners, progress bars, focus rings)
- Added toast-hiding animation, focus-visible accessibility outlines
- Kept all ConvoLens-specific elements: settings panel, AI analysis, search highlights, overlays, badges

## v2.0.0 - 2026-03-14

### Renderer Rewrite: Async Database-Backed UI
- Rewrote `renderer/app.js` to use async IPC calls to SQLite database via `window.electronAPI`
- Removed all embedded parsers (Grok, ChatGPT, generic JSON, text, markdown) - parsing now in main process
- Removed `SearchIndex` class - search now uses FTS5 via `dbSearch()` IPC
- `refreshList()` now async, queries `dbGetConversations()` with sort/source/limit options
- `handleSearch()` now async, calls `dbSearch()` and renders FTS5 pre-highlighted snippets
- `loadConversation()` now async, calls `dbGetConversation()` for full conversation with messages
- `updateStatsBar()` now async, calls `dbGetStats()`
- `updateSourceFilterDropdown()` now async, calls `dbGetSources()`
- Added `renderSearchResults()` for FTS5 snippet display with sender tags
- Added `renderAIInfo()` for AI summary, categories, and duplicate warnings
- Added `renderSettingsModal()` with AI provider status, test connections, auto-analyze toggle
- Added `showToast()` notification system (success, error, info types, 3s auto-dismiss)
- Added `parseMessageMeta()` to hydrate message metadata from DB JSON strings
- Drag-and-drop now uses `importDroppedPaths` IPC (with legacy fallback via `getFileContent`)
- `handleFilesImported()` now receives `{inserted, duplicates, errors}` from main process
- Added AI analysis live update listener (`onAIAnalysisUpdate`) for real-time badge/display updates
- Added Ctrl+, keyboard shortcut for settings modal
- All conversation field references updated to snake_case (created_at, message_count, has_analysis, is_duplicate)
- State now includes `settingsOpen` flag
- `init()` is now async, loads initial data from DB on startup

## v1.1.0 - 2026-03-14

### SQLite Database Layer
- Added `lib/database.js` with full ConvoLensDB class using better-sqlite3
- Schema: conversations, messages, ai_analysis, duplicate_pairs tables
- FTS5 full-text search on messages and conversation titles with porter stemming
- Content hash deduplication (SHA-256 of sorted message texts)
- Transactional conversation+message inserts with duplicate detection
- Conversation list queries with sort (newest, oldest, most-messages, title-az) and source filter
- Search returns highlighted snippets grouped by conversation
- AI analysis storage and retrieval by type
- Duplicate pair tracking with similarity scores
- WAL journal mode, foreign key cascade deletes, prepared statement caching

## v1.0.0 - 2026-03-14

### Initial Release
- Electron app with grok.com-inspired dark theme
- Import JSON, TXT, MD, PDF conversation files
- Grok JSON export parser (primary format)
- Generic JSON parser for ChatGPT/Claude/other exports
- Text and Markdown conversation detection
- PDF text extraction and parsing
- Full-text search across all conversations and messages
- Conversation list with sort (date, messages, title) and source filter
- Message viewer with markdown rendering
- Collapsible thinking/reasoning step display
- Model, effort, and mode metadata display
- Drag-and-drop file import
- Search result highlighting with context snippets
- Stats bar showing conversation/message counts
- Keyboard shortcuts (Ctrl+F search, Ctrl+I import, Escape back)
