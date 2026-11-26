#!/usr/bin/env node
'use strict';

// ConvoLens standalone ingest daemon.
//
// Runs under SYSTEM NODE (not Electron). The repo's top-level node_modules
// contains an Electron-ABI better-sqlite3; this script deliberately resolves
// its own copy from ingest/node_modules via ingest/package.json. See
// ingest/README.md.
//
// Usage:
//   node ingest/convolens-ingest.js [--db <path>] [--root <path>]
//                                   [--dry-run] [--force] [--verbose]
//
// Designed to be driven by systemd --user (deploy/convolens-ingest.timer):
// oneshot, one summary line to stdout (captured by journald), zero exit on
// success (including "nothing to do").

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const { openDb, openDbReadonly, ensureSchema, IngestState, hasIngestState } = require('./state');
const claudeCode = require('./adapters/claude-code');

// ---------------------------------------------------------------------------
// Adapter registry. Each adapter exposes:
//   name        - unique source tag ('claude-code', future: 'hermes', ...)
//   defaultRoot - default scan root (fn -> path)
//   listFiles   - (root) -> [{ path, kind }]
//   parseFile   - (path, kind) -> canonical conversation | null
// Adding an adapter: implement those four, add it here, list it in
// ingest/README.md. No other changes needed.
// ---------------------------------------------------------------------------
const ADAPTERS = {
  'claude-code': claudeCode,
  // 'hermes': null, // planned — see ingest/README.md
};

const STILL_WRITING_SECS = 60;
const DEFAULT_DB = path.join(os.homedir(), '.config', 'ConvoLens', 'convo-lens.db');

// sha256 over the conversation's message texts joined by '|', in index order —
// identical to ConvoLensDB.computeContentHash (lib/database.js).
function computeContentHash(messages) {
  const joined = messages.map((m) => m.text || '').join('|');
  return crypto.createHash('sha256').update(joined).digest('hex');
}

// Upsert one conversation: replace its messages, update derived columns.
// The conversations row itself is never deleted — ON CONFLICT(id) DO UPDATE
// only — because other tables (ai_analysis, embeddings, tags, sentiment_data,
// ...) reference it with ON DELETE CASCADE and an INSERT OR REPLACE would
// silently wipe them. starred/imported_at are preserved.
function upsertConversation(db, conv, filePath, now) {
  const contentHash = computeContentHash(conv.messages);
  const metadata = conv.metadata ? JSON.stringify(conv.metadata) : null;
  const createdAt = conv.createTime || now;
  const modifiedAt = conv.modifyTime || createdAt;

  const insertMessages = db.prepare(`
    INSERT INTO messages (id, conversation_id, msg_index, sender, text, timestamp, model, content_hash, metadata)
    VALUES (@id, @conversation_id, @msg_index, @sender, @text, @timestamp, @model, @content_hash, @metadata)
  `);

  const run = db.transaction((c) => {
    db.prepare(`
      INSERT INTO conversations (id, title, source, starred, created_at, modified_at, message_count, model, content_hash, file_path, imported_at, metadata)
      VALUES (@id, @title, @source, 0, @created_at, @modified_at, @message_count, @model, @content_hash, @file_path, @imported_at, @metadata)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        modified_at = excluded.modified_at,
        message_count = excluded.message_count,
        model = excluded.model,
        content_hash = excluded.content_hash,
        file_path = excluded.file_path,
        metadata = excluded.metadata
    `).run({
      id: c.id,
      title: c.title || 'Untitled',
      source: c.source,
      created_at: createdAt,
      modified_at: modifiedAt,
      message_count: c.messages.length,
      model: c.model || null,
      content_hash: contentHash,
      file_path: filePath,
      imported_at: now,
      metadata,
    });

    // Replace the message set for this conversation only. FTS is maintained
    // by the messages_ad / messages_ai triggers (external-content FTS5).
    db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(c.id);
    for (let i = 0; i < c.messages.length; i++) {
      const m = c.messages[i];
      insertMessages.run({
        // Same id fallback scheme as ConvoLensDB.insertConversation.
        id: `${c.id}-${i}`,
        conversation_id: c.id,
        msg_index: i,
        sender: m.sender || 'assistant',
        text: m.text || '',
        timestamp: m.timestamp || now,
        model: m.model || null,
        content_hash: m.text
          ? crypto.createHash('sha256').update(m.text).digest('hex')
          : null,
        metadata: null,
      });
    }
  });

  run(conv);
  return { messageCount: conv.messages.length, contentHash };
}

// One ingest pass over all registered adapters.
async function runIngest(options) {
  const opts = {
    db: options.db || process.env.CONVOLENS_DB || DEFAULT_DB,
    root: options.root || null,
    force: !!options.force,
    dryRun: !!options.dryRun,
    verbose: !!options.verbose,
    create: !!options.create,
  };

  const started = Date.now();
  const dbExists = fs.existsSync(opts.db);

  // Never silently create a fresh DB at the target path: during a rebuild the
  // live DB may be absent for a while, and a stub created here would race the
  // real import. --create opts in explicitly.
  if (!dbExists && !opts.create && !opts.dryRun) {
    throw new Error(`DB not found: ${opts.db} (pass --create to make a new one)`);
  }

  // --dry-run must not write anything, not even schema: open read-only (or a
  // throwaway in-memory DB when the target does not exist yet).
  let db;
  let state;
  if (opts.dryRun) {
    db = openDbReadonly(dbExists ? opts.db : ':memory:');
    if (!dbExists) ensureSchema(db);
    state = hasIngestState(db) ? new IngestState(db) : IngestState.empty();
  } else {
    db = openDb(opts.db);
    ensureSchema(db);
    state = new IngestState(db);
  }

  const counts = {
    db: opts.db,
    scanned: 0,
    inserted: 0,
    updated: 0,
    unchanged: 0,
    stillWriting: 0,
    empty: 0,
    errors: 0,
    messages: 0,
    pruned: 0,
  };

  const nowIso = () => new Date().toISOString();

  for (const adapter of Object.values(ADAPTERS)) {
    const root = opts.root || adapter.defaultRoot();
    if (!fs.existsSync(path.join(root, 'projects'))) {
      continue;
    }

    const files = adapter.listFiles(root);
    const seenPaths = [];

    for (const file of files) {
      counts.scanned++;
      seenPaths.push(file.path);

      let st;
      try {
        st = fs.statSync(file.path);
      } catch (_) {
        counts.errors++;
        continue;
      }

      // Session still being written — skip unless --force.
      const ageSec = (Date.now() - st.mtimeMs) / 1000;
      if (!opts.force && ageSec < STILL_WRITING_SECS) {
        counts.stillWriting++;
        continue;
      }

      const prev = state.get(file.path);
      if (prev && prev.size === st.size && prev.mtime === Math.floor(st.mtimeMs)) {
        counts.unchanged++; // size+mtime match: not even a hash needed
        continue;
      }

      const sha = await adapter.hashFile(file.path);
      if (prev && prev.sha256 === sha) {
        counts.unchanged++; // content identical despite mtime bump
        if (!opts.dryRun) {
          state.record({ ...prev, size: st.size, mtime: Math.floor(st.mtimeMs), ingested_at: prev.ingested_at, adapter: adapter.name });
        }
        continue;
      }

      let conv = null;
      try {
        conv = adapter.parseFile(file.path, file.kind);
      } catch (err) {
        process.stderr.write(`[convolens-ingest] parse error ${file.path}: ${err.message}\n`);
        counts.errors++;
        continue;
      }

      if (!conv || conv.messages.length === 0) {
        counts.empty++;
        if (!opts.dryRun) {
          state.record({
            adapter: adapter.name,
            file_path: file.path,
            size: st.size,
            mtime: Math.floor(st.mtimeMs),
            sha256: sha,
            conversation_id: null,
            message_count: 0,
            ingested_at: nowIso(),
          });
        }
        continue;
      }

      if (opts.verbose) {
        process.stderr.write(`[convolens-ingest] upsert ${conv.id} (${conv.messages.length} msgs) from ${file.path}\n`);
      }

      if (!opts.dryRun) {
        upsertConversation(db, conv, file.path, nowIso());
        state.record({
          adapter: adapter.name,
          file_path: file.path,
          size: st.size,
          mtime: Math.floor(st.mtimeMs),
          sha256: sha,
          conversation_id: conv.id,
          message_count: conv.messages.length,
          ingested_at: nowIso(),
        });
      }
      counts.messages += conv.messages.length;
      if (prev) counts.updated++;
      else counts.inserted++;
    }

    if (!opts.dryRun) {
      counts.pruned += state.prune(adapter.name, seenPaths);
    }
  }

  db.close();

  counts.durationMs = Date.now() - started;
  counts.dryRun = opts.dryRun;
  return counts;
}

function summaryLine(c) {
  const parts = [
    'convolens-ingest:',
    `scanned=${c.scanned}`,
    `inserted=${c.inserted}`,
    `updated=${c.updated}`,
    `unchanged=${c.unchanged}`,
    `still-writing=${c.stillWriting}`,
    `empty=${c.empty}`,
    `errors=${c.errors}`,
    `messages=${c.messages}`,
    `pruned=${c.pruned}`,
    `duration=${(c.durationMs / 1000).toFixed(1)}s`,
  ];
  if (c.dryRun) parts.push('(dry-run)');
  return parts.join(' ');
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db') opts.db = argv[++i];
    else if (a === '--root') opts.root = argv[++i];
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--verbose') opts.verbose = true;
    else if (a === '--create') opts.create = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else {
      process.stderr.write(`[convolens-ingest] unknown argument: ${a}\n`);
      opts.help = true;
      opts.badArg = true;
    }
  }
  return opts;
}

function printHelp() {
  process.stdout.write(`convolens-ingest — standalone ConvoLens ingest daemon

Usage: node ingest/convolens-ingest.js [options]

Options:
  --db <path>    ConvoLens SQLite DB (default: $CONVOLENS_DB or
                 ~/.config/ConvoLens/convo-lens.db)
  --root <path>  Adapter scan root (default: ~/.claude)
  --dry-run      Count what would change; write nothing
  --force        Ingest files modified <60s ago (sessions being written)
  --verbose      Per-conversation progress on stderr
  --create       Create the DB if it does not exist (default: refuse)
  --help         This text
`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exitCode = opts.badArg ? 1 : 0;
    return;
  }
  try {
    const counts = await runIngest(opts);
    // Single summary line to stdout — this is what journald keeps.
    process.stdout.write(summaryLine(counts) + '\n');
  } catch (err) {
    process.stderr.write(`[convolens-ingest] fatal: ${err.message}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { runIngest, summaryLine, computeContentHash, upsertConversation, DEFAULT_DB };
