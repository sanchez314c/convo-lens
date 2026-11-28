'use strict';

// ---------------------------------------------------------------------------
// importer.js — shared import logic, used by both the GUI (main.js) and the
// headless CLI (scripts/import-cli.js).
//
// Contains:
//   - insertConversations(): the conversation/message insert loop shared by
//     importFilesToDB and the 'import-source' IPC handler.
//   - nonChatReason(): the "clearly not conversation data" skip heuristics
//     extracted verbatim from importFilesToDB.
//   - parseHarvestFile(): deterministic routing of a harvest-format file to
//     the existing parsers (source-adapters / parsers). No AI, no guessing —
//     unknown formats are skipped with a reason. An optional AI fallback
//     (importAgent) may be passed by the CLI when --ai is set; the GUI keeps
//     its own AI fallback path.
//   - import_files bookkeeping (resume support) and the live-DB refusal check.
//
// This module must stay loadable under ELECTRON_RUN_AS_NODE (no electron
// requires). better-sqlite3 is only loaded lazily for the opencode route.
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');
const os = require('os');

const parsers = require('./parsers');
const sourceAdapters = require('./source-adapters');
const harvestParsers = require('./harvest-parsers');

// Harvest formats understood by --list. Formats without a deterministic
// parser here are skipped (never guessed), unless --ai provides a fallback.
const HARVEST_FORMATS = new Set([
  'claude-code-jsonl', 'chatgpt-export', 'chat-json', 'transcript',
  'chat-html', 'sqlite-chat-db', 'leveldb-chat', 'opencode', 'codex-jsonl',
  'gemini-cli', 'hermes', 'generic-jsonl', 'jsonl-chat', 'anthropic-export',
  'librechat', 'openwebui', 'grok-export',
]);

// Whole-file parsers (JSON.parse / readFileSync) have no streaming path, so
// anything above this is skipped with an explicit reason instead of being
// read into memory whole.
const WHOLE_FILE_LIMIT = 512 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Shared insert loop (GUI + CLI)
// ---------------------------------------------------------------------------

/**
 * Insert canonical conversations via ConvoLensDB.insertConversation.
 * Dedupe (content_hash / id) is handled by the DB layer; nothing is ever
 * deleted or updated here.
 *
 * @param {ConvoLensDB} db
 * @param {Array} conversations - canonical conversation objects
 * @param {object} [opts]
 *   filePath        - set on every conversation before insert (as file_path)
 *   maxErrorDetails - cap on errorDetails entries (GUI import-source uses 5)
 *   onProgress      - (index, total) called before each insert
 * @returns {inserted, duplicates, errors, messages, errorDetails, newConvIds}
 */
function insertConversations(db, conversations, opts) {
  const o = opts || {};
  const maxErrorDetails = o.maxErrorDetails === undefined ? Infinity : o.maxErrorDetails;
  const list = Array.isArray(conversations) ? conversations : [];

  let inserted = 0;
  let duplicates = 0;
  let errors = 0;
  let messages = 0;
  const errorDetails = [];
  const newConvIds = [];

  for (let i = 0; i < list.length; i++) {
    const conv = list[i];
    if (typeof o.onProgress === 'function') {
      o.onProgress(i, list.length);
    }
    try {
      if (o.filePath && conv) conv.filePath = o.filePath;
      const result = db.insertConversation(conv);
      if (result.inserted) {
        inserted++;
        newConvIds.push(result.id);
        messages += (conv && Array.isArray(conv.messages)) ? conv.messages.length : 0;
      } else {
        duplicates++;
      }
    } catch (err) {
      errors++;
      if (errorDetails.length < maxErrorDetails) {
        errorDetails.push(((conv && conv.title) || 'Untitled') + ': ' + err.message);
      }
      console.error('DB insert error:', conv && conv.title, err.message);
    }
  }

  return { inserted, duplicates, errors, messages, errorDetails, newConvIds };
}

// ---------------------------------------------------------------------------
// Non-chat content heuristics (extracted verbatim from importFilesToDB)
// ---------------------------------------------------------------------------

/**
 * Return a reason string when parsed content is clearly not conversation
 * data, or null when it should proceed to extraction.
 */
function nonChatReason(content) {
  if (content === null || content === undefined) return 'empty file';
  // Empty arrays (todo files, etc.)
  if (Array.isArray(content) && content.length === 0) return 'empty array';
  // Skip files that are clearly not conversations based on first item type
  const NON_CHAT_TYPES = new Set(['summary', 'debug', 'queue-operation']);
  if (Array.isArray(content) && content.length > 0) {
    const firstType = content[0] && content[0].type;
    // If first item is a non-chat type, check if ANY item has user/assistant messages
    if (NON_CHAT_TYPES.has(firstType)) {
      const hasMessages = content.some(item =>
        item && (item.type === 'user' || item.type === 'assistant')
      );
      if (!hasMessages) return 'non-conversation file (' + firstType + ')';
    }
    // Pure file-history-snapshot files with no messages
    if (firstType === 'file-history-snapshot' && content.length <= 2) {
      return 'snapshot stub';
    }
  }
  // Config objects (have darkMode, mcpServers, etc. — not conversations)
  if (content && typeof content === 'object' && !Array.isArray(content) && (
    content.darkMode !== undefined || content.mcpServers !== undefined ||
    content.scale !== undefined || content.locale !== undefined
  )) {
    return 'config file';
  }
  return null;
}

// ---------------------------------------------------------------------------
// Harvest format routing (CLI)
// ---------------------------------------------------------------------------

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

function hasMappingTree(data) {
  if (Array.isArray(data)) {
    return data.some((item) => item && typeof item === 'object' && item.mapping && typeof item.mapping === 'object');
  }
  return !!(data && typeof data === 'object' && data.mapping && typeof data.mapping === 'object');
}

// Stream a JSONL file line by line; never holds the raw file in memory.
// Unparseable lines are skipped (same behaviour as the GUI's JSONL reader).
async function collectJsonLines(filePath) {
  const readline = require('readline');
  const objects = [];
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      objects.push(JSON.parse(trimmed));
    } catch (_) {
      // skip bad line
    }
  }
  return objects;
}

/**
 * Deterministic route for one harvest file. Throws on hard errors
 * (e.g. invalid JSON); returns { conversations } or { skipped: reason }.
 */
async function routeDeterministic(fmt, filePath, stat) {
  const name = path.basename(filePath);

  if (stat.size === 0) {
    return { skipped: 'empty file' };
  }

  switch (fmt) {
    case 'claude-code-jsonl': {
      // Direct parser from lib/source-adapters.js (skips thinking/tool blocks).
      const conv = sourceAdapters.parseClaudeCodeSession(filePath);
      if (!conv || !conv.messages || conv.messages.length === 0) {
        return { skipped: 'no messages in file' };
      }
      return { conversations: [conv] };
    }

    case 'chatgpt-export': {
      // ChatGPT conversations.json: array of {title, mapping: {nodeId: ...}}
      const data = readJsonFile(filePath);
      if (!hasMappingTree(data)) {
        return { skipped: 'not a ChatGPT export (no mapping tree)' };
      }
      const conversations = parsers.parseGenericJSON(data);
      if (conversations.length === 0) {
        return { skipped: 'no conversations extracted by parser' };
      }
      return { conversations };
    }

    case 'chat-json': {
      // Arbitrary chat JSON: messages array, Claude export array, flat array…
      const data = readJsonFile(filePath);
      const conversations = parsers.parseGenericJSON(data);
      if (conversations.length === 0) {
        return { skipped: 'no conversations extracted by parser' };
      }
      return { conversations };
    }

    case 'transcript': {
      // Plain text with "User:" / "Assistant:" style labels (or fallback single msg)
      const text = fs.readFileSync(filePath, 'utf-8');
      const conversations = parsers.parseTextFile(text, name);
      const withMessages = conversations.filter((c) => c.messages && c.messages.length > 0);
      if (withMessages.length === 0) {
        return { skipped: 'no messages in file' };
      }
      return { conversations: withMessages };
    }

    case 'generic-jsonl': {
      // JSONL: streamed line by line, then the deterministic generic parser
      // bundles flat messages / claude-export arrays into conversations.
      const objects = await collectJsonLines(filePath);
      if (objects.length === 0) {
        return { skipped: 'no valid JSON lines' };
      }
      const conversations = parsers.parseGenericJSON(objects);
      if (conversations.length === 0) {
        return { skipped: 'no conversations extracted by parser' };
      }
      return { conversations };
    }

    case 'jsonl-chat': {
      // Alias: same deterministic generic JSONL route as generic-jsonl.
      const objects = await collectJsonLines(filePath);
      if (objects.length === 0) {
        return { skipped: 'no valid JSON lines' };
      }
      const conversations = parsers.parseGenericJSON(objects);
      if (conversations.length === 0) {
        return { skipped: 'no conversations extracted by parser' };
      }
      return { conversations };
    }

    case 'codex-jsonl': {
      // OpenAI Codex CLI rollout/session JSONL (one conversation per file).
      return await harvestParsers.parseCodexSession(filePath);
    }

    case 'chat-html': {
      // Saved ChatGPT / export pages. Pages without recognizable turns are
      // skipped with a reason — never guessed.
      return harvestParsers.parseChatHtmlFile(filePath);
    }

    case 'sqlite-chat-db': {
      // Known app chat DBs (ConvoLens, BoltAI, OpenWebUI, macai, iTerm2,
      // opencode, generic sessions+messages). Unknown schemas are skipped
      // with a reason naming the tables.
      return harvestParsers.parseSqliteChatDb(filePath);
    }

    case 'anthropic-export': {
      const data = readJsonFile(filePath);
      return harvestParsers.parseAnthropicExport(data);
    }

    case 'librechat': {
      const data = readJsonFile(filePath);
      return harvestParsers.parseLibreChat(data);
    }

    case 'openwebui': {
      const data = readJsonFile(filePath);
      return harvestParsers.parseOpenWebUIJson(data);
    }

    case 'grok-export': {
      const data = readJsonFile(filePath);
      return harvestParsers.parseGrokExport(data);
    }

    case 'opencode': {
      // SQLite chat DB. The existing adapter expects a directory containing
      // opencode.db — accept only files with that exact basename (no guessing).
      if (name !== 'opencode.db') {
        return { skipped: 'not an OpenCode DB (expected a file named opencode.db)' };
      }
      const Database = require('better-sqlite3');
      const conversations = sourceAdapters.extractOpenCodeSessions(path.dirname(filePath), Database);
      if (!conversations || conversations.length === 0) {
        return { skipped: 'no conversations with messages in OpenCode DB' };
      }
      return { conversations };
    }

    default: {
      // leveldb-chat, gemini-cli, hermes, unknown, … — no deterministic
      // parser exists. Never guess.
      return { skipped: 'no deterministic parser for format "' + fmt + '"' };
    }
  }
}

/**
 * AI fallback (CLI --ai only). Feeds the file content to an ImportAgent
 * (lib/import-agent.js). Binary stores can't be read by the text/JSON
 * extractors, so they stay skipped even with --ai.
 */
async function aiFallback(aiAgent, fmt, filePath) {
  if (fmt === 'sqlite-chat-db' || fmt === 'leveldb-chat') {
    return { skipped: 'no parser can read binary format "' + fmt + '" (AI fallback unavailable)' };
  }
  const raw = fs.readFileSync(filePath, 'utf-8');
  let content = raw;
  try {
    content = JSON.parse(raw);
  } catch (_) {
    // keep raw text — the agent routes strings to its text extractor
  }
  const result = await aiAgent.detectAndExtract(content, path.basename(filePath));
  if (result && result.length > 0) {
    return { conversations: result };
  }
  return { skipped: 'AI fallback produced no conversations' };
}

/**
 * Parse one harvest file. Never writes; never guesses.
 *
 * @param {string} format   - harvest format label (unknown values → skipped)
 * @param {string} filePath
 * @param {object} [opts]   - { aiAgent?, maxBytes? }
 * @returns {conversations?, skipped?, error?, via?}
 */
async function parseHarvestFile(format, filePath, opts) {
  const o = opts || {};
  const fmt = (format || 'unknown').trim().toLowerCase() || 'unknown';
  const maxBytes = o.maxBytes || WHOLE_FILE_LIMIT;

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    return { error: 'file not found: ' + err.message };
  }
  if (!stat.isFile()) {
    return { error: 'not a regular file' };
  }
  if (stat.size > maxBytes) {
    return { skipped: 'too large for parser: ' + stat.size + ' bytes (limit ' + maxBytes + ')' };
  }

  let routed;
  try {
    routed = await routeDeterministic(fmt, filePath, stat);
  } catch (err) {
    return { error: err.message };
  }

  if (routed.skipped && o.aiAgent) {
    try {
      const fb = await aiFallback(o.aiAgent, fmt, filePath);
      if (fb.conversations) return { conversations: fb.conversations, via: 'ai' };
      if (fb.skipped) return { skipped: fb.skipped };
    } catch (err) {
      return { error: 'AI fallback failed: ' + err.message };
    }
  }

  return routed;
}

// ---------------------------------------------------------------------------
// import_files bookkeeping (resume support)
// ---------------------------------------------------------------------------

const IMPORT_FILES_SCHEMA = `
  CREATE TABLE IF NOT EXISTS import_files (
    file_path TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL,
    format TEXT,
    status TEXT NOT NULL DEFAULT 'ok',
    conversations INTEGER DEFAULT 0,
    messages INTEGER DEFAULT 0,
    error TEXT,
    imported_at TEXT NOT NULL
  )
`;

function ensureImportFilesTable(rawDb) {
  rawDb.exec(IMPORT_FILES_SCHEMA);
}

function getImportFile(rawDb, filePath) {
  return rawDb.prepare('SELECT * FROM import_files WHERE file_path = ?').get(filePath);
}

function recordImportFile(rawDb, row) {
  rawDb.prepare(`
    INSERT INTO import_files (file_path, sha256, format, status, conversations, messages, error, imported_at)
    VALUES (@file_path, @sha256, @format, @status, @conversations, @messages, @error, @imported_at)
    ON CONFLICT(file_path) DO UPDATE SET
      sha256 = excluded.sha256,
      format = excluded.format,
      status = excluded.status,
      conversations = excluded.conversations,
      messages = excluded.messages,
      error = excluded.error,
      imported_at = excluded.imported_at
  `).run({
    file_path: row.file_path,
    sha256: row.sha256,
    format: row.format || null,
    status: row.status || 'ok',
    conversations: row.conversations || 0,
    messages: row.messages || 0,
    error: row.error || null,
    imported_at: row.imported_at || new Date().toISOString(),
  });
}

// ---------------------------------------------------------------------------
// Live-DB safety
// ---------------------------------------------------------------------------

const LIVE_DB_PATH = path.join(os.homedir(), '.config', 'ConvoLens', 'convo-lens.db');
const LIVE_DIR = '/home/user/RAID/Artificial-Intelligence/ConvoLens';

/**
 * Extra protected roots, for tests only. Additive: this can never unprotect
 * the hardcoded live paths.
 */
function extraLiveRoots() {
  if (!process.env.CONVOLENS_LIVE_ROOTS) return [];
  return process.env.CONVOLENS_LIVE_ROOTS
    .split(':')
    .filter(Boolean)
    .map((r) => path.resolve(r));
}

function resolveExisting(p, depth) {
  const d = depth || 0;
  const abs = path.resolve(p);
  try {
    const st = fs.lstatSync(abs);
    // Dangling symlink (target missing): follow it manually so a symlink
    // pointing into the live tree is caught even before the DB exists.
    if (st.isSymbolicLink() && d < 10) {
      const target = fs.readlinkSync(abs);
      const resolvedTarget = path.isAbsolute(target) ? target : path.join(path.dirname(abs), target);
      return resolveExisting(resolvedTarget, d + 1);
    }
    return fs.realpathSync(abs);
  } catch (_) {
    // Path (or part of it) does not exist: realpath the deepest existing
    // ancestor and append the rest.
    let dir = abs;
    const tail = [];
    for (;;) {
      try {
        const real = fs.realpathSync(dir);
        return tail.length ? path.join(real, ...tail) : real;
      } catch (_) {
        const parent = path.dirname(dir);
        if (parent === dir) return abs;
        tail.unshift(path.basename(dir));
        dir = parent;
      }
    }
  }
}

/**
 * Return a refusal reason string if dbPath resolves to the live ConvoLens DB
 * or anything under a protected live directory, else null.
 */
function liveDbRefusal(dbPath) {
  if (!dbPath) return 'no --db given';
  const resolved = resolveExisting(dbPath);
  const liveDb = resolveExisting(LIVE_DB_PATH);
  if (resolved === liveDb) {
    return 'refusing: ' + dbPath + ' resolves to the live ConvoLens DB (' + liveDb + '). Use a copy, or pass --live-i-am-sure to override.';
  }
  const roots = [LIVE_DIR, ...extraLiveRoots()];
  for (const root of roots) {
    const rootResolved = resolveExisting(root);
    if (resolved === rootResolved || resolved.startsWith(rootResolved + path.sep)) {
      return 'refusing: ' + dbPath + ' is under the protected ConvoLens live directory (' + rootResolved + '). Use a copy, or pass --live-i-am-sure to override.';
    }
  }
  return null;
}

/**
 * A real chat has at least one non-empty message from the person and at
 * least one non-empty reply from the assistant. Used by the CLI's --strict
 * mode so notes, READMEs and single-blob files never pass as chats.
 */
function isRealChat(conv) {
  if (!conv || !Array.isArray(conv.messages)) return false;
  let human = false;
  let assistant = false;
  for (const m of conv.messages) {
    if (!m || typeof m.text !== 'string' || m.text.trim() === '') continue;
    const who = String(m.sender || '').toLowerCase();
    if (who === 'human' || who === 'user') human = true;
    else if (who === 'assistant' || who === 'ai' || who === 'model') assistant = true;
    if (human && assistant) return true;
  }
  return false;
}

module.exports = {
  isRealChat,
  HARVEST_FORMATS,
  WHOLE_FILE_LIMIT,
  insertConversations,
  nonChatReason,
  parseHarvestFile,
  ensureImportFilesTable,
  getImportFile,
  recordImportFile,
  liveDbRefusal,
  LIVE_DB_PATH,
  LIVE_DIR,
};
