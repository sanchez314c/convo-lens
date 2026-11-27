'use strict';

// ---------------------------------------------------------------------------
// harvest-parsers.js — deterministic parsers for harvest formats that have no
// dedicated adapter in source-adapters.js / parsers.js.
//
// Everything here is schema-driven and exact: a file is parsed only when its
// structure matches a known signature; anything else is skipped with a reason
// (never guessed). Must stay loadable under ELECTRON_RUN_AS_NODE apart from
// the sqlite route, which lazy-requires better-sqlite3.
//
// Formats covered:
//   codex-jsonl       OpenAI Codex CLI rollout/session JSONL
//   chat-html         saved chat pages (ChatGPT DOM + "message user/gpt" export family)
//   sqlite-chat-db    known app chat DBs (ConvoLens, BoltAI, OpenWebUI webui.db,
//                     macai/SwiftCHAT, iTerm2, opencode, generic sessions+messages)
//   anthropic-export  Claude data export conversations.json
//   librechat         LibreChat single-conversation export (linear or tree)
//   openwebui         OpenWebUI / Motive single-chat JSON export
//   grok-export       xAI Grok conversations export (routed via parsers.parseGrokJSON)
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');

const parsers = require('./parsers');

function uid() {
  try {
    return crypto.randomUUID();
  } catch (_) {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
  }
}

function nowIso() {
  return new Date().toISOString();
}

// Timestamp normalizer for values coming out of arbitrary DBs / exports.
// number: >1e12 → unix ms, >1e9 → unix s, >1e7 → Apple Core Data epoch
// string: 'YYYY-MM-DD HH:MM:SS' treated as UTC; ISO strings pass through.
function normalizeTimestamp(val) {
  if (val === null || val === undefined || val === '') return nowIso();
  if (typeof val === 'number' && isFinite(val)) {
    if (val > 1e12) return new Date(val).toISOString();
    if (val > 1e9) return new Date(val * 1000).toISOString();
    if (val > 1e7) return new Date((val + 978307200) * 1000).toISOString();
    return nowIso();
  }
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(s)) {
    const d = new Date(s.replace(' ', 'T') + 'Z');
    return isNaN(d.getTime()) ? nowIso() : d.toISOString();
  }
  if (/^\d+(\.\d+)?$/.test(s)) return normalizeTimestamp(Number(s));
  const d = new Date(s);
  return isNaN(d.getTime()) ? nowIso() : d.toISOString();
}

function mkMessage(text, sender, timestamp, model) {
  return {
    id: uid(),
    text,
    sender,
    timestamp: timestamp || nowIso(),
    model: model || '',
    thinkingSteps: [],
    thinkingStartTime: '',
    thinkingEndTime: '',
    metadata: { effort: '', mode: '', webSearchResults: 0 },
  };
}

function firstTextTitle(messages, fallback) {
  const first = messages.find((m) => m && m.text && m.text.trim());
  if (first) return first.text.slice(0, 80).replace(/\n/g, ' ').trim();
  return fallback || 'Untitled';
}

// ---------------------------------------------------------------------------
// codex-jsonl — OpenAI Codex CLI rollout files
//   One conversation per file. Lines: {timestamp, type, payload}.
//   session_meta → payload.session_id; response_item + payload.type 'message'
//   + role user/assistant → text content (input_text / output_text parts only;
//   reasoning, tool calls, function calls and agent traffic are skipped).
// ---------------------------------------------------------------------------

// Machine-generated context Codex injects as user-role messages. These are not
// things the human typed, so they are excluded from the conversation.
const CODEX_WRAPPER_PREFIXES = [
  '<environment_context>',
  '<permissions instructions>',
  '<user_instructions>',
  '<turn_context>',
  '<recommended_plugins>',
  '<agentic_context>',
];

function isCodexWrapper(text) {
  const t = text.trimStart();
  return CODEX_WRAPPER_PREFIXES.some((p) => t.startsWith(p));
}

function codexSessionIdFromName(name) {
  // rollout-2026-06-22T22-45-07-<uuid>.jsonl
  const m = name.match(/rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i);
  return m ? m[1].toLowerCase() : '';
}

async function parseCodexSession(filePath) {
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  const messages = [];
  const models = new Set();
  let sessionId = '';
  let cwd = '';
  let cliVersion = '';
  let originator = '';

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch (_) {
      continue; // truncated / corrupt line
    }
    if (!obj || typeof obj !== 'object') continue;

    if (obj.type === 'session_meta' && obj.payload && typeof obj.payload === 'object') {
      if (!sessionId && obj.payload.session_id) sessionId = String(obj.payload.session_id);
      if (!cwd && obj.payload.cwd) cwd = String(obj.payload.cwd);
      if (!cliVersion && obj.payload.cli_version) cliVersion = String(obj.payload.cli_version);
      if (!originator && obj.payload.originator) originator = String(obj.payload.originator);
      continue;
    }

    if (obj.type !== 'response_item' || !obj.payload || typeof obj.payload !== 'object') continue;
    if (obj.payload.type !== 'message') continue;
    const role = obj.payload.role;
    if (role !== 'user' && role !== 'assistant') continue; // developer / system / agent traffic

    const parts = Array.isArray(obj.payload.content) ? obj.payload.content : [];
    const texts = [];
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      if (part.type !== 'input_text' && part.type !== 'output_text') continue;
      if (typeof part.text !== 'string') continue;
      texts.push(part.text);
    }
    const text = texts.join('\n');
    if (!text.trim()) continue;
    if (role === 'user' && isCodexWrapper(text)) continue;

    if (obj.payload.model) models.add(String(obj.payload.model));
    messages.push(mkMessage(text, role === 'user' ? 'human' : 'assistant', normalizeTimestamp(obj.timestamp), obj.payload.model || ''));
  }

  if (messages.length === 0) {
    return { skipped: 'no user/assistant text messages in Codex rollout' };
  }

  const id = sessionId || codexSessionIdFromName(path.basename(filePath)) || uid();
  const firstHuman = messages.find((m) => m.sender === 'human');
  const title = firstHuman
    ? firstHuman.text.slice(0, 80).replace(/\n/g, ' ').trim()
    : 'Codex session ' + id.slice(0, 8);

  return {
    conversations: [{
      id,
      title: title || 'Codex session ' + id.slice(0, 8),
      source: 'codex',
      starred: false,
      createTime: messages[0].timestamp,
      modifyTime: messages[messages.length - 1].timestamp,
      messageCount: messages.length,
      metadata: {
        systemPrompt: '',
        models: Array.from(models),
        hasThinking: false,
        hasWebSearch: false,
        hasImages: false,
        hasFiles: false,
        sessionId,
        cwd,
        originator,
        cliVersion,
      },
      messages,
    }],
  };
}

// ---------------------------------------------------------------------------
// chat-html — saved chat pages
//   Family A: export pages with <div class="message user|gpt"> … <div class="content">
//   Family B: saved ChatGPT DOM with data-message-author-role="user|assistant"
//   No dependency in package.json parses HTML, so this is a careful regex
//   extraction. Pages without recognizable turns are skipped, never guessed.
// ---------------------------------------------------------------------------

const HTML_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…',
  mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“',
};

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      try { return String.fromCodePoint(parseInt(h, 16)); } catch (_) { return ''; }
    })
    .replace(/&#(\d+);/g, (_, d) => {
      try { return String.fromCodePoint(parseInt(d, 10)); } catch (_) { return ''; }
    })
    .replace(/&([a-z]+);/gi, (m, name) => {
      const v = HTML_ENTITIES[String(name).toLowerCase()];
      return v !== undefined ? v : m;
    });
}

function htmlToText(html) {
  let s = html;
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(br|BR)\b[^>]*>/g, '\n');
  s = s.replace(/<\/(p|div|li|ul|ol|pre|blockquote|h[1-6]|tr|table)\s*>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  s = s.replace(/[ \t]+\n/g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

function stripOuterMarkup(slice) {
  // Drop everything before the last opening tag of the turn so leading
  // avatars/labels do not leak in as text.
  return slice;
}

// '23-03-14' (yy-mm-dd, as used by the export family's filenames/dates) →
// '2023-03-14'; ISO-ish strings pass through; anything else → null.
function parseExportTimestamp(raw) {
  const s = String(raw || '').trim();
  let m = s.match(/^(\d{2})-(\d{2})-(\d{2})$/);
  if (m) return normalizeTimestamp(`20${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return normalizeTimestamp(s);
  return null;
}

const HTML_USER_CLASSES = new Set(['user', 'human', 'you']);
const HTML_ASSISTANT_CLASSES = new Set(['gpt', 'assistant', 'ai', 'bot']);

function roleFromHtmlClass(cls) {
  const c = String(cls || '').toLowerCase();
  if (HTML_USER_CLASSES.has(c)) return 'human';
  if (HTML_ASSISTANT_CLASSES.has(c)) return 'assistant';
  return null;
}

function parseChatHtmlFile(filePath) {
  const name = path.basename(filePath);
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    return { error: err.message };
  }

  // Work on the body only when a <body> exists (keeps <style>/<script> noise out).
  let body = raw;
  const bodyMatch = raw.match(/<body\b[^>]*>([\s\S]*|)$/i);
  if (bodyMatch && raw.match(/<\/body>/i)) {
    body = raw.slice(raw.search(/<body\b[^>]*>/i));
  }
  body = body
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  // Title candidates: <title> or first <h1>.
  let title = '';
  const titleMatch = raw.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) title = htmlToText(titleMatch[1]);
  if (!title) {
    const h1 = body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    if (h1) title = htmlToText(h1[1]);
  }
  if (title) title = title.slice(0, 120).trim();

  const messages = [];

  const messagesFromSlices = (matches) => {
    const out = [];
    for (let i = 0; i < matches.length; i++) {
      // Start after the enclosing tag's closing '>' so leftover attribute
      // fragments never leak into the text.
      let start = matches[i].end;
      const tagClose = body.indexOf('>', start);
      if (tagClose !== -1 && tagClose - start < 600) start = tagClose + 1;
      const stop = i + 1 < matches.length ? matches[i + 1].start : body.length;
      let slice = body.slice(start, stop);
      // Drop a trailing partial tag (the next turn's opening markup).
      slice = slice.replace(/<[^>]*$/, '');

      let ts = null;
      const tsMatch = slice.match(/<div\b[^>]*\bclass="[^"]*\btimestamp\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
      if (tsMatch) {
        ts = parseExportTimestamp(htmlToText(tsMatch[1]));
        slice = slice.replace(tsMatch[0], '');
      }

      // Prefer the turn's content container when present.
      const contentMatch = slice.match(/<div\b[^>]*\bclass="[^"]*\bcontent\b[^"]*"[^>]*>/i);
      if (contentMatch) {
        slice = slice.slice(contentMatch.index + contentMatch[0].length);
      }

      // Drop screen-reader headers ("ChatGPT said:" etc.) from saved DOM pages.
      slice = slice.replace(/<h[1-6]\b[^>]*>[^<]{0,40}(said|said:)[^<]{0,10}<\/h[1-6]>/gi, '');

      const text = htmlToText(slice);
      if (!text) continue;
      out.push(mkMessage(text, matches[i].role, ts || nowIso(), ''));
    }
    return out;
  };

  // Family A slicing: matches carry the span each turn covers (its opening tag
  // up to the next turn's opening tag).
  const familyA = [...body.matchAll(/<div\b[^>]*\bclass="[^"]*\bmessage\b\s+([a-z][a-z_}-\s]*)"[^>]*>/gi)]
    .map((m) => ({ role: roleFromHtmlClass(m[1].trim()), start: m.index, end: m.index + m[0].length }))
    .filter((t) => t.role);

  if (familyA.length > 0) {
    messages.push(...messagesFromSlices(familyA));
  }

  // Family B: saved ChatGPT DOM — data-message-author-role="user|assistant".
  if (messages.length === 0) {
    const familyB = [...body.matchAll(/\bdata-message-author-role="(user|assistant)"/gi)]
      .map((m) => ({
        role: m[1].toLowerCase() === 'user' ? 'human' : 'assistant',
        start: m.index,
        end: m.index + m[0].length,
      }));
    if (familyB.length > 0) {
      // Trim each slice at the turn boundary marker so we do not swallow the
      // next turn's article header twice.
      messages.push(...messagesFromSlices(familyB));
    }
  }

  // A single "turn" is not a conversation; require at least two real turns.
  if (messages.length < 2) {
    return { skipped: 'no recognizable chat turns in HTML' };
  }

  return {
    conversations: [{
      id: uid(),
      title: title || firstTextTitle(messages, name.replace(/\.[^.]+$/, '')),
      source: 'html',
      starred: false,
      createTime: messages[0].timestamp,
      modifyTime: messages[messages.length - 1].timestamp,
      messageCount: messages.length,
      metadata: {
        systemPrompt: '',
        models: [],
        hasThinking: false,
        hasWebSearch: false,
        hasImages: false,
        hasFiles: false,
      },
      messages,
    }],
  };
}

// ---------------------------------------------------------------------------
// sqlite-chat-db — known app chat databases
// ---------------------------------------------------------------------------

function tablesOf(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all().map((r) => r.name);
}

function colsOf(db, table) {
  try {
    return db.prepare(`PRAGMA table_info("${table}")`).all().map((r) => r.name);
  } catch (_) {
    return [];
  }
}

function hasCols(cols, needed) {
  const lower = new Set(cols.map((c) => String(c).toLowerCase()));
  return needed.every((c) => lower.has(c.toLowerCase()));
}

function mapDbSender(role) {
  const r = String(role || '').toLowerCase();
  if (r === 'user' || r === 'human' || r === 'you') return 'human';
  if (r === 'assistant' || r === 'agent' || r === 'gpt' || r === 'bot' || r === 'ai' || r === 'model') return 'assistant';
  if (r === 'system') return 'system';
  return null; // tool / unknown → skip
}

function buildConv(opts) {
  return {
    id: String(opts.id || uid()),
    title: (opts.title || '').toString().slice(0, 200).trim() || firstTextTitle(opts.messages, opts.titleFallback),
    source: opts.source,
    starred: !!opts.starred,
    createTime: opts.createTime || nowIso(),
    modifyTime: opts.modifyTime || opts.createTime || nowIso(),
    messageCount: opts.messages.length,
    metadata: {
      systemPrompt: '',
      models: opts.models || [],
      hasThinking: false,
      hasWebSearch: false,
      hasImages: false,
      hasFiles: false,
      ...(opts.extraMeta || {}),
    },
    messages: opts.messages,
  };
}

// — ConvoLens / claude-lens style DB: conversations + messages —
function parseConvoLensDb(db, tables) {
  const convRows = db.prepare('SELECT * FROM conversations ORDER BY rowid').all();
  const msgStmt = db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY msg_index');
  const conversations = [];
  for (const row of convRows) {
    let msgRows;
    try {
      msgRows = msgStmt.all(row.id);
    } catch (_) {
      continue;
    }
    const messages = [];
    for (const m of msgRows) {
      const sender = m.sender === 'human' ? 'human' : m.sender === 'system' ? 'system' : 'assistant';
      const text = typeof m.text === 'string' ? m.text : '';
      if (!text.trim()) continue;
      messages.push(mkMessage(text, sender, normalizeTimestamp(m.timestamp), m.model || ''));
    }
    if (messages.length === 0) continue;
    conversations.push(buildConv({
      id: 'convolens:' + row.id,
      title: row.title,
      source: row.source || 'convolens',
      starred: row.starred,
      createTime: normalizeTimestamp(row.created_at),
      modifyTime: normalizeTimestamp(row.modified_at || row.created_at),
      messages,
      titleFallback: 'Untitled',
      extraMeta: { originalSource: row.source || '' },
    }));
  }
  if (conversations.length === 0) return { skipped: 'known ConvoLens schema but no conversations with messages' };
  return { conversations };
}

// — BoltAI SQLite live DB: conversations + messages (conversationId FK).
//   BoltAI names its columns camelCase (assistantId, conversationId, createdAt);
//   actual names are resolved case-insensitively so schema drift cannot 500.
function colName(cols, wanted) {
  return cols.find((c) => c.toLowerCase() === wanted) || wanted;
}

function parseBoltAiSqliteDb(db) {
  const convCols = colsOf(db, 'conversations');
  const msgCols = colsOf(db, 'messages');
  const convIdCol = colName(convCols, 'id');
  const convCreatedCol = colName(convCols, 'createdat');
  const convUpdatedCol = colName(convCols, 'updatedat');
  const msgConvCol = colName(msgCols, 'conversationid');
  const msgCreatedCol = colName(msgCols, 'createdat');

  const convRows = db.prepare('SELECT * FROM conversations ORDER BY rowid').all();
  const msgStmt = db.prepare(`SELECT * FROM messages WHERE "${msgConvCol}" = ? ORDER BY rowid`);
  const conversations = [];
  for (const row of convRows) {
    let msgRows;
    try {
      msgRows = msgStmt.all(String(row[convIdCol]));
    } catch (_) {
      continue;
    }
    const messages = [];
    const models = new Set();
    if (row.model) models.add(String(row.model));
    for (const m of msgRows) {
      const role = String(m.role || '').toLowerCase();
      const sender = role === 'user' ? 'human' : role === 'assistant' ? 'assistant' : null;
      if (!sender) continue; // boltai / function / unknown roles
      const text = typeof m.content === 'string' ? m.content : '';
      if (!text.trim()) continue;
      if (m.model) models.add(String(m.model));
      messages.push(mkMessage(text, sender, normalizeTimestamp(m[msgCreatedCol]), m.model || row.model || ''));
    }
    if (messages.length === 0) continue;
    conversations.push(buildConv({
      id: 'boltai-sqlite:' + row[convIdCol],
      title: row.title,
      source: 'boltai',
      starred: !!row.favorited,
      createTime: normalizeTimestamp(row[convCreatedCol]),
      modifyTime: normalizeTimestamp(row[convUpdatedCol] || row[convCreatedCol]),
      messages,
      models: Array.from(models),
      titleFallback: 'BoltAI chat',
    }));
  }
  if (conversations.length === 0) return { skipped: 'known BoltAI schema but no conversations with messages' };
  return { conversations };
}

// — OpenWebUI webui.db: chat table with a JSON `chat` column —
function parseOpenWebUiDb(db, tables) {
  let chatRows;
  try {
    chatRows = db.prepare('SELECT * FROM chat ORDER BY rowid').all();
  } catch (_) {
    chatRows = [];
  }
  const conversations = [];
  for (const row of chatRows) {
    let chatObj;
    try {
      chatObj = typeof row.chat === 'string' ? JSON.parse(row.chat) : row.chat;
    } catch (_) {
      chatObj = null;
    }
    if (!chatObj || typeof chatObj !== 'object') continue;
    let rawMsgs = Array.isArray(chatObj.messages) ? chatObj.messages : null;
    if (!rawMsgs && chatObj.messages && typeof chatObj.messages === 'object') {
      // Older OpenWebUI stores messages as an object keyed by message id.
      rawMsgs = Object.keys(chatObj.messages)
        .sort()
        .map((k) => chatObj.messages[k]);
    }
    if (!Array.isArray(rawMsgs)) continue;
    const messages = [];
    for (const m of rawMsgs) {
      if (!m || typeof m !== 'object') continue;
      const sender = mapDbSender(m.role || m.sender);
      if (!sender || sender === 'system') continue;
      const text = typeof m.content === 'string' ? m.content : '';
      if (!text.trim()) continue;
      messages.push(mkMessage(text, sender, normalizeTimestamp(m.timestamp || m.createdAt), m.model || ''));
    }
    if (messages.length === 0) continue;
    conversations.push(buildConv({
      id: 'openwebui:' + row.id,
      title: row.title,
      source: 'openwebui',
      createTime: normalizeTimestamp(row.created_at),
      modifyTime: normalizeTimestamp(row.updated_at || row.created_at),
      messages,
      titleFallback: 'OpenWebUI chat',
    }));
  }
  if (conversations.length === 0) return { skipped: 'known OpenWebUI (webui.db) schema but no chats with messages' };
  return { conversations };
}

// — macai / SwiftCHAT (Apple Core Data): ZCHATENTITY + ZMESSAGEENTITY —
function parseMacAiDb(db, tables) {
  const convRows = db.prepare('SELECT * FROM ZCHATENTITY ORDER BY Z_PK').all();
  const msgStmt = db.prepare('SELECT * FROM ZMESSAGEENTITY WHERE ZCHAT = ? ORDER BY ZTIMESTAMP');
  const conversations = [];
  for (const row of convRows) {
    let msgRows;
    try {
      msgRows = msgStmt.all(row.Z_PK);
    } catch (_) {
      continue;
    }
    const messages = [];
    for (const m of msgRows) {
      const sender = m.ZOWN === 1 ? 'human' : 'assistant';
      const text = typeof m.ZBODY === 'string' ? m.ZBODY : '';
      if (!text.trim()) continue;
      messages.push(mkMessage(text, sender, normalizeTimestamp(m.ZTIMESTAMP), ''));
    }
    if (messages.length === 0) continue;
    conversations.push(buildConv({
      id: 'macai:' + row.Z_PK,
      title: row.ZNAME,
      source: 'macai',
      starred: !!row.ZISPINNED,
      createTime: normalizeTimestamp(row.ZCREATEDDATE),
      modifyTime: normalizeTimestamp(row.ZUPDATEDDATE || row.ZCREATEDDATE),
      messages,
      models: row.ZGPTMODEL ? [String(row.ZGPTMODEL)] : [],
      titleFallback: 'macai chat',
      extraMeta: { model: row.ZGPTMODEL || '' },
    }));
  }
  if (conversations.length === 0) return { skipped: 'known macai schema but no conversations with messages' };
  return { conversations };
}

// — iTerm2 chatdb.sqlite: Chat + Message —
function parseIterm2Db(db, tables) {
  const convRows = db.prepare('SELECT * FROM Chat ORDER BY rowid').all();
  const msgStmt = db.prepare('SELECT * FROM Message WHERE chatID = ? ORDER BY rowid');
  const conversations = [];
  for (const row of convRows) {
    let msgRows;
    try {
      msgRows = msgStmt.all(String(row.uuid));
    } catch (_) {
      continue;
    }
    const messages = [];
    for (const m of msgRows) {
      const sender = String(m.author || '').toLowerCase() === 'user' ? 'human' : 'assistant';
      const text = typeof m.content === 'string' ? m.content : '';
      if (!text.trim()) continue;
      messages.push(mkMessage(text, sender, normalizeTimestamp(m.sentDate), ''));
    }
    if (messages.length === 0) continue;
    conversations.push(buildConv({
      id: 'iterm2:' + row.uuid,
      title: row.title,
      source: 'iterm2',
      createTime: normalizeTimestamp(row.creationDate),
      modifyTime: normalizeTimestamp(row.lastModifiedDate || row.creationDate),
      messages,
      titleFallback: 'iTerm2 chat',
    }));
  }
  if (conversations.length === 0) return { skipped: 'known iTerm2 schema but no conversations with messages' };
  return { conversations };
}

// — opencode (and forks): session + message + part with JSON `data` columns —
function parseOpenCodeLikeDb(db, tables) {
  const sourceAdapters = require('./source-adapters');
  const sessions = db.prepare('SELECT * FROM session ORDER BY time_created').all();
  const conversations = [];
  for (const session of sessions) {
    try {
      const conv = sourceAdapters.parseOpenCodeSession(db, session);
      if (conv && conv.messages && conv.messages.length > 0) {
        conversations.push(conv);
      }
    } catch (_) {
      // skip session
    }
  }
  if (conversations.length === 0) return { skipped: 'known OpenCode schema but no conversations with messages' };
  return { conversations };
}

// — generic two-table family: <messages-like> (role, content, <ref>) with an
//   optional <sessions-like> table for titles/timestamps. Covers hermes
//   state.db, codex-lens, betterclaw, lightchat, tradoo, template-grid, …
function parseSessionsMessagesDb(db, tables, msgTable, refCol, convTable) {
  const msgCols = colsOf(db, msgTable);
  const tsCol = ['timestamp', 'created_at', 'time_created', 'createdAt'].find((c) => msgCols.includes(c)) || null;
  const modelCol = msgCols.includes('model') ? 'model' : null;

  // Group messages by conversation ref, in row order.
  const selectCols = ['rowid', refCol, 'role', 'content', tsCol, modelCol].filter(Boolean);
  let msgRows;
  try {
    msgRows = db.prepare(`SELECT ${selectCols.map((c) => c === 'rowid' ? 'rowid' : `"${c}"`).join(', ')} FROM "${msgTable}" ORDER BY rowid`).all();
  } catch (_) {
    return null;
  }

  const byRef = new Map();
  for (const m of msgRows) {
    const sender = mapDbSender(m.role);
    if (!sender || sender === 'system') continue;
    const text = typeof m.content === 'string' ? m.content : '';
    if (!text.trim()) continue;
    const ref = String(m[refCol]);
    if (!byRef.has(ref)) byRef.set(ref, []);
    byRef.get(ref).push(mkMessage(
      text, sender,
      tsCol ? normalizeTimestamp(m[tsCol]) : nowIso(),
      modelCol && m[modelCol] ? String(m[modelCol]) : ''
    ));
  }
  if (byRef.size === 0) return { skipped: `known schema (${msgTable}.${refCol}/role/content) but no user/assistant messages` };

  // Conversation metadata table (optional).
  let convMeta = new Map();
  if (convTable) {
    const convCols = colsOf(db, convTable);
    const idCol = convCols.includes('id') ? 'id' : convCols[0];
    const titleCol = ['title', 'display_name', 'name', 'session_key'].find((c) => convCols.includes(c)) || null;
    const createdCol = ['started_at', 'created_at', 'time_created', 'createdAt'].find((c) => convCols.includes(c)) || null;
    const updatedCol = ['ended_at', 'last_activity_at', 'updated_at', 'time_updated'].find((c) => convCols.includes(c)) || null;
    try {
      const rows = db.prepare(`SELECT "${idCol}"${titleCol ? `, "${titleCol}"` : ''}${createdCol ? `, "${createdCol}"` : ''}${updatedCol ? `, "${updatedCol}"` : ''} FROM "${convTable}"`).all();
      convMeta = new Map(rows.map((r) => [String(r[idCol]), r]));
    } catch (_) {
      convMeta = new Map();
    }
  }

  const conversations = [];
  for (const [ref, messages] of byRef) {
    const meta = convMeta.get(ref) || {};
    const titleColVal = meta.title || meta.display_name || meta.name || meta.session_key;
    const created = meta.started_at || meta.created_at || meta.time_created || messages[0].timestamp;
    const updated = meta.ended_at || meta.last_activity_at || meta.updated_at || messages[messages.length - 1].timestamp;
    const models = [...new Set(messages.map((m) => m.model).filter(Boolean))];
    conversations.push(buildConv({
      id: 'chatdb:' + (convTable ? convTable + ':' : '') + ref,
      title: titleColVal ? String(titleColVal) : '',
      source: 'chat-db',
      createTime: normalizeTimestamp(created),
      modifyTime: normalizeTimestamp(updated),
      messages,
      models,
      titleFallback: 'Chat ' + ref.slice(0, 40),
      extraMeta: { dbTable: msgTable, sessionRef: ref },
    }));
  }
  return { conversations };
}

// — single-table chat (no conversation ref): one bundled conversation —
function parseSingleTableChatDb(db, msgTable) {
  const cols = colsOf(db, msgTable);
  const tsCol = ['created_at', 'timestamp', 'createdAt'].find((c) => cols.includes(c)) || null;
  let rows;
  try {
    rows = db.prepare(`SELECT role, content${tsCol ? `, "${tsCol}"` : ''} FROM "${msgTable}" ORDER BY rowid`).all();
  } catch (_) {
    return null;
  }
  const messages = [];
  for (const m of rows) {
    const sender = mapDbSender(m.role);
    if (!sender || sender === 'system') continue;
    const text = typeof m.content === 'string' ? m.content : '';
    if (!text.trim()) continue;
    messages.push(mkMessage(text, sender, tsCol ? normalizeTimestamp(m[tsCol]) : nowIso(), ''));
  }
  if (messages.length === 0) return { skipped: `known schema (${msgTable}: role/content) but no user/assistant messages` };
  return {
    conversations: [buildConv({
      id: 'chatdb:' + path.basename(msgTable),
      title: '',
      source: 'chat-db',
      createTime: messages[0].timestamp,
      modifyTime: messages[messages.length - 1].timestamp,
      messages,
      titleFallback: 'Chat log',
      extraMeta: { dbTable: msgTable },
    })],
  };
}

function parseSqliteChatDb(filePath) {
  let Database;
  try {
    Database = require('better-sqlite3');
  } catch (err) {
    return { error: 'better-sqlite3 unavailable: ' + err.message };
  }

  let db;
  try {
    db = new Database(filePath, { readonly: true, fileMustExist: true });
  } catch (err) {
    return { skipped: 'cannot open as SQLite database: ' + err.message };
  }

  try {
    let tables;
    try {
      tables = tablesOf(db);
    } catch (err) {
      // Encrypted / not-actually-SQLite files fail on the first query, not at
      // open time.
      return { skipped: 'cannot read as SQLite database: ' + err.message };
    }
    const tset = new Set(tables.map((t) => t.toLowerCase()));

    // ConvoLens family
    if (tset.has('conversations') && tset.has('messages') && hasCols(colsOf(db, 'conversations'), ['content_hash'])) {
      return parseConvoLensDb(db, tables);
    }

    // BoltAI live SQLite
    if (tset.has('conversations') && tset.has('messages') &&
        colsOf(db, 'conversations').some((c) => c.toLowerCase() === 'assistantid') &&
        colsOf(db, 'messages').some((c) => c.toLowerCase() === 'conversationid')) {
      return parseBoltAiSqliteDb(db);
    }

    // OpenWebUI webui.db
    if (tset.has('chat') && hasCols(colsOf(db, 'chat'), ['id', 'title', 'chat'])) {
      return parseOpenWebUiDb(db, tables);
    }

    // macai / SwiftCHAT Core Data
    if (tset.has('zchatentity') && tset.has('zmessageentity')) {
      return parseMacAiDb(db, tables);
    }

    // iTerm2 chatdb
    if (tset.has('chat') && tset.has('message') && hasCols(colsOf(db, 'message'), ['author', 'chatid'])) {
      return parseIterm2Db(db, tables);
    }

    // opencode and forks (session/message/part)
    if (tset.has('session') && tset.has('message') && tset.has('part') &&
        hasCols(colsOf(db, 'message'), ['session_id', 'data'])) {
      return parseOpenCodeLikeDb(db, tables);
    }

    // Generic <messages-like> table with role + content + conversation ref.
    const MSG_TABLES = ['messages', 'chat_messages', 'ai_messages', 'pi_messages'];
    const REFS = ['session_id', 'conversation_id', 'thread_id', 'chat_id'];
    const CONV_TABLES = {
      session_id: ['sessions', 'session'],
      conversation_id: ['conversations', 'ai_conversations'],
      thread_id: ['threads'],
      chat_id: ['chats'],
    };
    for (const mt of MSG_TABLES) {
      const real = tables.find((t) => t.toLowerCase() === mt);
      if (!real) continue;
      const cols = colsOf(db, real);
      if (!hasCols(cols, ['role', 'content'])) continue;
      const ref = REFS.find((r) => cols.includes(r));
      if (ref) {
        const convTable = (CONV_TABLES[ref] || [])
          .map((ct) => tables.find((t) => t.toLowerCase() === ct))
          .find(Boolean) || null;
        const result = parseSessionsMessagesDb(db, tables, real, ref, convTable);
        if (result) return result;
      }
    }

    // Single-table chat logs (role + content, no conversation ref).
    for (const mt of MSG_TABLES) {
      const real = tables.find((t) => t.toLowerCase() === mt);
      if (!real) continue;
      const cols = colsOf(db, real);
      if (!hasCols(cols, ['role', 'content'])) continue;
      if (REFS.some((r) => cols.includes(r))) continue;
      const result = parseSingleTableChatDb(db, real);
      if (result) return result;
    }

    const shown = tables.filter((t) => !t.startsWith('sqlite_')).slice(0, 12).join(', ');
    return { skipped: 'unknown sqlite schema (tables: ' + (shown || 'none') + ')' };
  } finally {
    try { db.close(); } catch (_) {}
  }
}

// ---------------------------------------------------------------------------
// anthropic-export — Claude data export conversations.json
//   Array of {uuid, name, created_at, chat_messages: [{sender, text,
//   content: [{type: 'text', text}], created_at}]}
// ---------------------------------------------------------------------------

function parseAnthropicExport(data) {
  // Export files are arrays of conversations; single conversation objects
  // (e.g. one API response) are accepted too.
  const convs = Array.isArray(data) ? data : [data];
  const hasShape = convs.some((c) => c && typeof c === 'object' && Array.isArray(c.chat_messages));
  if (!hasShape) return { skipped: 'not an Anthropic export (no chat_messages arrays)' };

  const conversations = [];
  for (const conv of convs) {
    if (!conv || typeof conv !== 'object' || !Array.isArray(conv.chat_messages)) continue;
    const messages = [];
    const models = new Set();
    for (const m of conv.chat_messages) {
      if (!m || typeof m !== 'object') continue;
      const sender = String(m.sender || '').toLowerCase() === 'human' ? 'human' : 'assistant';
      let text = typeof m.text === 'string' ? m.text : '';
      if (!text.trim() && Array.isArray(m.content)) {
        text = m.content
          .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
          .map((c) => c.text)
          .join('\n');
      }
      if (!text.trim()) continue;
      if (m.model) models.add(String(m.model));
      messages.push(mkMessage(text, sender, normalizeTimestamp(m.created_at), m.model || ''));
    }
    if (messages.length === 0) continue;
    conversations.push(buildConv({
      id: conv.uuid || uid(),
      title: conv.name || '',
      source: 'claude',
      createTime: normalizeTimestamp(conv.created_at),
      modifyTime: normalizeTimestamp(conv.updated_at || conv.created_at),
      messages,
      models: Array.from(models),
      titleFallback: 'Claude conversation',
      extraMeta: { export: 'anthropic' },
    }));
  }
  if (conversations.length === 0) return { skipped: 'no conversations with messages in Anthropic export' };
  return { conversations };
}

// ---------------------------------------------------------------------------
// librechat — LibreChat single-conversation export (linear or message tree)
//   {conversationId, title, messages: [ {text, sender, isCreatedByUser,
//    model, createdAt, children: [...]} ]}
// ---------------------------------------------------------------------------

function librechatWalk(messages, out) {
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    const isUser = m.isCreatedByUser === true || String(m.sender || '').toLowerCase() === 'user';
    const text = typeof m.text === 'string' ? m.text : '';
    if (text.trim()) {
      out.push({ m, sender: isUser ? 'human' : 'assistant' });
    }
    if (Array.isArray(m.children) && m.children.length > 0) {
      librechatWalk(m.children, out);
    }
  }
}

function parseLibreChat(data) {
  const convs = data && typeof data === 'object' && Array.isArray(data.conversations)
    ? data.conversations
    : [data];
  const conversations = [];
  for (const conv of convs) {
    if (!conv || typeof conv !== 'object' || !Array.isArray(conv.messages)) continue;
    const walked = [];
    librechatWalk(conv.messages, walked);
    if (walked.length === 0) continue;
    const messages = walked.map(({ m, sender }) =>
      mkMessage(m.text, sender, normalizeTimestamp(m.createdAt), m.model || ''));
    const models = [...new Set(messages.map((x) => x.model).filter(Boolean))];
    conversations.push(buildConv({
      id: conv.conversationId || conv.id || uid(),
      title: conv.title || '',
      source: 'librechat',
      createTime: messages[0].timestamp,
      modifyTime: messages[messages.length - 1].timestamp,
      messages,
      models,
      titleFallback: 'LibreChat conversation',
      extraMeta: { endpoint: conv.endpoint || '' },
    }));
  }
  if (conversations.length === 0) {
    return { skipped: 'not a LibreChat export (no conversations with messages)' };
  }
  return { conversations };
}

// ---------------------------------------------------------------------------
// openwebui — OpenWebUI / Motive single-chat JSON export
//   {chat: {id?, title?, messages: [{role, content|text, timestamp|ts}]}}
// ---------------------------------------------------------------------------

function parseOpenWebUIJson(data) {
  if (!data || typeof data !== 'object' || !data.chat || typeof data.chat !== 'object' ||
      !Array.isArray(data.chat.messages)) {
    return { skipped: 'not an OpenWebUI/Motive chat export (no chat.messages array)' };
  }
  const messages = [];
  for (const m of data.chat.messages) {
    if (!m || typeof m !== 'object') continue;
    const sender = mapDbSender(m.role || m.sender);
    if (!sender || sender === 'system') continue;
    const text = typeof m.content === 'string' ? m.content : (typeof m.text === 'string' ? m.text : '');
    if (!text.trim()) continue;
    messages.push(mkMessage(text, sender, normalizeTimestamp(m.timestamp || m.ts || m.createdAt), m.model || ''));
  }
  if (messages.length === 0) {
    return { skipped: 'OpenWebUI/Motive export has no user/assistant messages' };
  }
  return {
    conversations: [buildConv({
      id: data.chat.id || data.conversationId || uid(),
      title: data.chat.title || '',
      source: 'openwebui',
      createTime: messages[0].timestamp,
      modifyTime: messages[messages.length - 1].timestamp,
      messages,
      titleFallback: 'OpenWebUI chat',
    })],
  };
}

// ---------------------------------------------------------------------------
// grok-export — xAI Grok conversations JSON (array of {conversationId, …,
// messages: […]}) — the pre-processed shape parsers.parseGrokJSON handles.
// ---------------------------------------------------------------------------

function parseGrokExport(data) {
  if (!Array.isArray(data) || !data.some((c) => c && typeof c === 'object' && 'conversationId' in c && Array.isArray(c.messages))) {
    return { skipped: 'not a Grok conversations export (expected array with conversationId + messages)' };
  }
  const parsed = parsers.parseGrokJSON(data);
  const conversations = parsed.filter((c) => c.messages && c.messages.length > 0);
  if (conversations.length === 0) {
    return { skipped: 'no conversations with messages in Grok export' };
  }
  return { conversations };
}

module.exports = {
  parseCodexSession,
  parseChatHtmlFile,
  parseSqliteChatDb,
  parseAnthropicExport,
  parseLibreChat,
  parseOpenWebUIJson,
  parseGrokExport,
  normalizeTimestamp,
  htmlToText,
  decodeEntities,
};
