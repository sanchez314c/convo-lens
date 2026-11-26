'use strict';

// ---------------------------------------------------------------------------
// Post-Import Pipeline
// ---------------------------------------------------------------------------
// Tier 1 of the corpus hygiene system. Every new conversation flows through
// a registered set of stages in order. Stages are stateless per-conv,
// idempotent (skip if already done), independent (one failure doesn't block
// the rest), and individually disable-able via app_config.
//
// Stage contract:
//   {
//     name:     'junk' | 'retitle' | ... (matches pipeline_state col-stem)
//     label:    human-readable name for logs/UI
//     enabled:  ({ db }) => bool
//     run:      async ({ db, conversationIds, onProgress, config }) => { processed, errors }
//     perConv:  bool  — true = Tier 1 streaming, false = Tier 2 batch-once
//   }
// ---------------------------------------------------------------------------

class PostImportPipeline {
  constructor({ db, aiClient, onProgress } = {}) {
    this._db = db;
    this._aiClient = aiClient || null;
    this._stages = [];
    this._running = false;
    this._onProgress = onProgress || null;
  }

  setAIClient(aiClient) { this._aiClient = aiClient; }

  register(stage) {
    if (!stage || !stage.name || typeof stage.run !== 'function') {
      throw new Error('stage must have { name, run }');
    }
    this._stages.push(stage);
  }

  getRegisteredStages() {
    return this._stages.map(s => ({ name: s.name, label: s.label || s.name, perConv: s.perConv !== false }));
  }

  isRunning() { return this._running; }

  _emitProgress(obj) {
    if (this._onProgress) {
      try { this._onProgress(obj); } catch (_) { /* never let progress subscribers break the pipeline */ }
    }
  }

  _stageEnabled(stage) {
    // Respect app_config flag 'pipeline.<stage.name>.enabled' (default true)
    const row = this._db._db.prepare(`SELECT value FROM app_config WHERE key = ?`).get(`pipeline.${stage.name}.enabled`);
    if (row && row.value === 'false') return false;
    if (typeof stage.enabled === 'function') {
      try { return stage.enabled({ db: this._db }) !== false; }
      catch (_) { return true; }
    }
    return true;
  }

  /**
   * Run the Tier 1 per-conv pipeline over a specific set of conv IDs
   * (typically newly imported/embedded). Each stage sees the same ID list,
   * but internally skips any conv already marked complete for that stage.
   */
  async runForConversations(conversationIds, opts = {}) {
    if (!Array.isArray(conversationIds) || conversationIds.length === 0) {
      return { totals: {}, skipped: 'no ids' };
    }
    if (this._running) return { totals: {}, skipped: 'already running' };
    this._running = true;
    const totals = {};
    try {
      for (const stage of this._stages) {
        if (stage.perConv === false) continue; // Tier 2 only
        if (!this._stageEnabled(stage)) {
          totals[stage.name] = { skipped: 'disabled' };
          continue;
        }
        this._emitProgress({ phase: 'stage_start', stage: stage.name, total: conversationIds.length });
        try {
          const r = await stage.run({
            db: this._db,
            aiClient: this._aiClient,
            conversationIds,
            onProgress: (p) => this._emitProgress({ ...p, stage: stage.name }),
            config: opts,
          });
          totals[stage.name] = r || {};
        } catch (err) {
          console.error(`[Pipeline] stage ${stage.name} threw:`, err);
          totals[stage.name] = { error: err.message };
        }
        this._emitProgress({ phase: 'stage_done', stage: stage.name, result: totals[stage.name] });
      }
    } finally {
      this._running = false;
    }
    return { totals };
  }

  /**
   * Run a single Tier 2 stage against the whole corpus on demand.
   */
  async runCorpusStage(stageName, opts = {}) {
    if (this._running) return { skipped: 'already running' };
    const stage = this._stages.find(s => s.name === stageName);
    if (!stage) return { error: 'unknown stage: ' + stageName };
    this._running = true;
    try {
      this._emitProgress({ phase: 'stage_start', stage: stageName });
      const r = await stage.run({
        db: this._db,
        aiClient: this._aiClient,
        onProgress: (p) => this._emitProgress({ ...p, stage: stageName }),
        config: opts,
      });
      this._emitProgress({ phase: 'stage_done', stage: stageName, result: r });
      return r;
    } catch (err) {
      console.error('[Pipeline] corpus stage', stageName, 'threw:', err);
      return { error: err.message };
    } finally {
      this._running = false;
    }
  }

  /**
   * Backfill: walk pending ids per stage and process them.
   * Used once after migration to process the 12K existing corpus.
   */
  async backfillAll(opts = {}) {
    if (this._running) return { skipped: 'already running' };
    this._running = true;
    const totals = {};
    try {
      for (const stage of this._stages) {
        if (stage.perConv === false) continue;
        if (!this._stageEnabled(stage)) {
          totals[stage.name] = { skipped: 'disabled' };
          continue;
        }
        const pending = this._db.getPipelinePendingIds(stage.name, opts.limit || 100000);
        if (pending.length === 0) {
          totals[stage.name] = { processed: 0, note: 'nothing pending' };
          continue;
        }
        this._emitProgress({ phase: 'stage_start', stage: stage.name, total: pending.length });
        try {
          const r = await stage.run({
            db: this._db,
            conversationIds: pending,
            onProgress: (p) => this._emitProgress({ ...p, stage: stage.name }),
            config: opts,
          });
          totals[stage.name] = r || {};
        } catch (err) {
          console.error(`[Pipeline] backfill ${stage.name} threw:`, err);
          totals[stage.name] = { error: err.message };
        }
        this._emitProgress({ phase: 'stage_done', stage: stage.name, result: totals[stage.name] });
      }
    } finally {
      this._running = false;
    }
    return { totals };
  }
}

module.exports = PostImportPipeline;
