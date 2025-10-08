'use strict';

// ---------------------------------------------------------------------------
// Insight Engine
// Runs at medium aggressiveness: after each import + background scans.
// All analysis is local/heuristic — no external API calls.
// ---------------------------------------------------------------------------

const OPEN_THREAD_PATTERNS = [
  /\bi should\b/i,
  /\bwe should\b/i,
  /\bneed to\b/i,
  /\bwant to\b/i,
  /\btodo\b/i,
  /\bto-do\b/i,
  /\blet me think about\b/i,
  /\bi'll come back to\b/i,
  /\bI'll look into\b/i,
  /\bfollow up on\b/i,
  /\breminder to\b/i,
  /\bdon't forget\b/i,
  /\bfigure out\b/i,
  /\bstill need to\b/i,
  /\bnot sure yet\b/i,
  /\bopen question\b/i,
  /\bworth exploring\b/i,
  /\bcheck back\b/i,
  /\blook into this\b/i,
];

// Sentence-boundary extractor: grab the sentence containing a pattern match
const MAX_THREAD_TITLE_LEN = 120;
const MIN_WORD_OVERLAP_SCORE = 0.25;  // Jaccard threshold for topic clusters
const MIN_CLUSTER_SIZE = 2;
const RECENT_DAYS = 60;                // Conversations within 60 days are "recent"
const ABANDONED_SILENCE_DAYS = 90;    // No activity for 90+ days = potentially abandoned
const FULL_SCAN_DEFAULT_MAX = 100;

class InsightEngine {
  constructor(db, embeddingsPipeline, aiClient, options = {}) {
    this._db = db;
    this._embeddings = embeddingsPipeline; // Not used for insight analysis, reserved for future
    this._aiClient = aiClient;             // Not used: all analysis is local
    this._onInsight = options.onInsight || null;
    this._processing = false;
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Quick post-import scan. Runs open_thread and topic_cluster detection
   * on newly imported conversations only.
   * @param {string[]} newConvIds - IDs of just-imported conversations
   */
  async runPostImport(newConvIds) {
    if (this._processing) {
      console.log('[Insights] Already processing, skipping post-import scan');
      return { skipped: true };
    }
    if (!newConvIds || newConvIds.length === 0) return { skipped: true };

    this._processing = true;
    const results = { open_thread: 0, topic_cluster: 0, recurring_question: 0, errors: 0 };

    try {
      console.log(`[Insights] Post-import scan for ${newConvIds.length} conversations`);

      // Load full conversation objects for the new imports
      const convs = this._loadConversations(newConvIds);

      // 1. Open thread detection on new conversations
      for (const conv of convs) {
        try {
          const added = await this._detectOpenThreads([conv]);
          results.open_thread += added;
        } catch (err) {
          results.errors++;
          console.error('[Insights] open_thread error:', conv.id, err.message);
        }
      }

      // 2. Topic cluster: compare new conversations against the full list
      try {
        const allMeta = this._db.getConversationList({ limit: 500, sort: 'newest' });
        const added = await this._detectTopicClusters(convs, allMeta);
        results.topic_cluster += added;
      } catch (err) {
        results.errors++;
        console.error('[Insights] topic_cluster error:', err.message);
      }

      // 3. Recurring questions in new conversations (lightweight)
      try {
        const added = await this._detectRecurringQuestions(convs);
        results.recurring_question += added;
      } catch (err) {
        results.errors++;
        console.error('[Insights] recurring_question error:', err.message);
      }

    } finally {
      this._processing = false;
    }

    console.log('[Insights] Post-import complete:', results);
    return results;
  }

  /**
   * Full scan. Runs all insight types. Intended for scheduled / manual runs.
   * @param {object} options
   * @param {number} options.maxConversations - Cap on conversations to process (default 100)
   */
  async runFullScan(options = {}) {
    if (this._processing) {
      console.log('[Insights] Already processing, skipping full scan');
      return { skipped: true };
    }

    this._processing = true;
    const maxConvs = options.maxConversations || FULL_SCAN_DEFAULT_MAX;
    const results = {
      open_thread: 0,
      topic_cluster: 0,
      recurring_question: 0,
      cross_provider: 0,
      evolution: 0,
      abandoned: 0,
      errors: 0,
    };

    try {
      console.log(`[Insights] Full scan, max ${maxConvs} conversations`);

      const allMeta = this._db.getConversationList({ limit: maxConvs, sort: 'newest' });
      if (allMeta.length === 0) {
        console.log('[Insights] No conversations found');
        return results;
      }

      const allConvs = this._loadConversations(allMeta.map(c => c.id));

      // 1. Open threads
      try {
        results.open_thread = await this._detectOpenThreads(allConvs);
      } catch (err) {
        results.errors++;
        console.error('[Insights] open_thread full-scan error:', err.message);
      }

      // 2. Topic clusters
      try {
        results.topic_cluster = await this._detectTopicClusters(allConvs, allMeta);
      } catch (err) {
        results.errors++;
        console.error('[Insights] topic_cluster full-scan error:', err.message);
      }

      // 3. Recurring questions
      try {
        results.recurring_question = await this._detectRecurringQuestions(allConvs);
      } catch (err) {
        results.errors++;
        console.error('[Insights] recurring_question full-scan error:', err.message);
      }

      // 4. Cross-provider
      try {
        results.cross_provider = await this._detectCrossProvider(allMeta);
      } catch (err) {
        results.errors++;
        console.error('[Insights] cross_provider error:', err.message);
      }

      // 5. Evolution
      try {
        results.evolution = await this._detectEvolution(allMeta);
      } catch (err) {
        results.errors++;
        console.error('[Insights] evolution error:', err.message);
      }

      // 6. Abandoned
      try {
        results.abandoned = await this._detectAbandoned(allMeta);
      } catch (err) {
        results.errors++;
        console.error('[Insights] abandoned error:', err.message);
      }

    } finally {
      this._processing = false;
    }

    console.log('[Insights] Full scan complete:', results);
    return results;
  }

  isProcessing() {
    return this._processing;
  }

  /**
   * Returns count per insight type from DB (undismissed only).
   */
  getInsightCounts() {
    const types = ['open_thread', 'topic_cluster', 'recurring_question', 'cross_provider', 'evolution', 'abandoned'];
    const counts = {};
    for (const t of types) {
      const rows = this._db.getInsightsByType(t, 1000);
      counts[t] = rows.length;
    }
    return counts;
  }

  // ---------------------------------------------------------------------------
  // Detector: open_thread
  // ---------------------------------------------------------------------------

  /**
   * Scans conversation messages for unresolved ideas/tasks.
   * Creates both an insight and a thread for each detected item.
   * @param {object[]} convs - Full conversation objects with .messages
   * @returns {number} count of new insights inserted
   */
  async _detectOpenThreads(convs) {
    let inserted = 0;

    for (const conv of convs) {
      if (!conv || !conv.messages || conv.messages.length === 0) continue;

      // Only look at human messages — these are the user's own thoughts/intentions
      const humanMessages = conv.messages.filter(m => m.sender === 'human');

      for (const msg of humanMessages) {
        const text = (msg.text || '').trim();
        if (!text || text.length < 15) continue;

        for (const pattern of OPEN_THREAD_PATTERNS) {
          if (!pattern.test(text)) continue;

          // Extract the relevant sentence
          const snippet = this._extractSentenceContaining(text, pattern);
          if (!snippet || snippet.length < 15) continue;

          const title = this._truncate(snippet, MAX_THREAD_TITLE_LEN);

          // Dedup: is there already an open_thread insight with the same title?
          if (this._isDuplicateInsight('open_thread', title, [conv.id])) break;

          // Confidence: higher if multiple patterns match in the same message
          const matchCount = OPEN_THREAD_PATTERNS.filter(p => p.test(text)).length;
          const confidence = Math.min(0.5 + matchCount * 0.1, 0.95);

          // Summary for body: use AI analysis summary if available
          const summary = this._getConvSummary(conv.id);
          const body = summary
            ? `From "${conv.title}": ${summary}\n\nDetected idea: "${snippet}"`
            : `From "${conv.title}" (${this._formatDate(conv.created_at)}): "${snippet}"`;

          this._db.insertInsight(
            'open_thread',
            title,
            body,
            confidence,
            [conv.id],
            { conversationTitle: conv.title, snippet, source: conv.source }
          );

          // Also create a thread so the historian can track it
          this._db.insertThread(
            title,
            body,
            [conv.id],
            { detectedBy: 'insight_engine', source: conv.source, conversationTitle: conv.title }
          );

          inserted++;

          this._emitInsight('open_thread', title, conv.id);
          break; // One insight per message — avoid flooding from one message
        }
      }
    }

    return inserted;
  }

  // ---------------------------------------------------------------------------
  // Detector: topic_cluster
  // ---------------------------------------------------------------------------

  /**
   * Groups conversations that discuss the same topic using title word overlap
   * and AI summary text overlap when available.
   * @param {object[]} targetConvs - The conversations being checked (new or all)
   * @param {object[]} allMeta - Full conversation list metadata
   * @returns {number} count of new insights inserted
   */
  async _detectTopicClusters(targetConvs, allMeta) {
    let inserted = 0;

    // Build a topic fingerprint for every conversation in allMeta
    const fingerprints = new Map(); // convId -> {title, words: Set, summary}
    for (const meta of allMeta) {
      const words = this._titleWords(meta.title);
      const summary = this._getConvSummary(meta.id);
      const summaryWords = summary ? this._textWords(summary) : new Set();
      // Merge title + summary words into one fingerprint
      const combined = new Set([...words, ...summaryWords]);
      fingerprints.set(meta.id, { title: meta.title, words: combined, created_at: meta.created_at });
    }

    // For each target conversation, find similar ones
    for (const conv of targetConvs) {
      const fp = fingerprints.get(conv.id);
      if (!fp || fp.words.size === 0) continue;

      const similar = [];
      for (const [otherId, otherFp] of fingerprints) {
        if (otherId === conv.id) continue;
        const score = this._jaccardSimilarity(fp.words, otherFp.words);
        if (score >= MIN_WORD_OVERLAP_SCORE) {
          similar.push({ id: otherId, title: otherFp.title, score });
        }
      }

      if (similar.length < MIN_CLUSTER_SIZE - 1) continue; // Need at least 2 convs in cluster

      // Sort by score, take top 5
      similar.sort((a, b) => b.score - a.score);
      const top = similar.slice(0, 5);
      const clusterIds = [conv.id, ...top.map(s => s.id)];

      const topicLabel = this._extractClusterLabel(fp.words, top.map(s => {
        const f = fingerprints.get(s.id);
        return f ? f.words : new Set();
      }));

      const title = `Topic cluster: ${topicLabel}`;

      if (this._isDuplicateInsight('topic_cluster', title, clusterIds)) continue;

      const avgScore = top.reduce((sum, s) => sum + s.score, 0) / top.length;
      const confidence = Math.min(avgScore * 1.5, 0.9);

      const convTitles = [conv.title, ...top.map(s => s.title)];
      const body = `${clusterIds.length} conversations discuss "${topicLabel}":\n` +
        convTitles.map(t => `• ${t}`).join('\n');

      this._db.insertInsight(
        'topic_cluster',
        title,
        body,
        confidence,
        clusterIds,
        { topic: topicLabel, clusterSize: clusterIds.length }
      );

      inserted++;
      this._emitInsight('topic_cluster', title, conv.id);
    }

    return inserted;
  }

  // ---------------------------------------------------------------------------
  // Detector: recurring_question
  // ---------------------------------------------------------------------------

  /**
   * Finds questions that appear across multiple conversations.
   * Matches by normalized question text word overlap.
   * @param {object[]} convs - Conversations to check
   * @returns {number} count of new insights inserted
   */
  async _detectRecurringQuestions(convs) {
    let inserted = 0;

    // Extract all questions from the target conversations
    const questions = []; // {convId, convTitle, question, words}
    for (const conv of convs) {
      if (!conv.messages) continue;
      for (const msg of conv.messages) {
        if (msg.sender !== 'human') continue;
        const text = (msg.text || '').trim();
        const extracted = this._extractQuestions(text);
        for (const q of extracted) {
          const words = this._textWords(q);
          if (words.size >= 4) { // Skip trivial questions
            questions.push({ convId: conv.id, convTitle: conv.title, question: q, words });
          }
        }
      }
    }

    if (questions.length === 0) return 0;

    // Also pull existing questions from the DB to find cross-conversation recurrences
    // We use the existing open_thread and recurring_question insights as a proxy
    const existingRQ = this._db.getInsightsByType('recurring_question', 100);

    // Group similar questions together
    const clusters = this._clusterBySimilarity(questions, 0.35);

    for (const cluster of clusters) {
      if (cluster.length < 2) continue;

      // Make sure they come from at least 2 different conversations
      const uniqueConvIds = [...new Set(cluster.map(q => q.convId))];
      if (uniqueConvIds.length < 2) continue;

      const representative = cluster[0].question;
      const title = `Recurring: "${this._truncate(representative, 80)}"`;

      if (this._isDuplicateInsight('recurring_question', title, uniqueConvIds)) continue;

      // Check against existing insights too
      const alreadyExists = existingRQ.some(rq => {
        const overlap = uniqueConvIds.filter(id => rq.conversation_ids.includes(id));
        return overlap.length >= 2 && rq.title.startsWith('Recurring:');
      });
      if (alreadyExists) continue;

      const confidence = Math.min(0.4 + (uniqueConvIds.length * 0.1), 0.85);
      const convTitles = [...new Set(cluster.map(q => q.convTitle))].slice(0, 5);
      const body = `This question appears in ${uniqueConvIds.length} conversations:\n` +
        `"${representative}"\n\nSeen in:\n` +
        convTitles.map(t => `• ${t}`).join('\n');

      this._db.insertInsight(
        'recurring_question',
        title,
        body,
        confidence,
        uniqueConvIds,
        { questionCount: cluster.length, representative }
      );

      inserted++;
      this._emitInsight('recurring_question', title, uniqueConvIds[0]);
    }

    return inserted;
  }

  // ---------------------------------------------------------------------------
  // Detector: cross_provider
  // ---------------------------------------------------------------------------

  /**
   * Finds cases where the same topic was discussed with different AI models/sources.
   * @param {object[]} allMeta - Full conversation list metadata
   * @returns {number} count of new insights inserted
   */
  async _detectCrossProvider(allMeta) {
    let inserted = 0;

    // Group conversations by their topic fingerprint
    const fingerprints = new Map(); // convId -> {title, words, source, model, created_at}
    for (const meta of allMeta) {
      const words = this._titleWords(meta.title);
      if (words.size === 0) continue;
      fingerprints.set(meta.id, {
        title: meta.title,
        words,
        source: meta.source || 'unknown',
        model: meta.model || 'unknown',
        created_at: meta.created_at,
      });
    }

    const processed = new Set(); // Avoid duplicate cluster detection

    for (const [convId, fp] of fingerprints) {
      if (processed.has(convId)) continue;

      const similar = [];
      for (const [otherId, otherFp] of fingerprints) {
        if (otherId === convId) continue;
        if (processed.has(otherId)) continue;
        const score = this._jaccardSimilarity(fp.words, otherFp.words);
        if (score >= MIN_WORD_OVERLAP_SCORE) {
          similar.push({ id: otherId, ...otherFp, score });
        }
      }

      if (similar.length === 0) continue;

      // Check if there's source diversity in the cluster
      const allInCluster = [{ id: convId, source: fp.source, model: fp.model }, ...similar];
      const uniqueSources = new Set(allInCluster.map(c => c.source));
      const uniqueModels = new Set(allInCluster.map(c => c.model).filter(m => m !== 'unknown'));

      if (uniqueSources.size < 2 && uniqueModels.size < 2) continue;

      const clusterIds = allInCluster.map(c => c.id);
      const topicLabel = this._extractClusterLabel(fp.words, similar.map(s => s.words));
      const title = `Cross-provider: "${topicLabel}"`;

      if (this._isDuplicateInsight('cross_provider', title, clusterIds)) {
        clusterIds.forEach(id => processed.add(id));
        continue;
      }

      const sourceList = [...uniqueSources].join(', ');
      const modelList = uniqueModels.size > 0 ? [...uniqueModels].slice(0, 4).join(', ') : sourceList;
      const convTitles = allInCluster.slice(0, 5).map(c => {
        const f = fingerprints.get(c.id);
        return f ? f.title : c.id;
      });

      const confidence = Math.min(0.5 + uniqueSources.size * 0.15, 0.9);
      const body = `"${topicLabel}" was discussed across ${uniqueSources.size} providers (${modelList}):\n` +
        convTitles.map(t => `• ${t}`).join('\n');

      this._db.insertInsight(
        'cross_provider',
        title,
        body,
        confidence,
        clusterIds,
        { topic: topicLabel, providers: [...uniqueSources], models: [...uniqueModels] }
      );

      inserted++;
      clusterIds.forEach(id => processed.add(id));
      this._emitInsight('cross_provider', title, convId);
    }

    return inserted;
  }

  // ---------------------------------------------------------------------------
  // Detector: evolution
  // ---------------------------------------------------------------------------

  /**
   * Detects when the user's thinking on a topic evolved over time by comparing
   * early vs late conversations on the same subject.
   * @param {object[]} allMeta - Full conversation list metadata
   * @returns {number} count of new insights inserted
   */
  async _detectEvolution(allMeta) {
    let inserted = 0;

    if (allMeta.length < 4) return 0; // Need enough data to show evolution

    // Build fingerprints with timestamps
    const fingerprints = [];
    for (const meta of allMeta) {
      const words = this._titleWords(meta.title);
      if (words.size < 3) continue;
      fingerprints.push({
        id: meta.id,
        title: meta.title,
        words,
        created_at: meta.created_at,
        ts: this._parseDate(meta.created_at),
        source: meta.source,
      });
    }

    if (fingerprints.length < 4) return 0;

    // Sort by date
    fingerprints.sort((a, b) => a.ts - b.ts);

    // Split into early half and late half
    const mid = Math.floor(fingerprints.length / 2);
    const early = fingerprints.slice(0, mid);
    const late = fingerprints.slice(mid);

    // Find topics that appear in both early and late periods with similar conversations
    for (const earlyConv of early) {
      for (const lateConv of late) {
        const score = this._jaccardSimilarity(earlyConv.words, lateConv.words);
        if (score < MIN_WORD_OVERLAP_SCORE) continue;

        // Make sure there's a meaningful time gap (at least 14 days)
        const daysDiff = (lateConv.ts - earlyConv.ts) / (1000 * 60 * 60 * 24);
        if (daysDiff < 14) continue;

        const topicLabel = this._extractClusterLabel(
          earlyConv.words,
          [lateConv.words]
        );
        const title = `Evolution: thinking on "${topicLabel}"`;

        if (this._isDuplicateInsight('evolution', title, [earlyConv.id, lateConv.id])) continue;

        // Get summaries if available to enrich the body
        const earlySummary = this._getConvSummary(earlyConv.id);
        const lateSummary = this._getConvSummary(lateConv.id);

        const earlyDateStr = this._formatDate(earlyConv.created_at);
        const lateDateStr = this._formatDate(lateConv.created_at);

        let body = `Your thinking on "${topicLabel}" spans ${Math.round(daysDiff)} days.\n\n`;
        body += `Earlier (${earlyDateStr}): "${earlyConv.title}"`;
        if (earlySummary) body += `\n  → ${this._truncate(earlySummary, 150)}`;
        body += `\n\nLater (${lateDateStr}): "${lateConv.title}"`;
        if (lateSummary) body += `\n  → ${this._truncate(lateSummary, 150)}`;

        const confidence = Math.min(0.4 + score * 0.5 + (daysDiff > 30 ? 0.1 : 0), 0.85);

        this._db.insertInsight(
          'evolution',
          title,
          body,
          confidence,
          [earlyConv.id, lateConv.id],
          { topic: topicLabel, daysDiff: Math.round(daysDiff), earlyDate: earlyConv.created_at, lateDate: lateConv.created_at }
        );

        inserted++;
        this._emitInsight('evolution', title, earlyConv.id);

        // Only emit one evolution insight per early conversation to avoid spam
        break;
      }
    }

    return inserted;
  }

  // ---------------------------------------------------------------------------
  // Detector: abandoned
  // ---------------------------------------------------------------------------

  /**
   * Identifies topics that were discussed multiple times early on but have no
   * recent activity.
   * @param {object[]} allMeta - Full conversation list metadata
   * @returns {number} count of new insights inserted
   */
  async _detectAbandoned(allMeta) {
    let inserted = 0;

    if (allMeta.length < 3) return 0;

    const now = Date.now();
    const recentCutoff = now - RECENT_DAYS * 24 * 60 * 60 * 1000;
    const abandonedCutoff = now - ABANDONED_SILENCE_DAYS * 24 * 60 * 60 * 1000;

    // Split into "old" (before abandoned cutoff) and "recent" (within recent window)
    const oldConvs = allMeta.filter(c => {
      const ts = this._parseDate(c.created_at);
      return ts > 0 && ts < abandonedCutoff;
    });

    const recentConvs = allMeta.filter(c => {
      const ts = this._parseDate(c.created_at);
      return ts > 0 && ts >= recentCutoff;
    });

    if (oldConvs.length < 2) return 0; // Need old conversations to compare against

    // Build fingerprints for both groups
    const oldFps = oldConvs.map(c => ({
      id: c.id,
      title: c.title,
      words: this._titleWords(c.title),
      created_at: c.created_at,
    })).filter(c => c.words.size >= 3);

    const recentFps = recentConvs.map(c => ({
      id: c.id,
      words: this._titleWords(c.title),
    })).filter(c => c.words.size >= 2);

    // Find topics that appear multiple times in old convs but NOT in recent
    const oldClusters = this._clusterConvsBySimilarity(oldFps, MIN_WORD_OVERLAP_SCORE);

    for (const cluster of oldClusters) {
      if (cluster.length < 2) continue;

      const clusterIds = cluster.map(c => c.id);
      const topicLabel = this._extractClusterLabel(
        cluster[0].words,
        cluster.slice(1).map(c => c.words)
      );

      if (!topicLabel || topicLabel.length < 3) continue;

      // Check if ANY recent conversation touches this topic
      const hasRecentActivity = recentFps.some(rf => {
        const score = this._jaccardSimilarity(cluster[0].words, rf.words);
        return score >= MIN_WORD_OVERLAP_SCORE;
      });

      if (hasRecentActivity) continue;

      const title = `Abandoned: "${topicLabel}"`;
      if (this._isDuplicateInsight('abandoned', title, clusterIds)) continue;

      const convTitles = cluster.slice(0, 4).map(c => `• ${c.title}`).join('\n');
      const lastDate = this._formatDate(cluster[cluster.length - 1].created_at);
      const body = `"${topicLabel}" came up ${cluster.length} times but hasn't been revisited since ${lastDate}.\n\n${convTitles}`;

      const confidence = Math.min(0.35 + cluster.length * 0.1, 0.8);

      this._db.insertInsight(
        'abandoned',
        title,
        body,
        confidence,
        clusterIds,
        { topic: topicLabel, lastSeen: lastDate, occurrences: cluster.length }
      );

      inserted++;
      this._emitInsight('abandoned', title, clusterIds[0]);
    }

    return inserted;
  }

  // ---------------------------------------------------------------------------
  // Helpers: conversation loading
  // ---------------------------------------------------------------------------

  /**
   * Load full conversation objects by ID. Handles missing convs gracefully.
   * @param {string[]} ids
   * @returns {object[]}
   */
  _loadConversations(ids) {
    const convs = [];
    for (const id of ids) {
      try {
        const conv = this._db.getConversation(id);
        if (conv) convs.push(conv);
      } catch (err) {
        console.error('[Insights] Failed to load conversation:', id, err.message);
      }
    }
    return convs;
  }

  /**
   * Get the AI-generated summary for a conversation if one exists.
   * @param {string} convId
   * @returns {string|null}
   */
  _getConvSummary(convId) {
    try {
      const rows = this._db.getAllAnalysis(convId);
      const summaryRow = rows.find(r => r.analysis_type === 'summary');
      if (!summaryRow) return null;
      const result = summaryRow.result;
      if (typeof result === 'string') return result;
      if (result && typeof result === 'object') {
        return result.summary || result.text || result.content || null;
      }
    } catch (_) {}
    return null;
  }

  // ---------------------------------------------------------------------------
  // Helpers: deduplication
  // ---------------------------------------------------------------------------

  /**
   * Check if a similar insight already exists in the DB.
   * "Similar" = same type AND the new conversation_ids overlap significantly
   * with an existing insight's conversation_ids.
   */
  _isDuplicateInsight(type, title, convIds) {
    try {
      const existing = this._db.getInsightsByType(type, 200);
      for (const ins of existing) {
        // Title match is the fastest check
        if (ins.title === title) return true;

        // Overlap check: if >50% of convIds already appear in an existing insight of the same type
        const existingIds = new Set(ins.conversation_ids);
        const overlap = convIds.filter(id => existingIds.has(id));
        if (overlap.length > 0 && overlap.length >= Math.ceil(convIds.length * 0.5)) {
          return true;
        }
      }
    } catch (_) {}
    return false;
  }

  // ---------------------------------------------------------------------------
  // Helpers: text analysis
  // ---------------------------------------------------------------------------

  /**
   * Extract meaningful words from a title (stop-word filtered, lowercased).
   * @param {string} title
   * @returns {Set<string>}
   */
  _titleWords(title) {
    if (!title) return new Set();
    return this._textWords(title);
  }

  /**
   * Extract meaningful words from any text.
   */
  _textWords(text) {
    if (!text) return new Set();
    const stopWords = new Set([
      'a', 'an', 'the', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for',
      'of', 'with', 'by', 'from', 'up', 'about', 'into', 'through', 'during',
      'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had',
      'do', 'does', 'did', 'will', 'would', 'could', 'should', 'may', 'might',
      'can', 'that', 'this', 'it', 'its', 'my', 'your', 'our', 'their', 'we',
      'i', 'he', 'she', 'they', 'how', 'what', 'when', 'where', 'why', 'who',
      'using', 'use', 'used', 'get', 'got', 'make', 'need', 'want', 'like',
      'new', 'old', 'vs', 'via', 'etc', 'just', 'also', 'more', 'some', 'any',
    ]);
    const words = text
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length >= 3 && !stopWords.has(w) && !/^\d+$/.test(w));
    return new Set(words);
  }

  /**
   * Jaccard similarity between two word sets.
   */
  _jaccardSimilarity(setA, setB) {
    if (setA.size === 0 || setB.size === 0) return 0;
    let intersection = 0;
    for (const w of setA) {
      if (setB.has(w)) intersection++;
    }
    const union = setA.size + setB.size - intersection;
    return union === 0 ? 0 : intersection / union;
  }

  /**
   * Extract a human-readable label from the intersection of word sets.
   * Falls back to the most common meaningful words.
   */
  _extractClusterLabel(primaryWords, otherWordSets) {
    if (otherWordSets.length === 0) {
      // Just use the top 2-3 words from primary
      const words = [...primaryWords].slice(0, 3);
      return words.join(' ');
    }

    // Find words that appear in primary AND at least one other set
    const shared = [];
    for (const w of primaryWords) {
      if (otherWordSets.some(s => s.has(w))) {
        shared.push(w);
      }
    }

    if (shared.length === 0) {
      return [...primaryWords].slice(0, 3).join(' ');
    }

    // Prefer longer words (more specific)
    shared.sort((a, b) => b.length - a.length);
    return shared.slice(0, 3).join(' ');
  }

  /**
   * Extract question sentences from a block of text.
   */
  _extractQuestions(text) {
    if (!text) return [];
    // Split on sentence-ending punctuation
    const sentences = text.split(/(?<=[.!?])\s+|(?<=\?)/);
    return sentences
      .map(s => s.trim())
      .filter(s => s.endsWith('?') && s.length > 10 && s.length < 300);
  }

  /**
   * Extract the sentence containing a regex match.
   */
  _extractSentenceContaining(text, pattern) {
    // Split text into sentences
    const sentences = text.split(/(?<=[.!?\n])\s*/);
    for (const sentence of sentences) {
      if (pattern.test(sentence)) {
        return sentence.trim().replace(/\n+/g, ' ');
      }
    }
    // Fallback: return first 120 chars of the text
    return text.slice(0, MAX_THREAD_TITLE_LEN).replace(/\n+/g, ' ');
  }

  /**
   * Cluster question objects by similarity. Returns array of arrays.
   */
  _clusterBySimilarity(items, threshold) {
    const clusters = [];
    const assigned = new Set();

    for (let i = 0; i < items.length; i++) {
      if (assigned.has(i)) continue;
      const cluster = [items[i]];
      assigned.add(i);

      for (let j = i + 1; j < items.length; j++) {
        if (assigned.has(j)) continue;
        const score = this._jaccardSimilarity(items[i].words, items[j].words);
        if (score >= threshold) {
          cluster.push(items[j]);
          assigned.add(j);
        }
      }

      clusters.push(cluster);
    }

    return clusters;
  }

  /**
   * Cluster conversation metadata objects by title similarity.
   */
  _clusterConvsBySimilarity(convFps, threshold) {
    const clusters = [];
    const assigned = new Set();

    for (let i = 0; i < convFps.length; i++) {
      if (assigned.has(i)) continue;
      const cluster = [convFps[i]];
      assigned.add(i);

      for (let j = i + 1; j < convFps.length; j++) {
        if (assigned.has(j)) continue;
        const score = this._jaccardSimilarity(convFps[i].words, convFps[j].words);
        if (score >= threshold) {
          cluster.push(convFps[j]);
          assigned.add(j);
        }
      }

      clusters.push(cluster);
    }

    return clusters;
  }

  // ---------------------------------------------------------------------------
  // Helpers: date/string utils
  // ---------------------------------------------------------------------------

  _parseDate(dateStr) {
    if (!dateStr) return 0;
    const ts = Date.parse(dateStr);
    return isNaN(ts) ? 0 : ts;
  }

  _formatDate(dateStr) {
    if (!dateStr) return 'unknown date';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  }

  _truncate(str, maxLen) {
    if (!str) return '';
    if (str.length <= maxLen) return str;
    return str.slice(0, maxLen - 1).trimEnd() + '…';
  }

  // ---------------------------------------------------------------------------
  // Helpers: event emission
  // ---------------------------------------------------------------------------

  _emitInsight(type, title, convId) {
    if (this._onInsight) {
      try {
        this._onInsight({ type, title, convId });
      } catch (err) {
        console.error('[Insights] onInsight callback error:', err.message);
      }
    }
  }
}

module.exports = InsightEngine;
