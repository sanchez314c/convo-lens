'use strict';

// Tests for the deterministic harvest parsers (lib/harvest-parsers.js) and
// their routing through lib/importer.js / scripts/import-cli.js.
// Synthetic fixtures only — no real chat data, no real DBs, no network.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ConvoLensDB = require('../lib/database');
const importer = require('../lib/importer');
const hp = require('../lib/harvest-parsers');

const CLI = path.join(__dirname, '..', 'scripts', 'import-cli.js');

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harvest-parsers-test-'));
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

function spawnCli(args) {
  const { execFileSync } = require('child_process');
  return execFileSync(process.execPath, [CLI, ...args], {
    encoding: 'utf-8',
    env: { ...process.env },
  });
}

// ---------------------------------------------------------------------------
// Fixture writers (synthetic, modelled on the real format structures)
// ---------------------------------------------------------------------------

function writeCodexJsonl(filePath, opts) {
  const o = opts || {};
  const lines = [
    JSON.stringify({ timestamp: '2026-06-23T02:45:07.591Z', type: 'session_meta', payload: { session_id: 'sess-codex-1234', cwd: '/tmp/proj', cli_version: '0.42.0', originator: 'codex-tui' } }),
    JSON.stringify({ timestamp: '2026-06-23T02:45:07.700Z', type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<permissions instructions> sandbox rules' }] } }),
    JSON.stringify({ timestamp: '2026-06-23T02:45:07.800Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>/tmp</cwd>\n' }] } }),
    JSON.stringify({ timestamp: '2026-06-23T02:45:08.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix the build error in main.rs' }] } }),
    JSON.stringify({ timestamp: '2026-06-23T02:45:09.000Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{}' } }),
    JSON.stringify({ timestamp: '2026-06-23T02:45:10.000Z', type: 'response_item', payload: { type: 'reasoning', summary: [] } }),
    JSON.stringify({ timestamp: '2026-06-23T02:45:11.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Borrowed value does not live long enough; add a lifetime.' }] } }),
  ];
  let out = lines.slice(0, o.truncateAtLine === undefined ? lines.length : o.truncateAtLine).join('\n') + '\n';
  if (o.appendTruncatedLine) out += '{"timestamp":"2026-06-23T02:45:12.000Z","type":"resp'; // truncated final line
  fs.writeFileSync(filePath, out);
  return filePath;
}

function writeChatHtmlExport(filePath) {
  fs.writeFileSync(filePath, `<!DOCTYPE html>
<html><head><title>ChatGPT: Build question</title><style>.x{color:red}</style></head>
<body>
<h1>ChatGPT: Build question</h1>
<h2>Date: 24-01-05</h2>
<div class="chat">
  <div class="message user">
    <img src="avatar.png" class="icon" alt="User Avatar">
    <div class="content">
      Why does my build fail with a linker error?
      <div class="timestamp">24-01-05</div>
    </div>
  </div>
  <div class="message gpt">
    <img src="gpt.png" class="icon" alt="GPT Avatar">
    <div class="content">
      The linker cannot find <code>libfoo</code>. Install it &amp; link with <code>-lfoo</code>.
      <div class="timestamp">24-01-05</div>
    </div>
  </div>
</div>
</body></html>`);
  return filePath;
}

function writeChatHtmlDom(filePath) {
  fs.writeFileSync(filePath, `<html><body><article data-testid="conversation-turn-1">
<h5 class="sr-only">You said:</h5>
<div data-message-author-role="user"><div class="whitespace-pre-wrap">What ChatGPT version are you?</div></div>
<h5 class="sr-only">ChatGPT said:</h5>
<div data-message-author-role="assistant"><div class="markdown">I am GPT-5&#44; nice to meet you.</div></div>
</article></body></html>`);
  return filePath;
}

function writeChatHtmlNoTurns(filePath) {
  // App shell page (like a carved llama.cpp chat page): scripts, no turns.
  fs.writeFileSync(filePath, `<html><head><title>llama.cpp - chat</title>
<script>function chat(q){ /* all conversation state lives in JS */ }</script>
</head><body><div id="container"><input type="file" id="fileInput"></div></body></html>`);
  return filePath;
}

function writeHermesStyleDb(filePath) {
  const Database = require('better-sqlite3');
  const db = new Database(filePath);
  db.exec(`
    CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT,
      tool_call_id TEXT, tool_calls TEXT, tool_name TEXT, timestamp REAL, token_count INTEGER, finish_reason TEXT);
    CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, title TEXT, started_at REAL, ended_at REAL, model TEXT);
    CREATE TABLE tool_calls (id INTEGER PRIMARY KEY, session_id TEXT, name TEXT);
  `);
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?)').run('s1', 'cli', 'Linker error session', 1700000000.5, 1700000100.5, 'glm-5.3');
  db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)')
    .run('s1', 'user', 'Why does linking fail?', 1700000001.25);
  db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)')
    .run('s1', 'tool', '{"shell":"ls"}', 1700000002.0);
  db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)')
    .run('s1', 'assistant', 'Missing symbol main infoo.', 1700000003.75);
  db.close();
  return filePath;
}

function writeBoltAiStyleDb(filePath) {
  const Database = require('better-sqlite3');
  const db = new Database(filePath);
  db.exec(`
    CREATE TABLE conversations (id INTEGER PRIMARY KEY, title TEXT, assistantId INTEGER, model TEXT,
      createdAt TEXT, updatedAt TEXT, favorited INTEGER);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, conversationId INTEGER, role TEXT, content TEXT,
      createdAt TEXT, model TEXT, provider TEXT);
  `);
  db.prepare('INSERT INTO conversations (id, title, assistantId, model, createdAt, updatedAt, favorited) VALUES (?,?,?,?,?,?,?)')
    .run(5, 'Ollama compile', 1, 'claude-3-5-sonnet-latest', '2025-02-14 07:32:10', '2025-02-14 08:00:00', 1);
  db.prepare('INSERT INTO messages (conversationId, role, content, createdAt, model, provider) VALUES (?,?,?,?,?,?)')
    .run(5, 'user', 'Compile ollama with ROCm support', '2025-02-14 07:32:11', 'claude-3-5-sonnet-latest', 'anthropic');
  db.prepare('INSERT INTO messages (conversationId, role, content, createdAt, model, provider) VALUES (?,?,?,?,?,?)')
    .run(5, 'assistant', 'Use cmake with -DGGML_HIP=ON and the ROCm toolchain.', '2025-02-14 07:33:28', 'claude-3-5-sonnet-latest', 'anthropic');
  db.prepare('INSERT INTO messages (conversationId, role, content, createdAt, model, provider) VALUES (?,?,?,?,?,?)')
    .run(5, 'boltai', 'internal function payload', '2025-02-14 07:33:30', null, null);
  db.close();
  return filePath;
}

function writeMacAiStyleDb(filePath) {
  const Database = require('better-sqlite3');
  const db = new Database(filePath);
  db.exec(`
    CREATE TABLE ZCHATENTITY (Z_PK INTEGER PRIMARY KEY, ZISPINNED INTEGER, ZCREATEDDATE REAL,
      ZUPDATEDDATE REAL, ZGPTMODEL TEXT, ZNAME TEXT);
    CREATE TABLE ZMESSAGEENTITY (Z_PK INTEGER PRIMARY KEY, ZCHAT INTEGER, ZOWN INTEGER,
      ZTIMESTAMP REAL, ZBODY TEXT);
    CREATE TABLE Z_METADATA (VERSION TEXT);
  `);
  db.prepare('INSERT INTO ZCHATENTITY VALUES (?,?,?,?,?,?)').run(2, 1, 770496789.1, 770497100.2, 'google/gemini-2.5-flash', 'Robot Journal');
  // Core Data timestamps (seconds since 2001-01-01); ZOWN 1 = user.
  db.prepare('INSERT INTO ZMESSAGEENTITY (ZCHAT, ZOWN, ZTIMESTAMP, ZBODY) VALUES (?,?,?,?)')
    .run(2, 1, 770496794.7, 'hey');
  db.prepare('INSERT INTO ZMESSAGEENTITY (ZCHAT, ZOWN, ZTIMESTAMP, ZBODY) VALUES (?,?,?,?)')
    .run(2, 0, 770496795.9, 'Hey there, J!');
  db.close();
  return filePath;
}

function writeConvoLensStyleDb(filePath) {
  const Database = require('better-sqlite3');
  const db = new Database(filePath);
  db.exec(`
    CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT, source TEXT, starred INTEGER,
      created_at TEXT, modified_at TEXT, message_count INTEGER, model TEXT, content_hash TEXT,
      file_path TEXT, imported_at TEXT, metadata TEXT);
    CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT, msg_index INTEGER,
      sender TEXT, text TEXT, timestamp TEXT, model TEXT, content_hash TEXT, metadata TEXT);
  `);
  db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('orig-1', 'Original conv', 'claude-code', 0, '2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', 2, '', 'hash-x', null, null, null);
  db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?,?,?,?)')
    .run('m1', 'orig-1', 0, 'human', 'Original human message', '2026-01-01T10:00:00Z', '', '', null);
  db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?,?,?,?)')
    .run('m2', 'orig-1', 1, 'assistant', 'Original assistant reply', '2026-01-01T10:00:05Z', '', '', null);
  db.close();
  return filePath;
}

function writeUnknownSqliteDb(filePath) {
  const Database = require('better-sqlite3');
  const db = new Database(filePath);
  db.exec(`
    CREATE TABLE best_offers (id INTEGER PRIMARY KEY, price REAL);
    CREATE TABLE listings (id INTEGER PRIMARY KEY, title TEXT);
  `);
  db.close();
  return filePath;
}

function writeOpenWebUiDb(filePath) {
  const Database = require('better-sqlite3');
  const db = new Database(filePath);
  db.exec(`
    CREATE TABLE chat (id TEXT PRIMARY KEY, user_id TEXT, title TEXT, share_id TEXT,
      archived INTEGER, created_at INTEGER, updated_at INTEGER, chat TEXT, pinned INTEGER, meta TEXT, folder_id TEXT);
  `);
  db.prepare('INSERT INTO chat (id, user_id, title, created_at, updated_at, chat) VALUES (?,?,?,?,?,?)').run(
    'c-1', 'u-1', 'WebUI fixture chat', 1700000000, 1700000500,
    JSON.stringify({ messages: [
      { id: '1', role: 'user', content: 'Hello from openwebui sqlite fixture' },
      { id: '2', role: 'assistant', content: 'Hi, webui reply' },
    ] })
  );
  db.close();
  return filePath;
}

function writeAnthropicExport(filePath) {
  const data = [
    {
      uuid: 'a-conv-1', name: '', created_at: '2024-08-16T11:24:53.361360Z', updated_at: '2024-08-16T12:00:00.000000Z',
      account: { uuid: 'acc-1' },
      chat_messages: [
        { uuid: 'm1', text: '', content: [{ type: 'text', text: 'Explain WAL mode', citations: [] }], sender: 'human', created_at: '2024-08-16T11:25:00.000000Z' },
        { uuid: 'm2', text: 'WAL is the write-ahead log journal mode.', content: [], sender: 'assistant', created_at: '2024-08-16T11:25:10.000000Z' },
      ],
    },
    { uuid: 'a-conv-empty', name: 'Empty', created_at: '2024-08-16T11:00:00Z', chat_messages: [] },
  ];
  fs.writeFileSync(filePath, JSON.stringify(data));
  return filePath;
}

function writeLibreChatTree(filePath) {
  const data = {
    conversationId: 'lc-1',
    endpoint: 'openAI',
    title: 'LibreChat tree fixture',
    branches: true,
    messages: [
      {
        _id: 'r1', messageId: 'r1', sender: 'User', isCreatedByUser: true,
        text: 'How do I activate a venv?', createdAt: '2024-05-01T16:35:11.530Z',
        children: [
          {
            _id: 'c1', messageId: 'c1', sender: 'ChatGPT', isCreatedByUser: false, model: 'gpt-4-turbo',
            text: 'Run source venv/bin/activate.', createdAt: '2024-05-01T16:35:12.604Z',
            children: [
              { _id: 'c2', messageId: 'c2', sender: 'User', isCreatedByUser: true, text: 'Thanks!', createdAt: '2024-05-01T16:36:00.000Z', children: [] },
            ],
          },
        ],
      },
    ],
  };
  fs.writeFileSync(filePath, JSON.stringify(data));
  return filePath;
}

function writeOpenWebUiJson(filePath) {
  const data = {
    onboarded: true,
    chat: {
      messages: [
        { id: 'h1', ts: '2026-09-09T22:10:35.978Z', role: 'agent', text: 'Hi from the Motive fixture.' },
        { id: 'h2', ts: '2026-09-09T22:11:01.100Z', role: 'user', text: 'Show me the plan' },
        { id: 'h3', ts: '2026-09-09T22:11:20.000Z', role: 'agent', text: 'Here is the plan.' },
      ],
    },
  };
  fs.writeFileSync(filePath, JSON.stringify(data));
  return filePath;
}

function writeGrokExport(filePath) {
  const data = [
    {
      conversationId: 'gk-1', title: 'Grok fixture greeting', starred: true,
      createTime: '2026-03-11T22:13:09.747617Z', modifyTime: '2026-03-11T22:13:12.534987Z',
      systemPromptName: '', messageCount: 2,
      messages: [
        { responseId: 'r1', message: 'Hey Grok', sender: 'human', createTime: '2026-03-11T22:13:09.774Z', model: 'grok-4' },
        { responseId: 'r2', message: 'Hey! What can I do for you?', sender: 'assistant', createTime: '2026-03-11T22:13:12.000Z', model: 'grok-4' },
      ],
    },
  ];
  fs.writeFileSync(filePath, JSON.stringify(data));
  return filePath;
}

function writeJsonlChat(filePath) {
  const lines = [
    JSON.stringify({ id: 1, session_id: 'ndjson-1', role: 'user', content: 'ndjson user line fixture', timestamp: 1774744097137 }),
    JSON.stringify({ id: 2, session_id: 'ndjson-1', role: 'assistant', content: 'ndjson assistant line fixture', timestamp: 1774744100000 }),
    '{"id":3,"session_id":"ndjson-1","role":"user","content":"trunc', // truncated line
  ];
  fs.writeFileSync(filePath, lines.join('\n') + '\n');
  return filePath;
}

// ---------------------------------------------------------------------------
// codex-jsonl
// ---------------------------------------------------------------------------

test('codex-jsonl: user+assistant text only, wrappers and tool/reasoning skipped', async (t) => {
  const dir = tmpDir(t);
  const f = writeCodexJsonl(path.join(dir, 'rollout-2026-06-23T02-45-07-sess-codex-1234.jsonl'));
  const r = await hp.parseCodexSession(f);
  assert.ok(r.conversations, 'parsed');
  const conv = r.conversations[0];
  assert.equal(conv.id, 'sess-codex-1234', 'session id used as conversation id');
  assert.equal(conv.source, 'codex');
  assert.equal(conv.messages.length, 2, 'only the real user + assistant messages');
  assert.equal(conv.messages[0].sender, 'human');
  assert.equal(conv.messages[0].text, 'Fix the build error in main.rs');
  assert.equal(conv.messages[1].text, 'Borrowed value does not live long enough; add a lifetime.');
  assert.equal(conv.createTime, '2026-06-23T02:45:08.000Z');
  assert.equal(conv.metadata.sessionId, 'sess-codex-1234');
});

test('codex-jsonl: truncated final line tolerated, session id from filename fallback', async (t) => {
  const dir = tmpDir(t);
  const name = 'rollout-2026-06-23T02-45-07-019ef25e-0187-70e2-9e5d-f9e8c6edc098.jsonl';
  const f = writeCodexJsonl(path.join(dir, name), { appendTruncatedLine: true });
  // Drop the session_meta line so the filename fallback kicks in.
  const lines = fs.readFileSync(f, 'utf-8').split('\n').filter((l) => !l.includes('session_meta'));
  fs.writeFileSync(f, lines.join('\n') + '\n');
  const r = await hp.parseCodexSession(f);
  assert.ok(r.conversations);
  assert.equal(r.conversations[0].id, '019ef25e-0187-70e2-9e5d-f9e8c6edc098');
});

test('codex-jsonl: rollout with no user/assistant text is skipped', async (t) => {
  const dir = tmpDir(t);
  const f = path.join(dir, 'rollout-x.jsonl');
  fs.writeFileSync(f, JSON.stringify({ type: 'session_meta', payload: { session_id: 's' } }) + '\n' +
    JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'shell' } }) + '\n');
  const r = await hp.parseCodexSession(f);
  assert.ok(r.skipped.match(/no user\/assistant text messages/), r.skipped);
});

test('codex-jsonl: oversized file hits the size limit', async (t) => {
  const dir = tmpDir(t);
  const f = writeCodexJsonl(path.join(dir, 'rollout-big.jsonl'));
  const r = await importer.parseHarvestFile('codex-jsonl', f, { maxBytes: 16 });
  assert.ok(r.skipped.match(/^too large for parser: \d+ bytes/), r.skipped);
});

// ---------------------------------------------------------------------------
// chat-html
// ---------------------------------------------------------------------------

test('chat-html: message user/gpt export family parsed with timestamps and title', (t) => {
  const dir = tmpDir(t);
  const f = writeChatHtmlExport(path.join(dir, 'chat.html'));
  const r = hp.parseChatHtmlFile(f);
  assert.ok(r.conversations, 'parsed');
  const conv = r.conversations[0];
  assert.equal(conv.source, 'html');
  assert.equal(conv.title, 'ChatGPT: Build question');
  assert.equal(conv.messages.length, 2);
  assert.equal(conv.messages[0].sender, 'human');
  assert.equal(conv.messages[0].text, 'Why does my build fail with a linker error?');
  assert.ok(conv.messages[1].text.includes('Install it & link with -lfoo'), 'entities decoded: ' + conv.messages[1].text);
  assert.equal(conv.messages[0].timestamp, '2024-01-05T00:00:00.000Z', 'dd-mm-yy export date parsed');
});

test('chat-html: saved ChatGPT DOM (data-message-author-role) parsed', (t) => {
  const dir = tmpDir(t);
  const f = writeChatHtmlDom(path.join(dir, 'chatgpt.html'));
  const r = hp.parseChatHtmlFile(f);
  assert.ok(r.conversations, 'parsed');
  const conv = r.conversations[0];
  assert.equal(conv.messages.length, 2);
  assert.equal(conv.messages[0].sender, 'human');
  assert.equal(conv.messages[0].text, 'What ChatGPT version are you?', 'no "You said:" leak: ' + JSON.stringify(conv.messages[0].text));
  assert.ok(conv.messages[1].text.includes('I am GPT-5,'), 'numeric entity decoded');
  assert.ok(!conv.messages[1].text.includes('ChatGPT said'), 'sr-only header stripped');
});

test('chat-html: app shell page with no turns is skipped, never guessed', (t) => {
  const dir = tmpDir(t);
  const f = writeChatHtmlNoTurns(path.join(dir, 'shell.html'));
  const r = hp.parseChatHtmlFile(f);
  assert.equal(r.skipped, 'no recognizable chat turns in HTML');
});

// ---------------------------------------------------------------------------
// sqlite-chat-db
// ---------------------------------------------------------------------------

test('sqlite-chat-db: sessions+messages family (hermes style)', (t) => {
  const dir = tmpDir(t);
  const f = writeHermesStyleDb(path.join(dir, 'state.db'));
  const r = hp.parseSqliteChatDb(f);
  assert.ok(r.conversations, 'parsed');
  assert.equal(r.conversations.length, 1);
  const conv = r.conversations[0];
  assert.equal(conv.title, 'Linker error session');
  assert.equal(conv.messages.length, 2, 'tool message skipped');
  assert.equal(conv.messages[0].text, 'Why does linking fail?');
  assert.equal(conv.messages[0].timestamp, '2023-11-14T22:13:21.250Z', 'unix seconds (float) normalized');
});

test('sqlite-chat-db: BoltAI live sqlite schema', (t) => {
  const dir = tmpDir(t);
  const f = writeBoltAiStyleDb(path.join(dir, 'boltai.sqlite3'));
  const r = hp.parseSqliteChatDb(f);
  assert.ok(r.conversations, 'parsed');
  const conv = r.conversations[0];
  assert.equal(conv.source, 'boltai');
  assert.equal(conv.messages.length, 2, 'boltai-role row skipped');
  assert.equal(conv.messages[0].timestamp, '2025-02-14T07:32:11.000Z', 'UTC datetime string parsed');
});

test('sqlite-chat-db: macai Core Data schema with Core Data timestamps', (t) => {
  const dir = tmpDir(t);
  const f = writeMacAiStyleDb(path.join(dir, 'macaiDataModel.sqlite'));
  const r = hp.parseSqliteChatDb(f);
  assert.ok(r.conversations, 'parsed');
  const conv = r.conversations[0];
  assert.equal(conv.source, 'macai');
  assert.equal(conv.title, 'Robot Journal');
  assert.equal(conv.messages.length, 2);
  assert.equal(conv.messages[0].sender, 'human', 'ZOWN=1 is the user');
  // 770496794.7 Core Data seconds == 2025-06-01-ish; assert exact conversion.
  assert.equal(conv.messages[0].timestamp, new Date((770496794.7 + 978307200) * 1000).toISOString());
});

test('sqlite-chat-db: ConvoLens-style DB re-imported with prefixed ids', (t) => {
  const dir = tmpDir(t);
  const f = writeConvoLensStyleDb(path.join(dir, 'convo-lens.db'));
  const r = hp.parseSqliteChatDb(f);
  assert.ok(r.conversations, 'parsed');
  assert.equal(r.conversations[0].id, 'convolens:orig-1');
  assert.equal(r.conversations[0].messages.length, 2);
  assert.equal(r.conversations[0].messages[1].text, 'Original assistant reply');
});

test('sqlite-chat-db: OpenWebUI webui.db chat JSON column', (t) => {
  const dir = tmpDir(t);
  const f = writeOpenWebUiDb(path.join(dir, 'webui.db'));
  const r = hp.parseSqliteChatDb(f);
  assert.ok(r.conversations, 'parsed');
  assert.equal(r.conversations[0].source, 'openwebui');
  assert.equal(r.conversations[0].messages[0].text, 'Hello from openwebui sqlite fixture');
});

test('sqlite-chat-db: unknown schema is skipped naming the tables', (t) => {
  const dir = tmpDir(t);
  const f = writeUnknownSqliteDb(path.join(dir, 'shop.db'));
  const r = hp.parseSqliteChatDb(f);
  assert.ok(r.skipped.match(/^unknown sqlite schema \(tables: best_offers, listings\)$/), r.skipped);
});

test('sqlite-chat-db: non-sqlite file is skipped, not an error', (t) => {
  const dir = tmpDir(t);
  const f = path.join(dir, 'garbage.db');
  fs.writeFileSync(f, 'definitely not a database\n');
  const r = hp.parseSqliteChatDb(f);
  assert.ok(r.skipped.match(/^cannot (open|read) as SQLite database/), r.skipped);
});

// ---------------------------------------------------------------------------
// JSON export formats
// ---------------------------------------------------------------------------

test('anthropic-export: content-array and text fields, empty convs dropped', (t) => {
  const dir = tmpDir(t);
  const f = writeAnthropicExport(path.join(dir, 'conversations.json'));
  const r = hp.parseAnthropicExport(JSON.parse(fs.readFileSync(f, 'utf-8')));
  assert.ok(r.conversations, 'parsed');
  assert.equal(r.conversations.length, 1, 'empty conversation dropped');
  const conv = r.conversations[0];
  assert.equal(conv.source, 'claude');
  assert.equal(conv.messages[0].text, 'Explain WAL mode', 'content[].text extracted');
  assert.equal(conv.messages[0].sender, 'human');
  assert.equal(conv.title, 'Explain WAL mode', 'title from first message when name empty');
});

test('anthropic-export: wrong shape is skipped', () => {
  const r = hp.parseAnthropicExport({ foo: 1 });
  assert.ok(r.skipped.match(/not an Anthropic export/), r.skipped);
});

test('anthropic-export: single conversation object (API response shape)', (t) => {
  const dir = tmpDir(t);
  const single = {
    uuid: 'solo-1', name: 'Solo conversation', created_at: '2025-01-02T03:04:05Z',
    chat_messages: [
      { uuid: 'x1', text: 'solo user line', sender: 'human', created_at: '2025-01-02T03:04:06Z' },
      { uuid: 'x2', text: 'solo assistant line', sender: 'assistant', created_at: '2025-01-02T03:04:07Z' },
    ],
  };
  const r = hp.parseAnthropicExport(single);
  assert.ok(r.conversations, 'parsed');
  assert.equal(r.conversations.length, 1);
  assert.equal(r.conversations[0].title, 'Solo conversation');
  assert.equal(r.conversations[0].messages.length, 2);
});

test('librechat: message tree walked depth-first in order', (t) => {
  const dir = tmpDir(t);
  const f = writeLibreChatTree(path.join(dir, 'librechat.json'));
  const r = hp.parseLibreChat(JSON.parse(fs.readFileSync(f, 'utf-8')));
  assert.ok(r.conversations, 'parsed');
  const conv = r.conversations[0];
  assert.equal(conv.source, 'librechat');
  assert.equal(conv.messages.length, 3, 'nested children included');
  assert.deepEqual(conv.messages.map((m) => m.sender), ['human', 'assistant', 'human']);
  assert.deepEqual(conv.messages.map((m) => m.text), [
    'How do I activate a venv?',
    'Run source venv/bin/activate.',
    'Thanks!',
  ]);
  assert.deepEqual(conv.metadata.models, ['gpt-4-turbo']);
});

test('openwebui JSON: chat.messages (Motive / OpenWebUI export shape)', (t) => {
  const dir = tmpDir(t);
  const f = writeOpenWebUiJson(path.join(dir, 'motive-state.json'));
  const r = hp.parseOpenWebUIJson(JSON.parse(fs.readFileSync(f, 'utf-8')));
  assert.ok(r.conversations, 'parsed');
  const conv = r.conversations[0];
  assert.equal(conv.source, 'openwebui');
  assert.equal(conv.messages.length, 3);
  assert.equal(conv.messages[0].sender, 'assistant', 'agent role maps to assistant');
  assert.equal(conv.messages[0].timestamp, '2026-09-09T22:10:35.978Z');
});

test('grok-export: array with conversationId+messages parsed via Grok parser', (t) => {
  const dir = tmpDir(t);
  const f = writeGrokExport(path.join(dir, 'grok-conversations.json'));
  const r = hp.parseGrokExport(JSON.parse(fs.readFileSync(f, 'utf-8')));
  assert.ok(r.conversations, 'parsed');
  assert.equal(r.conversations[0].source, 'grok');
  assert.equal(r.conversations[0].messages.length, 2);
});

// ---------------------------------------------------------------------------
// End-to-end through the CLI (routing + inserts)
// ---------------------------------------------------------------------------

test('all new harvest formats route through import-cli and insert cleanly', (t) => {
  const dir = tmpDir(t);
  const files = [
    [writeCodexJsonl(path.join(dir, 'rollout-2026-06-23T02-45-07-aaaaaaaa-bbbb-cccc-dddd-eeeeffff0000.jsonl')), 'codex-jsonl'],
    [writeChatHtmlExport(path.join(dir, 'export.html')), 'chat-html'],
    [writeHermesStyleDb(path.join(dir, 'hermes.db')), 'sqlite-chat-db'],
    [writeJsonlChat(path.join(dir, 'messages.ndjson')), 'jsonl-chat'],
    [writeAnthropicExport(path.join(dir, 'anthropic.json')), 'anthropic-export'],
    [writeLibreChatTree(path.join(dir, 'librechat.json')), 'librechat'],
    [writeOpenWebUiJson(path.join(dir, 'motive.json')), 'openwebui'],
    [writeGrokExport(path.join(dir, 'grok.json')), 'grok-export'],
  ];
  const dbPath = makeDb(t, dir);
  const listPath = path.join(dir, 'files.tsv');
  fs.writeFileSync(listPath, files.map(([p, fmt]) => [p, fmt].join('\t')).join('\n') + '\n');
  const reportPath = path.join(dir, 'report.json');

  const stdout = spawnCli(['--db', dbPath, '--list', listPath, '--report', reportPath]);
  assert.match(stdout, /files=8 ok=8 skipped=0 errors=0/);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf-8'));
  assert.equal(report.totals.ok, 8);
  assert.equal(report.totals.skipped, 0);
  assert.equal(report.conversations.inserted, 8);
  assert.equal(report.messages, 18); // 2+2+2+2+2+3+3+2 across the fixtures

  const db = new ConvoLensDB(dbPath);
  const sources = db._db.prepare('SELECT DISTINCT source FROM conversations ORDER BY source').all().map((r) => r.source);
  db.close();
  // jsonl-chat routes through the generic JSONL parser; its role/content
  // rows match the Claude-format branch → source 'claude' (same as the
  // anthropic-export fixture).
  assert.deepEqual(sources, ['chat-db', 'claude', 'codex', 'grok', 'html', 'librechat', 'openwebui']);
});

test('skips survive the CLI: html shell, unknown sqlite, codex without turns', (t) => {
  const dir = tmpDir(t);
  const files = [
    [writeChatHtmlNoTurns(path.join(dir, 'shell.html')), 'chat-html'],
    [writeUnknownSqliteDb(path.join(dir, 'shop.db')), 'sqlite-chat-db'],
    [writeCodexJsonl(path.join(dir, 'rollout-empty.jsonl'), { truncateAtLine: 1 }), 'codex-jsonl'],
  ];
  const dbPath = makeDb(t, dir);
  const listPath = path.join(dir, 'files.tsv');
  fs.writeFileSync(listPath, files.map(([p, fmt]) => [p, fmt].join('\t')).join('\n') + '\n');
  const reportPath = path.join(dir, 'report.json');
  spawnCli(['--db', dbPath, '--list', listPath, '--report', reportPath]);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf-8'));
  assert.equal(report.totals.skipped, 3);
  assert.equal(report.totals.ok, 0);
  const reasons = new Map(report.skipped.map((s) => [s.format, s.reason]));
  assert.equal(reasons.get('chat-html'), 'no recognizable chat turns in HTML');
  assert.match(reasons.get('sqlite-chat-db'), /^unknown sqlite schema \(tables: best_offers, listings\)$/);
  assert.match(reasons.get('codex-jsonl'), /no user\/assistant text messages/);
});
