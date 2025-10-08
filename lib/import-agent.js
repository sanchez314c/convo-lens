'use strict';

const crypto = require('crypto');

// ---------------------------------------------------------------------------
// ImportAgent — AI-powered background analysis pipeline for imported
// conversations. Runs in the Electron main process, feeding conversation
// data to the configured AIClient and persisting results via ConvoLensDB.
// ---------------------------------------------------------------------------

const SCHEMA_DETECT_SYSTEM = [
  'You are a JSON schema analyst that identifies conversation data structures.',
  'You will be given a sample of a JSON file containing AI chat conversations.',
  'Your job is to identify the JSON paths to conversations, messages, and key fields.',
  'Respond with JSON only. No other text.',
].join(' ');

const STRUCTURE_SYSTEM = [
  'You are a conversation data analyst.',
  'Analyze the conversation structure and respond with JSON only.',
  'Do not include any text outside the JSON.',
].join(' ');

const SUMMARY_SYSTEM = [
  'Summarize conversations in 2-3 concise sentences.',
  'Be specific about what was discussed, key questions asked, and any conclusions reached.',
  'Respond with plain text only.',
].join(' ');

const CATEGORY_SYSTEM = 'Classify this conversation into 1-3 categories. Respond with JSON only.';

const DUPLICATE_SYSTEM = 'Compare two conversations and determine if they are duplicates. Respond with JSON only.';

const VALID_CATEGORIES = [
  'coding', 'debugging', 'architecture', 'devops', 'data-science',
  'creative-writing', 'research', 'general-knowledge', 'math', 'science',
  'personal', 'business', 'education', 'image-generation', 'system-admin',
  'other',
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function truncate(str, maxLen) {
  if (!str) return '';
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen) + '...';
}

function tryParseJSON(raw) {
  if (!raw || typeof raw !== 'string') return null;
  // Strip markdown code fences if present
  let cleaned = raw.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch (_) {
    // Attempt to extract the first JSON object from the response
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch (_e) {
        return null;
      }
    }
    return null;
  }
}

function sampleMessages(messages, maxSamples, charLimit) {
  if (!messages || messages.length === 0) return [];
  if (messages.length <= maxSamples) {
    return messages.map((m) => ({
      sender: m.sender || 'unknown',
      text: truncate(m.text, charLimit),
    }));
  }

  const sampled = [];
  // First 2
  sampled.push(messages[0], messages[1]);
  // Last 2
  sampled.push(messages[messages.length - 2], messages[messages.length - 1]);

  // 3 evenly-spaced from the middle
  const middleStart = 2;
  const middleEnd = messages.length - 2;
  const middleCount = middleEnd - middleStart;
  if (middleCount > 0) {
    const step = middleCount / 4; // 3 samples at 1/4, 2/4, 3/4
    for (let i = 1; i <= 3; i++) {
      const idx = middleStart + Math.floor(step * i);
      if (idx < middleEnd) {
        sampled.push(messages[idx]);
      }
    }
  }

  return sampled.map((m) => ({
    sender: m.sender || 'unknown',
    text: truncate(m.text, charLimit),
  }));
}

function firstHumanMessage(messages, charLimit) {
  if (!messages) return '';
  for (let i = 0; i < messages.length; i++) {
    if (messages[i] && messages[i].sender === 'human' && messages[i].text) {
      return truncate(messages[i].text, charLimit);
    }
  }
  return '';
}

// ---------------------------------------------------------------------------
// ImportAgent
// ---------------------------------------------------------------------------

class ImportAgent {
  constructor(db, aiClient, options) {
    const opts = options || {};
    this._db = db;
    this._ai = aiClient;
    this._queue = [];
    this._processing = false;
    this._enabled = opts.enabled !== false;
    this._concurrency = 5;
    this._onProgress = opts.onProgress || null;
    this._onComplete = opts.onComplete || null;
    this._onError = opts.onError || null;
    this._mappingCache = null; // Cached mapping for batch imports
  }

  /**
   * Cache a mapping for reuse across files in a batch.
   * Call clearMappingCache() when batch is done.
   */
  setCachedMapping(mapping) { this._mappingCache = mapping; }
  clearMappingCache() { this._mappingCache = null; }

  // -------------------------------------------------------------------------
  // AI-Driven Schema Detection (runs BEFORE parsing)
  // -------------------------------------------------------------------------

  /**
   * Analyze any file content to detect its structure and extract conversations.
   * For JSON: sends a structural sample to AI which returns field mappings.
   * For text/md/pdf: sends a text sample to AI which identifies conversation boundaries.
   *
   * @param {object|Array|string} content - Parsed JSON object/array OR raw text string
   * @param {string} filename - Original filename for context
   * @returns {Promise<Array>} Array of normalized conversation objects ready for DB insertion
   */
  async detectAndExtract(content, filename) {
    // Route based on content type
    if (typeof content === 'string') {
      return this._detectAndExtractText(content, filename);
    }
    return this._detectAndExtractJSON(content, filename);
  }

  /**
   * AI-driven JSON structure detection and extraction.
   * Uses cached mapping if available (for batch imports of same-format files).
   */
  async _detectAndExtractJSON(jsonData, filename) {
    let mapping = this._mappingCache;

    if (!mapping) {
      const sample = this._buildStructureSample(jsonData);

      const userPrompt = [
        'I have a JSON file called "' + (filename || 'unknown.json') + '" with AI chat conversations.',
        'Here is a truncated sample showing the structure:',
        '',
        JSON.stringify(sample, null, 2),
        '',
        'I need you to tell me the KEY NAMES (not JSONPath, just plain key names) to navigate this structure.',
        'Return ONLY a JSON object with these exact fields, nothing else:',
        '',
        '{"conversations_path":"KEY at root level holding the array of conversations, or empty string if root is the array","conversation_wrapper":"KEY inside each array item that wraps conversation metadata, or empty string if metadata is directly on the item","messages_path":"KEY inside each array item holding the messages/responses array","message_wrapper":"KEY inside each message that wraps the actual message data, or empty string if data is directly on the message","fields":{"conv_id":"KEY for conversation ID","conv_title":"KEY for conversation title","conv_created":"KEY for conversation creation timestamp","conv_starred":"KEY for starred/favorite boolean","msg_id":"KEY for message ID","msg_text":"KEY for message text content","msg_sender":"KEY for who sent the message","msg_timestamp":"KEY for message timestamp","msg_model":"KEY for AI model name"},"timestamp_format":"iso or unix_seconds or unix_ms or mongo_numberlong","sender_values":{"human":["list","of","values","meaning","human"],"assistant":["list","of","values","meaning","assistant"]}}',
        '',
        'IMPORTANT: Use simple key names like "id", "title", "message" - NOT JSONPath like "$.conversations[*].id".',
        'For nested keys within the unwrapped object, use dots: e.g. if after unwrapping the conversation wrapper, the id is at obj.id, just write "id".',
        'The wrapper fields handle the nesting - field paths are relative to the UNWRAPPED object.',
      ].join('\n');

      const response = await this._ai.complete(userPrompt, {
        systemPrompt: SCHEMA_DETECT_SYSTEM,
        jsonMode: true,
        maxTokens: 512,
        temperature: 0.1,
      });

      mapping = tryParseJSON(response);
      if (!mapping || !mapping.fields) {
        console.error('[ImportAgent] AI schema detection returned invalid mapping');
        return null;
      }

      console.log('[ImportAgent] AI detected format:', mapping.format, '| Caching mapping for batch reuse');
      this._mappingCache = mapping;
    } else {
      console.log('[ImportAgent] Using cached mapping for', filename);
    }

    return this._applyMapping(jsonData, mapping);
  }

  /**
   * AI-driven text/markdown/PDF conversation extraction.
   * Sends a sample of the text to the AI which identifies conversation
   * boundaries, sender labels, and message structure.
   */
  async _detectAndExtractText(text, filename) {
    if (!text || !text.trim()) return null;

    // Send first ~4000 chars as sample
    const sampleText = text.length > 4000 ? text.slice(0, 4000) + '\n...[truncated, ' + text.length + ' chars total]' : text;
    const ext = filename ? filename.split('.').pop().toLowerCase() : 'txt';

    const userPrompt = [
      'Analyze this ' + ext.toUpperCase() + ' file named "' + (filename || 'unknown') + '".',
      'It may contain one or more AI chat conversations.',
      '',
      'Here is a sample of the content:',
      '```',
      sampleText,
      '```',
      '',
      'Identify how conversations and messages are structured in this text. Respond with JSON:',
      '{',
      '  "has_conversations": true,',
      '  "separator_pattern": "regex pattern that separates conversations (or empty if single conversation)",',
      '  "sender_patterns": {',
      '    "human": "regex that identifies a human/user message start",',
      '    "assistant": "regex that identifies an AI/assistant message start"',
      '  },',
      '  "title_extraction": "regex to extract a title (or empty to use filename)"',
      '}',
    ].join('\n');

    const response = await this._ai.complete(userPrompt, {
      systemPrompt: SCHEMA_DETECT_SYSTEM,
      jsonMode: true,
      maxTokens: 256,
      temperature: 0.1,
    });

    const detection = tryParseJSON(response);
    if (!detection || !detection.sender_patterns) {
      console.error('[ImportAgent] AI text detection returned invalid result');
      return null;
    }

    return this._applyTextMapping(text, detection, filename);
  }

  /**
   * Apply AI-detected text patterns to extract conversations from plain text.
   */
  _applyTextMapping(text, detection, filename) {
    const title = filename ? filename.replace(/\.[^.]+$/, '') : 'Untitled';
    const now = new Date().toISOString();

    // Build sender regex
    let humanRe, assistantRe;
    try {
      humanRe = detection.sender_patterns.human ? new RegExp(detection.sender_patterns.human, 'im') : null;
      assistantRe = detection.sender_patterns.assistant ? new RegExp(detection.sender_patterns.assistant, 'im') : null;
    } catch (_) {
      console.error('[ImportAgent] Invalid regex from AI text detection');
      return null;
    }

    if (!humanRe && !assistantRe) {
      // No conversation structure detected - store as single message
      return [{
        id: crypto.randomUUID(),
        title,
        source: 'text',
        starred: false,
        createTime: now,
        modifyTime: now,
        messageCount: 1,
        metadata: { systemPrompt: '', models: [], hasThinking: false, hasWebSearch: false, hasImages: false, hasFiles: false },
        messages: [{
          id: crypto.randomUUID(),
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

    // Split text into messages by sender labels
    const combined = [];
    if (humanRe) combined.push({ re: humanRe, sender: 'human' });
    if (assistantRe) combined.push({ re: assistantRe, sender: 'assistant' });

    // Build a combined regex to find all sender boundaries
    const lines = text.split('\n');
    const messages = [];
    let currentSender = null;
    let currentLines = [];

    for (const line of lines) {
      let matched = false;
      for (const { re, sender } of combined) {
        if (re.test(line)) {
          if (currentSender !== null && currentLines.length > 0) {
            messages.push({ sender: currentSender, text: currentLines.join('\n').trim() });
          }
          currentSender = sender;
          const cleaned = line.replace(re, '').trim();
          currentLines = cleaned ? [cleaned] : [];
          matched = true;
          break;
        }
      }
      if (!matched) {
        currentLines.push(line);
      }
    }
    if (currentSender !== null && currentLines.length > 0) {
      messages.push({ sender: currentSender, text: currentLines.join('\n').trim() });
    }

    if (messages.length === 0) return null;

    // Try title extraction
    let extractedTitle = title;
    if (detection.title_extraction) {
      try {
        const titleMatch = text.match(new RegExp(detection.title_extraction));
        if (titleMatch && titleMatch[1]) extractedTitle = titleMatch[1].trim();
      } catch (_) {}
    }

    return [{
      id: crypto.randomUUID(),
      title: extractedTitle,
      source: 'text',
      starred: false,
      createTime: now,
      modifyTime: now,
      messageCount: messages.length,
      metadata: { systemPrompt: '', models: [], hasThinking: false, hasWebSearch: false, hasImages: false, hasFiles: false },
      messages: messages.map(m => ({
        id: crypto.randomUUID(),
        text: m.text,
        sender: m.sender,
        timestamp: now,
        model: '',
        thinkingSteps: [],
        thinkingStartTime: '',
        thinkingEndTime: '',
        metadata: { effort: '', mode: '', webSearchResults: 0 },
      })),
    }];
  }

  /**
   * Build a compact structural sample from the JSON data.
   * Shows the full field structure (keys and types) with truncated values,
   * deep enough for the AI to see message/response field names.
   */
  _buildStructureSample(data) {
    return this._truncateForSample(data, 0, 6);
  }

  _truncateForSample(val, depth, maxDepth) {
    if (depth > maxDepth) return '...';

    if (val === null || val === undefined) return val;
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return val;
    if (typeof val === 'string') {
      return val.length > 100 ? val.slice(0, 100) + '...[' + val.length + ' chars]' : val;
    }

    if (Array.isArray(val)) {
      if (val.length === 0) return [];
      // Show first item in full detail, second item abbreviated, then count
      const items = [];
      items.push(this._truncateForSample(val[0], depth + 1, maxDepth));
      if (val.length > 1) {
        items.push('...(' + val.length + ' total items)');
      }
      return items;
    }

    if (typeof val === 'object') {
      const out = {};
      const keys = Object.keys(val);
      for (const k of keys) {
        out[k] = this._truncateForSample(val[k], depth + 1, maxDepth);
      }
      return out;
    }

    return val;
  }

  /**
   * Apply an AI-generated field mapping to extract conversations from raw JSON.
   */
  _applyMapping(jsonData, mapping) {
    const conversations = [];

    // Get the conversations - could be array, object-map, or single item
    let convArray;
    if (mapping.conversations_path) {
      convArray = this._getByPath(jsonData, mapping.conversations_path);
    } else if (Array.isArray(jsonData)) {
      convArray = jsonData;
    } else {
      convArray = [jsonData];
    }
    convArray = this._toArray(convArray);

    const senderMap = mapping.sender_values || {};
    const humanValues = new Set((senderMap.human || ['human', 'user']).map(s => s.toLowerCase()));
    const systemValues = new Set((senderMap.system || ['system']).map(s => s.toLowerCase()));

    for (const rawConv of convArray) {
      if (!rawConv || typeof rawConv !== 'object') continue;

      // Unwrap conversation metadata if needed
      const convObj = mapping.conversation_wrapper
        ? rawConv[mapping.conversation_wrapper] || rawConv
        : rawConv;

      const f = mapping.fields;

      // Get messages - could be array or object-map (UUID-keyed)
      let rawMessages = this._getByPath(rawConv, mapping.messages_path);
      rawMessages = this._toArray(rawMessages);
      if (rawMessages.length === 0) continue;

      const messages = [];
      const modelsUsed = new Set();

      for (const rawMsg of rawMessages) {
        if (!rawMsg || typeof rawMsg !== 'object') continue;

        // Unwrap message if needed
        const msgObj = mapping.message_wrapper
          ? rawMsg[mapping.message_wrapper] || rawMsg
          : rawMsg;

        let text = String(this._getByPath(msgObj, f.msg_text) || '');

        // Fallback: try common nested text locations if primary is empty
        if (!text.trim()) {
          text = this._extractTextFallback(msgObj);
        }
        if (!text.trim()) continue;

        const model = String(this._getByPath(msgObj, f.msg_model) || '');
        if (model) modelsUsed.add(model);

        // Normalize sender
        const rawSender = String(this._getByPath(msgObj, f.msg_sender) || 'assistant').toLowerCase();
        let sender = 'assistant';
        if (humanValues.has(rawSender)) sender = 'human';
        else if (systemValues.has(rawSender)) sender = 'system';

        // Parse timestamp
        let timestamp;
        const rawTs = this._getByPath(msgObj, f.msg_timestamp);
        timestamp = this._parseTimestamp(rawTs, mapping.timestamp_format);

        messages.push({
          id: crypto.randomUUID(),
          text,
          sender,
          timestamp,
          model,
          thinkingSteps: [],
          thinkingStartTime: '',
          thinkingEndTime: '',
          metadata: { effort: '', mode: '', webSearchResults: 0 },
        });
      }

      if (messages.length === 0) continue;

      const convId = crypto.randomUUID();
      const title = String(this._getByPath(convObj, f.conv_title) || 'Untitled');
      const createTime = this._parseTimestamp(
        this._getByPath(convObj, f.conv_created),
        mapping.timestamp_format
      );
      const starred = !!(this._getByPath(convObj, f.conv_starred));

      conversations.push({
        id: convId,
        title: title || 'Untitled',
        source: (mapping.format || 'generic').replace(/-raw|-processed/, ''),
        starred,
        createTime,
        modifyTime: createTime,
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

    console.log('[ImportAgent] Extracted', conversations.length, 'conversations via AI mapping');
    return conversations.length > 0 ? conversations : null;
  }

  /**
   * Try common fallback paths to find message text content.
   * Handles Anthropic (content[].text), OpenAI (content.parts[]),
   * and other nested text structures.
   */
  _extractTextFallback(obj) {
    if (!obj || typeof obj !== 'object') return '';

    // Anthropic: content: [{type: "text", text: "..."}]
    if (Array.isArray(obj.content)) {
      const parts = obj.content
        .map(c => {
          if (typeof c === 'string') return c;
          if (c && typeof c === 'object' && c.text) return c.text;
          if (c && typeof c === 'object' && c.value) return c.value;
          return '';
        })
        .filter(Boolean);
      if (parts.length > 0) return parts.join('\n');
    }

    // OpenAI: content.parts: ["text"]
    if (obj.content && typeof obj.content === 'object' && Array.isArray(obj.content.parts)) {
      const parts = obj.content.parts
        .map(p => typeof p === 'string' ? p : (p && p.text ? p.text : ''))
        .filter(Boolean);
      if (parts.length > 0) return parts.join('\n');
    }

    // String content field
    if (typeof obj.content === 'string' && obj.content.trim()) {
      return obj.content;
    }

    // body, value, msg fields
    for (const key of ['body', 'value', 'msg', 'message_text']) {
      if (typeof obj[key] === 'string' && obj[key].trim()) return obj[key];
    }

    return '';
  }

  /**
   * Convert any value to an array. Handles:
   * - Arrays (returned as-is)
   * - Objects (values extracted, sorted by timestamp if available)
   * - null/undefined (empty array)
   */
  _toArray(val) {
    if (!val) return [];
    if (Array.isArray(val)) return val;
    if (typeof val === 'object') {
      const arr = Object.values(val);
      // Sort by timestamp if messages have one
      if (arr.length > 0 && arr[0] && typeof arr[0] === 'object') {
        const tsKey = arr[0].timestamp || arr[0].create_time || arr[0].created_at;
        if (tsKey !== undefined) {
          const key = arr[0].timestamp !== undefined ? 'timestamp'
            : arr[0].create_time !== undefined ? 'create_time' : 'created_at';
          arr.sort((a, b) => {
            const ta = typeof a[key] === 'number' ? a[key] : new Date(a[key] || 0).getTime();
            const tb = typeof b[key] === 'number' ? b[key] : new Date(b[key] || 0).getTime();
            return ta - tb;
          });
        }
      }
      return arr;
    }
    return [val];
  }

  /**
   * Navigate a dot-separated path into an object.
   * e.g. _getByPath(obj, "conversation.title") -> obj.conversation.title
   */
  _getByPath(obj, dotPath) {
    if (!dotPath || !obj) return undefined;
    const parts = dotPath.split('.');
    let current = obj;
    for (const part of parts) {
      if (current === null || current === undefined || typeof current !== 'object') return undefined;
      current = current[part];
    }
    return current;
  }

  /**
   * Parse a timestamp value based on the detected format.
   */
  _parseTimestamp(val, format) {
    if (!val) return new Date().toISOString();

    if (format === 'mongo_numberlong') {
      // Handle {$date: {$numberLong: "..."}} or {$date: "..."}
      if (typeof val === 'object' && val.$date) {
        const inner = val.$date;
        const ms = inner.$numberLong ? Number(inner.$numberLong) : Number(inner);
        if (!isNaN(ms)) return new Date(ms).toISOString();
      }
    }

    if (format === 'unix_seconds' && typeof val === 'number') {
      return new Date(val * 1000).toISOString();
    }

    if (format === 'unix_ms' && typeof val === 'number') {
      return new Date(val).toISOString();
    }

    // Try standard parsing
    const d = new Date(typeof val === 'number' ? val * 1000 : val);
    return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  enqueue(conversationIds) {
    if (!Array.isArray(conversationIds)) {
      conversationIds = [conversationIds];
    }
    for (let i = 0; i < conversationIds.length; i++) {
      const id = conversationIds[i];
      if (id && this._queue.indexOf(id) === -1) {
        this._queue.push(id);
      }
    }
    if (!this._processing) {
      this._processQueue();
    }
  }

  async analyzeAll(batchSize) {
    const limit = batchSize || 50;
    const rows = await this._db.getUnanalyzedConversations(limit);
    if (!rows || rows.length === 0) return { analyzed: 0, failed: 0, duplicatesFound: 0 };

    const ids = rows.map((r) => r.id || r);
    this.enqueue(ids);

    // Return a promise that resolves when this batch finishes
    return new Promise((resolve) => {
      const prevOnComplete = this._onComplete;
      this._onComplete = (stats) => {
        this._onComplete = prevOnComplete;
        if (prevOnComplete) prevOnComplete(stats);
        resolve(stats);
      };
    });
  }

  pause() {
    this._enabled = false;
  }

  resume() {
    this._enabled = true;
    if (this._queue.length > 0 && !this._processing) {
      this._processQueue();
    }
  }

  isProcessing() {
    return this._processing;
  }

  getQueueLength() {
    return this._queue.length;
  }

  // -------------------------------------------------------------------------
  // Queue processor
  // -------------------------------------------------------------------------

  async _processQueue() {
    if (this._processing) return;
    this._processing = true;

    let analyzed = 0;
    let failed = 0;
    let duplicatesFound = 0;

    while (this._queue.length > 0 && this._enabled) {
      const batch = this._queue.splice(0, this._concurrency);
      const results = await Promise.allSettled(
        batch.map((id) => this._analyzeConversation(id))
      );

      for (let i = 0; i < results.length; i++) {
        if (results[i].status === 'fulfilled') {
          analyzed++;
          if (results[i].value && results[i].value.duplicatesFound) {
            duplicatesFound += results[i].value.duplicatesFound;
          }
        } else {
          failed++;
        }
      }
    }

    this._processing = false;
    const stats = { analyzed, failed, duplicatesFound };
    if (this._onComplete) {
      this._onComplete(stats);
    }
    return stats;
  }

  // -------------------------------------------------------------------------
  // Per-conversation analysis orchestrator
  // -------------------------------------------------------------------------

  async _analyzeConversation(conversationId) {
    let structure = null;
    let summary = null;
    let categories = null;
    let dupCount = 0;

    try {
      structure = await this.analyzeStructure(conversationId);
    } catch (err) {
      console.error('ImportAgent: structure analysis failed for', conversationId, err);
      if (this._onError) this._onError(conversationId, err);
    }

    try {
      summary = await this.generateSummary(conversationId);
    } catch (err) {
      console.error('ImportAgent: summary generation failed for', conversationId, err);
      if (this._onError) this._onError(conversationId, err);
    }

    try {
      categories = await this.detectCategories(conversationId, structure, summary);
    } catch (err) {
      console.error('ImportAgent: category detection failed for', conversationId, err);
      if (this._onError) this._onError(conversationId, err);
    }

    try {
      const dupResult = await this.checkNearDuplicates(conversationId);
      if (dupResult) dupCount = dupResult;
    } catch (err) {
      console.error('ImportAgent: duplicate check failed for', conversationId, err);
      if (this._onError) this._onError(conversationId, err);
    }

    if (this._onProgress) {
      this._onProgress(conversationId, 'complete', { structure, summary, categories });
    }

    return { duplicatesFound: dupCount };
  }

  // -------------------------------------------------------------------------
  // Step 1: Structure Analysis
  // -------------------------------------------------------------------------

  async analyzeStructure(conversationId) {
    const conv = await this._db.getConversation(conversationId);
    if (!conv) return null;

    const messages = conv.messages || [];
    const sampleCount = Math.min(3, messages.length);
    const msgLines = [];
    for (let i = 0; i < sampleCount; i++) {
      const m = messages[i];
      const sender = m.sender || 'unknown';
      const text = truncate(m.text || '', 200);
      msgLines.push('[' + sender + ']: ' + text);
    }

    const userPrompt = [
      'Analyze this conversation\'s structure:',
      '',
      'Title: "' + (conv.title || 'Untitled') + '"',
      'Source: ' + (conv.source || 'unknown'),
      'Message count: ' + (conv.messageCount || messages.length),
      '',
      'Messages:',
      msgLines.join('\n'),
      '',
      'Respond with exactly this JSON format:',
      '{"format": "chat|interview|debug|brainstorm|tutorial|qa|other", "topics": ["topic1", "topic2"], "language": "en", "technical_level": "basic|intermediate|advanced", "key_entities": ["entity1"]}',
    ].join('\n');

    const response = await this._ai.complete(userPrompt, {
      systemPrompt: STRUCTURE_SYSTEM,
      jsonMode: true,
      maxTokens: 256,
      temperature: 0.2,
    });

    const parsed = tryParseJSON(response);
    if (!parsed) {
      console.error('ImportAgent: unparseable structure response for', conversationId);
      return null;
    }

    const provider = this._ai.provider || '';
    const model = this._ai.model || '';
    await this._db.saveAIAnalysis(conversationId, 'structure', JSON.stringify(parsed), provider, model);
    return parsed;
  }

  // -------------------------------------------------------------------------
  // Step 2: Summary Generation
  // -------------------------------------------------------------------------

  async generateSummary(conversationId) {
    const conv = await this._db.getConversation(conversationId);
    if (!conv) return null;

    const messages = conv.messages || [];
    const sampled = sampleMessages(messages, 20, 300);

    const msgLines = sampled.map((m) => '[' + m.sender + ']: ' + m.text);

    const userPrompt = [
      'Summarize this conversation:',
      '',
      'Title: "' + (conv.title || 'Untitled') + '"',
      (conv.messageCount || messages.length) + ' messages, source: ' + (conv.source || 'unknown'),
      '',
      'Messages:',
      msgLines.join('\n'),
    ].join('\n');

    const response = await this._ai.complete(userPrompt, {
      systemPrompt: SUMMARY_SYSTEM,
      maxTokens: 256,
      temperature: 0.3,
    });

    if (!response) {
      console.error('ImportAgent: empty summary response for', conversationId);
      return null;
    }

    const result = { text: response.trim() };
    const provider = this._ai.provider || '';
    const model = this._ai.model || '';
    await this._db.saveAIAnalysis(conversationId, 'summary', JSON.stringify(result), provider, model);
    return result;
  }

  // -------------------------------------------------------------------------
  // Step 3: Category Detection
  // -------------------------------------------------------------------------

  async detectCategories(conversationId, structureResult, summaryResult) {
    const conv = await this._db.getConversation(conversationId);
    if (!conv) return null;

    let topics = 'unknown';
    if (structureResult && Array.isArray(structureResult.topics) && structureResult.topics.length > 0) {
      topics = structureResult.topics.join(', ');
    }

    let summaryText = '';
    if (summaryResult && summaryResult.text) {
      summaryText = summaryResult.text;
    } else {
      // Fall back to first message preview
      const messages = conv.messages || [];
      summaryText = firstHumanMessage(messages, 200) || truncate(conv.title || '', 200);
    }

    const userPrompt = [
      'Classify this conversation:',
      '',
      'Title: "' + (conv.title || 'Untitled') + '"',
      'Topics: ' + topics,
      'Summary: ' + summaryText,
      '',
      'Categories to choose from: ' + VALID_CATEGORIES.join(', '),
      '',
      'Respond: {"categories": ["cat1", "cat2"], "confidence": 0.85}',
    ].join('\n');

    const response = await this._ai.complete(userPrompt, {
      systemPrompt: CATEGORY_SYSTEM,
      jsonMode: true,
      maxTokens: 128,
      temperature: 0.2,
    });

    const parsed = tryParseJSON(response);
    if (!parsed) {
      console.error('ImportAgent: unparseable category response for', conversationId);
      return null;
    }

    const provider = this._ai.provider || '';
    const model = this._ai.model || '';
    await this._db.saveAIAnalysis(conversationId, 'categories', JSON.stringify(parsed), provider, model);
    return parsed;
  }

  // -------------------------------------------------------------------------
  // Step 4: Near-Duplicate Check
  // -------------------------------------------------------------------------

  async checkNearDuplicates(conversationId) {
    const conv = await this._db.getConversation(conversationId);
    if (!conv) return 0;

    const messages = conv.messages || [];
    const firstMsg = firstHumanMessage(messages, 100);
    if (!firstMsg) return 0;

    // Look for conversations with the same first human message (first 100 chars)
    const candidates = await this._db.findByContentHash(firstMsg);
    if (!candidates || candidates.length === 0) return 0;

    // Filter out self
    const others = candidates.filter((c) => {
      const otherId = c.id || c;
      return otherId !== conversationId;
    });

    if (others.length === 0) return 0;

    let duplicatesFound = 0;

    for (let i = 0; i < others.length; i++) {
      const other = others[i];
      const otherId = other.id || other;
      const otherConv = typeof other === 'object' && other.title ? other : await this._db.getConversation(otherId);
      if (!otherConv) continue;

      const otherMessages = otherConv.messages || [];
      const otherFirstMsg = firstHumanMessage(otherMessages, 200);

      const userPrompt = [
        'Are these conversations duplicates or very similar?',
        '',
        'Conversation A: "' + (conv.title || 'Untitled') + '" - First message: "' + truncate(firstMsg, 200) + '"',
        'Conversation B: "' + (otherConv.title || 'Untitled') + '" - First message: "' + (otherFirstMsg || '') + '"',
        '',
        'Respond: {"is_duplicate": true, "similarity": 0.95, "reason": "Same question asked with minor wording differences"}',
      ].join('\n');

      let response;
      try {
        response = await this._ai.complete(userPrompt, {
          systemPrompt: DUPLICATE_SYSTEM,
          jsonMode: true,
          maxTokens: 128,
          temperature: 0.2,
        });
      } catch (err) {
        console.error('ImportAgent: duplicate comparison failed for', conversationId, 'vs', otherId, err);
        continue;
      }

      const parsed = tryParseJSON(response);
      if (!parsed) continue;

      if (parsed.is_duplicate && typeof parsed.similarity === 'number' && parsed.similarity > 0.7) {
        await this._db.saveDuplicatePair(conversationId, otherId, 'near', parsed.similarity);
        duplicatesFound++;
      }
    }

    return duplicatesFound;
  }
}

module.exports = ImportAgent;
