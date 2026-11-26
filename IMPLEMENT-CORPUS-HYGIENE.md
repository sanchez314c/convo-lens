# Corpus Hygiene Pipeline — Implementation Plan

**Started**: 2026-04-21 23:10
**Target**: ConvoLens (`00-WORKBENCH/convo-lens`)
**Corpus at start**: 12,225 conversations, 12,224 embedded, near-dupes resolved

## Objective

Move ConvoLens from searchable archive to curated, navigable, self-maintaining knowledge base. Background pipeline that classifies, retitles, summarizes, scores, clusters, and thread-chains every conversation automatically. No manual "click me" buttons for maintenance — app does it as data flows in.

## Architecture

### Tier 1 — Per-conversation pipeline (event-driven)
Fires on every import or embed completion. Each new conv flows through a job queue:

```
import → embed → junk_classify → retitle → summarize → quality_score → dedupe_scan
```

Invariants:
- Each stage stateless per-conv, idempotent, independent
- Per-stage kill switch in Settings
- Progress events emitted to renderer

Framework: `lib/post_import_pipeline.js`

### Tier 2 — Corpus-level scheduler
Long jobs that need the whole corpus:
- Topic clustering
- Thread chaining

Triggers: systemd user timer (nightly 3AM, skip if no change), threshold (N=100 new convs), manual button.

Framework: `lib/corpus_maintenance.js`

## Data Model Additions

```sql
CREATE TABLE conversation_pipeline_state (
  conversation_id TEXT PRIMARY KEY,
  junk_classified_at TEXT,
  retitled_at TEXT,
  summarized_at TEXT,
  quality_scored_at TEXT,
  clustered_at TEXT,
  threaded_at TEXT,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

ALTER TABLE conversations ADD COLUMN is_junk INTEGER DEFAULT 0;
ALTER TABLE conversations ADD COLUMN junk_reason TEXT;
ALTER TABLE conversations ADD COLUMN is_eval INTEGER DEFAULT 0;
ALTER TABLE conversations ADD COLUMN quality_score INTEGER;
ALTER TABLE conversations ADD COLUMN cluster_id INTEGER;
ALTER TABLE conversations ADD COLUMN cluster_version INTEGER;
ALTER TABLE conversations ADD COLUMN thread_id TEXT;

CREATE TABLE conversation_summaries (
  conversation_id TEXT PRIMARY KEY,
  ai_title TEXT,
  summary TEXT,
  tags TEXT,
  domain TEXT,
  provider TEXT,
  model TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE TABLE cluster_snapshots (
  version INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  algorithm TEXT,
  params TEXT,
  cluster_count INTEGER,
  labels TEXT
);

CREATE TABLE thread_chains (
  thread_id TEXT PRIMARY KEY,
  label TEXT,
  created_at TEXT NOT NULL,
  conversation_ids TEXT
);
```

## Implementation Order

Each stage: **backup → implement → test → verify → backup → next**

### Phase 0: Infrastructure
- Pipeline framework (`lib/post_import_pipeline.js`)
- Schema migration runner
- Stage registration pattern
- Progress event plumbing

### Phase 1: Stage 1 — Junk + Eval Classification (heuristic)
- `lib/stages/junk_classify.js`
- Heuristics:
  - msg_count < 2 → junk(too_short)
  - total_text < 500 chars → junk(empty)
  - tool-call density > 70% → junk(tool_call_spam)
  - title appears >5x identically in corpus → eval=true
  - init-only sessions → junk(init_boilerplate)
  - pure error stacks → junk(error_only)
- One-shot run against 12,225 existing convs
- Browse filter: "Hide junk" + "Hide evals" toggles

### Phase 2: Stage 2 — Auto-Retitle + Summary (LLM)
- `lib/stages/retitle_summarize.js`
- `claude-x` headless subprocess, GLM-5.1
- Output JSON: `{ ai_title, summary_1sentence, tags[], domain }`
- Parallel 4-wide via `child_process.spawn`
- Skip junk convs
- UI: AI title displayed in conv list, original as tooltip

### Phase 3: Stage 3 — Quality Score (derived)
- `lib/stages/quality_score.js`
- Weighted score 0-100
- Factors: msg_count, avg msg length, unique-token ratio, code presence, correction signals
- UI: sortable column, slider filter

### Phase 4: Stage 4 — Topic Clustering (Tier 2)
- `lib/corpus_stages/topic_clusters.js`
- DBSCAN on existing 768-dim centroids
- npm package: `density-clustering` (HDBSCAN not available in pure JS)
- LLM call per cluster for label
- Versioned snapshots in `cluster_snapshots`
- UI: sidebar tree "Browse by Cluster"

### Phase 5: Stage 5 — Thread Chains (Tier 2)
- `lib/corpus_stages/thread_chains.js`
- Within each cluster, link convs by entity overlap + time
- UI: project timeline per thread

### Phase 6: Dashboard Panel + Settings
- Per-stage counter display
- Per-stage enable/disable toggles
- Manual-rerun buttons
- Last-run timestamps for Tier 2

### Phase 7: Systemd Timer for Tier 2
- `convo-lens-maintenance.service` + `.timer`
- Daily 3AM, skip if no change
- `--maintenance` CLI flag

## Success Criteria

- New import → full Tier 1 pipeline auto-runs, no clicks
- Browse view shows clean titles, cluster-filtered, junk hidden
- Dashboard pipeline status visible at a glance
- Zero orphan rows post-delete (FK cascade + schema check)

## Progress Log

Phases will check off below as completed.

- [ ] Phase 0: Infrastructure
- [ ] Phase 1: Junk + Eval Classification
- [ ] Phase 2: Auto-Retitle + Summary
- [ ] Phase 3: Quality Score
- [ ] Phase 4: Topic Clustering
- [ ] Phase 5: Thread Chains
- [ ] Phase 6: Dashboard + Settings
- [ ] Phase 7: Systemd Timer
