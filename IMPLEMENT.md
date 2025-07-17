# IMPLEMENT: Historian Agent

## Overview

Add an AI historian agent to ConvoLens that acts as a queryable memory layer across all imported conversation data. The historian can search, synthesize, connect dots across conversations, track open ideas, and proactively surface insights.

## Stack

| Component | Technology | Notes |
|-----------|-----------|-------|
| **Agent Brain** | Z.ai GLM-5Turbo | API, OpenAI-compatible, tool calling |
| **Embeddings** | nomic-embed-text | Local via ollama (already installed, 274MB) |
| **Agent Loop** | Custom (in ai-client.js) | Simple tool-call loop, no external framework needed |
| **Vector Storage** | SQLite (existing DB) | New embeddings table, cosine similarity in JS |
| **UI** | Landing page chat panel | Persistent historian session |

### Why not Pi Mono?

Pi Mono is a coding agent framework (read/write/edit/bash tools). We need a domain-specific agent with custom tools (search, filter, tag, etc.). The agent loop itself is ~50 lines. Adding pi-agent-core would bring opinions and dependencies we don't need. If this grows more complex later, Pi Mono's SDK mode is there to adopt.

### GLM-5Turbo Model ID

Verify the exact model ID. Z.ai docs (Feb 2026) show `glm-5` as flagship. If `glm-5-turbo` doesn't exist, fall back to `glm-5`. Check the API at runtime.

---

## Architecture

```
┌─────────────────────────────────────────────────┐
│              ConvoLens UI (Landing Page)         │
│  ┌───────────────────────────────────────────┐   │
│  │  Historian Chat Panel                     │   │
│  │  [query input] ─────────────────────────  │   │
│  │  [streaming response with citations]      │   │
│  └───────────────────┬───────────────────────┘   │
│  ┌───────────────────┴───────────────────────┐   │
│  │  Insights Feed (cards)                    │   │
│  │  [topic clusters] [open threads] [trends] │   │
│  └───────────────────────────────────────────┘   │
└──────────────────────┬──────────────────────────┘
                       │ IPC
┌──────────────────────┴──────────────────────────┐
│                 Main Process                     │
│  ┌────────────┐  ┌────────────┐  ┌───────────┐  │
│  │ Historian   │  │ Embeddings │  │ Insights  │  │
│  │ Agent       │  │ Pipeline   │  │ Engine    │  │
│  │ (agent loop │  │ (chunk +   │  │ (medium   │  │
│  │  + tools)   │  │  embed via │  │  aggro,   │  │
│  │             │  │  ollama)   │  │  post-    │  │
│  │             │  │            │  │  import)  │  │
│  └──────┬──────┘  └─────┬──────┘  └─────┬─────┘  │
│         │               │               │        │
│  ┌──────┴───────────────┴───────────────┴─────┐  │
│  │              SQLite Database                │  │
│  │  conversations | messages | embeddings     │  │
│  │  insights | threads | collections | tags   │  │
│  └────────────────────────────────────────────┘  │
│         │                                        │
│  ┌──────┴─────────┐  ┌────────────────────────┐  │
│  │ AIClient       │  │ Ollama (localhost:11434)│  │
│  │ (Z.ai w/ tools)│  │ nomic-embed-text       │  │
│  └────────────────┘  └────────────────────────┘  │
└──────────────────────────────────────────────────┘
```

---

## New Files

### 1. `lib/historian.js` — Agent loop + tool definitions

The core agent. Manages conversation history with the historian, defines tools, runs the agent loop.

**Tools the historian has:**

| Tool | Description | Access |
|------|-------------|--------|
| `search_text` | FTS5 full-text search across all messages | read |
| `search_semantic` | Vector similarity search via embeddings | read |
| `get_conversation` | Read a full conversation by ID | read |
| `get_summary` | Get AI-generated summary for a conversation | read |
| `filter_by_date` | Find conversations within a date range | read |
| `filter_by_source` | Find conversations by source/model/provider | read |
| `filter_by_topic` | Find conversations by category/topic | read |
| `get_stats` | Overall database statistics | read |
| `get_threads` | List tracked idea threads (open/resolved/abandoned) | read |
| `tag_conversation` | Add/remove tags on a conversation | write |
| `create_thread` | Start tracking an idea/question as a thread | write |
| `update_thread` | Mark thread as resolved/abandoned/evolved | write |
| `star_conversation` | Star/unstar a conversation | write |

**Agent loop:**
```
1. Receive user query
2. Build messages: system prompt + session history + user query
3. POST to Z.ai GLM-5Turbo with tools array
4. If finish_reason === 'tool_calls':
   - Execute each tool call against the database
   - Append tool results to messages
   - Go to step 3
5. If finish_reason === 'stop':
   - Return assistant response with citations
   - Save to session history
```

**System prompt** establishes the historian persona: you are a historian with access to N conversations spanning date range X-Y across M models. You connect dots, track ideas, and cite specific conversations by title and date.

### 2. `lib/embeddings.js` — Embedding pipeline

Handles chunking conversations and generating embeddings via ollama.

**Chunking strategy:**
- Split each conversation into chunks of ~500 tokens (~2000 chars)
- Each chunk: first 2 messages of the conversation (context anchor) + the chunk content
- Overlap: 100 tokens between chunks for continuity
- Store: chunk_text, embedding (768-dim float array), conversation_id, chunk_index

**Embedding generation:**
```
POST http://localhost:11434/api/embeddings
{ "model": "nomic-embed-text", "prompt": "search_document: <chunk_text>" }
```

**Search:**
```
POST http://localhost:11434/api/embeddings
{ "model": "nomic-embed-text", "prompt": "search_query: <user_query>" }
```
Then cosine similarity in JS against stored vectors, return top-K.

**When to embed:**
- After each import batch (new conversations)
- Background: process un-embedded conversations when app is idle
- Incremental: only embed new/modified conversations

### 3. `lib/insights.js` — Background insight engine

Runs at **medium aggressiveness**: after each import + weekly scan when app is open.

**Insight types:**

| Type | Description | Trigger |
|------|-------------|---------|
| `topic_cluster` | Groups of related conversations | post-import |
| `evolution` | How thinking on a topic changed over time | weekly |
| `open_thread` | Ideas/questions mentioned but unresolved | post-import |
| `cross_provider` | Same topic discussed with different models | weekly |
| `recurring_question` | Questions asked repeatedly | post-import |
| `abandoned` | Topics discussed then dropped | weekly |

**Process:**
1. After import: quick scan of new conversations for threads and clusters
2. Weekly: deeper analysis connecting new data to existing patterns
3. Each insight stored with: type, title, body, confidence, linked conversation IDs, created_at
4. Insights surfaced on landing page as cards

---

## Modified Files

### 4. `lib/ai-client.js` — Add tool calling + GLM-5Turbo

- Add `glm-5-turbo` to Z.ai model registry (verify model ID, fallback to `glm-5`)
- Add `completeWithTools(messages, tools, options)` method
  - Sends full message array (not just a single prompt)
  - Includes `tools` array in request body
  - Handles `tool_calls` in response
  - Supports streaming via SSE for real-time display
- Keep existing `complete()` for backward compatibility (import agent uses it)

### 5. `lib/database.js` — New tables

```sql
-- Vector embeddings for semantic search
CREATE TABLE IF NOT EXISTS embeddings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  chunk_text TEXT NOT NULL,
  embedding BLOB NOT NULL,          -- Float32Array as binary
  created_at TEXT NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

-- Proactive insights generated by the engine
CREATE TABLE IF NOT EXISTS insights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,                -- topic_cluster, evolution, open_thread, etc.
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  confidence REAL DEFAULT 0.0,
  conversation_ids TEXT,             -- JSON array of linked conversation IDs
  metadata TEXT,                     -- JSON blob for type-specific data
  dismissed INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Idea/question tracking (loop closer)
CREATE TABLE IF NOT EXISTS threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'open',  -- open, resolved, abandoned, evolved
  conversation_ids TEXT,                 -- JSON array
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  metadata TEXT
);

-- Tags on conversations (historian write access)
CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
  UNIQUE(conversation_id, tag)
);

CREATE INDEX IF NOT EXISTS idx_embeddings_conv ON embeddings(conversation_id);
CREATE INDEX IF NOT EXISTS idx_insights_type ON insights(type);
CREATE INDEX IF NOT EXISTS idx_threads_status ON threads(status);
CREATE INDEX IF NOT EXISTS idx_tags_tag ON tags(tag);
CREATE INDEX IF NOT EXISTS idx_tags_conv ON tags(conversation_id);
```

### 6. `main.js` — Historian IPC handlers

New IPC channels:
- `historian-query` — send query to historian, returns streaming response
- `historian-get-session` — get current historian chat session
- `historian-clear-session` — reset historian session
- `historian-get-insights` — get insights for landing page
- `historian-dismiss-insight` — mark insight as dismissed
- `historian-get-threads` — get tracked threads
- `historian-embed-status` — get embedding pipeline status

### 7. `renderer/index.html` — Landing page redesign

The landing page becomes the historian's home:
- **Top**: Historian chat input (large, prominent, like a search bar that's also a chat)
- **Chat area**: Streaming responses with markdown rendering, conversation citations as clickable links
- **Below chat**: Insights feed (horizontal scrollable cards or vertical list)
- **Sidebar**: Quick stats, thread tracker (open ideas count), recent conversations

### 8. `renderer/app.js` — Historian UI logic

- Historian chat state management (messages, streaming, session)
- Insight card rendering and dismiss handling
- Thread list view
- Citation click → navigate to conversation view
- Streaming display (SSE chunks → incremental render)

### 9. `renderer/styles.css` — Historian styling

- Chat input styling (glass panel, teal accent)
- Message bubbles for historian conversation
- Insight cards (glass panels with type-specific icons/colors)
- Thread status badges
- Citation link styling

---

## Implementation Order

### Phase 1: Data Layer (foundation) ✅
- [x] Add new tables to database.js (embeddings, insights, threads, tags)
- [x] Add database methods: embedding CRUD, insight CRUD, thread CRUD, tag CRUD
- [x] Add vector search method (load all embeddings, cosine similarity in JS)

### Phase 2: Embeddings Pipeline ✅
- [x] Build embeddings.js — chunking + ollama integration
- [x] Embed on import (hook into importFilesToDB completion)
- [x] Background embedding for un-embedded conversations
- [ ] Test: verify embedding generation and retrieval

### Phase 3: AI Client Extension ✅
- [x] Add GLM-5Turbo to model registry in ai-client.js
- [x] Add completeWithTools() method with full message array support
- [x] Add streaming support for tool-calling conversations
- [ ] Test: verify tool calling works with Z.ai API

### Phase 4: Historian Agent ✅
- [x] Build historian.js — agent loop, tool definitions, session management
- [x] Implement all 13 tools
- [x] System prompt with dynamic stats injection
- [x] Citation extraction from responses
- [ ] Test: end-to-end query → tool calls → synthesis

### Phase 5: Insight Engine ✅
- [x] Build insights.js — post-import analysis + scheduled scans
- [x] Implement topic clustering (semantic similarity across conversation summaries)
- [x] Implement thread detection (scan for "should", "need to", "want to" patterns)
- [x] Implement cross-provider analysis
- [x] Wire into import pipeline and app lifecycle

### Phase 6: UI — Landing Page ✅
- [x] Redesign landing page with historian chat as anchor
- [x] Historian chat input + response display
- [x] Insight cards feed
- [x] Thread tracker panel
- [x] Citation links → conversation navigation
- [x] Historian session persistence across navigation

---

## Configuration

```javascript
// Historian defaults (medium aggressiveness)
const HISTORIAN_CONFIG = {
  model: 'glm-5-turbo',          // verify, fallback to 'glm-5'
  provider: 'zai',
  maxToolRounds: 10,              // max tool-call loops per query
  embeddingModel: 'nomic-embed-text',
  embeddingChunkSize: 2000,       // chars per chunk (~500 tokens)
  embeddingOverlap: 400,          // char overlap between chunks
  semanticSearchTopK: 20,         // top-K chunks for vector search
  insightSchedule: 'weekly',      // insight engine scan interval
  insightOnImport: true,          // run insights after each import
  maxInsightBatch: 100,           // max conversations per insight run
};
```

---

## Open Questions

1. **GLM-5Turbo model ID**: Need to verify `glm-5-turbo` vs `glm-5` vs another variant. Will test against the API.
2. **Embedding storage**: Float32Array as BLOB in SQLite is simple but cosine similarity requires loading all vectors. For 75K messages (~150K chunks), this is ~450MB of vectors. Fine for now, could add HNSW index later if it gets slow.
3. **Historian session persistence**: Save historian chat to DB so it survives app restarts? Or ephemeral per session?
4. **Pi Mono adoption**: If the agent loop grows beyond basic tool calling (e.g., needs context compaction, streaming tool events, multi-turn planning), we can adopt pi-agent-core later. The tool definitions are portable.
