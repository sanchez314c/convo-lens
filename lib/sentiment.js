'use strict';

class SentimentAnalyzer {
  constructor(db, options) {
    // db is a ConvoLensDB instance
    // options.useTransformer defaults to true (will try lazy-loading)
    this._db = db;
    this._useTransformer = (options && options.useTransformer !== undefined) ? options.useTransformer : true;
    this._pipeline = null;
    this._transformerAvailable = null; // null = not checked, true/false after check
    this._processing = false;
    this._onProgress = (options && options.onProgress) || null;

    // Lexicon word sets (ported from mind-sight sentiment_analyzer.py)
    this._positive = new Set([
      'good', 'great', 'excellent', 'amazing', 'wonderful', 'fantastic', 'awesome',
      'love', 'loved', 'happy', 'success', 'successful', 'achieved', 'improved',
      'better', 'best', 'perfect', 'solved', 'completed', 'delivered', 'launched',
      'created', 'built', 'innovative', 'efficient', 'effective', 'helpful', 'useful',
      'exciting', 'inspired', 'proud', 'accomplished', 'productive'
    ]);

    this._negative = new Set([
      'bad', 'terrible', 'awful', 'horrible', 'hate', 'hated', 'failed', 'failure',
      'problem', 'issue', 'bug', 'error', 'broken', 'wrong', 'mistake', 'difficult',
      'hard', 'struggle', 'frustrated', 'annoyed', 'angry', 'disappointed', 'worried',
      'stressed', 'confused', 'stuck', 'blocked', 'delayed', 'slow', 'missing',
      'incomplete', 'unclear', 'complex'
    ]);
  }

  /**
   * Lazy-initialize the @xenova/transformers DistilBERT sentiment pipeline.
   * Sets this._transformerAvailable = true on success, false on failure.
   * @returns {Promise<boolean>}
   */
  async _initTransformer() {
    if (this._transformerAvailable === true) {
      return true;
    }
    if (this._transformerAvailable === false) {
      return false;
    }

    try {
      const { pipeline } = require('@xenova/transformers');
      this._pipeline = await pipeline(
        'sentiment-analysis',
        'Xenova/distilbert-base-uncased-finetuned-sst-2-english'
      );
      this._transformerAvailable = true;
      return true;
    } catch (err) {
      console.warn('[SentimentAnalyzer] Transformer unavailable, falling back to lexicon:', err.message);
      this._transformerAvailable = false;
      this._pipeline = null;
      return false;
    }
  }

  /**
   * Lexicon-based sentiment scoring. Always works, no external deps.
   * @param {string} text
   * @returns {{ label: string, score: number, method: string }}
   */
  _lexiconScore(text) {
    const words = text.toLowerCase().match(/[a-z']+/g) || [];
    let posCount = 0;
    let negCount = 0;

    for (const word of words) {
      if (this._positive.has(word)) posCount++;
      else if (this._negative.has(word)) negCount++;
    }

    const total = posCount + negCount;

    if (total === 0) {
      return { label: 'NEUTRAL', score: 0.5, method: 'lexicon' };
    }

    if (posCount > negCount) {
      const score = Math.min(0.5 + posCount / (total * 2), 0.95);
      return { label: 'POSITIVE', score, method: 'lexicon' };
    }

    if (negCount > posCount) {
      const score = Math.min(0.5 + negCount / (total * 2), 0.95);
      return { label: 'NEGATIVE', score, method: 'lexicon' };
    }

    return { label: 'NEUTRAL', score: 0.5, method: 'lexicon' };
  }

  /**
   * DistilBERT transformer sentiment scoring.
   * @param {string} text
   * @returns {Promise<{ label: string, score: number, method: string }>}
   */
  async _transformerScore(text) {
    const truncated = text.slice(0, 512);
    const results = await this._pipeline(truncated, { topk: 1 });
    const top = Array.isArray(results[0]) ? results[0][0] : results[0];
    return {
      label: top.label.toUpperCase(),
      score: top.score,
      method: 'transformer'
    };
  }

  /**
   * Score a single message text. Tries transformer first, falls back to lexicon.
   * @param {string} text
   * @returns {Promise<{ label: string, score: number, method: string }>}
   */
  async scoreMessage(text) {
    if (this._useTransformer) {
      const available = this._transformerAvailable === null
        ? await this._initTransformer()
        : this._transformerAvailable;

      if (available) {
        try {
          return await this._transformerScore(text);
        } catch (err) {
          console.warn('[SentimentAnalyzer] Transformer inference failed, using lexicon:', err.message);
        }
      }
    }

    return this._lexiconScore(text);
  }

  /**
   * Score text and return a float in [-1.0, 1.0].
   * POSITIVE → +score, NEGATIVE → -score, NEUTRAL → 0.0
   * @param {string} text
   * @returns {Promise<number>}
   */
  async scoreToFloat(text) {
    const { label, score } = await this.scoreMessage(text);
    if (label === 'POSITIVE') return score;
    if (label === 'NEGATIVE') return -score;
    return 0.0;
  }

  /**
   * Main post-import hook. Scores all human messages in each conversation.
   * Applies a 1-in-10 sample rate for conversations with >1000 messages.
   * @param {string[]} convIds
   * @returns {Promise<{ analyzed: number, conversations: number, errors: number, skipped?: boolean }>}
   */
  async runPostImport(convIds) {
    if (this._processing) {
      return { skipped: true };
    }

    this._processing = true;

    const stats = { analyzed: 0, conversations: 0, errors: 0 };

    try {
      for (const convId of convIds) {
        try {
          const conversation = await this._db.getConversation(convId);
          if (!conversation || !Array.isArray(conversation.messages)) {
            continue;
          }

          const humanMessages = conversation.messages.filter(m => m.sender === 'human');
          const total = humanMessages.length;
          const useSample = total > 1000;

          const results = [];

          for (let i = 0; i < humanMessages.length; i++) {
            if (useSample && i % 10 !== 0) {
              continue;
            }

            const msg = humanMessages[i];
            try {
              const sentiment = await this.scoreMessage(msg.text || msg.content || '');
              results.push({
                messageId: msg.id,
                ...sentiment
              });
              stats.analyzed++;
            } catch (err) {
              console.warn(`[SentimentAnalyzer] Error scoring message ${msg.id}:`, err.message);
              stats.errors++;
            }
          }

          if (results.length > 0) {
            await this._db.saveSentimentBatch(convId, results);
          }

          if (this._onProgress) {
            this._onProgress({ convId, scored: results.length, total });
          }

          stats.conversations++;
        } catch (err) {
          console.warn(`[SentimentAnalyzer] Error processing conversation ${convId}:`, err.message);
          stats.errors++;
        }
      }
    } finally {
      this._processing = false;
    }

    return stats;
  }

  /**
   * Returns true if a post-import run is currently in progress.
   * @returns {boolean}
   */
  isProcessing() {
    return this._processing;
  }

  /**
   * Returns the current status of the analyzer.
   * @returns {{ method: string, processing: boolean }}
   */
  getStatus() {
    let method = 'unknown';
    if (this._transformerAvailable === true) {
      method = 'transformer';
    } else if (this._transformerAvailable === false) {
      method = 'lexicon';
    }

    return {
      method,
      processing: this._processing
    };
  }
}

module.exports = SentimentAnalyzer;
