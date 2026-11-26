'use strict';

// Per-file ingest state, stored in the ConvoLens DB itself in an
// `ingest_state` table (created here, additive to the app's schema — the app
// ignores tables it doesn't know about).

const fs = require('fs');
const path = require('path');

const Database = require('better-sqlite3');

// Open the DB with daemon-safe pragmas. Creates the file if missing.
function openDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('busy_timeout = 10000');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return db;
}

// Read-only open (used by --dry-run). ':memory:' is allowed for a missing DB.
function openDbReadonly(dbPath) {
  if (dbPath === ':memory:') return new Database(':memory:');
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  db.pragma('busy_timeout = 10000');
  return db;
}

function hasIngestState(db) {
  return !!db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ingest_state'")
    .get();
}

// Conversations/messages schema — identical to ConvoLensDB._init()
// (lib/database.js), reduced to the two tables the ingest daemon touches.
// All statements are IF NOT EXISTS so they no-op on an existing app DB,
// which was created with exactly this DDL. External-content FTS5 plus the
// same ai/ad/au triggers the app uses, so message deletes/inserts keep the
// index consistent without manual bookkeeping.
function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT 'Untitled',
      source TEXT NOT NULL DEFAULT 'unknown',
      starred INTEGER NOT NULL DEFAULT 0,
      created_at TEXT,
      modified_at TEXT,
      message_count INTEGER NOT NULL DEFAULT 0,
      model TEXT,
      content_hash TEXT,
      file_path TEXT,
      imported_at TEXT NOT NULL,
      metadata TEXT
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      msg_index INTEGER NOT NULL,
      sender TEXT NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      timestamp TEXT,
      model TEXT,
      content_hash TEXT,
      metadata TEXT,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_messages_conversation_id ON messages(conversation_id);
    CREATE INDEX IF NOT EXISTS idx_conversations_source ON conversations(source);
    CREATE INDEX IF NOT EXISTS idx_conversations_created_at ON conversations(created_at DESC);
  `);

  const hasMsgFts = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='messages_fts'")
    .get();
  if (!hasMsgFts) {
    db.exec(`
      CREATE VIRTUAL TABLE messages_fts USING fts5(
        text,
        content='messages',
        content_rowid='rowid',
        tokenize='porter unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
      END;

      CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.rowid, old.text);
      END;

      CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.rowid, old.text);
        INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
      END;
    `);
  }

  const hasConvFts = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='conversations_fts'")
    .get();
  if (!hasConvFts) {
    db.exec(`
      CREATE VIRTUAL TABLE conversations_fts USING fts5(
        title,
        content='conversations',
        content_rowid='rowid',
        tokenize='porter unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS conversations_ai AFTER INSERT ON conversations BEGIN
        INSERT INTO conversations_fts(rowid, title) VALUES (new.rowid, new.title);
      END;

      CREATE TRIGGER IF NOT EXISTS conversations_ad AFTER DELETE ON conversations BEGIN
        INSERT INTO conversations_fts(conversations_fts, rowid, title) VALUES('delete', old.rowid, old.title);
      END;

      CREATE TRIGGER IF NOT EXISTS conversations_au AFTER UPDATE ON conversations BEGIN
        INSERT INTO conversations_fts(conversations_fts, rowid, title) VALUES('delete', old.rowid, old.title);
        INSERT INTO conversations_fts(rowid, title) VALUES (new.rowid, new.title);
      END;
    `);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS ingest_state (
      adapter TEXT NOT NULL,
      file_path TEXT PRIMARY KEY,
      size INTEGER NOT NULL,
      mtime INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      conversation_id TEXT,
      message_count INTEGER NOT NULL DEFAULT 0,
      ingested_at TEXT NOT NULL
    );
  `);
}

class IngestState {
  constructor(db) {
    this._db = db;
    this._get = db.prepare('SELECT * FROM ingest_state WHERE file_path = ?');
    this._upsert = db.prepare(`
      INSERT INTO ingest_state (adapter, file_path, size, mtime, sha256, conversation_id, message_count, ingested_at)
      VALUES (@adapter, @file_path, @size, @mtime, @sha256, @conversation_id, @message_count, @ingested_at)
      ON CONFLICT(file_path) DO UPDATE SET
        adapter = excluded.adapter,
        size = excluded.size,
        mtime = excluded.mtime,
        sha256 = excluded.sha256,
        conversation_id = excluded.conversation_id,
        message_count = excluded.message_count,
        ingested_at = excluded.ingested_at
    `);
    this._clearForAdapter = db.prepare('DELETE FROM ingest_state WHERE adapter = ?');
    this._allForAdapter = db.prepare('SELECT * FROM ingest_state WHERE adapter = ?');
  }

  // Stand-in for a DB that has no ingest_state table yet (dry-run only).
  static empty() {
    return { get: () => null, record() {}, all: () => [], prune: () => 0 };
  }

  get(filePath) {
    return this._get.get(filePath) || null;
  }

  record(entry) {
    this._upsert.run(entry);
  }

  all(adapter) {
    return this._allForAdapter.all(adapter);
  }

  // Remove state rows for files that no longer exist on disk. Does NOT touch
  // conversation/message rows (the daemon never deletes conversations).
  prune(adapter, existingPaths) {
    const keep = new Set(existingPaths);
    const stale = this.all(adapter).filter((r) => !keep.has(r.file_path));
    const del = this._db.prepare('DELETE FROM ingest_state WHERE file_path = ?');
    for (const row of stale) del.run(row.file_path);
    return stale.length;
  }
}

module.exports = { openDb, openDbReadonly, hasIngestState, ensureSchema, IngestState };
