'use strict';

class AchievementDetector {
  constructor(db, sentimentAnalyzer) {
    this._db = db;
    this._sentiment = sentimentAnalyzer; // optional SentimentAnalyzer instance
    this._processing = false;

    // 25 action verb patterns (from mind-sight achievement_detector.py)
    this._verbPattern = /\b(accomplish(?:ed|ing|ment)?|achiev(?:ed|ing|ement)?|implement(?:ed|ing|ation)?|develop(?:ed|ing|ment)?|creat(?:ed|ing|ion)?|build(?:ing|t)?|design(?:ed|ing)?|lead(?:ing)?|led|manag(?:ed|ing|ement)?|optimi(?:zed|zing|zation)?|improv(?:ed|ing|ement)?|reduc(?:ed|ing|tion)?|increas(?:ed|ing)?|launch(?:ed|ing)?|deploy(?:ed|ing|ment)?|automat(?:ed|ing|ion)?|integrat(?:ed|ing|ion)?|migrat(?:ed|ing|ion)?|refactor(?:ed|ing)?|scal(?:ed|ing)?|deliver(?:ed|ing)?|establish(?:ed|ing)?|pioneer(?:ed|ing)?|transform(?:ed|ing|ation)?|streamlin(?:ed|ing)?)\b/gi;

    // 7 impact patterns
    this._impactPattern = /(\d+%|\$[\d,]+|\d+x|\d+\s*(?:users?|customers?|clients?)|\b(?:first|only|leading|best)\b|\b(?:award|recognition|promoted)\b|team of \d+)/gi;

    // First-person pronouns
    this._firstPersonPattern = /\b(I|we|my|our)\b/i;

    // Sentiment fallback word lists (simplified)
    this._sentimentPositive = new Set(['success', 'achieved', 'improved', 'increased', 'delivered', 'excellent', 'great', 'significant', 'major', 'key']);
    this._sentimentNegative = new Set(['failed', 'issue', 'problem', 'bug', 'error', 'difficult', 'challenging']);
  }

  /**
   * Split text on sentence boundaries, filter to sentences >= 20 chars.
   * @param {string} text
   * @returns {string[]}
   */
  _splitSentences(text) {
    return text
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 20);
  }

  /**
   * Score a single sentence for achievement likelihood. Returns 0.0–1.0.
   * @param {string} sentence
   * @returns {number}
   */
  _scoreMessage(sentence) {
    let score = 0.0;

    // Reset lastIndex before every exec on /g regexes to avoid stateful drift
    this._verbPattern.lastIndex = 0;
    let verbMatches = 0;
    while (this._verbPattern.exec(sentence) !== null) {
      verbMatches++;
    }
    score += Math.min(0.3, verbMatches * 0.1);

    this._impactPattern.lastIndex = 0;
    let impactMatches = 0;
    while (this._impactPattern.exec(sentence) !== null) {
      impactMatches++;
    }
    score += Math.min(0.4, impactMatches * 0.15);

    if (sentence.length > 100) score += 0.1;
    if (sentence.length > 200) score += 0.1;

    if (this._firstPersonPattern.test(sentence)) score += 0.1;

    return Math.min(1.0, score);
  }

  /**
   * Fallback sentiment scorer using built-in word lists.
   * Returns a float in [-1.0, 1.0].
   * @param {string} text
   * @returns {number}
   */
  _fallbackSentiment(text) {
    const lower = text.toLowerCase();
    let posCount = 0;
    let negCount = 0;

    for (const word of this._sentimentPositive) {
      if (lower.includes(word)) posCount++;
    }
    for (const word of this._sentimentNegative) {
      if (lower.includes(word)) negCount++;
    }

    const total = posCount + negCount;
    if (total === 0) return 0.0;
    return (posCount - negCount) / (posCount + negCount);
  }

  /**
   * Get sentiment as a float [-1.0, 1.0].
   * Delegates to the injected SentimentAnalyzer if present, otherwise falls back.
   * @param {string} text
   * @returns {Promise<number>}
   */
  async _getSentiment(text) {
    if (this._sentiment) {
      return await this._sentiment.scoreToFloat(text);
    }
    return this._fallbackSentiment(text);
  }

  /**
   * Extract ±contextChars characters of context around a sentence within fullText.
   * @param {string} fullText
   * @param {string} sentence
   * @param {number} [contextChars=200]
   * @returns {string}
   */
  _getContext(fullText, sentence, contextChars = 200) {
    const idx = fullText.indexOf(sentence);
    if (idx === -1) return sentence;

    const start = Math.max(0, idx - contextChars);
    const end = Math.min(fullText.length, idx + sentence.length + contextChars);
    return fullText.slice(start, end);
  }

  /**
   * Main post-import hook. Analyzes human messages across the provided
   * conversation IDs and persists detected achievements to the database.
   *
   * @param {string[]} convIds
   * @returns {Promise<{ analyzed: number, conversations: number, totalAchievements: number, errors: string[] }>}
   */
  async runPostImport(convIds) {
    if (this._processing) {
      return { analyzed: 0, conversations: 0, totalAchievements: 0, errors: ['Already processing'] };
    }

    this._processing = true;

    let analyzed = 0;
    let totalAchievements = 0;
    const errors = [];

    try {
      for (const convId of convIds) {
        try {
          const conversation = this._db.getConversation(convId);
          if (!conversation) continue;

          const messages = conversation.messages || [];
          const humanMessages = messages.filter((m) => m.sender === 'human');

          /** @type {Array<{ text: string, score: number, verbMatches: number, hasImpact: boolean, context: string }>} */
          const achievements = [];

          for (const message of humanMessages) {
            const fullText = message.text || '';
            if (!fullText.trim()) continue;

            analyzed++;

            const sentences = this._splitSentences(fullText);

            for (const sentence of sentences) {
              const score = this._scoreMessage(sentence);
              if (score < 0.3 || sentence.length < 20) continue;

              const sentiment = await this._getSentiment(sentence);
              if (sentiment < -0.3) continue; // skip strongly negative

              // Count verb and impact matches for metadata
              this._verbPattern.lastIndex = 0;
              let verbCount = 0;
              while (this._verbPattern.exec(sentence) !== null) {
                verbCount++;
              }

              this._impactPattern.lastIndex = 0;
              const hasImpact = this._impactPattern.test(sentence);

              const context = this._getContext(fullText, sentence, 200);

              achievements.push({
                text: sentence,
                score,
                verbMatches: verbCount,
                hasImpact,
                context,
              });
            }
          }

          // Sort by score descending, cap at 30 per conversation
          achievements.sort((a, b) => b.score - a.score);
          const capped = achievements.slice(0, 30);

          if (capped.length > 0) {
            this._db.saveAchievementsBatch(convId, capped);
            totalAchievements += capped.length;
          }
        } catch (err) {
          errors.push(`convId ${convId}: ${err.message}`);
        }
      }
    } finally {
      this._processing = false;
    }

    return {
      analyzed,
      conversations: convIds.length,
      totalAchievements,
      errors,
    };
  }

  /**
   * Returns true if a post-import analysis run is currently in progress.
   * @returns {boolean}
   */
  isProcessing() {
    return this._processing;
  }
}

module.exports = AchievementDetector;
