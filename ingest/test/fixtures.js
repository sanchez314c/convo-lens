'use strict';

// Fixture builders for the ingest tests. All fixtures are written into a
// fresh temp dir shaped like ~/.claude/projects; tests NEVER touch the live
// DB or ~/.claude.

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const SESSION_ID = '11111111-2222-3333-4444-555555555555';

// Build one Claude Code jsonl transcript entry.
function entry(type, content, extra) {
  return {
    parentUuid: null,
    isSidechain: false,
    type,
    sessionId: SESSION_ID,
    cwd: '/tmp/project-x',
    version: '2.1.330',
    timestamp: '2026-11-24T10:00:00.000Z',
    message: {
      role: type === 'user' ? 'user' : 'assistant',
      model: type === 'assistant' ? 'claude-sonnet-5-5' : undefined,
      content,
    },
    ...extra,
  };
}

function jsonl(objects, opts) {
  const lines = objects.map((o) => JSON.stringify(o));
  if (opts && opts.truncateLastLine) {
    // Cut the final line mid-JSON, simulating a session file flushed midway.
    const last = lines[lines.length - 1];
    lines[lines.length - 1] = last.slice(0, Math.floor(last.length / 2));
  }
  return lines.join('\n') + '\n';
}

// Standard 4-message conversation (2 human, 2 assistant, with real models).
function normalConversation() {
  return [
    { type: 'mode', mode: 'normal', sessionId: SESSION_ID },
    { type: 'file-history-snapshot', messageId: 'x', snapshot: {} },
    entry('user', 'How do I use better-sqlite3 transactions?'),
    entry('assistant', [
      { type: 'text', text: 'Use db.transaction() — it wraps the callback in BEGIN/COMMIT.' },
    ]),
    entry('user', 'Show me an example.'),
    entry('assistant', [
      { type: 'thinking', thinking: 'The user wants a code sample.', signature: 'sig' },
      { type: 'text', text: 'const insert = db.prepare(...); db.transaction(() => { insert.run(); })();' },
    ]),
  ];
}

// Conversation containing tool_use / tool_result / thinking blocks — only the
// text parts should land in the DB.
function toolUseConversation() {
  return [
    entry('user', 'List the files in /tmp'),
    entry('assistant', [
      { type: 'text', text: 'Let me check that directory for you.' },
      { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls /tmp' } },
    ]),
    {
      ...entry('user', [
        { type: 'tool_result', tool_use_id: 'toolu_1', content: 'file-a.txt\nfile-b.txt' },
      ]),
      toolUseResult: 'file-a.txt\nfile-b.txt',
    },
    entry('assistant', [
      { type: 'text', text: '/tmp contains file-a.txt and file-b.txt.' },
    ]),
  ];
}

// Main-session entries flagged isSidechain — these must be skipped in main
// session files (sidechains are ingested from their own subagents/ files).
function sidechainConversation() {
  return [
    entry('user', 'Main conversation question.'),
    entry('assistant', 'Main conversation answer.'),
    entry('user', 'Sidechain sub-question.', { isSidechain: true }),
    entry('assistant', 'Sidechain sub-answer.', { isSidechain: true }),
  ];
}

// A subagents/ transcript (all entries isSidechain: true, agentId present).
function subagentConversation() {
  return [
    {
      ...entry('user', 'Fetch the docs page and summarize it.'),
      isSidechain: true,
      agentId: 'agent-abc123',
    },
    {
      ...entry('assistant', [
        { type: 'text', text: 'The docs page describes the ingest pipeline.' },
      ]),
      isSidechain: true,
      agentId: 'agent-abc123',
      timestamp: '2026-11-24T10:05:00.000Z',
    },
  ];
}

// Standard temp workspace: <tmp>/projects/<project-slug>/…
// Returns { root, projectDir, mainPath, writeMain, writeSubagent }.
function makeProject(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'convolens-ingest-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const projectDir = path.join(root, 'projects', '-tmp-project-x');
  fs.mkdirSync(projectDir, { recursive: true });
  const mainPath = path.join(projectDir, `${SESSION_ID}.jsonl`);

  const writeMain = (objects, opts) => {
    fs.writeFileSync(mainPath, jsonl(objects, opts));
    return mainPath;
  };

  const writeSubagent = (objects) => {
    const subDir = path.join(projectDir, SESSION_ID, 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    const p = path.join(subDir, 'agent-abc123.jsonl');
    fs.writeFileSync(p, jsonl(objects));
    return p;
  };

  const backdate = (filePath, secs) => {
    const past = new Date(Date.now() - secs * 1000);
    fs.utimesSync(filePath, past, past);
  };

  return { root, projectDir, mainPath, writeMain, writeSubagent, backdate };
}

// Fresh temp DB path (never the live DB).
function makeDbPath(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convolens-ingest-db-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'convo-lens-test.db');
}

// Open the produced DB for assertions (system-node better-sqlite3).
function openReadonly(dbPath) {
  const Database = require('better-sqlite3');
  return new Database(dbPath, { readonly: true, fileMustExist: true });
}

module.exports = {
  SESSION_ID,
  entry,
  jsonl,
  normalConversation,
  toolUseConversation,
  sidechainConversation,
  subagentConversation,
  makeProject,
  makeDbPath,
  openReadonly,
  sha256: (s) => crypto.createHash('sha256').update(s).digest('hex'),
};
