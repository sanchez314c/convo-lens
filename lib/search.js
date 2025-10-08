'use strict';

const SNIPPET_RADIUS = 80;

class SearchIndex {
  constructor() {
    this._conversations = new Map();       // id -> conversation
    this._searchEntries = [];              // flat array of {convId, msgIndex, textLower, sender, timestamp}
    this._titleIndex = [];                 // {convId, titleLower}
    this._stats = null;                    // cached stats, invalidated on add/clear
  }

  // ---------------------------------------------------------------------------
  // Add conversations to the index
  // ---------------------------------------------------------------------------

  addConversations(conversations) {
    if (!Array.isArray(conversations)) return;

    for (let c = 0; c < conversations.length; c++) {
      const conv = conversations[c];
      if (!conv || !conv.id) continue;

      this._conversations.set(conv.id, conv);
      this._titleIndex.push({
        convId: conv.id,
        titleLower: (conv.title || '').toLowerCase(),
      });

      const messages = conv.messages || [];
      for (let m = 0; m < messages.length; m++) {
        const msg = messages[m];
        const text = msg && msg.text ? msg.text : '';
        this._searchEntries.push({
          convId: conv.id,
          msgIndex: m,
          textLower: text.toLowerCase(),
          sender: msg ? msg.sender || '' : '',
          timestamp: msg ? msg.timestamp || '' : '',
        });
      }
    }

    this._stats = null;
  }

  // ---------------------------------------------------------------------------
  // Full-text search
  // ---------------------------------------------------------------------------

  search(query, options) {
    const opts = options || {};
    const limit = opts.limit || 50;
    const offset = opts.offset || 0;
    const sourceFilter = opts.source || null;
    const dateFrom = opts.dateFrom ? new Date(opts.dateFrom).getTime() : 0;
    const dateTo = opts.dateTo ? new Date(opts.dateTo).getTime() : Infinity;

    if (!query || !query.trim()) {
      return { results: [], total: 0 };
    }

    const queryLower = query.toLowerCase();
    const terms = queryLower.split(/\s+/).filter(Boolean);
    if (terms.length === 0) {
      return { results: [], total: 0 };
    }

    // Collect matches grouped by conversation ID
    // matchMap: convId -> [{msgIndex, snippet, sender}]
    const matchMap = new Map();

    // Search message text
    for (let i = 0; i < this._searchEntries.length; i++) {
      const entry = this._searchEntries[i];
      let allMatch = true;
      let firstPos = -1;

      for (let t = 0; t < terms.length; t++) {
        const pos = entry.textLower.indexOf(terms[t]);
        if (pos === -1) {
          allMatch = false;
          break;
        }
        if (firstPos === -1 || pos < firstPos) firstPos = pos;
      }

      if (!allMatch) continue;

      // Build snippet around first match position
      const conv = this._conversations.get(entry.convId);
      if (!conv) continue;

      const rawText = conv.messages[entry.msgIndex] ? conv.messages[entry.msgIndex].text || '' : '';
      const snippet = this._buildSnippet(rawText, firstPos, terms);

      if (!matchMap.has(entry.convId)) {
        matchMap.set(entry.convId, []);
      }
      matchMap.get(entry.convId).push({
        messageIndex: entry.msgIndex,
        snippet,
        sender: entry.sender,
      });
    }

    // Search conversation titles
    for (let i = 0; i < this._titleIndex.length; i++) {
      const entry = this._titleIndex[i];
      let allMatch = true;

      for (let t = 0; t < terms.length; t++) {
        if (entry.titleLower.indexOf(terms[t]) === -1) {
          allMatch = false;
          break;
        }
      }

      if (allMatch && !matchMap.has(entry.convId)) {
        const conv = this._conversations.get(entry.convId);
        if (conv) {
          matchMap.set(entry.convId, [{
            messageIndex: -1,
            snippet: this._highlightTerms(conv.title || '', terms),
            sender: 'title',
          }]);
        }
      }
    }

    // Build results array, apply filters
    const rawResults = [];
    for (const [convId, matches] of matchMap) {
      const conv = this._conversations.get(convId);
      if (!conv) continue;

      // Source filter
      if (sourceFilter && conv.source !== sourceFilter) continue;

      // Date filter
      const convTime = new Date(conv.createTime).getTime();
      if (convTime < dateFrom || convTime > dateTo) continue;

      rawResults.push({
        conversation: this._stripMessages(conv),
        matches,
        _matchCount: matches.length,
        _convTime: convTime,
      });
    }

    // Sort: more matches first, then newest first
    rawResults.sort((a, b) => {
      if (b._matchCount !== a._matchCount) return b._matchCount - a._matchCount;
      return b._convTime - a._convTime;
    });

    const total = rawResults.length;

    // Paginate
    const paged = rawResults.slice(offset, offset + limit);

    // Clean internal sort keys from output
    const results = paged.map((r) => ({
      conversation: r.conversation,
      matches: r.matches,
    }));

    return { results, total };
  }

  // ---------------------------------------------------------------------------
  // Get all conversations (sidebar list)
  // ---------------------------------------------------------------------------

  getAll(options) {
    const opts = options || {};
    const sort = opts.sort || 'newest';
    const sourceFilter = opts.source || null;

    let convs = [];
    for (const conv of this._conversations.values()) {
      if (sourceFilter && conv.source !== sourceFilter) continue;
      convs.push(this._stripMessages(conv));
    }

    switch (sort) {
      case 'oldest':
        convs.sort((a, b) => new Date(a.createTime).getTime() - new Date(b.createTime).getTime());
        break;
      case 'most-messages':
        convs.sort((a, b) => b.messageCount - a.messageCount);
        break;
      case 'title-az':
        convs.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
        break;
      case 'newest':
      default:
        convs.sort((a, b) => new Date(b.createTime).getTime() - new Date(a.createTime).getTime());
        break;
    }

    return convs;
  }

  // ---------------------------------------------------------------------------
  // Get single conversation by ID
  // ---------------------------------------------------------------------------

  getById(id) {
    return this._conversations.get(id) || null;
  }

  // ---------------------------------------------------------------------------
  // Statistics
  // ---------------------------------------------------------------------------

  getStats() {
    if (this._stats) return this._stats;

    const sources = {};
    const models = {};
    let totalMessages = 0;
    let earliest = Infinity;
    let latest = -Infinity;

    for (const conv of this._conversations.values()) {
      // Source counts
      sources[conv.source] = (sources[conv.source] || 0) + 1;

      // Message count
      totalMessages += conv.messageCount || 0;

      // Date range
      const ct = new Date(conv.createTime).getTime();
      if (!isNaN(ct)) {
        if (ct < earliest) earliest = ct;
        if (ct > latest) latest = ct;
      }

      // Model counts
      const convModels = (conv.metadata && conv.metadata.models) || [];
      for (let i = 0; i < convModels.length; i++) {
        const m = convModels[i];
        if (m) models[m] = (models[m] || 0) + 1;
      }
    }

    this._stats = {
      totalConversations: this._conversations.size,
      totalMessages,
      sources,
      models,
      dateRange: {
        from: earliest === Infinity ? null : new Date(earliest).toISOString(),
        to: latest === -Infinity ? null : new Date(latest).toISOString(),
      },
    };

    return this._stats;
  }

  // ---------------------------------------------------------------------------
  // Clear all data
  // ---------------------------------------------------------------------------

  clear() {
    this._conversations.clear();
    this._searchEntries.length = 0;
    this._titleIndex.length = 0;
    this._stats = null;
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  _stripMessages(conv) {
    return {
      id: conv.id,
      title: conv.title,
      source: conv.source,
      starred: conv.starred,
      createTime: conv.createTime,
      modifyTime: conv.modifyTime,
      messageCount: conv.messageCount,
      metadata: conv.metadata,
    };
  }

  _buildSnippet(rawText, matchPos, terms) {
    const start = Math.max(0, matchPos - SNIPPET_RADIUS);
    const end = Math.min(rawText.length, matchPos + SNIPPET_RADIUS + terms[0].length);

    let snippet = rawText.slice(start, end);
    if (start > 0) snippet = '...' + snippet;
    if (end < rawText.length) snippet = snippet + '...';

    return this._highlightTerms(snippet, terms);
  }

  _highlightTerms(text, terms) {
    // Build a single regex that matches any of the terms (case insensitive)
    // Escape special regex characters in terms
    const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const regex = new RegExp('(' + escaped.join('|') + ')', 'gi');
    return text.replace(regex, '<mark>$1</mark>');
  }
}

module.exports = SearchIndex;
