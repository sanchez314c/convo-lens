'use strict';

// ---------------------------------------------------------------------------
// Embeddings Pipeline
// Chunks conversations and generates embeddings via ollama nomic-embed-text.
// Supports incremental embedding (only new/modified conversations).
// ---------------------------------------------------------------------------

const OLLAMA_URL = 'http://localhost:11434';
const EMBEDDING_MODEL = 'nomic-embed-text';
const EMBEDDING_DIM = 768;
const CHUNK_SIZE = 2000;       // chars per chunk (~500 tokens)
const CHUNK_OVERLAP = 400;     // char overlap between chunks
const BATCH_SIZE = 10;         // conversations per batch
const CONCURRENCY = 4;         // parallel embedding requests to Ollama
const FETCH_TIMEOUT_MS = 15000;
const MAX_RETRIES = 2;

class EmbeddingsPipeline {
  constructor(db, options = {}) {
    this._db = db;
    this._ollamaUrl = options.ollamaUrl || OLLAMA_URL;
    this._model = options.model || EMBEDDING_MODEL;
    this._chunkSize = options.chunkSize || CHUNK_SIZE;
    this._chunkOverlap = options.chunkOverlap || CHUNK_OVERLAP;
    this._batchSize = options.batchSize || BATCH_SIZE;
    this._processing = false;
    this._vectorCache = null; // Lazy-loaded for search
    this._onProgress = options.onProgress || null;
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Check if ollama is reachable and the embedding model is available.
   */
  async checkHealth() {
    try {
      const resp = await fetch(`${this._ollamaUrl}/api/tags`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!resp.ok) return { ok: false, error: `Ollama HTTP ${resp.status}` };
      const data = await resp.json();
      const models = (data.models || []).map(m => m.name);
      const hasModel = models.some(n => n.startsWith(this._model));
      return { ok: hasModel, error: hasModel ? null : `Model ${this._model} not found in ollama` };
    } catch (err) {
      return { ok: false, error: `Ollama unreachable: ${err.message}` };
    }
  }

  /**
   * Embed all un-embedded conversations. No cap — processes everything.
   * Uses parallel chunk embedding (CONCURRENCY simultaneous Ollama requests).
   */
  async embedAll(limit) {
    if (this._processing) return { embedded: 0, skipped: 0, errors: 0, reason: 'already processing' };
    this._processing = true;

    let embedded = 0;
    let skipped = 0;
    let errors = 0;
    const priorEmbedded = this._db.getEmbeddedConversationIds().size;

    try {
      // Fetch ALL unembedded — no cap
      const maxConvs = limit || 99999;
      const unembedded = this._db.getUnembeddedConversations(maxConvs);
      const total = unembedded.length;
      console.log('[Embeddings] Found', total, 'un-embedded conversations (', priorEmbedded, 'already done)');

      if (total === 0) return { embedded: 0, skipped: 0, errors: 0 };

      for (let i = 0; i < total; i++) {
        const convMeta = unembedded[i];
        try {
          const conv = this._db.getConversation(convMeta.id);
          if (!conv || !conv.messages || conv.messages.length === 0) {
            skipped++;
            this._emitProgress(i + 1, total, priorEmbedded + embedded, convMeta);
            continue;
          }

          const chunks = this._chunkConversation(conv);
          if (chunks.length === 0) {
            skipped++;
            this._emitProgress(i + 1, total, priorEmbedded + embedded, convMeta);
            continue;
          }

          // Parallel chunk embedding with concurrency limit
          const embeddedChunks = await this._embedChunksParallel(chunks);

          if (embeddedChunks.length > 0) {
            this._db.insertEmbeddingsBatch(conv.id, embeddedChunks);
            embedded++;
          } else {
            skipped++;
          }

          this._emitProgress(i + 1, total, priorEmbedded + embedded, convMeta);
        } catch (err) {
          errors++;
          console.error('[Embeddings] Error:', convMeta.id, err.message);
        }
      }
    } finally {
      this._processing = false;
      this._vectorCache = null;
    }

    console.log(`[Embeddings] Done: ${embedded} embedded, ${skipped} skipped, ${errors} errors`);
    return { embedded, skipped, errors };
  }

  /**
   * Embed an array of chunks with parallel concurrency.
   * Processes CONCURRENCY chunks simultaneously.
   */
  async _embedChunksParallel(chunks) {
    const results = [];
    for (let i = 0; i < chunks.length; i += CONCURRENCY) {
      const batch = chunks.slice(i, i + CONCURRENCY);
      const promises = batch.map(async (chunk) => {
        const vector = await this._embed(chunk.text);
        if (vector) {
          return { text: chunk.text, embedding: this._vectorToBuffer(vector) };
        }
        return null;
      });
      const batchResults = await Promise.all(promises);
      for (const r of batchResults) {
        if (r) results.push(r);
      }
    }
    return results;
  }

  _emitProgress(current, total, totalEmbedded, convMeta) {
    if (this._onProgress) {
      this._onProgress({
        current,
        total,
        totalEmbedded,
        conversationId: convMeta.id,
        title: convMeta.title,
      });
    }
  }

  /**
   * Embed a single conversation by ID. Used after import.
   */
  async embedConversation(conversationId) {
    const conv = this._db.getConversation(conversationId);
    if (!conv || !conv.messages || conv.messages.length === 0) return false;

    const chunks = this._chunkConversation(conv);
    if (chunks.length === 0) return false;

    const embeddedChunks = [];
    for (const chunk of chunks) {
      const vector = await this._embed(chunk.text);
      if (vector) {
        embeddedChunks.push({
          text: chunk.text,
          embedding: this._vectorToBuffer(vector),
        });
      }
    }

    if (embeddedChunks.length > 0) {
      this._db.insertEmbeddingsBatch(conv.id, embeddedChunks);
      this._vectorCache = null; // Invalidate
      return true;
    }
    return false;
  }

  /**
   * Semantic search: embed query, compare against all stored embeddings.
   * Returns top-K results with conversation IDs, chunk text, and similarity scores.
   */
  async search(query, topK = 20) {
    const queryVector = await this._embed(query, true);
    if (!queryVector) return [];

    // Lazy-load all embeddings into memory
    if (!this._vectorCache) {
      this._loadVectorCache();
    }

    // Compute cosine similarity against all chunks
    const results = [];
    for (const entry of this._vectorCache) {
      const sim = this._cosineSimilarity(queryVector, entry.vector);
      results.push({
        conversationId: entry.conversationId,
        chunkIndex: entry.chunkIndex,
        chunkText: entry.chunkText,
        similarity: sim,
      });
    }

    // Sort by similarity descending, return top-K
    results.sort((a, b) => b.similarity - a.similarity);
    return results.slice(0, topK);
  }

  /**
   * Get embedding pipeline status.
   */
  getStatus() {
    const totalConvs = this._db.getStats().conversationCount;
    const embeddedIds = this._db.getEmbeddedConversationIds();
    const embeddingCount = this._db.getEmbeddingCount();

    return {
      processing: this._processing,
      totalConversations: totalConvs,
      embeddedConversations: embeddedIds.size,
      unembeddedConversations: totalConvs - embeddedIds.size,
      totalChunks: embeddingCount,
      cacheLoaded: !!this._vectorCache,
      cacheSize: this._vectorCache ? this._vectorCache.length : 0,
    };
  }

  /**
   * Invalidate the in-memory vector cache (call after new embeddings are added).
   */
  invalidateCache() {
    this._vectorCache = null;
  }

  isProcessing() {
    return this._processing;
  }

  // -------------------------------------------------------------------------
  // Chunking
  // -------------------------------------------------------------------------

  /**
   * Split a conversation into text chunks for embedding.
   * Each chunk includes a context header (title + first message snippet)
   * followed by a segment of the conversation.
   */
  _chunkConversation(conv) {
    const messages = conv.messages || [];
    if (messages.length === 0) return [];

    // Build context header
    const header = `[${conv.source || 'unknown'}] "${conv.title || 'Untitled'}" (${conv.created_at || 'unknown date'})`;

    // Build full conversation text
    const lines = [];
    for (const msg of messages) {
      const sender = msg.sender === 'human' ? 'User' : 'Assistant';
      const text = (msg.text || '').trim();
      if (text) {
        lines.push(`${sender}: ${text}`);
      }
    }

    const fullText = lines.join('\n\n');
    if (!fullText.trim()) return [];

    // Chunk with overlap
    const chunks = [];
    let pos = 0;
    while (pos < fullText.length) {
      const end = Math.min(pos + this._chunkSize, fullText.length);
      let chunkText = fullText.slice(pos, end);

      // Try to break at a paragraph boundary
      if (end < fullText.length) {
        const lastBreak = chunkText.lastIndexOf('\n\n');
        if (lastBreak > this._chunkSize * 0.5) {
          chunkText = chunkText.slice(0, lastBreak);
        }
      }

      // Prepend context header to each chunk
      const prefixed = `${header}\n\n${chunkText}`;
      chunks.push({ text: prefixed, startPos: pos });

      // Advance with overlap
      pos += chunkText.length - this._chunkOverlap;
      if (pos <= chunks[chunks.length - 1].startPos) {
        pos = chunks[chunks.length - 1].startPos + chunkText.length;
      }
    }

    return chunks;
  }

  // -------------------------------------------------------------------------
  // Ollama embedding API
  // -------------------------------------------------------------------------

  /**
   * Generate an embedding vector for a text string.
   * @param {string} text - Text to embed
   * @param {boolean} isQuery - If true, prefix with "search_query:", else "search_document:"
   * @returns {Float32Array|null}
   */
  async _embed(text, isQuery = false) {
    const prefix = isQuery ? 'search_query: ' : 'search_document: ';
    const prompt = prefix + text;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await fetch(`${this._ollamaUrl}/api/embeddings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: this._model, prompt }),
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });

        if (!response.ok) {
          if (attempt < MAX_RETRIES) continue;
          console.error('[Embeddings] Ollama returned HTTP', response.status);
          return null;
        }

        const data = await response.json();
        const arr = data.embedding;
        if (!arr || !Array.isArray(arr)) {
          if (attempt < MAX_RETRIES) continue;
          console.error('[Embeddings] Invalid embedding response');
          return null;
        }

        return new Float32Array(arr);
      } catch (err) {
        if (attempt < MAX_RETRIES) continue;
        console.error('[Embeddings] Ollama request failed after', MAX_RETRIES + 1, 'attempts:', err.message);
        return null;
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Vector utilities
  // -------------------------------------------------------------------------

  /**
   * Convert Float32Array to Buffer for SQLite BLOB storage.
   */
  _vectorToBuffer(vec) {
    return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
  }

  /**
   * Convert Buffer back to Float32Array.
   */
  _bufferToVector(buf) {
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return new Float32Array(ab);
  }

  /**
   * Compute cosine similarity between two Float32Arrays.
   */
  _cosineSimilarity(a, b) {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
      dot += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom === 0 ? 0 : dot / denom;
  }

  /**
   * Load all embeddings from DB into memory for fast search.
   */
  _loadVectorCache() {
    console.log('[Embeddings] Loading vector cache...');
    const rows = this._db.getAllEmbeddings();
    this._vectorCache = rows.map(row => ({
      conversationId: row.conversation_id,
      chunkIndex: row.chunk_index,
      chunkText: row.chunk_text,
      vector: this._bufferToVector(row.embedding),
    }));
    console.log('[Embeddings] Cached', this._vectorCache.length, 'vectors');
  }

  // -------------------------------------------------------------------------
  // Duplicate Detection (centroid-based)
  // -------------------------------------------------------------------------

  /**
   * Build one centroid vector per conversation by averaging its chunk
   * embeddings. Returns an array of { id, centroid, norm } where norm is
   * precomputed L2 norm for fast cosine-sim math.
   */
  _buildConversationCentroids() {
    if (!this._vectorCache) this._loadVectorCache();

    // Filter orphans: embeddings whose conversation_id no longer exists
    // in the conversations table. Inserting a duplicate_pair row for an
    // orphan id would fail the FK constraint, so we skip them up front.
    let validIds = null;
    if (typeof this._db.getValidConversationIdSet === 'function') {
      validIds = this._db.getValidConversationIdSet();
    }

    const groups = new Map(); // conv_id -> { sum: Float32Array, count: int }
    let skippedOrphan = 0;
    for (const entry of this._vectorCache) {
      if (validIds && !validIds.has(entry.conversationId)) {
        skippedOrphan += 1;
        continue;
      }
      const dim = entry.vector.length;
      let g = groups.get(entry.conversationId);
      if (!g) {
        g = { sum: new Float32Array(dim), count: 0 };
        groups.set(entry.conversationId, g);
      }
      for (let i = 0; i < dim; i++) g.sum[i] += entry.vector[i];
      g.count += 1;
    }
    if (skippedOrphan > 0) {
      console.log('[Embeddings] Skipped', skippedOrphan, 'orphan embedding chunks (no matching conversation row)');
    }

    const centroids = [];
    for (const [id, g] of groups.entries()) {
      const dim = g.sum.length;
      const c = new Float32Array(dim);
      const inv = g.count > 0 ? 1 / g.count : 0;
      let norm = 0;
      for (let i = 0; i < dim; i++) {
        c[i] = g.sum[i] * inv;
        norm += c[i] * c[i];
      }
      centroids.push({ id, centroid: c, norm: Math.sqrt(norm) });
    }
    return centroids;
  }

  /**
   * Scan all embedded conversations for near-duplicates by centroid cosine
   * similarity. Writes pairs above threshold into duplicate_pairs with
   * match_type='embedding_centroid'. Existing embedding_centroid rows are
   * cleared first so the pass is idempotent.
   *
   * @param {object} opts
   * @param {number} opts.threshold  Cosine similarity threshold (default 0.99 — nomic-embed-text has a high similarity floor on technical English; values below 0.99 produce false positives from topical overlap)
   * @param {boolean} opts.clearExisting  Clear prior embedding_centroid rows first (default true)
   * @param {function} opts.onProgress  cb({ phase, current, total, pairsFound })
   * @returns {{ scanned, pairsFound, threshold, durationMs }}
   */
  async findDuplicatesByCentroid(opts = {}) {
    const threshold = typeof opts.threshold === 'number' ? opts.threshold : 0.99;
    const clearExisting = opts.clearExisting !== false;
    const onProgress = opts.onProgress || null;
    const startedAt = Date.now();

    if (this._dupScanning) {
      return { scanned: 0, pairsFound: 0, threshold, durationMs: 0, skipped: 'already scanning' };
    }
    this._dupScanning = true;

    if (clearExisting && typeof this._db.clearDuplicatePairsByType === 'function') {
      this._db.clearDuplicatePairsByType('embedding_centroid');
    }

    if (onProgress) onProgress({ phase: 'loading', current: 0, total: 0, pairsFound: 0 });

    const centroids = this._buildConversationCentroids();
    const n = centroids.length;

    if (onProgress) onProgress({ phase: 'scanning', current: 0, total: n, pairsFound: 0 });

    let pairsFound = 0;
    const PROGRESS_EVERY = Math.max(1, Math.floor(n / 100));

    for (let i = 0; i < n; i++) {
      const a = centroids[i];
      if (a.norm === 0) continue;
      for (let j = i + 1; j < n; j++) {
        const b = centroids[j];
        if (b.norm === 0) continue;
        // cosine = dot(a,b) / (|a|*|b|)
        let dot = 0;
        const dim = a.centroid.length;
        for (let k = 0; k < dim; k++) dot += a.centroid[k] * b.centroid[k];
        const sim = dot / (a.norm * b.norm);
        if (sim >= threshold) {
          this._db.saveDuplicatePair(a.id, b.id, 'embedding_centroid', sim);
          pairsFound += 1;
        }
      }
      if (onProgress && (i % PROGRESS_EVERY === 0 || i === n - 1)) {
        onProgress({ phase: 'scanning', current: i + 1, total: n, pairsFound });
      }
      // Yield to event loop occasionally so the UI can paint progress.
      if (i % 200 === 199) await new Promise(r => setImmediate(r));
    }

    const durationMs = Date.now() - startedAt;
    this._dupScanning = false;
    if (onProgress) onProgress({ phase: 'done', current: n, total: n, pairsFound, durationMs });
    return { scanned: n, pairsFound, threshold, durationMs };
  }

  /**
   * Incremental near-duplicate scan: compares each supplied conversation id
   * against every other centroid in the DB and writes any pair (new × any)
   * whose cosine similarity meets/exceeds the threshold. Pairs are deduped
   * in SQL (we skip already-present id_a/id_b combos). This runs O(K × N)
   * where K = newConvIds.length, N = total embedded convs — suitable for
   * post-import background work. Does NOT clear existing pairs.
   *
   * @param {string[]} newConvIds
   * @param {object} opts
   * @returns {{scanned:number,pairsFound:number,threshold:number,durationMs:number}}
   */
  async findDuplicatesForConversations(newConvIds, opts = {}) {
    const threshold = typeof opts.threshold === 'number' ? opts.threshold : 0.99;
    const onProgress = opts.onProgress || null;
    const startedAt = Date.now();

    if (!Array.isArray(newConvIds) || newConvIds.length === 0) {
      return { scanned: 0, pairsFound: 0, threshold, durationMs: 0 };
    }
    if (this._dupScanning) {
      return { scanned: 0, pairsFound: 0, threshold, durationMs: 0, skipped: 'already scanning' };
    }
    this._dupScanning = true;

    if (onProgress) onProgress({ phase: 'loading', current: 0, total: 0, pairsFound: 0 });

    const centroids = this._buildConversationCentroids();
    const byId = new Map(centroids.map(c => [c.id, c]));
    const newSet = new Set(newConvIds.filter(id => byId.has(id)));
    const k = newSet.size;
    const n = centroids.length;

    if (k === 0 || n <= 1) {
      this._dupScanning = false;
      const durationMs = Date.now() - startedAt;
      if (onProgress) onProgress({ phase: 'done', current: 0, total: 0, pairsFound: 0, durationMs });
      return { scanned: 0, pairsFound: 0, threshold, durationMs };
    }

    if (onProgress) onProgress({ phase: 'scanning', current: 0, total: k, pairsFound: 0 });

    // Dedupe existing pairs so we don't double-insert
    const existing = new Set(
      (typeof this._db.getAllDuplicatePairsWithTitles === 'function'
        ? this._db.getAllDuplicatePairsWithTitles(100000)
        : []
      ).filter(p => p.match_type === 'embedding_centroid')
       .map(p => p.id_a < p.id_b ? `${p.id_a}|${p.id_b}` : `${p.id_b}|${p.id_a}`)
    );

    let pairsFound = 0;
    let processed = 0;
    for (const newId of newSet) {
      const a = byId.get(newId);
      if (!a || a.norm === 0) { processed++; continue; }
      for (let j = 0; j < n; j++) {
        const b = centroids[j];
        if (b.id === a.id) continue;
        if (b.norm === 0) continue;
        // Skip if both sides already seen in this batch (pair counted once)
        const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        if (existing.has(key)) continue;
        let dot = 0;
        const dim = a.centroid.length;
        for (let s = 0; s < dim; s++) dot += a.centroid[s] * b.centroid[s];
        const sim = dot / (a.norm * b.norm);
        if (sim >= threshold) {
          this._db.saveDuplicatePair(a.id, b.id, 'embedding_centroid', sim);
          existing.add(key);
          pairsFound += 1;
        }
      }
      processed += 1;
      if (onProgress && (processed % 5 === 0 || processed === k)) {
        onProgress({ phase: 'scanning', current: processed, total: k, pairsFound });
      }
      if (processed % 50 === 49) await new Promise(r => setImmediate(r));
    }

    this._dupScanning = false;
    const durationMs = Date.now() - startedAt;
    if (onProgress) onProgress({ phase: 'done', current: k, total: k, pairsFound, durationMs });
    return { scanned: k, pairsFound, threshold, durationMs };
  }

  isDupScanning() {
    return !!this._dupScanning;
  }

  // -------------------------------------------------------------------------
  // Text-Overlap Validator (Jaccard on word 3-grams)
  // -------------------------------------------------------------------------

  /**
   * Normalize a text blob for shingle comparison: lowercase, collapse all
   * whitespace runs to single spaces, strip punctuation that's noise for
   * content-identity (keeps alphanum + spaces).
   */
  _normalizeText(s) {
    if (!s) return '';
    return String(s)
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Build a Set of word 3-grams from normalized text.
   */
  _textShingles(normalized, n = 3) {
    const words = normalized.split(' ').filter(Boolean);
    if (words.length < n) return new Set(words.length ? [words.join(' ')] : []);
    const out = new Set();
    for (let i = 0; i <= words.length - n; i++) {
      out.add(words.slice(i, i + n).join(' '));
    }
    return out;
  }

  _jaccard(a, b) {
    if (a.size === 0 && b.size === 0) return 0;
    let intersect = 0;
    const [small, big] = a.size <= b.size ? [a, b] : [b, a];
    for (const s of small) if (big.has(s)) intersect += 1;
    const union = a.size + b.size - intersect;
    return union === 0 ? 0 : intersect / union;
  }

  /**
   * Walk every existing duplicate_pairs row, compute Jaccard on word 3-grams
   * of the two conversations' full message text. Delete pairs whose Jaccard
   * falls below `minJaccard` (default 0.8). This is a post-filter over the
   * embedding scan: embedding flags "semantic neighbor", Jaccard confirms
   * "actually shares message text."
   *
   * Stores the jaccard score in duplicate_pairs.similarity_score (overwrites
   * the old centroid sim) and tags surviving rows with match_type='text_jaccard'
   * so they're distinguishable from pure-centroid matches.
   */
  async validatePairsByTextOverlap(opts = {}) {
    const minJaccard = typeof opts.minJaccard === 'number' ? opts.minJaccard : 0.8;
    const onProgress = opts.onProgress || null;
    const startedAt = Date.now();

    if (typeof this._db.getAllDuplicatePairsWithTitles !== 'function' ||
        typeof this._db.deleteDuplicatePair !== 'function') {
      return { error: 'db missing pair helpers' };
    }

    const pairs = this._db.getAllDuplicatePairsWithTitles(200000);
    const total = pairs.length;
    if (onProgress) onProgress({ phase: 'starting', current: 0, total, kept: 0, dropped: 0 });

    if (total === 0) {
      return { scanned: 0, kept: 0, dropped: 0, minJaccard, durationMs: Date.now() - startedAt };
    }

    // Cache normalized text per conv to avoid re-normalizing on every pair
    const shingleCache = new Map();
    const getShingles = (convId) => {
      if (shingleCache.has(convId)) return shingleCache.get(convId);
      const raw = this._db.getConversationFullText(convId);
      const shingles = this._textShingles(this._normalizeText(raw));
      shingleCache.set(convId, shingles);
      return shingles;
    };

    // Upgrade-path: track which pairs need update vs delete
    let kept = 0, dropped = 0;
    const updateStmt = this._db._db.prepare(`
      UPDATE duplicate_pairs SET similarity_score = ?, match_type = ? WHERE id = ?
    `);

    for (let i = 0; i < total; i++) {
      const p = pairs[i];
      const a = getShingles(p.id_a);
      const b = getShingles(p.id_b);
      const j = this._jaccard(a, b);
      if (j >= minJaccard) {
        updateStmt.run(j, 'text_jaccard', p.pair_id);
        kept += 1;
      } else {
        this._db.deleteDuplicatePair(p.pair_id);
        dropped += 1;
      }
      if (onProgress && (i % 100 === 99 || i === total - 1)) {
        onProgress({ phase: 'validating', current: i + 1, total, kept, dropped });
      }
      if (i % 200 === 199) await new Promise(r => setImmediate(r));
    }

    const durationMs = Date.now() - startedAt;
    if (onProgress) onProgress({ phase: 'done', current: total, total, kept, dropped, durationMs });
    return { scanned: total, kept, dropped, minJaccard, durationMs };
  }
}

module.exports = EmbeddingsPipeline;
