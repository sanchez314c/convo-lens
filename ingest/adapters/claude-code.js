'use strict';

// Claude Code ingest adapter.
//
// Scans ~/.claude/projects/<project-slug>/<session-uuid>.jsonl session files
// (plus <session-uuid>/subagents/agent-*.jsonl sidechain transcripts) and
// converts them to ConvoLens canonical conversation objects.
//
// Conversation id scheme matches existing ConvoLens rows with
// source='claude-code': the session UUID, i.e. the jsonl filename stem.
// (Verified against the row set in the live DB: file_path always ends in
// "<id>.jsonl".)

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const name = 'claude-code';

// Default scan root: ~/.claude
function defaultRoot() {
  return path.join(require('os').homedir(), '.claude');
}

// Walk `root`, collecting every *.jsonl file. Main session files live at
// <root>/projects/<slug>/<uuid>.jsonl; subagent sidechain transcripts live at
// <root>/projects/<slug>/<uuid>/subagents/*.jsonl. Both are returned, tagged.
function listFiles(root) {
  const projectsDir = path.join(root, 'projects');
  const files = [];

  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const rel = path.relative(projectsDir, full);
        const isSubagent = rel.split(path.sep).includes('subagents');
        files.push({
          path: full,
          kind: isSubagent ? 'claude-code-subagent' : 'claude-code-session',
        });
      }
    }
  };

  walk(projectsDir);
  return files;
}

// Extract displayable text from a Claude Code message `content` field.
// Mirrors lib/source-adapters.js: string content passes through; array
// content contributes only its `text` parts (thinking, tool_use, tool_result,
// images and signatures are skipped).
function extractText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const part of content) {
    if (typeof part === 'string') {
      parts.push(part);
    } else if (part && part.type === 'text' && part.text) {
      parts.push(part.text);
    }
  }
  return parts.join('\n');
}

// Parse one jsonl file into a canonical conversation object, or null if the
// file yields no displayable messages (empty, meta-only, or unparseable).
//
// Lines that fail JSON.parse (truncated final line while a session is being
// flushed) are skipped silently, matching lib/source-adapters.js.
function parseFile(filePath, kind) {
  const isSubagent = kind === 'claude-code-subagent';
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch (_) {
    return null;
  }

  const lines = raw.split('\n').filter((l) => l.trim());

  const messages = [];
  let sessionId = '';
  let cwd = '';
  let version = '';
  let agentId = '';
  let parentSessionId = '';
  let firstTimestamp = '';
  let lastTimestamp = '';
  const modelCounts = {};

  for (const line of lines) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch (_) {
      continue;
    }

    if (!sessionId && obj.sessionId) sessionId = obj.sessionId;
    if (!agentId && obj.agentId) agentId = obj.agentId;
    if (!parentSessionId && obj.sessionId && isSubagent) {
      parentSessionId = obj.sessionId;
    }
    if (!cwd && obj.cwd) cwd = obj.cwd;
    if (!version && obj.version) version = obj.version;

    // Only user/assistant transcript entries become messages.
    if (!obj.type || !obj.message) continue;
    if (obj.type !== 'user' && obj.type !== 'assistant') continue;

    // Sidechain entries inside a main session file belong to a subagent
    // transcript (ingested separately from the subagents/ dir) — skip them.
    if (!isSubagent && obj.isSidechain === true) continue;

    const timestamp = obj.timestamp || '';
    if (!firstTimestamp && timestamp) firstTimestamp = timestamp;
    if (timestamp) lastTimestamp = timestamp;

    const text = extractText(obj.message.content);
    if (!text.trim()) continue;

    const model = obj.message.model || '';
    if (model) modelCounts[model] = (modelCounts[model] || 0) + 1;

    messages.push({
      text,
      sender: obj.type === 'user' ? 'human' : 'assistant',
      timestamp: timestamp || null,
      model,
    });
  }

  if (messages.length === 0) return null;

  // Primary model = most frequent, matching ConvoLensDB._extractPrimaryModel.
  let primaryModel = null;
  let bestCount = 0;
  for (const [model, count] of Object.entries(modelCounts)) {
    if (count > bestCount) {
      primaryModel = model;
      bestCount = count;
    }
  }

  // Stable id: the session UUID = filename stem. This is how existing
  // source='claude-code' rows in the ConvoLens DB are keyed.
  const id = path.basename(filePath, '.jsonl');

  // Title from first human message, else project/cwd dir name.
  const firstHuman = messages.find((m) => m.sender === 'human');
  let title = firstHuman ? firstHuman.text.slice(0, 80).replace(/\n/g, ' ').trim() : '';
  if (!title) title = path.basename(cwd || path.dirname(filePath));

  const metadata = {
    sessionId: sessionId || id,
    project: extractProjectFromPath(filePath),
    cwd,
    cliVersion: version,
  };
  if (isSubagent) {
    metadata.subagent = true;
    metadata.agentId = agentId;
    metadata.parentSessionId = parentSessionId;
  }

  return {
    id,
    title: title || 'Untitled',
    source: name,
    createTime: firstTimestamp || null,
    modifyTime: lastTimestamp || firstTimestamp || null,
    model: primaryModel,
    metadata,
    messages,
  };
}

// ~/.claude/projects/-home-user-Desktop-betterclaw/uuid.jsonl
// -> the project slug portion of the path (not de-slugged; ConvoLens's own
// adapter heuristic mangles modern slugs, so we keep the raw slug).
function extractProjectFromPath(filePath) {
  const parts = filePath.split('/projects/');
  if (parts.length > 1) {
    return parts[1].split(path.sep)[0];
  }
  return '';
}

// sha256 of a file, streamed.
function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (d) => hash.update(d));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

module.exports = { name, defaultRoot, listFiles, parseFile, hashFile };
