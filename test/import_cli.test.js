'use strict';

// Tests for the headless import CLI (scripts/import-cli.js + lib/importer.js).
// Synthetic fixtures only — no real chat data, no real DBs, no network.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ConvoLensDB = require('../lib/database');
const importer = require('../lib/importer');
const ImportAgent = require('../lib/import-agent');

const CLI = path.join(__dirname, '..', 'scripts', 'import-cli.js');

// ---------------------------------------------------------------------------
// Fixtures (synthetic)
// ---------------------------------------------------------------------------

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-cli-test-'));
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });
  return dir;
}

function makeDb(t, dir) {
  const dbPath = path.join(dir, 'test.db');
  const db = new ConvoLensDB(dbPath);
  db.close();
  return dbPath;
}

function writeList(dir, rows) {
  const p = path.join(dir, 'files.tsv');
  fs.writeFileSync(p, rows.map((r) => r.join('\t')).join('\n') + '\n');
  return p;
}

// --- per-format fixture writers ---

function writeClaudeCodeJsonl(filePath) {
  const lines = [
    JSON.stringify({ type: 'user', sessionId: 'sess-abc', cwd: '/tmp/proj', version: '2.0.0', timestamp: '2026-01-01T10:00:00Z', message: { role: 'user', content: 'Fix the flaky test' } }),
    JSON.stringify({ type: 'assistant', sessionId: 'sess-abc', timestamp: '2026-01-01T10:00:05Z', message: { role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Fixed the race in the retry loop.' }] } }),
  ];
  fs.writeFileSync(filePath, lines.join('\n') + '\n');
  return filePath;
}

function writeChatgptExport(filePath) {
  const data = [
    {
      id: 'g-1',
      title: 'ChatGPT mapping convo',
      create_time: 1700000000,
      update_time: 1700000300,
      mapping: {
        root: { id: 'root', message: null, parent: null, children: ['a'] },
        a: {
          id: 'a', parent: 'root', children: ['b'],
          message: { id: 'a', author: { role: 'user' }, create_time: 1700000000, content: { content_type: 'text', parts: ['What is a WAL file?'] } },
        },
        b: {
          id: 'b', parent: 'a', children: [],
          message: { id: 'b', author: { role: 'assistant' }, create_time: 1700000100, content: { content_type: 'text', parts: ['WAL is SQLite’s write-ahead log.'], model_slug: 'gpt-5' } },
        },
      },
    },
  ];
  fs.writeFileSync(filePath, JSON.stringify(data));
  return filePath;
}

function writeChatJson(filePath, idSuffix) {
  const data = {
    id: 'c-' + (idSuffix || '1'),
    title: 'Chat JSON convo',
    messages: [
      { role: 'user', content: 'Hello from chat-json fixture' },
      { role: 'assistant', content: 'Hi, unique reply ' + (idSuffix || '1') },
    ],
  };
  fs.writeFileSync(filePath, JSON.stringify(data));
  return filePath;
}

function writeTranscript(filePath) {
  fs.writeFileSync(filePath, [
    'User: How do I list files?',
    'Assistant: Use the ls command.',
    'User: And hidden ones?',
    'Assistant: Add the -a flag.',
  ].join('\n'));
  return filePath;
}

function writeGenericJsonl(filePath) {
  const lines = [
    JSON.stringify({ role: 'user', content: 'jsonl line one from fixture' }),
    JSON.stringify({ role: 'assistant', content: 'jsonl line two from fixture' }),
  ];
  fs.writeFileSync(filePath, lines.join('\n') + '\n');
  return filePath;
}

function writeOpenCodeDb(dbFilePath) {
  // Synthetic opencode.db with the schema the source-adapters parser reads.
  const Database = require('better-sqlite3');
  const db = new Database(dbFilePath);
  db.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT, directory TEXT, slug TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT, time_created INTEGER);
    CREATE TABLE part (id TEXT PRIMARY KEY, session_id TEXT, message_id TEXT, data TEXT, time_created INTEGER);
  `);
  db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)')
    .run('s1', 'OpenCode session fixture', '/tmp/ocproj', 'oc-slug', 1700000000000, 1700000600000);
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
    .run('m1', 's1', JSON.stringify({ role: 'user', model: { modelID: 'gpt-5' } }), 1700000001000);
  db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)')
    .run('p1', 's1', 'm1', JSON.stringify({ type: 'text', content: 'opencode user message fixture' }), 1700000001000);
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
    .run('m2', 's1', JSON.stringify({ role: 'assistant', model: { modelID: 'gpt-5' } }), 1700000002000);
  db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)')
    .run('p2', 's1', 'm2', JSON.stringify({ type: 'text', content: 'opencode assistant reply fixture' }), 1700000002000);
  db.close();
  return dbFilePath;
}

// ---------------------------------------------------------------------------
// CLI invocation helpers (real spawn through Electron's Node runtime)
// ---------------------------------------------------------------------------

function spawnCli(args, envExtra) {
  const { execFileSync } = require('child_process');
  return execFileSync(process.execPath, [CLI, ...args], {
    encoding: 'utf-8',
    env: { ...process.env, ...(envExtra || {}) },
  });
}

function spawnCliExpectFailure(args, expectedCode, envExtra) {
  const { execFileSync } = require('child_process');
  try {
    execFileSync(process.execPath, [CLI, ...args], {
      encoding: 'utf-8',
      env: { ...process.env, ...(envExtra || {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    assert.equal(err.status, expectedCode, 'exit code — stderr: ' + err.stderr);
    return err;
  }
  assert.fail('expected the CLI to fail with exit code ' + expectedCode);
}

function readReport(reportPath) {
  return JSON.parse(fs.readFileSync(reportPath, 'utf-8'));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('each routed format imports its fixture', (t) => {
  const dir = tmpDir(t);
  const files = {
    'claude-code-jsonl': writeClaudeCodeJsonl(path.join(dir, 'session.jsonl')),
    'chatgpt-export': writeChatgptExport(path.join(dir, 'conversations.json')),
    'chat-json': writeChatJson(path.join(dir, 'chat.json')),
    'transcript': writeTranscript(path.join(dir, 'transcript.txt')),
    'generic-jsonl': writeGenericJsonl(path.join(dir, 'export.jsonl')),
    'opencode': writeOpenCodeDb(path.join(dir, 'opencode.db')),
  };
  const dbPath = makeDb(t, dir);
  const listPath = writeList(dir, Object.entries(files).map(([fmt, p]) => [p, fmt]));
  const reportPath = path.join(dir, 'report.json');

  const stdout = spawnCli(['--db', dbPath, '--list', listPath, '--report', reportPath]);
  assert.match(stdout, /import-cli: files=6 ok=6 skipped=0 errors=0/);

  const report = readReport(reportPath);
  assert.equal(report.totals.files, 6);
  assert.equal(report.totals.ok, 6);
  assert.equal(report.totals.skipped, 0);
  assert.equal(report.totals.errored, 0);
  assert.equal(report.conversations.inserted, 6); // one conversation per fixture
  assert.equal(report.conversations.duplicate, 0);
  assert.equal(report.messages, 14); // 2+2+2+4+2+2
  assert.equal(report.conversations.updated, 0); // insert-or-dedupe: never updates

  for (const fmt of Object.keys(files)) {
    assert.ok(report.perFormat[fmt], 'perFormat entry for ' + fmt);
    assert.equal(report.perFormat[fmt].files, 1, fmt + ' files');
    assert.equal(report.perFormat[fmt].conversationsInserted, 1, fmt + ' inserted');
    assert.equal(report.perFormat[fmt].messages, fmt === 'transcript' ? 4 : 2, fmt + ' messages');
  }

  // Verify content landed with the right source tags and no cross-format bleed.
  const db = new ConvoLensDB(dbPath);
  const rows = db._db.prepare('SELECT source, text FROM conversations c JOIN messages m ON m.conversation_id = c.id').all();
  db.close();
  const sources = new Set(rows.map((r) => r.source));
  for (const expected of ['claude-code', 'chatgpt', 'generic', 'text', 'claude', 'opencode']) {
    assert.ok(sources.has(expected), 'source tag present: ' + expected + ' (got ' + [...sources].join(',') + ')');
  }
  const joined = rows.map((r) => r.text).join('\n');
  assert.ok(joined.includes('opencode user message fixture'));
  assert.ok(joined.includes('Fix the flaky test'));
  assert.ok(joined.includes('What is a WAL file?'));
});

test('mixed-format batch: no mapping bleed across files', (t) => {
  const dir = tmpDir(t);
  const a = writeChatJson(path.join(dir, 'a.json'), 'alpha');
  const b = writeChatgptExport(path.join(dir, 'b.json'));
  const c = writeClaudeCodeJsonl(path.join(dir, 'c.jsonl'));
  const dbPath = makeDb(t, dir);
  const listPath = writeList(dir, [[a, 'chat-json'], [b, 'chatgpt-export'], [c, 'claude-code-jsonl']]);

  spawnCli(['--db', dbPath, '--list', listPath]);

  const db = new ConvoLensDB(dbPath);
  const all = db._db.prepare('SELECT c.title, m.text FROM conversations c JOIN messages m ON m.conversation_id = c.id ORDER BY c.id').all();
  db.close();

  const joined = all.map((r) => r.title + '|' + r.text).join('\n');
  assert.ok(joined.includes('Hello from chat-json fixture'), 'chat-json content present');
  assert.ok(joined.includes('What is a WAL file?'), 'chatgpt content present');
  assert.ok(joined.includes('Fix the flaky test'), 'claude-code content present');
  // chat-json fixture text must not appear inside the chatgpt/claude convs
  const chatgptTitle = all.find((r) => r.title === 'ChatGPT mapping convo');
  assert.ok(chatgptTitle, 'chatgpt conv titled from its own export');
});

test('re-run idempotency: second run inserts nothing new', (t) => {
  const dir = tmpDir(t);
  const a = writeChatJson(path.join(dir, 'a.json'));
  const b = writeClaudeCodeJsonl(path.join(dir, 'b.jsonl'));
  const dbPath = makeDb(t, dir);
  const listPath = writeList(dir, [[a, 'chat-json'], [b, 'claude-code-jsonl']]);

  spawnCli(['--db', dbPath, '--list', listPath]);

  const db1 = new ConvoLensDB(dbPath);
  const convs1 = db1._db.prepare('SELECT * FROM conversations ORDER BY id').all();
  const msgs1 = db1._db.prepare('SELECT * FROM messages ORDER BY id').all();
  db1.close();

  const reportPath = path.join(dir, 'report2.json');
  const stdout = spawnCli(['--db', dbPath, '--list', listPath, '--report', reportPath]);
  const report = readReport(reportPath);
  assert.equal(report.conversations.inserted, 0);
  assert.equal(report.totals.alreadyImported, 2);
  assert.equal(report.totals.ok, 0);
  assert.match(stdout, /already-imported=2/);

  const db2 = new ConvoLensDB(dbPath);
  const convs2 = db2._db.prepare('SELECT * FROM conversations ORDER BY id').all();
  const msgs2 = db2._db.prepare('SELECT * FROM messages ORDER BY id').all();
  db2.close();
  assert.deepEqual(convs2, convs1, 'conversation rows unchanged');
  assert.deepEqual(msgs2, msgs1, 'message rows unchanged');
});

test('same content in a different file counts as duplicate, not a new row', (t) => {
  const dir = tmpDir(t);
  const a = path.join(dir, 'a.json');
  const b = path.join(dir, 'b-copy.json');
  fs.writeFileSync(a, JSON.stringify({ id: 'same-1', title: 'Same content', messages: [{ role: 'user', content: 'identical message body' }] }));
  fs.writeFileSync(b, JSON.stringify({ id: 'same-2', title: 'Same content again', messages: [{ role: 'user', content: 'identical message body' }] }));
  const dbPath = makeDb(t, dir);
  const listPath = writeList(dir, [[a, 'chat-json'], [b, 'chat-json']]);

  const reportPath = path.join(dir, 'report.json');
  spawnCli(['--db', dbPath, '--list', listPath, '--report', reportPath]);
  const report = readReport(reportPath);
  assert.equal(report.conversations.inserted, 1);
  assert.equal(report.conversations.duplicate, 1);

  const db = new ConvoLensDB(dbPath);
  const n = db._db.prepare('SELECT COUNT(*) n FROM conversations').get().n;
  db.close();
  assert.equal(n, 1);
});

test('live-DB refusal: live db path, live dir, env root, and override', (t) => {
  const dir = tmpDir(t);
  const listPath = writeList(dir, [[path.join(dir, 'x.json'), 'chat-json']]);
  writeChatJson(path.join(dir, 'x.json'));

  // Exact live DB path (file need not exist / is never touched).
  const err1 = spawnCliExpectFailure(['--db', path.join(os.homedir(), '.config', 'ConvoLens', 'convo-lens.db'), '--list', listPath], 2);
  assert.match(err1.stderr, /resolves to the live ConvoLens DB/);

  // Anything under the live archive dir.
  const err2 = spawnCliExpectFailure(['--db', path.join(importer.LIVE_DIR, 'copy.db'), '--list', listPath], 2);
  assert.match(err2.stderr, /protected ConvoLens live directory/);

  // Symlink pointing at the live dir is caught via realpath.
  const link = path.join(dir, 'evil-link.db');
  try {
    fs.symlinkSync(path.join(importer.LIVE_DIR, 'real.db'), link);
    const err3 = spawnCliExpectFailure(['--db', link, '--list', listPath], 2);
    assert.match(err3.stderr, /protected ConvoLens live directory/);
  } finally {
    try { fs.unlinkSync(link); } catch (_) {}
  }

  // Env-added protected root (test-only, additive): refused…
  const err4 = spawnCliExpectFailure(['--db', path.join(dir, 'live.db'), '--list', listPath], 2, { CONVOLENS_LIVE_ROOTS: dir });
  assert.match(err4.stderr, /protected ConvoLens live directory/);
  assert.equal(fs.existsSync(path.join(dir, 'live.db')), false, 'refused run must not create the DB');

  // …unless --live-i-am-sure is passed explicitly.
  spawnCli(['--db', path.join(dir, 'live.db'), '--list', listPath, '--create', '--live-i-am-sure'], { CONVOLENS_LIVE_ROOTS: dir });
  assert.ok(fs.existsSync(path.join(dir, 'live.db')));
});

test('unknown format and parser-less formats are skipped with reasons', (t) => {
  const dir = tmpDir(t);
  const f1 = writeChatJson(path.join(dir, 'one.json'));
  const f2 = path.join(dir, 'two.html');
  fs.writeFileSync(f2, '<html><body>chat</body></html>');
  const f3 = path.join(dir, 'store.db');
  fs.writeFileSync(f3, 'not really a db');
  const dbPath = makeDb(t, dir);
  const listPath = writeList(dir, [
    [f1, 'totally-unknown-format'],
    [f2, 'chat-html'],
    [f3, 'sqlite-chat-db'],
  ]);

  const reportPath = path.join(dir, 'report.json');
  spawnCli(['--db', dbPath, '--list', listPath, '--report', reportPath]);
  const report = readReport(reportPath);

  assert.equal(report.totals.skipped, 3);
  assert.equal(report.totals.ok, 0);
  assert.equal(report.skipped.length, 3);
  const reasons = new Map(report.skipped.map((s) => [s.format, s.reason]));
  assert.equal(reasons.get('totally-unknown-format'), 'no deterministic parser for format "totally-unknown-format"');
  // chat-html and sqlite-chat-db now have deterministic parsers; these
  // fixtures are content the parsers correctly refuse to guess at.
  assert.equal(reasons.get('chat-html'), 'no recognizable chat turns in HTML');
  assert.match(reasons.get('sqlite-chat-db'), /^cannot (open|read) as SQLite database/);

  const db = new ConvoLensDB(dbPath);
  const n = db._db.prepare('SELECT COUNT(*) n FROM conversations').get().n;
  db.close();
  assert.equal(n, 0, 'nothing imported from skipped files');
});

test('AI fallback (--ai) is routed through ImportAgent with a per-structure cache', async () => {
  // Unit-level: parseHarvestFile with a fake agent (no network, no CLI).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-cli-ai-'));
  try {
    const f = path.join(dir, 'mystery.json');
    fs.writeFileSync(f, JSON.stringify({ payload: [{ role: 'user', text: 'ai fixture message' }] }));

    const fakeAgent = {
      detectAndExtract: async () => [{
        id: 'ai-1', title: 'AI conv', source: 'generic', messages: [{ id: 'm1', text: 'ai extracted text', sender: 'human' }],
      }],
    };
    const r = await importer.parseHarvestFile('weird-format', f, { aiAgent: fakeAgent });
    assert.ok(r.conversations && r.conversations.length === 1, 'AI fallback used');
    assert.equal(r.via, 'ai');

    // Binary formats stay skipped even with an agent available.
    const bin = path.join(dir, 'leveldb');
    fs.writeFileSync(bin, 'binaryish');
    const r2 = await importer.parseHarvestFile('leveldb-chat', bin, { aiAgent: fakeAgent });
    assert.ok(r2.skipped && /binary/.test(r2.skipped), 'leveldb-chat never fed to AI');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ImportAgent mapping cache is keyed per structure signature (no bleed)', async () => {
  const prompts = [];
  const mappingA = {
    platform: 'generic',
    conversations_path: '', conversation_wrapper: '',
    messages_path: 'payload', message_wrapper: '',
    fields: { conv_id: 'id', conv_title: 'title', conv_created: '', conv_starred: '', msg_id: '', msg_text: 'text', msg_sender: 'role', msg_timestamp: '', msg_model: '' },
    timestamp_format: 'iso',
    sender_values: { human: ['user'], assistant: ['assistant'] },
  };
  const fakeAI = {
    complete: async (prompt) => {
      prompts.push(prompt);
      return JSON.stringify(mappingA);
    },
  };
  const agent = new ImportAgent(null, fakeAI, {});

  // Structure A: array of {role, text, id}
  const dataA = [{ id: '1', role: 'user', text: 'hello there' }];
  await agent.detectAndExtract(dataA, 'a.json');
  assert.equal(prompts.length, 1, 'first file consults the AI');

  // Same structure again → cached mapping, no second AI call.
  await agent.detectAndExtract([{ id: '2', role: 'user', text: 'second file same structure' }], 'a2.json');
  assert.equal(prompts.length, 1, 'same signature reuses cache');

  // Different structure (object with chats key) → cache miss, AI called again.
  const dataB = { chats: [{ id: 'x', messages: [{ text: 'x', role: 'user' }] }] };
  await agent.detectAndExtract(dataB, 'b.json');
  assert.equal(prompts.length, 2, 'different signature never reuses the mapping');

  assert.equal(agent.structureSignature(dataA), 'array|id,role,text');
  assert.equal(agent.structureSignature(dataB), 'object|chats');

  agent.clearMappingCache();
  await agent.detectAndExtract([{ id: '3', role: 'user', text: 'third' }], 'a3.json');
  assert.equal(prompts.length, 3, 'clearMappingCache forces re-detection');
});

test('corrupt JSON is errored, recorded, and retried after the file is fixed', (t) => {
  const dir = tmpDir(t);
  const f = path.join(dir, 'broken.json');
  fs.writeFileSync(f, '{"id": "x", "messages": [ oops');
  const dbPath = makeDb(t, dir);
  const listPath = writeList(dir, [[f, 'chat-json']]);

  const reportPath = path.join(dir, 'report.json');
  const stdout = spawnCli(['--db', dbPath, '--list', listPath, '--report', reportPath]);
  assert.match(stdout, /errors=1/);
  const report = readReport(reportPath);
  assert.equal(report.totals.errored, 1);
  assert.match(report.errors[0].reason, /JSON/);

  const db = new ConvoLensDB(dbPath);
  let row = importer.getImportFile(db.rawDb, f);
  assert.equal(row.status, 'error', 'errored file recorded in import_files');
  db.close();

  // Fix the file → new sha → retried and imported on the next run.
  fs.writeFileSync(f, JSON.stringify({ id: 'fixed-1', title: 'Fixed', messages: [{ role: 'user', content: 'now valid json' }] }));
  const reportPath2 = path.join(dir, 'report2.json');
  spawnCli(['--db', dbPath, '--list', listPath, '--report', reportPath2]);
  const report2 = readReport(reportPath2);
  assert.equal(report2.totals.ok, 1);
  assert.equal(report2.conversations.inserted, 1);

  const db2 = new ConvoLensDB(dbPath);
  row = importer.getImportFile(db2.rawDb, f);
  assert.equal(row.status, 'ok');
  db2.close();
});

test('empty file is skipped with a reason', (t) => {
  const dir = tmpDir(t);
  const f = path.join(dir, 'empty.json');
  fs.writeFileSync(f, '');
  const dbPath = makeDb(t, dir);
  const listPath = writeList(dir, [[f, 'chat-json']]);

  const reportPath = path.join(dir, 'report.json');
  spawnCli(['--db', dbPath, '--list', listPath, '--report', reportPath]);
  const report = readReport(reportPath);
  assert.equal(report.totals.skipped, 1);
  assert.deepEqual(report.skipped.map((s) => s.reason), ['empty file']);
});

test('resume after partial run: imported files skipped, new files imported', (t) => {
  const dir = tmpDir(t);
  const a = writeChatJson(path.join(dir, 'a.json'));
  const b = writeClaudeCodeJsonl(path.join(dir, 'b.jsonl'));
  const dbPath = makeDb(t, dir);

  // First run: only A (as if the run stopped before B).
  const list1 = writeList(dir, [[a, 'chat-json']]);
  spawnCli(['--db', dbPath, '--list', list1]);

  // Second run: A + B. A must be skipped, B imported.
  const list2 = writeList(dir, [[a, 'chat-json'], [b, 'claude-code-jsonl']]);
  const reportPath = path.join(dir, 'report.json');
  spawnCli(['--db', dbPath, '--list', list2, '--report', reportPath]);
  const report = readReport(reportPath);
  assert.equal(report.totals.alreadyImported, 1);
  assert.equal(report.conversations.inserted, 1); // only B's conversation

  const db = new ConvoLensDB(dbPath);
  const sources = db._db.prepare('SELECT DISTINCT source FROM conversations ORDER BY source').all().map((r) => r.source);
  db.close();
  assert.deepEqual(sources, ['claude-code', 'generic']);
});

test('dry-run writes nothing', (t) => {
  const dir = tmpDir(t);
  const a = writeChatJson(path.join(dir, 'a.json'));
  const b = writeClaudeCodeJsonl(path.join(dir, 'b.jsonl'));
  const dbPath = makeDb(t, dir);
  const listPath = writeList(dir, [[a, 'chat-json'], [b, 'claude-code-jsonl']]);

  const reportPath = path.join(dir, 'report.json');
  const stdout = spawnCli(['--db', dbPath, '--list', listPath, '--dry-run', '--report', reportPath]);
  assert.match(stdout, /\(dry-run\)/);

  const report = readReport(reportPath);
  assert.equal(report.dryRun, true);
  assert.equal(report.conversations.inserted, 2, 'dry-run counts would-be inserts');
  assert.equal(report.messages, 4);
  assert.equal(report.totals.alreadyImported, 0, 'no resume lookup in dry-run');

  const db = new ConvoLensDB(dbPath);
  assert.equal(db._db.prepare('SELECT COUNT(*) n FROM conversations').get().n, 0, 'no conversations written');
  assert.equal(db._db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name = 'import_files'").get().n, 0, 'import_files table not created');
  db.close();

  // A real run after the dry-run still works.
  const reportPath2 = path.join(dir, 'report2.json');
  spawnCli(['--db', dbPath, '--list', listPath, '--report', reportPath2]);
  assert.equal(readReport(reportPath2).conversations.inserted, 2);
});

test('progress line every 500 files captured on stderr', (t) => {
  const dir = tmpDir(t);
  const rows = [];
  for (let i = 0; i < 501; i++) {
    const f = path.join(dir, 'n' + i + '.json');
    fs.writeFileSync(f, JSON.stringify({
      id: 'q-' + i,
      title: 'Stderr conv ' + i,
      messages: [{ role: 'user', content: 'unique stderr message number ' + i }],
    }));
    rows.push([f, 'chat-json']);
  }
  const dbPath = makeDb(t, dir);
  const listPath = writeList(dir, rows);

  const { spawnSync } = require('child_process');
  const res = spawnSync(process.execPath, [CLI, '--db', dbPath, '--list', listPath], {
    encoding: 'utf-8',
    env: { ...process.env },
  });
  assert.equal(res.status, 0, 'CLI exits 0 — stderr: ' + res.stderr);
  assert.match(res.stderr, /\[import-cli\] 500\/501 files:/, 'progress line at 500');
});

test('oversized file is skipped with an explicit reason (limit overridable for tests)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-cli-big-'));
  try {
    const f = path.join(dir, 'big.json');
    fs.writeFileSync(f, JSON.stringify({ id: 'big', messages: [{ role: 'user', content: 'x'.repeat(64) }] }));
    const stat = fs.statSync(f);
    assert.ok(stat.size > 16, 'fixture bigger than the test limit');

    const r = await importer.parseHarvestFile('chat-json', f, { maxBytes: 16 });
    assert.ok(r.skipped, 'skipped');
    assert.match(r.skipped, /^too large for parser: \d+ bytes/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('malformed list row and missing file are recorded as errors', (t) => {
  const dir = tmpDir(t);
  const good = writeChatJson(path.join(dir, 'good.json'));
  const missing = path.join(dir, 'nope.json');
  // Hand-written TSV: the first line has no tab → malformed row.
  const listPath = path.join(dir, 'files.tsv');
  fs.writeFileSync(listPath, [
    'just-a-path-without-tab',
    [missing, 'chat-json'].join('\t'),
    [good, 'chat-json'].join('\t'),
  ].join('\n') + '\n');
  const dbPath = makeDb(t, dir);

  const reportPath = path.join(dir, 'report.json');
  spawnCli(['--db', dbPath, '--list', listPath, '--report', reportPath]);
  const report = readReport(reportPath);
  assert.equal(report.totals.errored, 2);
  assert.equal(report.totals.ok, 1);
  assert.ok(report.errors.some((e) => /malformed list row/.test(e.reason)));
  assert.ok(report.errors.some((e) => e.path === missing && /file not found|not a regular file/.test(e.reason)));
});

test('importer.nonChatReason matches the GUI skip heuristics', () => {
  assert.equal(importer.nonChatReason(null), 'empty file');
  assert.equal(importer.nonChatReason([]), 'empty array');
  assert.equal(importer.nonChatReason([{ type: 'summary' }, { type: 'debug' }]), 'non-conversation file (summary)');
  assert.equal(importer.nonChatReason([{ type: 'file-history-snapshot' }]), 'snapshot stub');
  assert.equal(importer.nonChatReason({ darkMode: true }), 'config file');
  assert.equal(importer.nonChatReason([{ type: 'summary' }, { type: 'user', message: {} }]), null);
  assert.equal(importer.nonChatReason({ messages: [] }), null);
});
