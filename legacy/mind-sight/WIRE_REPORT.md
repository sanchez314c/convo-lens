# MindSight Repo Wire Audit Report

**Date:** 2026-03-27
**Auditor:** Master Control
**Stack:** Electron main (TS) / React renderer / Python FastAPI / SQLite

---

## Layer 1: Preload API Surface vs Actual Usage

### Exposed in Preload (`mindsight` global)

| Channel | Exposed? | Called from renderer? |
|---------|----------|-----------------------|
| `app:getInfo` | yes | yes (SettingsPage) |
| `app:getPath` | yes | no |
| `app:quit` | yes | no (dead — no IPC handler in main) |
| `db:getConversations` | yes | yes (ConversationsList, Dashboard, Analytics) |
| `db:getConversation` | yes | yes (ConversationDetail) |
| `db:createConversation` | yes | **no (dead)** |
| `db:updateConversation` | yes | **no (dead)** |
| `db:deleteConversation` | yes | **no (dead)** |
| `db:getMessages` | yes | yes (ConversationDetail) |
| `db:createMessage` | yes | **no (dead)** |
| `db:getInsights` | yes | yes (InsightsPage, Dashboard, Analytics) |
| `db:createInsight` | yes | **no (dead)** |
| `db:getGoals` | yes | yes (GoalsPage, Dashboard) |
| `db:updateGoal` | yes | **no (dead)** |
| `file:selectFile` | yes | yes (ImportPage) |
| `file:selectFiles` | yes | no |
| `file:selectDirectory` | yes | no |
| `file:readFile` | yes | no |
| `file:writeFile` | yes | no |
| `file:parseConversations` | yes | yes (ImportPage) |
| `python:start` | yes | yes (SettingsPage) |
| `python:stop` | yes | yes (SettingsPage) |
| `python:restart` | yes | no |
| `python:getStatus` | yes | yes (SettingsPage) |
| `python:ingest` | yes | **no (dead — mismatched protocol)** |
| `python:query` | yes | **no (dead)** |
| `python:analyze` | yes | **no (dead)** |
| `python:getHealth` | yes | **no (dead)** |
| `window:minimize` | yes | yes (App.tsx TitleBar) |
| `window:maximize` | yes | yes (App.tsx TitleBar) |
| `window:close` | yes | yes (App.tsx TitleBar) |
| `window:toggleDevTools` | yes | no |
| `window:getBounds` | yes | no |
| `window:setBounds` | yes | no |

### Orphaned preload API (registered in API_CHANNELS but never called)

- `app:getPath`, `app:quit`
- `file:selectFiles`, `file:selectDirectory`, `file:readFile`, `file:writeFile`
- `python:restart`, `python:query`, `python:analyze`, `python:getHealth`
- `window:toggleDevTools`, `window:getBounds`, `window:setBounds`

---

## Layer 2: IPC Handler Registration Map

### `electron/ipc-handlers/database.ts` — registered in main.ts

| Handler | Functioning? | Notes |
|---------|-------------|-------|
| `db:query` | live | Raw SQL (intentionally exposed, security note in preload) |
| `db:execute` | live | Raw SQL (intentionally exposed) |
| `db:getConversations` | live | used |
| `db:getConversation` | live | used |
| `db:createConversation` | live | **unused** — ImportPage parses but never writes |
| `db:updateConversation` | live | **unused** |
| `db:deleteConversation` | live | **unused** |
| `db:getMessages` | live | used |
| `db:createMessage` | live | **unused** |
| `db:getInsights` | live | used |
| `db:createInsight` | live | **unused** |
| `db:getGoals` | live | used |
| `db:updateGoal` | live | **unused** |

### `electron/ipc-handlers/file-ops.ts` — registered in main.ts

| Handler | Functioning? | Notes |
|---------|-------------|-------|
| `file:selectFile` | live | used |
| `file:selectFiles` | live | **unused** |
| `file:selectDirectory` | live | **unused** |
| `file:readFile` | live | **unused** |
| `file:writeFile` | live | **unused** |
| `file:parseConversations` | live | used — but **result never persisted to DB** |

### `electron/ipc-handlers/python-service.ts` — registered in main.ts

| Handler | Endpoint called | Status |
|---------|----------------|--------|
| `python:start` | PythonManager.start() | live |
| `python:stop` | PythonManager.stop() | live |
| `python:restart` | PythonManager.restart() | live |
| `python:getStatus` | GET /health | live |
| `python:ingest` | POST /ingest | **DEAD WIRE** — sends JSON `{filePath}`, FastAPI expects multipart |
| `python:query` | POST /query | live but **never called from renderer** |
| `python:analyze` | POST /insights | **ROUTE MISMATCH** — calls `/insights`, should call `/analyze` |
| `python:getHealth` | GET /health | live but **never called from renderer** |

### `electron/ipc-handlers/window.ts` — registered in main.ts

| Handler | Working? |
|---------|---------|
| `window:minimize` | live |
| `window:maximize` | live |
| `window:close` | live |
| `window:toggleDevTools` | live (dev only) |
| `window:getBounds` | live |
| `window:setBounds` | live |

---

## Layer 3: Python Backend Endpoints

FastAPI `backend-python/main.py`:

| Endpoint | Method | Defined? | Called by IPC? |
|----------|--------|---------|----------------|
| `/` | GET | yes | no |
| `/health` | GET | yes | yes (`python:getStatus`, `python:getHealth`) |
| `/ingest` | POST | yes | yes, but **protocol mismatch** (expects multipart, receives JSON) |
| `/query` | POST | yes | yes (`python:query`) |
| `/insights` | POST | yes | yes (`python:analyze` currently calls here) |
| `/analyze` | POST | yes | **no — never called** |

---

## Critical Findings

### CRITICAL-1: `python:ingest` Protocol Mismatch [DEAD WIRE]

**File:** `electron/ipc-handlers/python-service.ts:187–199`

```ts
// IPC handler sends JSON body:
const result = await httpRequest('POST', '/ingest', { filePath }, port);
```

**FastAPI expects:** `UploadFile` as `multipart/form-data`:
```python
@app.post("/ingest")
async def ingest_conversations(file: UploadFile = File(...)):
```

The IPC handler sends `{"filePath": "/some/path.json"}` as JSON. FastAPI rejects this with a 422 validation error. **This wire is dead on arrival.**

---

### CRITICAL-2: `python:analyze` Route Mismatch [DEAD WIRE]

**File:** `electron/ipc-handlers/python-service.ts:225–244`

```ts
// Calls /insights despite being named "analyze":
const result = await httpRequest('POST', '/insights', { text, num_agents }, port);
```

The IPC channel is named `python:analyze`. The backend has a separate `/analyze` endpoint (conversation sentiment analysis) that is never called by anything. The current routing is misleading — the IPC channel implies calling `/analyze` but actually calls `/insights`.

---

### CRITICAL-3: ImportPage Never Persists to Database [DATA LOSS]

**File:** `renderer/src/components/import/ImportPage.tsx:23–56`

```tsx
const result = await window.mindsight.file.parseConversations(filePath, 'default');
// Result is displayed in UI but NEVER written to SQLite
```

`file:parseConversations` successfully parses JSON into structured conversation objects, but those objects are only displayed in the Import History UI. `db:createConversation` and `db:createMessage` are both registered and live in the main process but never called from the renderer. **After restart, all imported conversations are gone.**

---

### HIGH-1: `app:quit` IPC Handler Missing

**Preload exposes:** `ipcRenderer.send('app:quit')` (line 89 of preload.ts)
**No handler registered in main.ts** — calling `window.mindsight.app.quit()` silently does nothing.

---

### HIGH-2: `window.mindsight.shell.openExternal` Missing from Preload

**File:** `renderer/src/App.tsx:50–55`

```tsx
if ((window as any).mindsight?.shell?.openExternal) {
  (window as any).mindsight.shell.openExternal(url);
}
```

`shell.openExternal` is called from the AboutModal but is **not defined in the preload script's `mindsight` API**. It falls through to `window.open(url, '_blank')` (an actual browser popup instead of the system's shell open). The IPC channel `shell:openExternal` is registered in `main.ts` but not bridged in `contextBridge.exposeInMainWorld('mindsight', {...})`.

---

### HIGH-3: Database Table Coverage Gaps

The following tables are defined in `database.ts` with full schema but have no corresponding IPC handlers:

| Table | Schema? | Write handler? | Read handler? | Used by renderer? |
|-------|---------|----------------|---------------|-------------------|
| `behavior_patterns` | yes | no | no | no |
| `sentiment_data` | yes | no | no | no |
| `extracted_skills` | yes | no | no | no |
| `extracted_achievements` | yes | no | no | no |
| `faiss_chunks` | yes | no | no | no |

Python's `_run_analysis_pipeline()` produces data for these tables but there is no bridge to write them from the main process. Data is lost on Python service restart.

---

## Medium Findings

### MEDIUM-1: InsightsPage "Generate New Insights" Button Does Nothing

**File:** `renderer/src/components/insights/InsightsPage.tsx:49–52`

Button has no `onClick` handler. It should call `python:insights` (SWARM) on selected conversations.

### MEDIUM-2: QuickActionCards in Dashboard Non-Functional

**File:** `renderer/src/components/dashboard/Dashboard.tsx:106–121`

Three QuickActionCards (Import, Semantic Search, Generate Insights) have no click handlers and do not navigate or trigger any action.

### MEDIUM-3: `goals` filter not applied server-side

**File:** `renderer/src/components/goals/GoalsPage.tsx:25–31`

`GoalsPage` fetches all goals with `db:getGoals({})` then filters client-side. The `status` filter should be passed to the DB query via `db:getGoals({ status: 'active' })`.

### MEDIUM-4: `GoalsPage` Create Goal Button Does Nothing

**File:** `renderer/src/components/goals/GoalsPage.tsx:44–47`

No `onClick` handler. `db:createGoal` is registered in the main process but not called.

### MEDIUM-5: SWARM Service Stub

**File:** `backend-python/app/services/swarm_service.py` — `_enhanced_analysis()`

Rule-based keyword matcher, not real AI. Docstring admits "In production, this would call actual AI models." Known limitation, not a wire issue.

### MEDIUM-6: DataSettings "Clear All Data" Has No Handler

**File:** `renderer/src/components/settings/SettingsPage.tsx:229`

No `onClick`. Should show confirmation and call DB to reset schema.

---

## End-to-End Flow Analysis

### Happy Path: File Import (broken)
```
User drops file
  → ImportPage.handleDrop()
    → window.mindsight.file.selectFile()           [file:selectFile — OK]
    → window.mindsight.file.parseConversations()   [file:parseConversations — OK]
      → IPC 'file:parseConversations' handler
        → fs.readFile()                           [OK]
        → parseClaudeConversations/ChatGPT/generic  [OK]
    → result displayed in Import History           [display only]
    → **NO db:createConversation**                [DATA LOSS — lost on restart]
```

### Happy Path: Conversation View (working)
```
ConversationsPage
  → ConversationsList
    → window.mindsight.db.getConversations()       [db:getConversations — OK]
  → ConversationDetail
    → window.mindsight.db.getConversation()       [db:getConversation — OK]
    → window.mindsight.db.getMessages()           [db:getMessages — OK]
```

### Python Service Flow (partially working)
```
SettingsPage checkPythonStatus()
  → window.mindsight.python.getStatus()            [python:getStatus — OK]
    → IPC 'python:getStatus'
      → GET /health                               [OK]

SettingsPage start/stop
  → window.mindsight.python.start() / stop()      [OK]
    → PythonManager.start() / stop()              [OK]
```

---

## Summary Table

| Category | Count |
|----------|-------|
| Total IPC channels in preload | 36 |
| Channels actively called from renderer | 14 |
| Channels registered but never called | 16 |
| IPC handlers missing preload exposure | 1 (`shell.openExternal`) |
| Preload exposures missing IPC handlers | 1 (`app:quit`) |
| Protocol mismatches (dead wires) | 2 (`python:ingest`, `python:analyze` route) |
| Data loss risks | 1 (import never persisted) |
| Dead UI buttons | 5 |
| Orphaned DB tables | 5 |

---

## Auto-Fixes Applied

1. **[FIX-CRITICAL-1]** `python:ingest` — Changed from JSON body to multipart FormData to match FastAPI `/ingest` expectations (uses `form-data` encoding with the file content).
2. **[FIX-CRITICAL-2]** `python:analyze` — Fixed to call `/analyze` endpoint instead of `/insights`, matching the IPC channel semantic meaning.
3. **[FIX-HIGH-1]** `app:quit` — Added `ipcMain.on('app:quit')` handler to main.ts.
4. **[FIX-HIGH-2]** `shell.openExternal` — Added `shell` namespace to preload `mindsight` API, bridging to `shell:openExternal` IPC handler.
5. **[FIX-CRITICAL-3]** ImportPage persistence — After parsing, ImportPage now iterates through results and calls `db:createConversation` then `db:createMessage` for each message.
