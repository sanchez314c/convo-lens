'use strict';

// ---------------------------------------------------------------------------
// Historian Agent
// AI-powered conversational historian with tool-calling loop.
// Queries, synthesizes, and connects dots across all conversation data.
// Brain: Z.ai GLM-5Turbo | Embeddings: nomic-embed-text via ollama
// ---------------------------------------------------------------------------

const MAX_TOOL_ROUNDS = 10;
const HISTORIAN_MODEL = 'glm-5.1';
const HISTORIAN_PROVIDER = 'zai';

// ---------------------------------------------------------------------------
// Tool Definitions (OpenAI function-calling format)
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'search_text',
      description: 'Full-text search across all conversation messages and titles. Returns matching snippets grouped by conversation. Use for keyword/phrase searches.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search terms or phrase' },
          source: { type: 'string', description: 'Filter by source (e.g. "boltai", "claude-code", "opencode"). Optional.' },
          limit: { type: 'number', description: 'Max results (default 20)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_semantic',
      description: 'Semantic similarity search using vector embeddings. Finds conceptually related content even without exact keyword matches. Use when exploring themes, finding related discussions, or when text search returns no results.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Natural language query describing what you are looking for' },
          top_k: { type: 'number', description: 'Number of results (default 15)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_conversation',
      description: 'Read a full conversation by ID. Returns title, messages, metadata, analysis, and tags. Use to examine specific conversations found via search.',
      parameters: {
        type: 'object',
        properties: {
          conversation_id: { type: 'string', description: 'Conversation UUID' },
          include_messages: { type: 'boolean', description: 'Include full message text (default true). Set false for metadata only.' },
        },
        required: ['conversation_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_summary',
      description: 'Get the AI-generated summary and category analysis for a conversation. Faster than reading the full conversation when you just need the gist.',
      parameters: {
        type: 'object',
        properties: {
          conversation_id: { type: 'string', description: 'Conversation UUID' },
        },
        required: ['conversation_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'filter_by_date',
      description: 'Find conversations created within a date range. Returns conversation list sorted by date.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Start date (ISO 8601 or YYYY-MM-DD)' },
          to: { type: 'string', description: 'End date (ISO 8601 or YYYY-MM-DD)' },
          limit: { type: 'number', description: 'Max results (default 50)' },
        },
        required: ['from', 'to'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'filter_by_source',
      description: 'Find conversations by source platform, AI model, or provider.',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', description: 'Source name (e.g. "boltai", "claude-code", "opencode")' },
          model: { type: 'string', description: 'Model name filter (partial match)' },
          limit: { type: 'number', description: 'Max results (default 50)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_stats',
      description: 'Get overall database statistics: conversation count, message count, sources, models, date range, embedding count, insight count, open thread count.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_threads',
      description: 'List tracked idea threads. Threads track ideas, questions, or projects across conversations. Filter by status.',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['open', 'resolved', 'abandoned', 'evolved', 'all'], description: 'Filter by status (default "all")' },
          limit: { type: 'number', description: 'Max results (default 20)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'tag_conversation',
      description: 'Add or remove a tag on a conversation. Tags help organize and group conversations.',
      parameters: {
        type: 'object',
        properties: {
          conversation_id: { type: 'string', description: 'Conversation UUID' },
          tag: { type: 'string', description: 'Tag name (lowercase, no spaces)' },
          action: { type: 'string', enum: ['add', 'remove'], description: 'Add or remove the tag' },
        },
        required: ['conversation_id', 'tag', 'action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_thread',
      description: 'Start tracking an idea, question, or project as a thread. Use when you discover an unresolved idea or recurring theme in the user\'s conversations.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Thread title' },
          description: { type: 'string', description: 'What this thread is about and why it matters' },
          conversation_ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'Related conversation IDs',
          },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_thread',
      description: 'Update an existing thread. Change status, add conversation links, update description.',
      parameters: {
        type: 'object',
        properties: {
          thread_id: { type: 'number', description: 'Thread ID' },
          status: { type: 'string', enum: ['open', 'resolved', 'abandoned', 'evolved'], description: 'New status' },
          description: { type: 'string', description: 'Updated description' },
          add_conversation_ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'Additional conversation IDs to link',
          },
        },
        required: ['thread_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'star_conversation',
      description: 'Star or unstar a conversation.',
      parameters: {
        type: 'object',
        properties: {
          conversation_id: { type: 'string', description: 'Conversation UUID' },
          starred: { type: 'boolean', description: 'true to star, false to unstar' },
        },
        required: ['conversation_id', 'starred'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_tags',
      description: 'Get all tags with counts, or get tags for a specific conversation.',
      parameters: {
        type: 'object',
        properties: {
          conversation_id: { type: 'string', description: 'Optional: get tags for a specific conversation' },
        },
      },
    },
  },
];

// ---------------------------------------------------------------------------
// Historian Class
// ---------------------------------------------------------------------------

class Historian {
  constructor(db, aiClient, embeddingsPipeline, options = {}) {
    this._db = db;
    this._ai = aiClient;
    this._embeddings = embeddingsPipeline;
    this._model = options.model || HISTORIAN_MODEL;
    this._provider = options.provider || HISTORIAN_PROVIDER;
    this._maxRounds = options.maxToolRounds || MAX_TOOL_ROUNDS;
    this._session = []; // In-memory conversation history
    this._currentSessionId = null; // DB session id for persistence
    this._onToolCall = options.onToolCall || null;
    this._onResponse = options.onResponse || null;
  }

  // Set the active DB-persisted session (called from main.js IPC)
  setActiveSession(sessionId, messages) {
    this._currentSessionId = sessionId;
    this._session = Array.isArray(messages) ? messages.slice() : [];
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Send a query to the historian. Runs the full agent loop:
   * system prompt → user query → tool calls → synthesis → response.
   *
   * @param {string} query - User's question or request
   * @returns {object} {content, toolsUsed, citations}
   */
  async query(query) {
    // Add user message to session (in-memory + DB persistence)
    this._session.push({ role: 'user', content: query });
    if (this._currentSessionId && this._db.addChatSessionMessage) {
      try {
        this._db.addChatSessionMessage(this._currentSessionId, 'user', query, null, null);
      } catch (e) { console.error('[Historian] Failed to persist user msg:', e.message); }
    }

    // Build full message array
    const systemPrompt = await this._buildSystemPrompt();
    const messages = [
      { role: 'system', content: systemPrompt },
      ...this._session,
    ];

    let round = 0;
    const toolsUsed = [];

    while (round < this._maxRounds) {
      round++;

      const result = await this._ai.completeWithTools(messages, TOOLS, {
        model: this._model,
        provider: this._provider,
        temperature: 0.7,
      });

      // If the model returned content (final answer)
      if (result.finishReason === 'stop' || (result.content && result.toolCalls.length === 0)) {
        const response = result.content || '';
        this._session.push({ role: 'assistant', content: response });

        const citations = this._extractCitations(response);

        // Persist assistant response
        if (this._currentSessionId && this._db.addChatSessionMessage) {
          try {
            this._db.addChatSessionMessage(this._currentSessionId, 'assistant', response, toolsUsed, citations);
          } catch (e) { console.error('[Historian] Failed to persist assistant msg:', e.message); }
        }

        if (this._onResponse) this._onResponse({ content: response, toolsUsed, citations });

        return { content: response, toolsUsed, citations, rounds: round };
      }

      // If the model wants to call tools
      if (result.toolCalls.length > 0) {
        // Add assistant message with tool calls to history
        messages.push({
          role: 'assistant',
          content: result.content || null,
          tool_calls: result.toolCalls.map(tc => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: tc.arguments },
          })),
        });

        // Execute tool calls IN PARALLEL. Tool outputs reference their call via
        // tool_call_id, so order in the messages array doesn't matter to the model.
        const parsedCalls = result.toolCalls.map(tc => {
          let args;
          try { args = JSON.parse(tc.arguments || '{}'); }
          catch (_) { args = {}; }
          return { id: tc.id, name: tc.name, args };
        });

        for (const pc of parsedCalls) {
          if (this._onToolCall) this._onToolCall({ name: pc.name, args: pc.args, round });
          toolsUsed.push({ name: pc.name, args: pc.args });
        }

        const toolResults = await Promise.all(
          parsedCalls.map(pc =>
            Promise.resolve()
              .then(() => this._executeTool(pc.name, pc.args))
              .catch(err => ({ error: `Tool ${pc.name} failed: ${err.message}` }))
          )
        );

        for (let i = 0; i < parsedCalls.length; i++) {
          const pc = parsedCalls[i];
          const toolResult = toolResults[i];
          messages.push({
            role: 'tool',
            content: typeof toolResult === 'string' ? toolResult : JSON.stringify(toolResult),
            tool_call_id: pc.id,
          });
        }

        continue;
      }

      // No content and no tool calls — unexpected, break
      break;
    }

    // If we hit max rounds without a final answer
    const fallback = 'I searched through multiple rounds but ran out of steps. Here is what I found so far based on the tools I used.';
    this._session.push({ role: 'assistant', content: fallback });
    return { content: fallback, toolsUsed, citations: [], rounds: round };
  }

  /**
   * Clear the historian session (start fresh conversation).
   */
  clearSession() {
    this._session = [];
  }

  /**
   * Get the current session history.
   */
  getSession() {
    return this._session.slice();
  }

  /**
   * Set session from saved state (for persistence across app restarts).
   */
  setSession(session) {
    this._session = Array.isArray(session) ? session : [];
  }

  // -------------------------------------------------------------------------
  // System Prompt
  // -------------------------------------------------------------------------

  async _buildSystemPrompt() {
    const stats = this._db.getHistorianStats();
    const openThreads = stats.openThreadCount;

    return [
      'You are the Historian — an AI archivist and analyst with complete access to the user\'s conversation history.',
      '',
      `You have access to ${stats.conversationCount} conversations containing ${stats.messageCount} messages.`,
      stats.dateRange.from && stats.dateRange.to
        ? `The data spans from ${stats.dateRange.from.split('T')[0]} to ${stats.dateRange.to.split('T')[0]}.`
        : '',
      `Sources: ${stats.sources.join(', ') || 'none'}.`,
      `${stats.embeddingCount} semantic search vectors loaded.`,
      openThreads > 0 ? `${openThreads} open idea threads being tracked.` : '',
      '',
      'Your job:',
      '1. Answer questions about the user\'s conversation history with specific citations.',
      '2. Connect dots — find patterns, recurring themes, and relationships across conversations.',
      '3. Track ideas — when you discover unresolved ideas or questions, create threads to track them.',
      '4. Be specific — always cite conversations by title and date when referencing them.',
      '5. Use search_text for keyword searches and search_semantic for conceptual/thematic searches.',
      '6. Read full conversations (get_conversation) when you need deeper context beyond search snippets.',
      '',
      'QUERY DECOMPOSITION — READ CAREFULLY:',
      'When the user asks a multi-part question, do NOT fire a single broad search. Break the question into its distinct information needs and emit ALL the corresponding tool calls in your first assistant turn so they execute in parallel.',
      'Example: "Tell me about my background, my eBay listing tool project, how I mitigate AI code quality, and when I don\'t use AI" → emit 4 parallel tool_calls in one message: search_text("background bio self-description"), search_text("ebay listing tool"), search_semantic("AI code quality mitigation review process"), search_semantic("when not to use AI manual coding preference").',
      'Rule of thumb: one distinct sub-question = one tool call. Prefer 5-8 narrow parallel queries over 1-2 broad ones. Narrow queries return better snippets and the whole batch finishes in one round-trip.',
      'Use search_text for proper nouns, exact phrases, error messages, file paths. Use search_semantic for themes, preferences, opinions, "how do I think about X."',
      'After the parallel batch returns, synthesize. Only fire a follow-up round if a specific gap needs filling — do not re-search broadly.',
      '',
      'When citing conversations, use this format: **"Conversation Title"** (YYYY-MM-DD) [ID: uuid]',
      'The [ID: uuid] part lets the UI create clickable links to jump to that conversation.',
      '',
      'You have write access: you can tag conversations, star them, and create/update idea threads.',
      'Use these to help organize the user\'s knowledge base when appropriate.',
      '',
      'Be concise but thorough. The user values directness over verbosity.',
    ].filter(Boolean).join('\n');
  }

  // -------------------------------------------------------------------------
  // Tool Execution
  // -------------------------------------------------------------------------

  async _executeTool(name, args) {
    switch (name) {
      case 'search_text':
        return this._toolSearchText(args);
      case 'search_semantic':
        return this._toolSearchSemantic(args);
      case 'get_conversation':
        return this._toolGetConversation(args);
      case 'get_summary':
        return this._toolGetSummary(args);
      case 'filter_by_date':
        return this._toolFilterByDate(args);
      case 'filter_by_source':
        return this._toolFilterBySource(args);
      case 'get_stats':
        return this._toolGetStats();
      case 'get_threads':
        return this._toolGetThreads(args);
      case 'tag_conversation':
        return this._toolTagConversation(args);
      case 'create_thread':
        return this._toolCreateThread(args);
      case 'update_thread':
        return this._toolUpdateThread(args);
      case 'star_conversation':
        return this._toolStarConversation(args);
      case 'get_tags':
        return this._toolGetTags(args);
      default:
        return { error: `Unknown tool: ${name}` };
    }
  }

  // ── Read tools ────────────────────────────────────────────────

  _toolSearchText(args) {
    const result = this._db.search(args.query, {
      source: args.source || null,
      limit: args.limit || 20,
    });

    return {
      total: result.total,
      results: result.results.map(r => ({
        conversationId: r.conversation.id,
        title: r.conversation.title,
        source: r.conversation.source,
        date: r.conversation.created_at,
        messageCount: r.conversation.message_count,
        model: r.conversation.model,
        snippets: r.snippets.slice(0, 3).map(s => ({
          sender: s.sender,
          text: s.text,
        })),
      })),
    };
  }

  async _toolSearchSemantic(args) {
    if (!this._embeddings) {
      return { error: 'Semantic search not available (embeddings not initialized)' };
    }

    const results = await this._embeddings.search(args.query, args.top_k || 15);

    // Group by conversation and deduplicate
    const convMap = new Map();
    for (const r of results) {
      if (!convMap.has(r.conversationId)) {
        convMap.set(r.conversationId, {
          conversationId: r.conversationId,
          maxSimilarity: r.similarity,
          chunks: [],
        });
      }
      const entry = convMap.get(r.conversationId);
      if (r.similarity > entry.maxSimilarity) entry.maxSimilarity = r.similarity;
      entry.chunks.push({
        text: r.chunkText.slice(0, 300),
        similarity: Math.round(r.similarity * 1000) / 1000,
      });
    }

    // Sort by max similarity, enrich with conversation metadata
    const sorted = Array.from(convMap.values()).sort((a, b) => b.maxSimilarity - a.maxSimilarity);

    const enriched = [];
    for (const entry of sorted.slice(0, 10)) {
      const conv = this._db.getConversation(entry.conversationId);
      if (!conv) continue;
      enriched.push({
        conversationId: entry.conversationId,
        title: conv.title,
        source: conv.source,
        date: conv.created_at,
        similarity: entry.maxSimilarity,
        matchingChunks: entry.chunks.slice(0, 2),
      });
    }

    return { results: enriched };
  }

  _toolGetConversation(args) {
    const conv = this._db.getConversation(args.conversation_id);
    if (!conv) return { error: 'Conversation not found' };

    const tags = this._db.getTagsForConversation(args.conversation_id);

    const result = {
      id: conv.id,
      title: conv.title,
      source: conv.source,
      starred: conv.starred,
      date: conv.created_at,
      messageCount: conv.message_count,
      model: conv.model,
      tags,
      metadata: conv.metadata,
    };

    if (args.include_messages !== false) {
      // Truncate very long messages to keep context manageable
      result.messages = (conv.messages || []).map(m => ({
        sender: m.sender,
        text: m.text.length > 2000 ? m.text.slice(0, 2000) + '...[truncated]' : m.text,
        model: m.model || undefined,
        timestamp: m.timestamp,
      }));
    }

    return result;
  }

  _toolGetSummary(args) {
    const analysis = this._db.getAllAnalysis(args.conversation_id);
    if (!analysis || analysis.length === 0) return { error: 'No analysis available for this conversation' };

    const result = {};
    for (const a of analysis) {
      result[a.analysis_type] = a.result;
    }
    return result;
  }

  _toolFilterByDate(args) {
    const from = args.from;
    const to = args.to;
    const limit = args.limit || 50;

    const rows = this._db._db.prepare(`
      SELECT id, title, source, created_at, message_count, model
      FROM conversations
      WHERE created_at >= ? AND created_at <= ?
      ORDER BY created_at DESC
      LIMIT ?
    `).all(from, to + 'T23:59:59.999Z', limit);

    return {
      count: rows.length,
      conversations: rows.map(r => ({
        id: r.id,
        title: r.title,
        source: r.source,
        date: r.created_at,
        messageCount: r.message_count,
        model: r.model,
      })),
    };
  }

  _toolFilterBySource(args) {
    const limit = args.limit || 50;
    let sql = 'SELECT id, title, source, created_at, message_count, model FROM conversations WHERE 1=1';
    const params = [];

    if (args.source) {
      sql += ' AND source = ?';
      params.push(args.source);
    }
    if (args.model) {
      sql += ' AND model LIKE ?';
      params.push(`%${args.model}%`);
    }

    sql += ' ORDER BY created_at DESC LIMIT ?';
    params.push(limit);

    const rows = this._db._db.prepare(sql).all(...params);
    return {
      count: rows.length,
      conversations: rows.map(r => ({
        id: r.id,
        title: r.title,
        source: r.source,
        date: r.created_at,
        messageCount: r.message_count,
        model: r.model,
      })),
    };
  }

  _toolGetStats() {
    return this._db.getHistorianStats();
  }

  _toolGetThreads(args) {
    const status = args.status || 'all';
    const limit = args.limit || 20;

    if (status === 'all') {
      return { threads: this._db.getThreads(limit, 0) };
    }
    return { threads: this._db.getThreadsByStatus(status, limit) };
  }

  _toolGetTags(args) {
    if (args.conversation_id) {
      return { tags: this._db.getTagsForConversation(args.conversation_id) };
    }
    return { tags: this._db.getAllTags() };
  }

  // ── Write tools ───────────────────────────────────────────────

  _toolTagConversation(args) {
    if (args.action === 'add') {
      this._db.addTag(args.conversation_id, args.tag);
      return { ok: true, action: 'added', tag: args.tag };
    } else if (args.action === 'remove') {
      this._db.removeTag(args.conversation_id, args.tag);
      return { ok: true, action: 'removed', tag: args.tag };
    }
    return { error: 'Invalid action. Use "add" or "remove".' };
  }

  _toolCreateThread(args) {
    const result = this._db.insertThread(
      args.title,
      args.description || '',
      args.conversation_ids || [],
      null
    );
    return { ok: true, threadId: result.lastInsertRowid, title: args.title };
  }

  _toolUpdateThread(args) {
    const thread = this._db.getThread(args.thread_id);
    if (!thread) return { error: 'Thread not found' };

    const updates = {};
    if (args.status) updates.status = args.status;
    if (args.description) updates.description = args.description;

    if (args.add_conversation_ids && args.add_conversation_ids.length > 0) {
      const existing = thread.conversation_ids || [];
      const merged = [...new Set([...existing, ...args.add_conversation_ids])];
      updates.conversationIds = merged;
    }

    this._db.updateThread(args.thread_id, updates);
    return { ok: true, threadId: args.thread_id, updates };
  }

  _toolStarConversation(args) {
    this._db.toggleStar(args.conversation_id, args.starred);
    return { ok: true, starred: args.starred };
  }

  // -------------------------------------------------------------------------
  // Citation extraction
  // -------------------------------------------------------------------------

  /**
   * Extract conversation citations from the historian's response.
   * Looks for [ID: uuid] patterns.
   */
  _extractCitations(text) {
    if (!text) return [];
    const regex = /\[ID:\s*([a-f0-9-]+)\]/gi;
    const ids = new Set();
    let match;
    while ((match = regex.exec(text)) !== null) {
      ids.add(match[1]);
    }
    return Array.from(ids);
  }
}

module.exports = Historian;
