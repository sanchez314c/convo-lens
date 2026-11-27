'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

// ---------------------------------------------------------------------------
// Source Adapter Registry
// ---------------------------------------------------------------------------

const SOURCES = {
  'claude-code': {
    name: 'Claude Code',
    description: 'Import sessions from Claude Code CLI (~/.claude/projects/)',
    defaultPath: path.join(os.homedir(), '.claude'),
    icon: 'claude',
  },
  'opencode': {
    name: 'OpenCode',
    description: 'Import sessions from OpenCode (~/.local/share/opencode/opencode.db)',
    defaultPath: path.join(os.homedir(), '.local', 'share', 'opencode'),
    icon: 'opencode',
  },
  'boltai': {
    name: 'BoltAI',
    description: 'Import conversations from BoltAI (macOS)',
    defaultPath: '',
    icon: 'boltai',
  },
};

function getAvailableSources() {
  const result = {};
  for (const [key, source] of Object.entries(SOURCES)) {
    result[key] = {
      ...source,
      available: source.defaultPath ? fs.existsSync(source.defaultPath) : false,
    };
  }
  return result;
}

// ---------------------------------------------------------------------------
// Claude Code Adapter
// Reads JSONL session files from ~/.claude/projects/
// ---------------------------------------------------------------------------

function extractClaudeCodeSessions(basePath) {
  const claudeDir = basePath || path.join(os.homedir(), '.claude');
  const projectsDir = path.join(claudeDir, 'projects');

  if (!fs.existsSync(projectsDir)) {
    throw new Error('Claude Code projects directory not found: ' + projectsDir);
  }

  // Find all JSONL files (skip subagents/)
  const jsonlFiles = [];
  walkDir(projectsDir, (filePath) => {
    if (filePath.endsWith('.jsonl') && !filePath.includes('/subagents/')) {
      jsonlFiles.push(filePath);
    }
  });

  console.log('[ClaudeCode] Found', jsonlFiles.length, 'session files');

  const conversations = [];

  for (const filePath of jsonlFiles) {
    try {
      const conv = parseClaudeCodeSession(filePath);
      if (conv && conv.messages.length > 0) {
        conversations.push(conv);
      }
    } catch (err) {
      console.error('[ClaudeCode] Error parsing', path.basename(filePath), ':', err.message);
    }
  }

  console.log('[ClaudeCode] Extracted', conversations.length, 'conversations with messages');
  return conversations;
}

function parseClaudeCodeSession(filePath) {
  const raw = fs.readFileSync(filePath, 'utf-8');
  const lines = raw.split('\n').filter(l => l.trim());

  const messages = [];
  let sessionId = '';
  let cwd = '';
  let version = '';
  let firstTimestamp = '';
  let lastTimestamp = '';
  let title = '';

  for (const line of lines) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch (_) {
      continue;
    }

    // Skip non-message entries
    if (!obj.type || !obj.message) continue;
    if (obj.type !== 'user' && obj.type !== 'assistant') continue;

    if (!sessionId && obj.sessionId) sessionId = obj.sessionId;
    if (!cwd && obj.cwd) cwd = obj.cwd;
    if (!version && obj.version) version = obj.version;

    const timestamp = obj.timestamp || '';
    if (!firstTimestamp && timestamp) firstTimestamp = timestamp;
    if (timestamp) lastTimestamp = timestamp;

    // Extract text content from message
    const msg = obj.message;
    let text = '';

    if (typeof msg.content === 'string') {
      text = msg.content;
    } else if (Array.isArray(msg.content)) {
      // Claude format: [{type: "text", text: "..."}, {type: "thinking", ...}]
      const textParts = [];
      for (const part of msg.content) {
        if (typeof part === 'string') {
          textParts.push(part);
        } else if (part && part.type === 'text' && part.text) {
          textParts.push(part.text);
        }
        // Skip thinking blocks, tool_use, tool_result, signatures
      }
      text = textParts.join('\n');
    }

    if (!text.trim()) continue;

    const sender = obj.type === 'user' ? 'human' : 'assistant';

    messages.push({
      id: crypto.randomUUID(),
      text,
      sender,
      timestamp: timestamp || new Date().toISOString(),
      model: '',
      thinkingSteps: [],
      thinkingStartTime: '',
      thinkingEndTime: '',
      metadata: { effort: '', mode: '', webSearchResults: 0 },
    });
  }

  if (messages.length === 0) return null;

  // Generate title from first human message or directory name
  const firstHuman = messages.find(m => m.sender === 'human');
  if (firstHuman) {
    title = firstHuman.text.slice(0, 80).replace(/\n/g, ' ').trim();
  }
  if (!title) {
    title = path.basename(cwd || path.dirname(filePath));
  }

  // Extract project name from path
  const projectName = extractProjectFromPath(filePath);

  return {
    id: crypto.randomUUID(),
    title,
    source: 'claude-code',
    starred: false,
    createTime: firstTimestamp || new Date().toISOString(),
    modifyTime: lastTimestamp || firstTimestamp || new Date().toISOString(),
    messageCount: messages.length,
    metadata: {
      systemPrompt: '',
      models: [],
      hasThinking: false,
      hasWebSearch: false,
      hasImages: false,
      hasFiles: false,
      sessionId,
      project: projectName,
      cwd,
      cliVersion: version,
    },
    messages,
  };
}

function extractProjectFromPath(filePath) {
  // ~/.claude/projects/-home-user-Desktop-betterclaw/uuid.jsonl
  const parts = filePath.split('/projects/');
  if (parts.length > 1) {
    const projectSlug = parts[1].split('/')[0];
    // Convert slug back to readable name
    return projectSlug
      .replace(/^-home-[^-]+-/, '')
      .replace(/-/g, '/')
      .replace(/^\/+/, '');
  }
  return '';
}

// ---------------------------------------------------------------------------
// OpenCode Adapter
// Reads from SQLite database at ~/.local/share/opencode/opencode.db
// ---------------------------------------------------------------------------

function extractOpenCodeSessions(basePath, Database) {
  const ocDir = basePath || path.join(os.homedir(), '.local', 'share', 'opencode');
  const dbPath = path.join(ocDir, 'opencode.db');

  if (!fs.existsSync(dbPath)) {
    throw new Error('OpenCode database not found: ' + dbPath);
  }

  // Use the same better-sqlite3 that ConvoLens uses
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });

  const sessions = db.prepare('SELECT * FROM session').all();
  console.log('[OpenCode] Found', sessions.length, 'sessions');

  const conversations = [];

  for (const session of sessions) {
    try {
      const conv = parseOpenCodeSession(db, session);
      if (conv && conv.messages.length > 0) {
        conversations.push(conv);
      }
    } catch (err) {
      console.error('[OpenCode] Error parsing session', session.id, ':', err.message);
    }
  }

  db.close();
  console.log('[OpenCode] Extracted', conversations.length, 'conversations with messages');
  return conversations;
}

function parseOpenCodeSession(db, session) {
  // Get all messages for this session
  const msgRows = db.prepare(
    'SELECT * FROM message WHERE session_id = ? ORDER BY time_created ASC'
  ).all(session.id);

  // Get all parts for this session
  const partRows = db.prepare(
    'SELECT * FROM part WHERE session_id = ? ORDER BY time_created ASC'
  ).all(session.id);

  // Build message list from messages + their text parts
  const messages = [];
  const modelsUsed = new Set();

  for (const msgRow of msgRows) {
    let msgData;
    try {
      msgData = JSON.parse(msgRow.data);
    } catch (_) {
      continue;
    }

    const role = msgData.role || 'assistant';
    const sender = (role === 'user' || role === 'human') ? 'human' : 'assistant';

    // Get model info
    if (msgData.model && msgData.model.modelID) {
      modelsUsed.add(msgData.model.modelID);
    }

    // Find text parts for this message
    const msgParts = partRows.filter(p => p.message_id === msgRow.id);
    const textParts = [];

    for (const partRow of msgParts) {
      let partData;
      try {
        partData = JSON.parse(partRow.data);
      } catch (_) {
        continue;
      }

      if (partData.type === 'text' && partData.content) {
        textParts.push(partData.content);
      }
    }

    // If no text parts found, try message-level content
    if (textParts.length === 0 && msgData.content) {
      textParts.push(typeof msgData.content === 'string' ? msgData.content : JSON.stringify(msgData.content));
    }

    const text = textParts.join('\n').trim();
    if (!text) continue;

    const timestamp = msgRow.time_created
      ? new Date(msgRow.time_created).toISOString()
      : new Date().toISOString();

    messages.push({
      id: crypto.randomUUID(),
      text,
      sender,
      timestamp,
      model: msgData.model ? msgData.model.modelID || '' : '',
      thinkingSteps: [],
      thinkingStartTime: '',
      thinkingEndTime: '',
      metadata: { effort: '', mode: '', webSearchResults: 0 },
    });
  }

  if (messages.length === 0) return null;

  const createTime = session.time_created
    ? new Date(session.time_created).toISOString()
    : new Date().toISOString();
  const modifyTime = session.time_updated
    ? new Date(session.time_updated).toISOString()
    : createTime;

  return {
    id: crypto.randomUUID(),
    title: session.title || 'Untitled',
    source: 'opencode',
    starred: false,
    createTime,
    modifyTime,
    messageCount: messages.length,
    metadata: {
      systemPrompt: '',
      models: Array.from(modelsUsed),
      hasThinking: false,
      hasWebSearch: false,
      hasImages: false,
      hasFiles: false,
      sessionId: session.id,
      project: session.directory || '',
      slug: session.slug || '',
    },
    messages,
  };
}

// ---------------------------------------------------------------------------
// BoltAI Adapter
// Reads JSON export files from BoltAI (macOS AI chat client).
// Timestamps use Apple Core Data epoch (seconds since 2001-01-01T00:00:00Z).
// ---------------------------------------------------------------------------

// Apple Core Data epoch offset: seconds between Unix epoch and 2001-01-01
const CORE_DATA_EPOCH_OFFSET = 978307200;

/**
 * Detect whether a parsed JSON object is a BoltAI export.
 * BoltAI exports have: { chats: [...], version: number, ... }
 */
function isBoltAIExport(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (!Array.isArray(data.chats) || typeof data.version !== 'number') return false;
  // Verify first chat has BoltAI-specific structure (messages array + known fields)
  const sample = data.chats[0];
  if (!sample || typeof sample !== 'object') return false;
  return Array.isArray(sample.messages);
}

/**
 * Read a BoltAI JSON export from disk and return parsed conversations.
 */
function extractBoltAISessions(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error('BoltAI data file not found: ' + filePath);
  }

  const stat = fs.statSync(filePath);
  if (stat.size > 200 * 1024 * 1024) {
    throw new Error('BoltAI file too large: ' + (stat.size / 1024 / 1024).toFixed(1) + 'MB (200MB limit)');
  }

  const raw = fs.readFileSync(filePath, 'utf-8');
  let data;
  try {
    data = JSON.parse(raw);
  } catch (_) {
    throw new Error('BoltAI file is not valid JSON');
  }

  if (!isBoltAIExport(data)) {
    throw new Error('File does not match BoltAI export format (missing chats array or version)');
  }

  return parseBoltAIExport(data);
}

/**
 * Parse an already-loaded BoltAI export object into normalized conversations.
 * Handles Core Data timestamps, role mapping, system prompts, and image flags.
 */
function parseBoltAIExport(data) {
  const chats = data.chats || [];
  console.log('[BoltAI] Processing', chats.length, 'chats');

  const conversations = [];

  for (const chat of chats) {
    try {
      const conv = parseBoltAIChat(chat);
      if (conv && conv.messages.length > 0) {
        conversations.push(conv);
      }
    } catch (err) {
      console.error('[BoltAI] Error parsing chat', chat.id || 'unknown', ':', err.message);
    }
  }

  console.log('[BoltAI] Extracted', conversations.length, 'conversations with messages');
  return conversations;
}

function parseBoltAIChat(chat) {
  const rawMessages = chat.messages || [];
  if (rawMessages.length === 0) return null;

  const messages = [];
  const modelsUsed = new Set();
  const providersUsed = new Set();
  let hasImages = false;

  // Chat-level model
  if (chat.model) modelsUsed.add(chat.model);

  for (const rawMsg of rawMessages) {
    const role = (rawMsg.role || '').toLowerCase();

    // Map roles: user -> human, assistant -> assistant, skip boltai/function
    let sender;
    if (role === 'user') {
      sender = 'human';
    } else if (role === 'assistant') {
      sender = 'assistant';
    } else {
      // boltai, function, or unknown roles — skip
      continue;
    }

    const text = (rawMsg.content || '').trim();
    if (!text) continue;

    // Track model/provider per message
    if (rawMsg.model) modelsUsed.add(rawMsg.model);
    if (rawMsg.provider) providersUsed.add(rawMsg.provider);

    // Image detection
    if (rawMsg.isImage || (rawMsg.imageURLs && rawMsg.imageURLs.length > 0) || rawMsg.remoteImageURL) {
      hasImages = true;
    }

    const timestamp = coreDataToISO(rawMsg.createdAt) || new Date().toISOString();

    messages.push({
      id: crypto.randomUUID(),
      text,
      sender,
      timestamp,
      model: rawMsg.model || chat.model || '',
      thinkingSteps: [],
      thinkingStartTime: '',
      thinkingEndTime: '',
      metadata: {
        effort: '',
        mode: '',
        webSearchResults: 0,
        provider: rawMsg.provider || '',
      },
    });
  }

  if (messages.length === 0) return null;

  const createTime = coreDataToISO(chat.createdAt) || new Date().toISOString();
  const modifyTime = coreDataToISO(chat.updatedAt) || createTime;

  // Truncate system prompt for metadata (full text can be very large)
  const systemPrompt = (chat.systemInstruction || '').trim();

  return {
    id: crypto.randomUUID(),
    title: chat.title || 'Untitled',
    source: 'boltai',
    starred: !!chat.favorited,
    createTime,
    modifyTime,
    messageCount: messages.length,
    metadata: {
      systemPrompt,
      models: Array.from(modelsUsed),
      providers: Array.from(providersUsed),
      hasThinking: false,
      hasWebSearch: !!chat.useWebSearch || !!chat.useWebBrowsing,
      hasImages,
      hasFiles: false,
      boltaiId: chat.id,
      archived: !!chat.archived,
      temperature: chat.temperature,
    },
    messages,
  };
}

/**
 * Convert an Apple Core Data timestamp (seconds since 2001-01-01) to ISO string.
 * Returns null for falsy/invalid values.
 */
function coreDataToISO(coreDataSeconds) {
  if (coreDataSeconds === null || coreDataSeconds === undefined || typeof coreDataSeconds !== 'number') {
    return null;
  }
  const unixMs = (coreDataSeconds + CORE_DATA_EPOCH_OFFSET) * 1000;
  const d = new Date(unixMs);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function walkDir(dir, callback) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return;
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDir(fullPath, callback);
    } else if (entry.isFile()) {
      callback(fullPath);
    }
  }
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  SOURCES,
  getAvailableSources,
  extractClaudeCodeSessions,
  extractOpenCodeSessions,
  extractBoltAISessions,
  parseClaudeCodeSession,
  parseOpenCodeSession,
  parseBoltAIExport,
  isBoltAIExport,
};
