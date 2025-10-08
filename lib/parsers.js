'use strict';

const crypto = require('crypto');

function uid() {
  try {
    return crypto.randomUUID();
  } catch (_) {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
  }
}

function safeStr(val, fallback) {
  if (val === null || val === undefined) return fallback !== undefined ? fallback : '';
  return String(val);
}

function safeDate(val) {
  if (!val) return new Date().toISOString();
  const d = new Date(typeof val === 'number' ? val * 1000 : val);
  return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function safeBool(val) {
  return val === true || val === 'true' || val === 1;
}

// ---------------------------------------------------------------------------
// Grok JSON Parser
// ---------------------------------------------------------------------------

function extractThinkingSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return [];
  const results = [];
  let currentHeader = '';
  for (const step of steps) {
    const texts = Array.isArray(step.text) ? step.text : [];
    const tags = Array.isArray(step.tags) ? step.tags : [];
    for (let i = 0; i < texts.length; i++) {
      const tag = tags[i] || '';
      const text = safeStr(texts[i]);
      if (tag === 'header') {
        currentHeader = text;
      } else if (tag === 'summary') {
        results.push({ header: currentHeader, summary: text });
        currentHeader = '';
      }
    }
  }
  if (currentHeader) {
    results.push({ header: currentHeader, summary: '' });
  }
  return results;
}

function normalizeSender(sender) {
  if (!sender) return 'assistant';
  const lower = String(sender).toLowerCase();
  if (lower === 'human' || lower === 'user') return 'human';
  if (lower === 'system') return 'system';
  return 'assistant';
}

function parseGrokJSON(jsonData) {
  const items = Array.isArray(jsonData) ? jsonData : [];
  const conversations = [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;

    const rawMessages = Array.isArray(item.messages) ? item.messages : [];
    const modelsUsed = new Set();
    let hasThinking = false;
    let hasWebSearch = false;
    let hasImages = false;
    let hasFiles = false;

    const messages = rawMessages.map((msg) => {
      if (!msg || typeof msg !== 'object') {
        return {
          id: uid(),
          text: '',
          sender: 'assistant',
          timestamp: new Date().toISOString(),
          model: '',
          thinkingSteps: [],
          thinkingStartTime: '',
          thinkingEndTime: '',
          metadata: { effort: '', mode: '', webSearchResults: 0 },
        };
      }

      const model = safeStr(msg.model);
      if (model) modelsUsed.add(model);

      const steps = extractThinkingSteps(msg.steps);
      if (steps.length > 0) hasThinking = true;

      const webResults = Array.isArray(msg.webSearchResults) ? msg.webSearchResults : [];
      if (webResults.length > 0) hasWebSearch = true;

      const reqMeta = (msg.metadata && msg.metadata.request_metadata) || {};
      const effort = safeStr(reqMeta.effort);
      const mode = safeStr(reqMeta.mode);

      // Detect images/files from message content
      const text = safeStr(msg.message);
      if (msg.images || msg.attachments) hasImages = true;
      if (msg.files) hasFiles = true;

      return {
        id: safeStr(msg.responseId, uid()),
        text,
        sender: normalizeSender(msg.sender),
        timestamp: safeDate(msg.createTime),
        model,
        thinkingSteps: steps,
        thinkingStartTime: safeStr(msg.thinkingStartTime),
        thinkingEndTime: safeStr(msg.thinkingEndTime),
        metadata: {
          effort,
          mode,
          webSearchResults: webResults.length,
        },
      };
    });

    conversations.push({
      id: safeStr(item.conversationId, uid()),
      title: safeStr(item.title, 'Untitled'),
      source: 'grok',
      starred: safeBool(item.starred),
      createTime: safeDate(item.createTime),
      modifyTime: safeDate(item.modifyTime || item.createTime),
      messageCount: messages.length,
      metadata: {
        systemPrompt: safeStr(item.systemPromptName),
        models: Array.from(modelsUsed),
        hasThinking,
        hasWebSearch,
        hasImages,
        hasFiles,
      },
      messages,
    });
  }

  return conversations;
}

// ---------------------------------------------------------------------------
// Raw Grok Export Parser (official xAI data export format)
// Structure: {conversations: [{conversation: {...}, responses: [{response: {...}}]}]}
// ---------------------------------------------------------------------------

function parseRawGrokExport(jsonData) {
  const convArray = jsonData.conversations;
  if (!Array.isArray(convArray)) return [];

  const conversations = [];

  for (const entry of convArray) {
    if (!entry || typeof entry !== 'object') continue;

    const convMeta = entry.conversation || {};
    const rawResponses = Array.isArray(entry.responses) ? entry.responses : [];

    const modelsUsed = new Set();
    const messages = [];

    for (const respWrapper of rawResponses) {
      const resp = respWrapper && respWrapper.response ? respWrapper.response : respWrapper;
      if (!resp || typeof resp !== 'object') continue;

      const text = safeStr(resp.message);
      if (!text.trim()) continue;

      const model = safeStr(resp.model);
      if (model) modelsUsed.add(model);

      // Handle Grok's nested create_time format: {$date: {$numberLong: "..."}}
      let timestamp;
      if (resp.create_time && typeof resp.create_time === 'object' && resp.create_time.$date) {
        const msVal = resp.create_time.$date.$numberLong || resp.create_time.$date;
        timestamp = new Date(Number(msVal)).toISOString();
        if (timestamp === 'Invalid Date') timestamp = new Date().toISOString();
      } else {
        timestamp = safeDate(resp.create_time);
      }

      const reqMeta = (resp.metadata && resp.metadata.request_metadata) || {};

      messages.push({
        id: safeStr(resp._id || resp.id, uid()),
        text,
        sender: normalizeSender(resp.sender),
        timestamp,
        model,
        thinkingSteps: [],
        thinkingStartTime: '',
        thinkingEndTime: '',
        metadata: {
          effort: safeStr(reqMeta.effort),
          mode: safeStr(reqMeta.mode),
          webSearchResults: 0,
        },
      });
    }

    if (messages.length === 0) continue;

    conversations.push({
      id: safeStr(convMeta.id, uid()),
      title: safeStr(convMeta.title, 'Untitled'),
      source: 'grok',
      starred: safeBool(convMeta.starred),
      createTime: safeDate(convMeta.create_time),
      modifyTime: safeDate(convMeta.modify_time || convMeta.create_time),
      messageCount: messages.length,
      metadata: {
        systemPrompt: safeStr(convMeta.system_prompt_name),
        models: Array.from(modelsUsed),
        hasThinking: false,
        hasWebSearch: false,
        hasImages: false,
        hasFiles: false,
      },
      messages,
    });
  }

  return conversations;
}

// ---------------------------------------------------------------------------
// Grok Index Parser (lightweight, no messages)
// ---------------------------------------------------------------------------

function parseGrokIndex(jsonData) {
  const items = Array.isArray(jsonData) ? jsonData : [];
  const conversations = [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;

    conversations.push({
      id: safeStr(item.conversationId, uid()),
      title: safeStr(item.title, 'Untitled'),
      source: 'grok',
      starred: safeBool(item.starred),
      createTime: safeDate(item.createTime),
      modifyTime: safeDate(item.modifyTime || item.createTime),
      messageCount: item.messageCount || 0,
      metadata: {
        systemPrompt: safeStr(item.systemPromptName),
        models: [],
        hasThinking: false,
        hasWebSearch: false,
        hasImages: false,
        hasFiles: false,
      },
      messages: [],
    });
  }

  return conversations;
}

// ---------------------------------------------------------------------------
// ChatGPT Format Parser
// ---------------------------------------------------------------------------

function parseChatGPTFormat(data) {
  // ChatGPT exports: array of {title, create_time, mapping: {nodeId: {message: {author: {role}, content: {parts}}}}}
  const items = Array.isArray(data) ? data : [data];
  const conversations = [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (!item.mapping || typeof item.mapping !== 'object') continue;

    const messages = [];
    const modelsUsed = new Set();

    // Build node tree to get messages in order
    const nodes = Object.values(item.mapping);
    // Sort by create_time on the message if available
    const sorted = nodes
      .filter((n) => n && n.message && n.message.content)
      .sort((a, b) => {
        const ta = (a.message && a.message.create_time) || 0;
        const tb = (b.message && b.message.create_time) || 0;
        return ta - tb;
      });

    for (const node of sorted) {
      const msg = node.message;
      if (!msg) continue;

      const role = (msg.author && msg.author.role) || 'assistant';
      const sender = role === 'user' ? 'human' : role === 'system' ? 'system' : 'assistant';

      let text = '';
      if (msg.content && Array.isArray(msg.content.parts)) {
        text = msg.content.parts
          .map((p) => (typeof p === 'string' ? p : JSON.stringify(p)))
          .join('\n');
      } else if (msg.content && typeof msg.content === 'string') {
        text = msg.content;
      }

      if (!text.trim()) continue;

      const model = safeStr(msg.metadata && msg.metadata.model_slug);
      if (model) modelsUsed.add(model);

      messages.push({
        id: safeStr(node.id, uid()),
        text,
        sender,
        timestamp: safeDate(msg.create_time),
        model,
        thinkingSteps: [],
        thinkingStartTime: '',
        thinkingEndTime: '',
        metadata: { effort: '', mode: '', webSearchResults: 0 },
      });
    }

    if (messages.length === 0) continue;

    conversations.push({
      id: safeStr(item.id, uid()),
      title: safeStr(item.title, 'Untitled'),
      source: 'chatgpt',
      starred: false,
      createTime: safeDate(item.create_time),
      modifyTime: safeDate(item.update_time || item.create_time),
      messageCount: messages.length,
      metadata: {
        systemPrompt: '',
        models: Array.from(modelsUsed),
        hasThinking: false,
        hasWebSearch: false,
        hasImages: false,
        hasFiles: false,
      },
      messages,
    });
  }

  return conversations;
}

// ---------------------------------------------------------------------------
// Claude Format Parser
// ---------------------------------------------------------------------------

function isClaudeFormat(data) {
  if (!Array.isArray(data)) return false;
  if (data.length === 0) return false;
  const first = data[0];
  return first && typeof first === 'object' && ('role' in first || 'type' in first) && ('content' in first || 'text' in first);
}

function parseClaudeFormat(data) {
  // Claude exports: array of {role: 'user'|'assistant', content: string|[{type:'text',text:string}]}
  const messages = [];

  for (let i = 0; i < data.length; i++) {
    const item = data[i];
    if (!item || typeof item !== 'object') continue;

    const role = safeStr(item.role || item.type);
    const sender = role === 'user' || role === 'human' ? 'human' : role === 'system' ? 'system' : 'assistant';

    let text = '';
    if (typeof item.content === 'string') {
      text = item.content;
    } else if (Array.isArray(item.content)) {
      text = item.content
        .map((c) => {
          if (typeof c === 'string') return c;
          if (c && c.text) return c.text;
          if (c && c.type === 'text' && c.text) return c.text;
          return '';
        })
        .filter(Boolean)
        .join('\n');
    } else if (typeof item.text === 'string') {
      text = item.text;
    }

    if (!text.trim()) continue;

    messages.push({
      id: uid(),
      text,
      sender,
      timestamp: safeDate(item.timestamp || item.created_at),
      model: safeStr(item.model),
      thinkingSteps: [],
      thinkingStartTime: '',
      thinkingEndTime: '',
      metadata: { effort: '', mode: '', webSearchResults: 0 },
    });
  }

  if (messages.length === 0) return [];

  return [{
    id: uid(),
    title: messages[0].text.slice(0, 80).replace(/\n/g, ' ').trim() || 'Untitled',
    source: 'claude',
    starred: false,
    createTime: messages[0].timestamp,
    modifyTime: messages[messages.length - 1].timestamp,
    messageCount: messages.length,
    metadata: {
      systemPrompt: '',
      models: [...new Set(messages.map((m) => m.model).filter(Boolean))],
      hasThinking: false,
      hasWebSearch: false,
      hasImages: false,
      hasFiles: false,
    },
    messages,
  }];
}

// ---------------------------------------------------------------------------
// Generic JSON Parser
// ---------------------------------------------------------------------------

function tryExtractMessagesGeneric(obj) {
  // Try common key patterns for message arrays
  if (Array.isArray(obj.messages)) return obj.messages;
  if (Array.isArray(obj.conversation)) return obj.conversation;
  if (Array.isArray(obj.chat)) return obj.chat;
  if (Array.isArray(obj.data)) return obj.data;
  if (Array.isArray(obj.history)) return obj.history;
  if (Array.isArray(obj.turns)) return obj.turns;
  return null;
}

function normalizeGenericMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;

  const text = safeStr(msg.text || msg.content || msg.message || msg.body || msg.value);
  if (!text.trim()) return null;

  const rawSender = safeStr(msg.sender || msg.role || msg.author || msg.from || msg.type);
  const sender = normalizeSender(rawSender);
  const timestamp = safeDate(msg.timestamp || msg.created_at || msg.createTime || msg.time || msg.date);

  return {
    id: safeStr(msg.id || msg.responseId, uid()),
    text,
    sender,
    timestamp,
    model: safeStr(msg.model),
    thinkingSteps: [],
    thinkingStartTime: '',
    thinkingEndTime: '',
    metadata: { effort: '', mode: '', webSearchResults: 0 },
  };
}

function parseGenericJSON(jsonData) {
  // First try ChatGPT format
  if (Array.isArray(jsonData) && jsonData.length > 0 && jsonData[0] && jsonData[0].mapping) {
    const result = parseChatGPTFormat(jsonData);
    if (result.length > 0) return result;
  }

  // Try single ChatGPT conversation
  if (jsonData && typeof jsonData === 'object' && jsonData.mapping) {
    const result = parseChatGPTFormat(jsonData);
    if (result.length > 0) return result;
  }

  // Try Claude format
  if (isClaudeFormat(jsonData)) {
    const result = parseClaudeFormat(jsonData);
    if (result.length > 0) return result;
  }

  // Try as array of conversations (each with messages)
  if (Array.isArray(jsonData)) {
    const conversations = [];

    for (const item of jsonData) {
      if (!item || typeof item !== 'object') continue;

      const rawMsgs = tryExtractMessagesGeneric(item);
      if (rawMsgs && rawMsgs.length > 0) {
        const messages = rawMsgs.map(normalizeGenericMessage).filter(Boolean);
        if (messages.length === 0) continue;

        conversations.push({
          id: safeStr(item.id || item.conversationId, uid()),
          title: safeStr(item.title || item.name || item.topic, messages[0].text.slice(0, 80).replace(/\n/g, ' ').trim() || 'Untitled'),
          source: 'generic',
          starred: safeBool(item.starred || item.pinned || item.favorite),
          createTime: safeDate(item.createTime || item.created_at || item.timestamp),
          modifyTime: safeDate(item.modifyTime || item.updated_at || item.createTime || item.timestamp),
          messageCount: messages.length,
          metadata: {
            systemPrompt: '',
            models: [...new Set(messages.map((m) => m.model).filter(Boolean))],
            hasThinking: false,
            hasWebSearch: false,
            hasImages: false,
            hasFiles: false,
          },
          messages,
        });
      } else {
        // Item might be a flat message itself
        const msg = normalizeGenericMessage(item);
        if (msg) {
          // Collect flat messages into one conversation (handled below)
          conversations.push(msg);
        }
      }
    }

    // If all items were flat messages, bundle into one conversation
    if (conversations.length > 0 && conversations[0].text !== undefined) {
      const messages = conversations.filter((m) => m && m.text);
      return [{
        id: uid(),
        title: messages[0].text.slice(0, 80).replace(/\n/g, ' ').trim() || 'Untitled',
        source: 'generic',
        starred: false,
        createTime: messages[0].timestamp,
        modifyTime: messages[messages.length - 1].timestamp,
        messageCount: messages.length,
        metadata: {
          systemPrompt: '',
          models: [...new Set(messages.map((m) => m.model).filter(Boolean))],
          hasThinking: false,
          hasWebSearch: false,
          hasImages: false,
          hasFiles: false,
        },
        messages,
      }];
    }

    if (conversations.length > 0) return conversations;
  }

  // Try single object with messages
  if (jsonData && typeof jsonData === 'object' && !Array.isArray(jsonData)) {
    const rawMsgs = tryExtractMessagesGeneric(jsonData);
    if (rawMsgs && rawMsgs.length > 0) {
      const messages = rawMsgs.map(normalizeGenericMessage).filter(Boolean);
      if (messages.length > 0) {
        return [{
          id: safeStr(jsonData.id, uid()),
          title: safeStr(jsonData.title || jsonData.name, messages[0].text.slice(0, 80).replace(/\n/g, ' ').trim() || 'Untitled'),
          source: 'generic',
          starred: false,
          createTime: safeDate(jsonData.createTime || jsonData.created_at),
          modifyTime: safeDate(jsonData.modifyTime || jsonData.updated_at || jsonData.createTime),
          messageCount: messages.length,
          metadata: {
            systemPrompt: '',
            models: [...new Set(messages.map((m) => m.model).filter(Boolean))],
            hasThinking: false,
            hasWebSearch: false,
            hasImages: false,
            hasFiles: false,
          },
          messages,
        }];
      }
    }
  }

  return [];
}

// ---------------------------------------------------------------------------
// Text File Parser
// ---------------------------------------------------------------------------

const CONVERSATION_PATTERNS = [
  // "User:" / "Assistant:" style
  { regex: /^(User|Human|You|Me|Q)\s*:/im, roles: { user: /^(User|Human|You|Me|Q)\s*:/i, assistant: /^(Assistant|AI|Bot|A|GPT|Claude|Grok|Model)\s*:/i } },
  // "### User" / "### Assistant" markdown style
  { regex: /^#{1,3}\s*(User|Human|Assistant|AI)/im, roles: { user: /^#{1,3}\s*(User|Human|You)\s*$/i, assistant: /^#{1,3}\s*(Assistant|AI|Bot|GPT|Claude|Grok)\s*$/i } },
];

function detectConversationPattern(text) {
  for (const pattern of CONVERSATION_PATTERNS) {
    if (pattern.regex.test(text)) return pattern;
  }
  return null;
}

function splitByRoleLabels(text, pattern) {
  const lines = text.split('\n');
  const messages = [];
  let currentSender = null;
  let currentLines = [];

  for (const line of lines) {
    let matched = false;

    if (pattern.roles.user.test(line)) {
      if (currentSender !== null && currentLines.length > 0) {
        messages.push({ sender: currentSender, text: currentLines.join('\n').trim() });
      }
      currentSender = 'human';
      const cleaned = line.replace(pattern.roles.user, '').trim();
      currentLines = cleaned ? [cleaned] : [];
      matched = true;
    }

    if (!matched && pattern.roles.assistant.test(line)) {
      if (currentSender !== null && currentLines.length > 0) {
        messages.push({ sender: currentSender, text: currentLines.join('\n').trim() });
      }
      currentSender = 'assistant';
      const cleaned = line.replace(pattern.roles.assistant, '').trim();
      currentLines = cleaned ? [cleaned] : [];
      matched = true;
    }

    if (!matched) {
      currentLines.push(line);
    }
  }

  if (currentSender !== null && currentLines.length > 0) {
    messages.push({ sender: currentSender, text: currentLines.join('\n').trim() });
  }

  return messages;
}

function parseTextFile(text, filename) {
  const name = filename || 'Untitled';
  const title = name.replace(/\.[^.]+$/, '');
  const now = new Date().toISOString();

  if (!text || !text.trim()) {
    return [{
      id: uid(),
      title,
      source: 'text',
      starred: false,
      createTime: now,
      modifyTime: now,
      messageCount: 0,
      metadata: { systemPrompt: '', models: [], hasThinking: false, hasWebSearch: false, hasImages: false, hasFiles: false },
      messages: [],
    }];
  }

  const pattern = detectConversationPattern(text);

  if (pattern) {
    const rawMessages = splitByRoleLabels(text, pattern);
    if (rawMessages.length > 0) {
      const messages = rawMessages.map((m) => ({
        id: uid(),
        text: m.text,
        sender: m.sender,
        timestamp: now,
        model: '',
        thinkingSteps: [],
        thinkingStartTime: '',
        thinkingEndTime: '',
        metadata: { effort: '', mode: '', webSearchResults: 0 },
      }));

      return [{
        id: uid(),
        title,
        source: 'text',
        starred: false,
        createTime: now,
        modifyTime: now,
        messageCount: messages.length,
        metadata: { systemPrompt: '', models: [], hasThinking: false, hasWebSearch: false, hasImages: false, hasFiles: false },
        messages,
      }];
    }
  }

  // Fallback: single conversation, single message
  return [{
    id: uid(),
    title,
    source: 'text',
    starred: false,
    createTime: now,
    modifyTime: now,
    messageCount: 1,
    metadata: { systemPrompt: '', models: [], hasThinking: false, hasWebSearch: false, hasImages: false, hasFiles: false },
    messages: [{
      id: uid(),
      text: text.trim(),
      sender: 'human',
      timestamp: now,
      model: '',
      thinkingSteps: [],
      thinkingStartTime: '',
      thinkingEndTime: '',
      metadata: { effort: '', mode: '', webSearchResults: 0 },
    }],
  }];
}

// ---------------------------------------------------------------------------
// Markdown File Parser
// ---------------------------------------------------------------------------

function parseMarkdownFile(text, filename) {
  const name = filename || 'Untitled';
  const fallbackTitle = name.replace(/\.[^.]+$/, '');
  const now = new Date().toISOString();

  if (!text || !text.trim()) {
    return [{
      id: uid(),
      title: fallbackTitle,
      source: 'markdown',
      starred: false,
      createTime: now,
      modifyTime: now,
      messageCount: 0,
      metadata: { systemPrompt: '', models: [], hasThinking: false, hasWebSearch: false, hasImages: false, hasFiles: false },
      messages: [],
    }];
  }

  // Try conversation pattern detection first (same as text)
  const pattern = detectConversationPattern(text);
  if (pattern) {
    const rawMessages = splitByRoleLabels(text, pattern);
    if (rawMessages.length > 1) {
      const messages = rawMessages.map((m) => ({
        id: uid(),
        text: m.text,
        sender: m.sender,
        timestamp: now,
        model: '',
        thinkingSteps: [],
        thinkingStartTime: '',
        thinkingEndTime: '',
        metadata: { effort: '', mode: '', webSearchResults: 0 },
      }));

      // Extract H1 title if present
      const h1Match = text.match(/^#\s+(.+)$/m);
      const title = h1Match ? h1Match[1].trim() : fallbackTitle;

      return [{
        id: uid(),
        title,
        source: 'markdown',
        starred: false,
        createTime: now,
        modifyTime: now,
        messageCount: messages.length,
        metadata: { systemPrompt: '', models: [], hasThinking: false, hasWebSearch: false, hasImages: false, hasFiles: false },
        messages,
      }];
    }
  }

  // Try splitting by horizontal rules (---, ***, ___) as message separators
  const hrSections = text.split(/\n(?:---+|\*\*\*+|___+)\n/);
  if (hrSections.length > 1) {
    const messages = [];
    let senderToggle = false;

    for (const section of hrSections) {
      const trimmed = section.trim();
      if (!trimmed) continue;

      // Check if section is a blockquote (assistant) or regular text (human)
      const isBlockquote = /^>/m.test(trimmed);
      const sender = isBlockquote ? 'assistant' : (senderToggle ? 'assistant' : 'human');
      senderToggle = !senderToggle;

      const cleanText = isBlockquote ? trimmed.replace(/^>\s?/gm, '').trim() : trimmed;

      messages.push({
        id: uid(),
        text: cleanText,
        sender,
        timestamp: now,
        model: '',
        thinkingSteps: [],
        thinkingStartTime: '',
        thinkingEndTime: '',
        metadata: { effort: '', mode: '', webSearchResults: 0 },
      });
    }

    if (messages.length > 0) {
      const h1Match = text.match(/^#\s+(.+)$/m);
      const title = h1Match ? h1Match[1].trim() : fallbackTitle;

      return [{
        id: uid(),
        title,
        source: 'markdown',
        starred: false,
        createTime: now,
        modifyTime: now,
        messageCount: messages.length,
        metadata: { systemPrompt: '', models: [], hasThinking: false, hasWebSearch: false, hasImages: false, hasFiles: false },
        messages,
      }];
    }
  }

  // Try splitting by H2 headers as separate conversations or messages
  const h2Sections = text.split(/\n(?=##\s+)/);
  if (h2Sections.length > 1) {
    const messages = [];
    for (const section of h2Sections) {
      const trimmed = section.trim();
      if (!trimmed) continue;

      const headerMatch = trimmed.match(/^##\s+(.+)$/m);
      const body = headerMatch ? trimmed.replace(/^##\s+.+$/m, '').trim() : trimmed;
      if (!body) continue;

      // Blockquotes are assistant responses
      const isBlockquote = /^>/m.test(body);

      messages.push({
        id: uid(),
        text: body,
        sender: isBlockquote ? 'assistant' : 'human',
        timestamp: now,
        model: '',
        thinkingSteps: [],
        thinkingStartTime: '',
        thinkingEndTime: '',
        metadata: { effort: '', mode: '', webSearchResults: 0 },
      });
    }

    if (messages.length > 0) {
      const h1Match = text.match(/^#\s+(.+)$/m);
      const title = h1Match ? h1Match[1].trim() : fallbackTitle;

      return [{
        id: uid(),
        title,
        source: 'markdown',
        starred: false,
        createTime: now,
        modifyTime: now,
        messageCount: messages.length,
        metadata: { systemPrompt: '', models: [], hasThinking: false, hasWebSearch: false, hasImages: false, hasFiles: false },
        messages,
      }];
    }
  }

  // Fallback: single conversation, single message, use H1 as title
  const h1Match = text.match(/^#\s+(.+)$/m);
  const title = h1Match ? h1Match[1].trim() : fallbackTitle;

  return [{
    id: uid(),
    title,
    source: 'markdown',
    starred: false,
    createTime: now,
    modifyTime: now,
    messageCount: 1,
    metadata: { systemPrompt: '', models: [], hasThinking: false, hasWebSearch: false, hasImages: false, hasFiles: false },
    messages: [{
      id: uid(),
      text: text.trim(),
      sender: 'human',
      timestamp: now,
      model: '',
      thinkingSteps: [],
      thinkingStartTime: '',
      thinkingEndTime: '',
      metadata: { effort: '', mode: '', webSearchResults: 0 },
    }],
  }];
}

// ---------------------------------------------------------------------------
// PDF Text Parser
// ---------------------------------------------------------------------------

function parsePDFText(text, filename) {
  // PDF text is already extracted, so apply the same heuristics as text parser
  const name = filename || 'Untitled';
  const title = name.replace(/\.[^.]+$/, '');
  const now = new Date().toISOString();

  if (!text || !text.trim()) {
    return [{
      id: uid(),
      title,
      source: 'pdf',
      starred: false,
      createTime: now,
      modifyTime: now,
      messageCount: 0,
      metadata: { systemPrompt: '', models: [], hasThinking: false, hasWebSearch: false, hasImages: false, hasFiles: false },
      messages: [],
    }];
  }

  const pattern = detectConversationPattern(text);

  if (pattern) {
    const rawMessages = splitByRoleLabels(text, pattern);
    if (rawMessages.length > 0) {
      const messages = rawMessages.map((m) => ({
        id: uid(),
        text: m.text,
        sender: m.sender,
        timestamp: now,
        model: '',
        thinkingSteps: [],
        thinkingStartTime: '',
        thinkingEndTime: '',
        metadata: { effort: '', mode: '', webSearchResults: 0 },
      }));

      return [{
        id: uid(),
        title,
        source: 'pdf',
        starred: false,
        createTime: now,
        modifyTime: now,
        messageCount: messages.length,
        metadata: { systemPrompt: '', models: [], hasThinking: false, hasWebSearch: false, hasImages: false, hasFiles: false },
        messages,
      }];
    }
  }

  // Fallback: single message
  return [{
    id: uid(),
    title,
    source: 'pdf',
    starred: false,
    createTime: now,
    modifyTime: now,
    messageCount: 1,
    metadata: { systemPrompt: '', models: [], hasThinking: false, hasWebSearch: false, hasImages: false, hasFiles: false },
    messages: [{
      id: uid(),
      text: text.trim(),
      sender: 'human',
      timestamp: now,
      model: '',
      thinkingSteps: [],
      thinkingStartTime: '',
      thinkingEndTime: '',
      metadata: { effort: '', mode: '', webSearchResults: 0 },
    }],
  }];
}

// ---------------------------------------------------------------------------
// Unified parseFile entry point
// ---------------------------------------------------------------------------

function parseFile(content, filename, type) {
  const ext = type || (filename ? filename.split('.').pop().toLowerCase() : '');

  if (ext === 'json') {
    let jsonData;
    if (typeof content === 'string') {
      try {
        jsonData = JSON.parse(content);
      } catch (e) {
        // Malformed JSON, treat as text
        return parseTextFile(content, filename);
      }
    } else {
      jsonData = content;
    }

    // Try raw Grok export: {conversations: [{conversation: {...}, responses: [...]}]}
    if (jsonData && typeof jsonData === 'object' && !Array.isArray(jsonData) && Array.isArray(jsonData.conversations)) {
      const firstConv = jsonData.conversations[0];
      if (firstConv && ('conversation' in firstConv || 'responses' in firstConv)) {
        return parseRawGrokExport(jsonData);
      }
    }

    // Try pre-processed Grok format: array of objects with conversationId and messages
    if (Array.isArray(jsonData) && jsonData.length > 0) {
      const first = jsonData[0];
      if (first && typeof first === 'object' && 'conversationId' in first && 'messages' in first) {
        return parseGrokJSON(jsonData);
      }
      // Grok index: conversationId but no messages
      if (first && typeof first === 'object' && 'conversationId' in first && !('messages' in first)) {
        return parseGrokIndex(jsonData);
      }
    }

    // Try generic (covers ChatGPT, Claude, and other formats)
    const generic = parseGenericJSON(jsonData);
    if (generic.length > 0) return generic;

    // Last resort: stringify and treat as text
    return parseTextFile(JSON.stringify(jsonData, null, 2), filename);
  }

  if (ext === 'md' || ext === 'markdown') {
    const text = typeof content === 'string' ? content : String(content);
    return parseMarkdownFile(text, filename);
  }

  if (ext === 'pdf') {
    const text = typeof content === 'string' ? content : String(content);
    return parsePDFText(text, filename);
  }

  // Default: text
  const text = typeof content === 'string' ? content : String(content);
  return parseTextFile(text, filename);
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  parseFile,
  parseGrokJSON,
  parseGrokIndex,
  parseRawGrokExport,
  parseGenericJSON,
  parseTextFile,
  parseMarkdownFile,
  parsePDFText,
};
