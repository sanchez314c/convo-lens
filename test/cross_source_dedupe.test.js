'use strict';

// ---------------------------------------------------------------------------
// Tests for lib/stages/cross_source_dedupe.js
//
// Run with Electron's Node runtime (better-sqlite3 is Electron-ABI in this
// repo):
//   ELECTRON_RUN_AS_NODE=1 npx electron --test test/cross_source_dedupe.test.js
//   # or
//   ELECTRON_RUN_AS_NODE=1 npx electron test/cross_source_dedupe.test.js
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const stage = require('../lib/stages/cross_source_dedupe.js');

// ── helpers ───────────────────────────────────────────────────────────────

function contentHashOf(msgs) {
  // mirrors lib/database.js computeContentHash
  return crypto.createHash('sha256').update(msgs.map((m) => m[1]).join('|')).digest('hex');
}

function createDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT 'Untitled',
      source TEXT NOT NULL DEFAULT 'unknown',
      created_at TEXT,
      modified_at TEXT,
      message_count INTEGER NOT NULL DEFAULT 0,
      content_hash TEXT,
      imported_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00Z'
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      msg_index INTEGER NOT NULL,
      sender TEXT NOT NULL,
      text TEXT NOT NULL DEFAULT ''
    );
  `);
  return db;
}

function insertConv(db, { id, title = 'T', source = 'test', createdAt = '2026-01-01T10:00:00Z', msgs }) {
  db.prepare(
    'INSERT INTO conversations (id, title, source, created_at, message_count, content_hash, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(id, title, source, createdAt, msgs.length, contentHashOf(msgs), '2026-01-05T00:00:00Z');
  const ins = db.prepare('INSERT INTO messages (id, conversation_id, msg_index, sender, text) VALUES (?, ?, ?, ?, ?)');
  msgs.forEach(([sender, text], i) => ins.run(`${id}-${i}`, id, i, sender, text));
}

function groupOf(db, convId) {
  return db.prepare('SELECT * FROM dedupe_groups WHERE conversation_id = ?').get(convId);
}

function convRow(db, convId) {
  return db.prepare('SELECT canonical_id, dup_reason FROM conversations WHERE id = ?').get(convId);
}

function rowCount(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM conversations').get().n;
}

// deterministic long text for near-dup tests
function paragraph(nWords) {
  const words = [];
  for (let i = 0; i < nWords; i++) words.push(`w${i % 97}${i}`);
  return words.join(' ');
}
function tweakWords(text, positions, tag) {
  const words = text.split(' ');
  for (const p of positions) words[p] = `CHANGED${p}${tag}`;
  return words.join(' ');
}

// ── tests ─────────────────────────────────────────────────────────────────

test('migration is idempotent and creates the annotation surface', () => {
  const db = createDb();
  stage.ensureSchema(db);
  stage.ensureSchema(db); // second call must not throw / duplicate columns
  const cols = db.prepare("SELECT name FROM pragma_table_info('conversations')").all().map((r) => r.name);
  assert.ok(cols.includes('canonical_id'));
  assert.ok(cols.includes('dup_reason'));
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='dedupe_groups'").get());
  db.close();
});

test('tier 1: exact content_hash duplicates group, richer source wins canonical', () => {
  const db = createDb();
  const msgs = [
    ['user', 'Help me write a python script to parse CSV files'],
    ['assistant', 'Sure, here is a python script that parses CSV files using the csv module'],
    ['user', 'Now make it handle quoted fields properly'],
    ['assistant', 'Use the csv.DictReader with quoting set, here is the updated version'],
  ];
  insertConv(db, { id: 'a-claude', title: 'CSV parser', source: 'claude-code', msgs });
  insertConv(db, { id: 'b-lens', title: 'CSV parser', source: 'claude-lens', msgs });
  // same content but whitespace-different so it is NOT tier 1 — separate conv
  const result = stage.run({ db, onProgress: null });

  assert.strictEqual(result.stats.totalRows, 2);
  assert.strictEqual(result.stats.uniqueGroups, 1);
  assert.strictEqual(result.stats.tierPairCounts.content_hash, 1);
  const canon = groupOf(db, 'a-claude');
  assert.strictEqual(canon.role, 'canonical');
  assert.strictEqual(canon.group_id, groupOf(db, 'b-lens').group_id);
  const dup = groupOf(db, 'b-lens');
  assert.strictEqual(dup.role, 'duplicate');
  assert.strictEqual(dup.match_type, 'content_hash');
  assert.strictEqual(convRow(db, 'b-lens').canonical_id, 'a-claude');
  assert.strictEqual(convRow(db, 'a-claude').canonical_id, null);
  assert.match(convRow(db, 'b-lens').dup_reason, /^content_hash:score=1\.0000$/);
  assert.strictEqual(rowCount(db), 2); // non-destructive
  assert.strictEqual(result.stats.duplicateRows, 1);
  db.close();
});

test('tier 2: fingerprint matches despite markdown/whitespace noise (hashes differ)', () => {
  const db = createDb();
  insertConv(db, {
    id: 'clean',
    title: 'Debug websocket',
    source: 'claude-code',
    msgs: [
      ['user', 'Why does my websocket disconnect after 30 seconds?'],
      ['assistant', 'Most likely a proxy idle timeout; add a ping frame every 25 seconds.'],
      ['user', 'Where do I add that in the client code?'],
      ['assistant', 'In your connect handler, register setInterval(() => ws.ping(), 25000).'],
    ],
  });
  insertConv(db, {
    id: 'noisy',
    title: 'Debug websocket (export)',
    source: 'claude-lens',
    msgs: [
      ['user', '**Why** does   my websocket disconnect\nafter 30 seconds?'],
      ['assistant', '> Most likely a proxy idle timeout; add a `ping` frame every 25 seconds.'],
      ['user', 'Where do I add that in the client code?  '],
      ['assistant', 'In your connect handler, register `setInterval(() => ws.ping(), 25000)`.'],
    ],
  });
  const result = stage.run({ db, onProgress: null });
  assert.strictEqual(result.stats.uniqueGroups, 1);
  assert.strictEqual(result.stats.tierPairCounts.content_hash, 0);
  assert.strictEqual(result.stats.tierPairCounts.fingerprint, 1);
  assert.strictEqual(groupOf(db, 'noisy').match_type, 'fingerprint');
  assert.strictEqual(convRow(db, 'noisy').canonical_id, 'clean');
  db.close();
});

test('tier 3: truncated export flagged as subset of the full conversation', () => {
  const db = createDb();
  const full = [];
  for (let i = 0; i < 25; i++) {
    full.push([i % 2 === 0 ? 'user' : 'assistant', `message number ${i} about the migration of the orders table with unique detail ${i}`]);
  }
  const trunc = full.slice(0, 20);
  trunc[5] = ['user', `message number 5 about the migration of the orders table with slightly different detail five`];
  insertConv(db, { id: 'full-conv', title: 'Orders table migration', source: 'claude-code', createdAt: '2026-02-01T10:00:00Z', msgs: full });
  insertConv(db, { id: 'trunc-conv', title: 'Orders table migration', source: 'claude-lens', createdAt: '2026-02-02T09:00:00Z', msgs: trunc });

  const result = stage.run({ db, onProgress: null });
  assert.strictEqual(result.stats.uniqueGroups, 1);
  const g = groupOf(db, 'trunc-conv');
  assert.strictEqual(g.role, 'subset');
  assert.strictEqual(g.match_type, 'subset');
  assert.ok(g.score >= 0.9 && g.score <= 1.0);
  assert.strictEqual(convRow(db, 'trunc-conv').canonical_id, 'full-conv');
  assert.strictEqual(groupOf(db, 'full-conv').role, 'canonical');
  // canonical = more messages
  assert.strictEqual(result.stats.subsetRows, 1);
  db.close();
});

test('negative: different conversations with the same title are NOT matched', () => {
  const db = createDb();
  insertConv(db, {
    id: 'x1', title: 'Identical Title', source: 'claude-code', createdAt: '2026-03-01T10:00:00Z',
    msgs: [
      ['user', 'how do I center a div with flexbox'],
      ['assistant', 'set display:flex on the parent and margin:auto on the child element'],
      ['user', 'does that work with overflow scroll too'],
      ['assistant', 'yes but you may need min-height zero on the flex child for firefox'],
    ],
  });
  insertConv(db, {
    id: 'x2', title: 'Identical Title', source: 'claude-lens', createdAt: '2026-03-01T11:00:00Z',
    msgs: [
      ['user', 'what is the capital of Australia'],
      ['assistant', 'Canberra is the capital city of Australia'],
      ['user', 'what is its population'],
      ['assistant', 'Canberra has a population of roughly 460,000 people'],
    ],
  });
  const result = stage.run({ db, onProgress: null });
  assert.strictEqual(result.stats.uniqueGroups, 2);
  assert.strictEqual(result.stats.matchedPairs, 0);
  assert.strictEqual(convRow(db, 'x2').canonical_id, null);
  db.close();
});

test('negative: same-day conversations with different text are NOT matched', () => {
  const db = createDb();
  insertConv(db, {
    id: 'd1', title: 'Recipe ideas', source: 'openai', createdAt: '2026-03-02T10:00:00Z',
    msgs: [
      ['user', 'give me a dinner recipe with chicken and rice'],
      ['assistant', 'try a one-pot chicken and rice with lemon and thyme'],
      ['user', 'can I substitute tofu'],
      ['assistant', 'yes press the tofu first and add it in the last ten minutes'],
    ],
  });
  insertConv(db, {
    id: 'd2', title: 'Trip to Kyoto', source: 'openai', createdAt: '2026-03-02T18:00:00Z',
    msgs: [
      ['user', 'plan a five day itinerary for Kyoto in April'],
      ['assistant', 'day one Fushimi Inari at sunrise then Gion in the evening'],
      ['user', 'where should I stay'],
      ['assistant', 'stay near Kyoto Station for transit or Higashiyama for atmosphere'],
    ],
  });
  const result = stage.run({ db, onProgress: null });
  assert.strictEqual(result.stats.uniqueGroups, 2);
  assert.strictEqual(result.stats.matchedPairs, 0);
  db.close();
});

test('tier 4: near-dup matches within 48h but NOT beyond the window', () => {
  const within = createDb();
  const beyond = createDb();
  const long1 = paragraph(500);
  const long2 = tweakWords(long1, [100, 200, 300, 450], 'x'); // jaccard ≈ 0.92
  for (const [db, ts1, ts2] of [
    [within, '2026-04-01T10:00:00Z', '2026-04-02T12:00:00Z'], // 26h apart
    [beyond, '2026-04-01T10:00:00Z', '2026-04-08T10:00:00Z'], // 7 days apart
  ]) {
    insertConv(db, {
      id: 'n1', title: 'Big essay', source: 'grok', createdAt: ts1,
      msgs: [['user', long1]],
    });
    insertConv(db, {
      id: 'n2', title: 'Big essay copy', source: 'ce-openai', createdAt: ts2,
      msgs: [['user', long2]],
    });
  }
  const rIn = stage.run({ db: within, onProgress: null });
  assert.strictEqual(rIn.stats.uniqueGroups, 1);
  const g = groupOf(within, 'n2');
  assert.strictEqual(g.match_type, 'near_dup');
  assert.ok(g.score >= 0.9 && g.score < 1.0);
  // borderline list should capture it (score < 0.95)
  assert.ok(rIn.borderline.some((b) => b.score >= 0.9 && b.score < 0.95));

  const rOut = stage.run({ db: beyond, onProgress: null });
  assert.strictEqual(rOut.stats.uniqueGroups, 2);
  assert.strictEqual(rOut.stats.matchedPairs, 0);
  assert.strictEqual(convRow(beyond, 'n2').canonical_id, null);

  within.close();
  beyond.close();
});

test('negative: shared boilerplate text does not merge different conversations', () => {
  const db = createDb();
  const boilerplate = paragraph(300); // big shared "system conventions" text
  insertConv(db, {
    id: 'bp1', title: 'Add email validation', source: 'boltai', createdAt: '2026-04-07T09:44:00Z',
    msgs: [
      ['user', 'add email validation to the signup endpoint in the express app'],
      ['assistant', boilerplate],
      ['user', 'ok thanks that worked perfectly for me'],
    ],
  });
  insertConv(db, {
    id: 'bp2', title: 'Harden SSH server', source: 'boltai', createdAt: '2026-04-07T18:47:00Z',
    msgs: [
      ['user', 'harden the ssh server configuration disable root login now'],
      ['assistant', boilerplate],
      ['user', 'done and verified working as expected'],
    ],
  });
  const result = stage.run({ db, onProgress: null });
  assert.strictEqual(result.stats.uniqueGroups, 2, 'boilerplate-only similarity must not merge');
  assert.strictEqual(result.stats.matchedPairs, 0);
  db.close();
});

test('rerun resets annotations and produces identical stats; rows never deleted', () => {
  const db = createDb();
  const msgs = [['user', 'shared conversation body for dedupe testing purposes'], ['assistant', 'a reply body that is long enough to be meaningful here']];
  insertConv(db, { id: 'r1', source: 'openai', msgs });
  insertConv(db, { id: 'r2', source: 'ce-openai', msgs });

  const before = rowCount(db);
  const r1 = stage.run({ db, onProgress: null });
  assert.strictEqual(convRow(db, 'r2').canonical_id, 'r1');
  const r2 = stage.run({ db, onProgress: null });
  assert.deepStrictEqual(r2.stats.uniqueGroups, r1.stats.uniqueGroups);
  assert.strictEqual(rowCount(db), before);
  const groups = db.prepare('SELECT COUNT(*) AS n FROM dedupe_groups').get().n;
  assert.strictEqual(groups, 2); // every conversation has a group row
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM dedupe_groups WHERE role='canonical'").get().n, 1);
  db.close();
});

test('singleton conversations keep canonical role with NULL canonical_id', () => {
  const db = createDb();
  insertConv(db, {
    id: 'solo', title: 'One off chat', source: 'imessage', createdAt: '2026-05-01T10:00:00Z',
    msgs: [['user', 'remind me to call the dentist tomorrow morning'], ['assistant', 'noted, calling the dentist tomorrow']],
  });
  const result = stage.run({ db, onProgress: null });
  assert.strictEqual(result.stats.uniqueGroups, 1);
  assert.strictEqual(result.stats.singletonGroups, 1);
  const g = groupOf(db, 'solo');
  assert.strictEqual(g.role, 'canonical');
  assert.strictEqual(g.match_type, null);
  assert.strictEqual(convRow(db, 'solo').canonical_id, null);
  assert.strictEqual(convRow(db, 'solo').dup_reason, null);
  db.close();
});
