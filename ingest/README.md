# convolens-ingest

Standalone ingest daemon for ConvoLens. Imports Claude Code session
transcripts from `~/.claude/projects/` into the ConvoLens SQLite DB on a
schedule — **no Electron and no Claude Code process required**.

Runs under **system Node**, not Electron: the repo's top-level
`node_modules/better-sqlite3` is compiled for the Electron ABI and cannot be
loaded by system `node`. This directory has its own `package.json` and its
own copy:

```bash
cd ingest
npm install          # better-sqlite3 for the system Node ABI
npm test             # node --test test/
```

If `npm install` blocks the native build script (npm `allowScripts` policy),
approve it:

```bash
npm install-scripts approve better-sqlite3
npm rebuild better-sqlite3
```

## Usage

```bash
node ingest/convolens-ingest.js [--db <path>] [--root <path>]
                                [--dry-run] [--force] [--verbose]
```

| Option | Meaning |
|---|---|
| `--db <path>` | ConvoLens SQLite DB. Default: `$CONVOLENS_DB`, else `~/.config/ConvoLens/convo-lens.db` |
| `--root <path>` | Adapter scan root. Default: `~/.claude` |
| `--dry-run` | Count what would change; write nothing |
| `--force` | Ingest files modified <60s ago (session still being written) |
| `--verbose` | Per-conversation progress on stderr |

Exactly one summary line goes to **stdout** (journald keeps it for the
systemd unit); diagnostics go to stderr. Exit 0 on success, 1 on fatal error.

```text
convolens-ingest: scanned=16 inserted=2 updated=1 unchanged=12 still-writing=1 empty=0 errors=0 messages=1429 pruned=0 duration=0.7s
```

## Behavior

- Scans `~/.claude/projects/<project-slug>/<session-uuid>.jsonl` **and**
  `<session-uuid>/subagents/agent-*.jsonl` (sidechain transcripts, stored as
  their own conversations with `metadata.subagent = true`).
- Tracks `(path, size, mtime, sha256)` per file in an `ingest_state` table
  inside the same DB. Unchanged files are skipped without parsing (mtime+size
  match) or without upserting (sha match).
- A file modified **<60s ago** is considered still-being-written and skipped
  unless `--force`.
- A changed file **upserts** its conversation: the conversation row is
  updated via `ON CONFLICT(id) DO UPDATE` (never deleted — child tables like
  `ai_analysis`, `tags`, `embeddings` reference it with `ON DELETE CASCADE`,
  and `starred` must survive), then its `messages` rows are deleted and
  re-inserted inside one transaction. `message_count`, `modified_at`,
  `content_hash`, `file_path`, `metadata` are refreshed.
- FTS consistency is automatic: `messages_fts` / `conversations_fts` are
  external-content FTS5 tables maintained by the same `messages_ai/ad/au`
  and `conversations_ai/ad/au` triggers the app creates
  (`lib/database.js _ensureFTS()`), so the delete+insert cycle keeps the
  index exact. An FTS `integrity-check` in the test suite asserts this.
- Row conventions match the existing corpus exactly: `source='claude-code'`,
  conversation `id` = session UUID = jsonl filename stem (the scheme
  observed in existing DB rows), message ids `${convId}-${i}`, per-message
  sha256 `content_hash`, sender `human`/`assistant`, primary model = most
  frequent assistant model.
- DB opened with `busy_timeout = 10000`, `journal_mode = WAL`,
  `foreign_keys = ON`.
- **Never deletes rows** except the messages of the conversation being
  re-upserted (and stale `ingest_state` rows for files that no longer exist).

Schema: on a fresh/empty DB the daemon creates only what it needs — the
`conversations` and `messages` tables (DDL identical to
`lib/database.js`), the FTS tables + triggers, a few indexes, and
`ingest_state`. On an existing app DB everything is `IF NOT EXISTS` and
no-ops; the app's own schema/migrations are untouched. The app ignores the
extra `ingest_state` table.

Sidechain (`isSidechain: true`) entries inside a *main* session file are
skipped — they belong to subagent transcripts, which are ingested separately
from their own files. Truncated final lines (a session flushed mid-write) are
skipped like any unparseable line, matching `lib/source-adapters.js`.

## Adapter interface

`convolens-ingest.js` iterates a registry (`ADAPTERS` map). Each adapter
module exports:

```js
module.exports = {
  name: 'hermes',                     // unique source tag
  defaultRoot: () => path.join(...),  // default scan root
  listFiles(root)  { return [{ path, kind }]; },          // files to consider
  parseFile(path, kind) { return conversationOrNull; },   // canonical object
  hashFile(path)   { return sha256hex; },                 // usually shared
};
```

`parseFile` returns the canonical conversation shape (`{id, title, source,
createTime, modifyTime, model, metadata, messages:[{text, sender,
timestamp, model}]}`) or `null` for empty/meta-only files. To add a source,
implement those, register it in the `ADAPTERS` map, and list it here.

Planned adapters (not implemented):

- **hermes** — Hermes chat history (source already appears in the corpus as
  `hermes`, `hermes-local`, `hermes-vm`).

## Systemd (user units)

`deploy/convolens-ingest.service` + `deploy/convolens-ingest.timer` run the
daemon as a oneshot 2 minutes after boot and every 15 minutes thereafter,
with `Nice=10` and `IOSchedulingClass=idle`, `Persistent=true` to catch a
missed boot run. (Edit the `ExecStart` path if the repo moves.) Install with:

```bash
systemctl --user daemon-reload
systemctl --user enable --now convolens-ingest.timer
journalctl --user -u convolens-ingest -f      # watch summary lines
```

## Tests

```bash
node --test ingest/test        # from the repo root
# or: cd ingest && npm test
```

Node's built-in test runner; no extra dev dependencies. Fixtures are
generated into fresh temp dirs; tests only ever touch temp DBs — never the
live DB, never `~/.claude`. Covered: normal / truncated-last-line /
tool_use / sidechain / empty fixtures, idempotency (run twice = no change),
changed-file upsert, still-writing skip + `--force`, FTS row-count and
integrity-check consistency, upsert not cascading into `ai_analysis`,
dry-run writing nothing, CLI spawn end-to-end.
