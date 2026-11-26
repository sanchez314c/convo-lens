'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { runIngest, summaryLine } = require('../convolens-ingest');
const fx = require('./fixtures');

const BACKDATE_SECS = 120; // older than the 60s still-writing window

async function ingest(opts) {
  return runIngest({ force: true, create: true, ...opts });
}

test('normal session file is ingested with existing row conventions', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  p.writeMain(fx.normalConversation());
  p.backdate(p.mainPath, BACKDATE_SECS);

  const counts = await ingest({ db: dbPath, root: p.root });
  assert.equal(counts.inserted, 1);
  assert.equal(counts.messages, 4);

  const db = fx.openReadonly(dbPath);
  const conv = db.prepare('SELECT * FROM conversations').get();
  assert.equal(conv.id, fx.SESSION_ID); // id = session uuid = filename stem
  assert.equal(conv.source, 'claude-code');
  assert.equal(conv.message_count, 4);
  assert.equal(conv.model, 'claude-sonnet-5-5'); // most frequent msg model
  assert.equal(conv.file_path, p.mainPath);
  assert.match(conv.title, /better-sqlite3 transactions/);
  assert.ok(conv.created_at);
  assert.ok(conv.imported_at);

  const msgs = db.prepare('SELECT * FROM messages ORDER BY msg_index').all();
  assert.equal(msgs.length, 4);
  assert.deepEqual(msgs.map((m) => m.sender), ['human', 'assistant', 'human', 'assistant']);
  // id fallback scheme `${conv.id}-${i}` (same as ConvoLensDB.insertConversation)
  assert.equal(msgs[0].id, `${fx.SESSION_ID}-0`);
  // per-message sha256 content_hash, non-null for non-empty text
  assert.equal(msgs[0].content_hash, fx.sha256(msgs[0].text));
  // meta-only lines (mode, file-history-snapshot) did not become messages
  assert.ok(msgs.every((m) => !m.text.includes('file-history-snapshot')));
  db.close();
});

test('truncated last line is skipped, rest of file ingested', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  p.writeMain(fx.normalConversation(), { truncateLastLine: true });
  p.backdate(p.mainPath, BACKDATE_SECS);

  const counts = await ingest({ db: dbPath, root: p.root });
  assert.equal(counts.inserted, 1);
  assert.equal(counts.messages, 3); // half-written assistant msg dropped

  const db = fx.openReadonly(dbPath);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM messages').get().n, 3);
  db.close();
});

test('tool_use blocks contribute only their text parts', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  p.writeMain(fx.toolUseConversation());
  p.backdate(p.mainPath, BACKDATE_SECS);

  const counts = await ingest({ db: dbPath, root: p.root });
  assert.equal(counts.messages, 3);

  const db = fx.openReadonly(dbPath);
  const texts = db.prepare('SELECT text FROM messages ORDER BY msg_index').all().map((r) => r.text);
  assert.ok(texts[0].startsWith('List the files in /tmp'));
  assert.ok(texts[1].startsWith('Let me check'));
  assert.ok(!texts.some((x) => x.includes('tool_use') || x.includes('ls /tmp') || x.includes('file-a.txt\nfile-b.txt')));
  db.close();
});

test('sidechain entries are skipped in main files; subagent files ingest separately', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  p.writeMain(fx.sidechainConversation());
  p.writeSubagent(fx.subagentConversation());
  p.backdate(p.mainPath, BACKDATE_SECS);
  p.backdate(path.join(p.projectDir, fx.SESSION_ID, 'subagents', 'agent-abc123.jsonl'), BACKDATE_SECS);

  const counts = await ingest({ db: dbPath, root: p.root });
  assert.equal(counts.inserted, 2);

  const db = fx.openReadonly(dbPath);
  const rows = db.prepare('SELECT * FROM conversations ORDER BY id').all();
  const main = rows.find((r) => r.id === fx.SESSION_ID);
  const sub = rows.find((r) => r.id === 'agent-abc123');
  assert.ok(main && sub);

  assert.equal(main.message_count, 2); // sidechain pair excluded
  assert.equal(sub.message_count, 2);
  const subMeta = JSON.parse(sub.metadata);
  assert.equal(subMeta.subagent, true);
  assert.equal(subMeta.parentSessionId, fx.SESSION_ID);
  db.close();
});

test('empty (message-less) file produces no conversation but records state', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  fs.writeFileSync(p.mainPath, ''); // empty
  p.backdate(p.mainPath, BACKDATE_SECS);

  const counts = await ingest({ db: dbPath, root: p.root });
  assert.equal(counts.inserted, 0);
  assert.equal(counts.empty, 1);

  const db = fx.openReadonly(dbPath);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM conversations').get().n, 0);
  db.close();

  const counts2 = await ingest({ db: dbPath, root: p.root });
  assert.equal(counts2.scanned, 1);
  assert.equal(counts2.unchanged, 1); // state row prevents re-parsing churn
});

test('idempotency: second run changes nothing', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  p.writeMain(fx.normalConversation());
  p.backdate(p.mainPath, BACKDATE_SECS);

  await ingest({ db: dbPath, root: p.root });

  const db1 = fx.openReadonly(dbPath);
  const convs1 = db1.prepare('SELECT * FROM conversations').all();
  const msgs1 = db1.prepare('SELECT * FROM messages ORDER BY id').all();
  const fts1 = db1.prepare('SELECT COUNT(*) n FROM messages_fts').get().n;
  db1.close();

  const counts2 = await ingest({ db: dbPath, root: p.root });
  assert.equal(counts2.inserted, 0);
  assert.equal(counts2.updated, 0);
  assert.equal(counts2.unchanged, 1);

  const db2 = fx.openReadonly(dbPath);
  assert.deepEqual(db2.prepare('SELECT * FROM conversations').all(), convs1);
  assert.deepEqual(db2.prepare('SELECT * FROM messages ORDER BY id').all(), msgs1);
  assert.equal(db2.prepare('SELECT COUNT(*) n FROM messages_fts').get().n, fts1);
  db2.close();
});

test('changed file is upserted: messages replaced, counts/hashes updated', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  p.writeMain(fx.normalConversation());
  p.backdate(p.mainPath, BACKDATE_SECS);
  await ingest({ db: dbPath, root: p.root });

  const dbA = fx.openReadonly(dbPath);
  const hashA = dbA.prepare('SELECT content_hash FROM conversations').get().content_hash;
  dbA.close();

  // Append two messages and bump mtime past the still-writing window.
  const conv = fx.normalConversation();
  conv.push(fx.entry('user', 'Follow-up question about WAL mode.', { timestamp: '2026-11-24T10:10:00.000Z' }));
  conv.push(fx.entry('assistant', 'WAL mode is set with pragma journal_mode = WAL.', { timestamp: '2026-11-24T10:11:00.000Z' }));
  p.writeMain(conv);
  p.backdate(p.mainPath, BACKDATE_SECS);

  const counts = await ingest({ db: dbPath, root: p.root });
  assert.equal(counts.inserted, 0);
  assert.equal(counts.updated, 1);
  assert.equal(counts.messages, 6);

  const db = fx.openReadonly(dbPath);
  const rows = db.prepare('SELECT COUNT(*) n FROM conversations').get();
  assert.equal(rows.n, 1); // no duplicate conversation
  const convRow = db.prepare('SELECT * FROM conversations').get();
  assert.equal(convRow.message_count, 6);
  assert.notEqual(convRow.content_hash, hashA);
  assert.equal(convRow.modified_at, '2026-11-24T10:11:00.000Z');
  const msgs = db.prepare('SELECT id FROM messages ORDER BY msg_index').all();
  assert.equal(msgs.length, 6);
  assert.equal(msgs[msgs.length - 1].id, `${fx.SESSION_ID}-5`);
  db.close();
});

test('file modified <60s ago is skipped unless --force', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  p.writeMain(fx.normalConversation()); // fresh mtime = still writing

  const counts = await ingest({ db: dbPath, root: p.root, force: false });
  assert.equal(counts.stillWriting, 1);
  assert.equal(counts.inserted, 0);

  const db = fx.openReadonly(dbPath);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM conversations').get().n, 0);
  db.close();

  const forced = await ingest({ db: dbPath, root: p.root, force: true });
  assert.equal(forced.inserted, 1);
});

test('FTS stays consistent after insert, replace, and re-replace', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  p.writeMain(fx.normalConversation());
  p.backdate(p.mainPath, BACKDATE_SECS);
  await ingest({ db: dbPath, root: p.root });

  const check = () => {
    // Read-write connection: the FTS 'integrity-check' command writes.
    const Database = require('better-sqlite3');
    const db = new Database(dbPath, { fileMustExist: true });
    const msgCount = db.prepare('SELECT COUNT(*) n FROM messages').get().n;
    const ftsCount = db.prepare('SELECT COUNT(*) n FROM messages_fts').get().n;
    // integrity check catches external-content FTS drift
    try {
      db.prepare("INSERT INTO messages_fts(messages_fts, rank) VALUES('integrity-check', 1)").run();
    } catch (err) {
      db.close();
      throw new Error('FTS integrity check failed: ' + err.message);
    }
    db.close();
    return { msgCount, ftsCount };
  };

  let s = check();
  assert.equal(s.ftsCount, s.msgCount); // 4 == 4

  // Grow the conversation, re-ingest, FTS must track exactly.
  const conv = fx.normalConversation();
  conv.push(fx.entry('user', 'Another question about embeddings.'));
  p.writeMain(conv);
  p.backdate(p.mainPath, BACKDATE_SECS);
  await ingest({ db: dbPath, root: p.root });

  s = check();
  assert.equal(s.ftsCount, 5);
  assert.equal(s.msgCount, 5);

  // FTS actually finds the new text.
  const db = fx.openReadonly(dbPath);
  const hits = db.prepare("SELECT COUNT(*) n FROM messages_fts WHERE messages_fts MATCH 'embeddings'").get().n;
  assert.equal(hits, 1);
  db.close();
});

test('conversations_fts stays consistent across title updates', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  p.writeMain(fx.normalConversation());
  p.backdate(p.mainPath, BACKDATE_SECS);
  await ingest({ db: dbPath, root: p.root });

  // Change the first human message -> title changes -> conversations_au fires.
  const conv = fx.normalConversation();
  conv[2] = fx.entry('user', 'Completely different opening question about docker.');
  p.writeMain(conv);
  p.backdate(p.mainPath, BACKDATE_SECS);
  await ingest({ db: dbPath, root: p.root });

  const db = fx.openReadonly(dbPath);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM conversations_fts').get().n, 1);
  const hits = db.prepare("SELECT COUNT(*) n FROM conversations_fts WHERE conversations_fts MATCH 'docker'").get().n;
  assert.equal(hits, 1);
  db.close();
});

test('upsert preserves starred flag and does not cascade-delete related rows', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  p.writeMain(fx.normalConversation());
  p.backdate(p.mainPath, BACKDATE_SECS);
  await ingest({ db: dbPath, root: p.root });

  // Simulate app-side data attached to the conversation: star + AI analysis.
  const db = require('better-sqlite3')(dbPath);
  db.prepare('UPDATE conversations SET starred = 1 WHERE id = ?').run(fx.SESSION_ID);
  db.prepare(`
    CREATE TABLE IF NOT EXISTS ai_analysis (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      analysis_type TEXT NOT NULL,
      result TEXT NOT NULL,
      provider TEXT, model TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    )
  `).run();
  db.prepare(`
    INSERT INTO ai_analysis (conversation_id, analysis_type, result, created_at)
    VALUES (?, 'summary', '{}', ?)
  `).run(fx.SESSION_ID, new Date().toISOString());
  db.close();

  // Change + re-ingest.
  const conv = fx.normalConversation();
  conv.push(fx.entry('user', 'One more message.'));
  p.writeMain(conv);
  p.backdate(p.mainPath, BACKDATE_SECS);
  await ingest({ db: dbPath, root: p.root });

  const db2 = fx.openReadonly(dbPath);
  const row = db2.prepare('SELECT starred FROM conversations WHERE id = ?').get(fx.SESSION_ID);
  assert.equal(row.starred, 1);
  const analysis = db2.prepare('SELECT COUNT(*) n FROM ai_analysis').get().n;
  assert.equal(analysis, 1); // survived the upsert — no cascade wipe
  db2.close();
});

test('dry-run writes nothing', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  p.writeMain(fx.normalConversation());
  p.backdate(p.mainPath, BACKDATE_SECS);

  const counts = await runIngest({ db: dbPath, root: p.root, dryRun: true, force: true });
  assert.equal(counts.inserted, 1);
  // Dry-run against a missing DB must not create the file.
  assert.equal(fs.existsSync(dbPath), false);

  // Dry-run against an existing DB must not alter it (no schema, no rows).
  await ingest({ db: dbPath, root: fx.makeProject(t).root }); // creates empty schema
  const before = fs.statSync(dbPath).mtimeMs;
  const again = await runIngest({ db: dbPath, root: p.root, dryRun: true, force: true });
  assert.equal(again.inserted, 1);
  assert.equal(fs.statSync(dbPath).mtimeMs, before);
  const db = fx.openReadonly(dbPath);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM conversations').get().n, 0);
  db.close();

  // Real run after dry-run still works.
  const real = await ingest({ db: dbPath, root: p.root });
  assert.equal(real.inserted, 1);
});

test('CLI end-to-end (real spawn)', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  p.writeMain(fx.normalConversation());
  p.backdate(p.mainPath, BACKDATE_SECS);

  const { execFileSync } = require('child_process');
  const script = path.join(__dirname, '..', 'convolens-ingest.js');
  const stdout = execFileSync(process.execPath, [script, '--db', dbPath, '--root', p.root, '--force', '--create'], {
    encoding: 'utf-8',
  });
  const lines = stdout.trim().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^convolens-ingest: scanned=1 inserted=1/);
  assert.match(lines[0], /messages=4/);
  assert.match(lines[0], /duration=/);
});

test('missing DB is refused without --create', async (t) => {
  const p = fx.makeProject(t);
  const dbPath = fx.makeDbPath(t);
  p.writeMain(fx.normalConversation());
  await assert.rejects(runIngest({ db: dbPath, root: p.root, force: true }), /DB not found/);
  assert.equal(fs.existsSync(dbPath), false);
});

test('summaryLine format', () => {
  const line = summaryLine({
    scanned: 3, inserted: 1, updated: 1, unchanged: 1, stillWriting: 0,
    empty: 0, errors: 0, messages: 10, pruned: 0, durationMs: 1500, dryRun: false,
  });
  assert.match(line, /^convolens-ingest: scanned=3 inserted=1 updated=1 unchanged=1/);
  assert.doesNotMatch(line, /dry-run/);
  assert.match(summaryLine({ durationMs: 0, dryRun: true }), /\(dry-run\)/);
});

