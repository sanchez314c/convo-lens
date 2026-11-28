'use strict';

const Database = require('better-sqlite3');
const crypto = require('crypto');
const path = require('path');

class ConvoLensDB {
  constructor(dbPath) {
    this._dbPath = dbPath;
    this._db = new Database(dbPath);
    this._db.pragma('journal_mode = WAL');
    this._db.pragma('foreign_keys = ON');
    this._stmts = {};
    this._init();
  }

  // ---------------------------------------------------------------------------
  // Schema initialization
  // ---------------------------------------------------------------------------

  _init() {
    const db = this._db;

    db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT 'Untitled',
        source TEXT NOT NULL DEFAULT 'unknown',
        starred INTEGER NOT NULL DEFAULT 0,
        created_at TEXT,
        modified_at TEXT,
        message_count INTEGER NOT NULL DEFAULT 0,
        model TEXT,
        content_hash TEXT,
        file_path TEXT,
        imported_at TEXT NOT NULL,
        metadata TEXT
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        msg_index INTEGER NOT NULL,
        sender TEXT NOT NULL,
        text TEXT NOT NULL DEFAULT '',
        timestamp TEXT,
        model TEXT,
        content_hash TEXT,
        metadata TEXT,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS ai_analysis (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        analysis_type TEXT NOT NULL,
        result TEXT NOT NULL,
        provider TEXT,
        model TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS duplicate_pairs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id_a TEXT NOT NULL,
        conversation_id_b TEXT NOT NULL,
        match_type TEXT NOT NULL,
        similarity_score REAL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id_a) REFERENCES conversations(id) ON DELETE CASCADE,
        FOREIGN KEY (conversation_id_b) REFERENCES conversations(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_messages_conversation_id ON messages(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_conversations_content_hash ON conversations(content_hash);
      CREATE INDEX IF NOT EXISTS idx_conversations_source ON conversations(source);
      CREATE INDEX IF NOT EXISTS idx_conversations_created_at ON conversations(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ai_analysis_conversation_id ON ai_analysis(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_duplicate_pairs_a ON duplicate_pairs(conversation_id_a);
      CREATE INDEX IF NOT EXISTS idx_duplicate_pairs_b ON duplicate_pairs(conversation_id_b);
    `);

    // Historian tables (embeddings, insights, threads, tags)
    db.exec(`
      CREATE TABLE IF NOT EXISTS embeddings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        chunk_text TEXT NOT NULL,
        embedding BLOB NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS insights (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        confidence REAL DEFAULT 0.0,
        conversation_ids TEXT,
        metadata TEXT,
        dismissed INTEGER DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS threads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        conversation_ids TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        resolved_at TEXT,
        metadata TEXT
      );

      CREATE TABLE IF NOT EXISTS tags (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        tag TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
        UNIQUE(conversation_id, tag)
      );

      CREATE INDEX IF NOT EXISTS idx_embeddings_conv ON embeddings(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_insights_type ON insights(type);
      CREATE INDEX IF NOT EXISTS idx_insights_dismissed ON insights(dismissed);
      CREATE INDEX IF NOT EXISTS idx_threads_status ON threads(status);
      CREATE INDEX IF NOT EXISTS idx_tags_tag ON tags(tag);
      CREATE INDEX IF NOT EXISTS idx_tags_conv ON tags(conversation_id);
    `);

    // Analysis tables (sentiment, skills, achievements, imports, goals, config)
    db.exec(`
      CREATE TABLE IF NOT EXISTS app_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chat_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT 'New Chat',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS chat_session_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        tools_used TEXT,
        citations TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_chat_session_msgs ON chat_session_messages(session_id);
      CREATE INDEX IF NOT EXISTS idx_chat_sessions_updated ON chat_sessions(updated_at DESC);

      CREATE TABLE IF NOT EXISTS sentiment_data (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        message_id TEXT,
        label TEXT NOT NULL,
        score REAL NOT NULL,
        method TEXT NOT NULL DEFAULT 'lexicon',
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS extracted_skills (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        skill TEXT NOT NULL,
        category TEXT NOT NULL,
        frequency INTEGER NOT NULL DEFAULT 1,
        confidence REAL NOT NULL DEFAULT 0.0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS extracted_achievements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        text TEXT NOT NULL,
        score REAL NOT NULL DEFAULT 0.0,
        verb_matches INTEGER NOT NULL DEFAULT 0,
        has_impact INTEGER NOT NULL DEFAULT 0,
        context TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS conversation_imports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_type TEXT NOT NULL,
        file_path TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        conversation_count INTEGER DEFAULT 0,
        message_count INTEGER DEFAULT 0,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        error_message TEXT
      );

      CREATE TABLE IF NOT EXISTS goals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT,
        target_value REAL,
        current_value REAL DEFAULT 0,
        unit TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        deadline TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_sentiment_conv ON sentiment_data(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_sentiment_label ON sentiment_data(label);
      CREATE INDEX IF NOT EXISTS idx_skills_conv ON extracted_skills(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_skills_skill ON extracted_skills(skill);
      CREATE INDEX IF NOT EXISTS idx_achievements_conv ON extracted_achievements(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_goals_status ON goals(status);
      CREATE INDEX IF NOT EXISTS idx_imports_status ON conversation_imports(status);
    `);

    // FTS5 tables - created separately since CREATE VIRTUAL TABLE IF NOT EXISTS
    // is supported in SQLite but we guard against errors for safety
    this._ensureFTS();

    // Run schema migrations (idempotent)
    this._runMigrations();

    // Prepare cached statements
    this._prepareStatements();
  }

  _runMigrations() {
    // Ensure app_config exists (it does via base schema above, but belt + suspenders)
    this._db.exec(`CREATE TABLE IF NOT EXISTS app_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`);

    const row = this._db.prepare(`SELECT value FROM app_config WHERE key='schema_version'`).get();
    const currentVersion = row ? parseInt(row.value, 10) || 0 : 0;

    const migrations = [
      { version: 1, name: 'corpus_hygiene_pipeline', fn: () => this._migrationCorpusHygiene() },
    ];

    const setVersion = this._db.prepare(
      `INSERT OR REPLACE INTO app_config (key, value, updated_at) VALUES (?, ?, ?)`
    );

    for (const m of migrations) {
      if (m.version > currentVersion) {
        console.log(`[DB] Running migration ${m.version}: ${m.name}`);
        m.fn();
        setVersion.run('schema_version', String(m.version), new Date().toISOString());
      }
    }
  }

  _migrationCorpusHygiene() {
    // Add columns to conversations if missing (SQLite has no ADD COLUMN IF NOT EXISTS)
    const cols = this._db.prepare(`PRAGMA table_info(conversations)`).all().map(c => c.name);
    const addCol = (name, decl) => {
      if (!cols.includes(name)) {
        this._db.exec(`ALTER TABLE conversations ADD COLUMN ${name} ${decl}`);
      }
    };
    addCol('is_junk', 'INTEGER DEFAULT 0');
    addCol('junk_reason', 'TEXT');
    addCol('is_eval', 'INTEGER DEFAULT 0');
    addCol('quality_score', 'INTEGER');
    addCol('cluster_id', 'INTEGER');
    addCol('cluster_version', 'INTEGER');
    addCol('thread_id', 'TEXT');

    this._db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_pipeline_state (
        conversation_id TEXT PRIMARY KEY,
        junk_classified_at TEXT,
        retitled_at TEXT,
        summarized_at TEXT,
        quality_scored_at TEXT,
        clustered_at TEXT,
        threaded_at TEXT,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        ai_title TEXT,
        summary TEXT,
        tags TEXT,
        domain TEXT,
        provider TEXT,
        model TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS cluster_snapshots (
        version INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        algorithm TEXT,
        params TEXT,
        cluster_count INTEGER,
        labels TEXT
      );
      CREATE TABLE IF NOT EXISTS thread_chains (
        thread_id TEXT PRIMARY KEY,
        label TEXT,
        created_at TEXT NOT NULL,
        conversation_ids TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_conv_is_junk ON conversations(is_junk);
      CREATE INDEX IF NOT EXISTS idx_conv_is_eval ON conversations(is_eval);
      CREATE INDEX IF NOT EXISTS idx_conv_cluster ON conversations(cluster_id);
      CREATE INDEX IF NOT EXISTS idx_conv_thread ON conversations(thread_id);
      CREATE INDEX IF NOT EXISTS idx_conv_quality ON conversations(quality_score);
    `);
  }

  _ensureFTS() {
    const db = this._db;

    // Check if FTS tables exist
    const hasMsgFts = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='messages_fts'"
    ).get();

    if (!hasMsgFts) {
      db.exec(`
        CREATE VIRTUAL TABLE messages_fts USING fts5(
          text,
          content='messages',
          content_rowid='rowid',
          tokenize='porter unicode61'
        );

        CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
          INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
        END;

        CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.rowid, old.text);
        END;

        CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.rowid, old.text);
          INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
        END;
      `);
    }

    const hasConvFts = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='conversations_fts'"
    ).get();

    if (!hasConvFts) {
      db.exec(`
        CREATE VIRTUAL TABLE conversations_fts USING fts5(
          title,
          content='conversations',
          content_rowid='rowid',
          tokenize='porter unicode61'
        );

        CREATE TRIGGER IF NOT EXISTS conversations_ai AFTER INSERT ON conversations BEGIN
          INSERT INTO conversations_fts(rowid, title) VALUES (new.rowid, new.title);
        END;

        CREATE TRIGGER IF NOT EXISTS conversations_ad AFTER DELETE ON conversations BEGIN
          INSERT INTO conversations_fts(conversations_fts, rowid, title) VALUES('delete', old.rowid, old.title);
        END;

        CREATE TRIGGER IF NOT EXISTS conversations_au AFTER UPDATE ON conversations BEGIN
          INSERT INTO conversations_fts(conversations_fts, rowid, title) VALUES('delete', old.rowid, old.title);
          INSERT INTO conversations_fts(rowid, title) VALUES (new.rowid, new.title);
        END;
      `);
    }
  }

  _prepareStatements() {
    const db = this._db;

    this._stmts.insertConv = db.prepare(`
      INSERT INTO conversations (id, title, source, starred, created_at, modified_at, message_count, model, content_hash, file_path, imported_at, metadata)
      VALUES (@id, @title, @source, @starred, @created_at, @modified_at, @message_count, @model, @content_hash, @file_path, @imported_at, @metadata)
    `);

    this._stmts.insertMsg = db.prepare(`
      INSERT INTO messages (id, conversation_id, msg_index, sender, text, timestamp, model, content_hash, metadata)
      VALUES (@id, @conversation_id, @msg_index, @sender, @text, @timestamp, @model, @content_hash, @metadata)
    `);

    this._stmts.findByHash = db.prepare(`
      SELECT id FROM conversations WHERE content_hash = ?
    `);

    this._stmts.msgIdExists = db.prepare(`SELECT 1 FROM messages WHERE id = ?`);
    this._stmts.findById = db.prepare(`
      SELECT id FROM conversations WHERE id = ?
    `);

    this._stmts.getConv = db.prepare(`
      SELECT * FROM conversations WHERE id = ?
    `);

    this._stmts.getMessages = db.prepare(`
      SELECT * FROM messages WHERE conversation_id = ? ORDER BY msg_index ASC
    `);

    this._stmts.getAnalysisByType = db.prepare(`
      SELECT * FROM ai_analysis WHERE conversation_id = ? AND analysis_type = ? ORDER BY created_at DESC LIMIT 1
    `);

    this._stmts.getAllAnalysis = db.prepare(`
      SELECT * FROM ai_analysis WHERE conversation_id = ? ORDER BY created_at DESC
    `);

    this._stmts.getDuplicates = db.prepare(`
      SELECT
        CASE WHEN dp.conversation_id_a = ? THEN dp.conversation_id_b ELSE dp.conversation_id_a END as id,
        c.title,
        dp.match_type,
        dp.similarity_score
      FROM duplicate_pairs dp
      JOIN conversations c ON c.id = CASE WHEN dp.conversation_id_a = ? THEN dp.conversation_id_b ELSE dp.conversation_id_a END
      WHERE dp.conversation_id_a = ? OR dp.conversation_id_b = ?
    `);

    this._stmts.deleteConv = db.prepare(`
      DELETE FROM conversations WHERE id = ?
    `);

    this._stmts.insertAnalysis = db.prepare(`
      INSERT INTO ai_analysis (conversation_id, analysis_type, result, provider, model, created_at)
      VALUES (@conversation_id, @analysis_type, @result, @provider, @model, @created_at)
    `);

    this._stmts.insertDuplicate = db.prepare(`
      INSERT INTO duplicate_pairs (conversation_id_a, conversation_id_b, match_type, similarity_score, created_at)
      VALUES (@conversation_id_a, @conversation_id_b, @match_type, @similarity_score, @created_at)
    `);

    this._stmts.convCount = db.prepare(`
      SELECT COUNT(*) as cnt FROM conversations
    `);

    this._stmts.msgCount = db.prepare(`
      SELECT COUNT(*) as cnt FROM messages
    `);

    this._stmts.distinctSources = db.prepare(`
      SELECT DISTINCT source FROM conversations ORDER BY source
    `);

    this._stmts.distinctModels = db.prepare(`
      SELECT DISTINCT model FROM conversations WHERE model IS NOT NULL AND model != '' ORDER BY model
    `);

    this._stmts.dateRange = db.prepare(`
      SELECT MIN(created_at) as min_date, MAX(created_at) as max_date FROM conversations
    `);

    this._stmts.getUnanalyzed = db.prepare(`
      SELECT c.* FROM conversations c
      LEFT JOIN ai_analysis a ON a.conversation_id = c.id
      WHERE a.id IS NULL
      LIMIT ?
    `);

    this._stmts.toggleStar = db.prepare(`
      UPDATE conversations SET starred = ? WHERE id = ?
    `);

    // ── Historian: Embeddings ──────────────────────────────────────────
    this._stmts.insertEmbedding = db.prepare(`
      INSERT INTO embeddings (conversation_id, chunk_index, chunk_text, embedding, created_at)
      VALUES (@conversation_id, @chunk_index, @chunk_text, @embedding, @created_at)
    `);

    this._stmts.getEmbeddingsByConv = db.prepare(`
      SELECT * FROM embeddings WHERE conversation_id = ? ORDER BY chunk_index ASC
    `);

    this._stmts.deleteEmbeddingsByConv = db.prepare(`
      DELETE FROM embeddings WHERE conversation_id = ?
    `);

    this._stmts.embeddingCount = db.prepare(`
      SELECT COUNT(*) as cnt FROM embeddings
    `);

    this._stmts.embeddedConvIds = db.prepare(`
      SELECT DISTINCT conversation_id FROM embeddings
    `);

    this._stmts.allEmbeddings = db.prepare(`
      SELECT id, conversation_id, chunk_index, chunk_text, embedding FROM embeddings
    `);

    // ── Historian: Insights ───────────────────────────────────────────
    this._stmts.insertInsight = db.prepare(`
      INSERT INTO insights (type, title, body, confidence, conversation_ids, metadata, created_at)
      VALUES (@type, @title, @body, @confidence, @conversation_ids, @metadata, @created_at)
    `);

    this._stmts.getInsights = db.prepare(`
      SELECT * FROM insights WHERE dismissed = 0 ORDER BY created_at DESC LIMIT ?
    `);

    this._stmts.getAllInsights = db.prepare(`
      SELECT * FROM insights ORDER BY created_at DESC LIMIT ? OFFSET ?
    `);

    this._stmts.getInsightsByType = db.prepare(`
      SELECT * FROM insights WHERE type = ? AND dismissed = 0 ORDER BY created_at DESC LIMIT ?
    `);

    this._stmts.dismissInsight = db.prepare(`
      UPDATE insights SET dismissed = 1 WHERE id = ?
    `);

    this._stmts.deleteInsight = db.prepare(`
      DELETE FROM insights WHERE id = ?
    `);

    this._stmts.insightCount = db.prepare(`
      SELECT COUNT(*) as cnt FROM insights WHERE dismissed = 0
    `);

    // ── Historian: Threads ────────────────────────────────────────────
    this._stmts.insertThread = db.prepare(`
      INSERT INTO threads (title, description, status, conversation_ids, created_at, updated_at, metadata)
      VALUES (@title, @description, @status, @conversation_ids, @created_at, @updated_at, @metadata)
    `);

    this._stmts.getThreads = db.prepare(`
      SELECT * FROM threads ORDER BY updated_at DESC LIMIT ? OFFSET ?
    `);

    this._stmts.getThreadsByStatus = db.prepare(`
      SELECT * FROM threads WHERE status = ? ORDER BY updated_at DESC LIMIT ?
    `);

    this._stmts.getThread = db.prepare(`
      SELECT * FROM threads WHERE id = ?
    `);

    this._stmts.updateThread = db.prepare(`
      UPDATE threads SET title = @title, description = @description, status = @status,
        conversation_ids = @conversation_ids, updated_at = @updated_at,
        resolved_at = @resolved_at, metadata = @metadata
      WHERE id = @id
    `);

    this._stmts.deleteThread = db.prepare(`
      DELETE FROM threads WHERE id = ?
    `);

    this._stmts.threadCount = db.prepare(`
      SELECT COUNT(*) as cnt FROM threads WHERE status = 'open'
    `);

    // ── Historian: Tags ───────────────────────────────────────────────
    this._stmts.insertTag = db.prepare(`
      INSERT OR IGNORE INTO tags (conversation_id, tag, created_at)
      VALUES (@conversation_id, @tag, @created_at)
    `);

    this._stmts.deleteTag = db.prepare(`
      DELETE FROM tags WHERE conversation_id = ? AND tag = ?
    `);

    this._stmts.getTagsByConv = db.prepare(`
      SELECT tag FROM tags WHERE conversation_id = ? ORDER BY tag ASC
    `);

    this._stmts.getConvsByTag = db.prepare(`
      SELECT conversation_id FROM tags WHERE tag = ?
    `);

    this._stmts.getAllTags = db.prepare(`
      SELECT tag, COUNT(*) as cnt FROM tags GROUP BY tag ORDER BY cnt DESC
    `);

    // ── Analysis: Sentiment ──────────────────────────────────────────
    this._stmts.insertSentiment = db.prepare(`
      INSERT INTO sentiment_data (conversation_id, message_id, label, score, method, created_at)
      VALUES (@conversation_id, @message_id, @label, @score, @method, @created_at)
    `);

    this._stmts.getSentimentByConv = db.prepare(`
      SELECT * FROM sentiment_data WHERE conversation_id = ? ORDER BY id ASC
    `);

    this._stmts.deleteSentimentByConv = db.prepare(`
      DELETE FROM sentiment_data WHERE conversation_id = ?
    `);

    this._stmts.avgSentiment = db.prepare(`
      SELECT AVG(CASE WHEN label = 'POSITIVE' THEN score WHEN label = 'NEGATIVE' THEN -score ELSE 0 END) as avg_score
      FROM sentiment_data
    `);

    this._stmts.sentimentConvCount = db.prepare(`
      SELECT COUNT(DISTINCT conversation_id) as cnt FROM sentiment_data
    `);

    // ── Analysis: Skills ─────────────────────────────────────────────
    this._stmts.insertSkill = db.prepare(`
      INSERT INTO extracted_skills (conversation_id, skill, category, frequency, confidence, created_at)
      VALUES (@conversation_id, @skill, @category, @frequency, @confidence, @created_at)
    `);

    this._stmts.getSkillsByConv = db.prepare(`
      SELECT * FROM extracted_skills WHERE conversation_id = ? ORDER BY confidence DESC
    `);

    this._stmts.deleteSkillsByConv = db.prepare(`
      DELETE FROM extracted_skills WHERE conversation_id = ?
    `);

    this._stmts.topSkills = db.prepare(`
      SELECT skill, category, SUM(frequency) as total_freq, AVG(confidence) as avg_confidence, COUNT(DISTINCT conversation_id) as conv_count
      FROM extracted_skills
      GROUP BY skill
      ORDER BY total_freq DESC
      LIMIT ?
    `);

    this._stmts.allSkillsSummary = db.prepare(`
      SELECT skill, category, SUM(frequency) as total_freq, AVG(confidence) as avg_confidence
      FROM extracted_skills
      GROUP BY skill
      ORDER BY total_freq DESC
    `);

    // ── Analysis: Achievements ───────────────────────────────────────
    this._stmts.insertAchievement = db.prepare(`
      INSERT INTO extracted_achievements (conversation_id, text, score, verb_matches, has_impact, context, created_at)
      VALUES (@conversation_id, @text, @score, @verb_matches, @has_impact, @context, @created_at)
    `);

    this._stmts.getAchievementsByConv = db.prepare(`
      SELECT * FROM extracted_achievements WHERE conversation_id = ? ORDER BY score DESC
    `);

    this._stmts.deleteAchievementsByConv = db.prepare(`
      DELETE FROM extracted_achievements WHERE conversation_id = ?
    `);

    this._stmts.achievementCount = db.prepare(`
      SELECT COUNT(*) as cnt FROM extracted_achievements
    `);

    // ── Imports ──────────────────────────────────────────────────────
    this._stmts.insertImport = db.prepare(`
      INSERT INTO conversation_imports (source_type, file_path, status, started_at)
      VALUES (@source_type, @file_path, @status, @started_at)
    `);

    this._stmts.updateImport = db.prepare(`
      UPDATE conversation_imports
      SET status = @status, conversation_count = @conversation_count,
          message_count = @message_count, completed_at = @completed_at,
          error_message = @error_message
      WHERE id = @id
    `);

    this._stmts.recentImports = db.prepare(`
      SELECT * FROM conversation_imports ORDER BY started_at DESC LIMIT ?
    `);

    // ── Goals ────────────────────────────────────────────────────────
    this._stmts.insertGoal = db.prepare(`
      INSERT INTO goals (title, description, target_value, current_value, unit, status, deadline, created_at, updated_at)
      VALUES (@title, @description, @target_value, @current_value, @unit, @status, @deadline, @created_at, @updated_at)
    `);

    this._stmts.getGoal = db.prepare(`
      SELECT * FROM goals WHERE id = ?
    `);

    this._stmts.getGoals = db.prepare(`
      SELECT * FROM goals ORDER BY created_at DESC
    `);

    this._stmts.getGoalsByStatus = db.prepare(`
      SELECT * FROM goals WHERE status = ? ORDER BY created_at DESC
    `);

    this._stmts.updateGoalFull = db.prepare(`
      UPDATE goals SET title = @title, description = @description, target_value = @target_value,
        current_value = @current_value, unit = @unit, status = @status, deadline = @deadline,
        updated_at = @updated_at, completed_at = @completed_at
      WHERE id = @id
    `);

    this._stmts.deleteGoal = db.prepare(`
      DELETE FROM goals WHERE id = ?
    `);

    this._stmts.goalCount = db.prepare(`
      SELECT COUNT(*) as cnt FROM goals WHERE status = 'open'
    `);

    // ── App Config ───────────────────────────────────────────────────
    this._stmts.getConfig = db.prepare(`
      SELECT value FROM app_config WHERE key = ?
    `);

    this._stmts.setConfig = db.prepare(`
      INSERT INTO app_config (key, value, updated_at) VALUES (@key, @value, @updated_at)
      ON CONFLICT(key) DO UPDATE SET value = @value, updated_at = @updated_at
    `);
  }

  // ---------------------------------------------------------------------------
  // Content hash computation
  // ---------------------------------------------------------------------------

  computeContentHash(messages) {
    if (!Array.isArray(messages) || messages.length === 0) {
      return crypto.createHash('sha256').update('').digest('hex');
    }

    const sorted = messages
      .slice()
      .sort((a, b) => {
        const ai = typeof a.msg_index === 'number' ? a.msg_index : (typeof a.msgIndex === 'number' ? a.msgIndex : 0);
        const bi = typeof b.msg_index === 'number' ? b.msg_index : (typeof b.msgIndex === 'number' ? b.msgIndex : 0);
        return ai - bi;
      });

    const joined = sorted
      .map((m) => m.text || '')
      .join('|');

    return crypto.createHash('sha256').update(joined).digest('hex');
  }

  // ---------------------------------------------------------------------------
  // Insert conversation with messages (transactional)
  // ---------------------------------------------------------------------------

  /**
   * Read-only twin of insertConversation's duplicate checks (content hash,
   * then id). Used by the --dry-run import CLI; insertConversation itself
   * delegates here so the two can never drift apart.
   */
  wouldInsert(conv) {
    if (!conv || !conv.id) {
      throw new Error('Conversation must have an id');
    }

    const messages = conv.messages || [];
    const contentHash = this.computeContentHash(
      messages.map((m, i) => ({ text: m.text || '', msg_index: i }))
    );

    // Check for duplicate by content hash. Skip when there is no text at all:
    // every empty/tool-only conversation hashes to sha256(''), and treating
    // those as duplicates silently dropped distinct sessions.
    const hasText = messages.some((m) => m && m.text);
    const existing = hasText ? this._stmts.findByHash.get(contentHash) : null;
    if (existing) {
      return { insert: false, duplicateOf: existing.id, reason: 'content_hash', contentHash };
    }

    // Check for duplicate by id (prior import may have stored the same conv
    // with different content — e.g. a lightweight index row vs a full export).
    // Treat as duplicate to avoid UNIQUE constraint crashes; skeletons can be
    // upgraded via a separate merge pass.
    const existingById = this._stmts.findById.get(conv.id);
    if (existingById) {
      return { insert: false, duplicateOf: existingById.id, reason: 'id_collision', contentHash };
    }

    return { insert: true, duplicateOf: null, reason: null, contentHash };
  }

  /**
   * Message ids from exports (e.g. ChatGPT node ids) repeat when the same
   * message appears in two different conversations (export copies, branches).
   * messages.id is the primary key, so a repeat used to abort the whole
   * conversation. Keep the source id when free; otherwise scope it to this
   * conversation. Message text is never changed.
   */
  _uniqueMsgId(convId, msgId, index) {
    if (!msgId) return `${convId}-${index}`;
    if (!this._stmts.msgIdExists.get(msgId)) return msgId;
    const scoped = `${convId}:${msgId}`;
    if (!this._stmts.msgIdExists.get(scoped)) return scoped;
    return `${convId}:${msgId}:${index}`;
  }

  insertConversation(conv) {
    const check = this.wouldInsert(conv);
    if (!check.insert) {
      const result = { inserted: false, duplicateOf: check.duplicateOf, id: conv.id };
      // Keep the original return shape: only the id-collision path carried a reason.
      if (check.reason === 'id_collision') result.reason = 'id_collision';
      return result;
    }
    const contentHash = check.contentHash;
    const messages = conv.messages || [];
    const now = new Date().toISOString();

    // Determine primary model from messages or conv-level
    const primaryModel = conv.model || this._extractPrimaryModel(messages);

    // Build metadata JSON from conv.metadata or construct from fields
    const metadata = conv.metadata
      ? (typeof conv.metadata === 'string' ? conv.metadata : JSON.stringify(conv.metadata))
      : null;

    const insertAll = this._db.transaction(() => {
      this._stmts.insertConv.run({
        id: conv.id,
        title: conv.title || 'Untitled',
        source: conv.source || 'unknown',
        starred: conv.starred ? 1 : 0,
        created_at: conv.createdAt || conv.created_at || conv.createTime || now,
        modified_at: conv.modifiedAt || conv.modified_at || conv.modifyTime || now,
        message_count: messages.length,
        model: primaryModel,
        content_hash: contentHash,
        file_path: conv.filePath || conv.file_path || null,
        imported_at: now,
        metadata: metadata,
      });

      for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        const msgMeta = this._buildMessageMetadata(msg);

        this._stmts.insertMsg.run({
          id: this._uniqueMsgId(conv.id, msg.id, i),
          conversation_id: conv.id,
          msg_index: i,
          sender: msg.sender || 'assistant',
          text: msg.text || '',
          timestamp: msg.timestamp || now,
          model: msg.model || null,
          content_hash: msg.text
            ? crypto.createHash('sha256').update(msg.text).digest('hex')
            : null,
          metadata: msgMeta,
        });
      }
    });

    insertAll();

    return { inserted: true, duplicateOf: null, id: conv.id };
  }

  _extractPrimaryModel(messages) {
    if (!messages || messages.length === 0) return null;

    const counts = {};
    for (const msg of messages) {
      const m = msg.model;
      if (m) {
        counts[m] = (counts[m] || 0) + 1;
      }
    }

    let best = null;
    let bestCount = 0;
    for (const [model, count] of Object.entries(counts)) {
      if (count > bestCount) {
        best = model;
        bestCount = count;
      }
    }

    return best;
  }

  _buildMessageMetadata(msg) {
    const meta = {};
    let hasMeta = false;

    if (msg.metadata && typeof msg.metadata === 'object') {
      if (msg.metadata.effort) { meta.effort = msg.metadata.effort; hasMeta = true; }
      if (msg.metadata.mode) { meta.mode = msg.metadata.mode; hasMeta = true; }
      if (msg.metadata.webSearchResults !== undefined) {
        meta.webSearchResults = msg.metadata.webSearchResults;
        hasMeta = true;
      }
    }

    if (msg.effort) { meta.effort = msg.effort; hasMeta = true; }
    if (msg.mode) { meta.mode = msg.mode; hasMeta = true; }

    if (Array.isArray(msg.thinkingSteps) && msg.thinkingSteps.length > 0) {
      meta.thinkingSteps = msg.thinkingSteps;
      hasMeta = true;
    }
    if (msg.thinkingStartTime) {
      meta.thinkingStartTime = msg.thinkingStartTime;
      hasMeta = true;
    }
    if (msg.thinkingEndTime) {
      meta.thinkingEndTime = msg.thinkingEndTime;
      hasMeta = true;
    }

    return hasMeta ? JSON.stringify(meta) : null;
  }

  // ---------------------------------------------------------------------------
  // Query: get single conversation with all related data
  // ---------------------------------------------------------------------------

  getConversation(id) {
    const conv = this._stmts.getConv.get(id);
    if (!conv) return null;

    const messages = this._stmts.getMessages.all(id).map((row) => ({
      id: row.id,
      conversation_id: row.conversation_id,
      msg_index: row.msg_index,
      sender: row.sender,
      text: row.text,
      timestamp: row.timestamp,
      model: row.model,
      content_hash: row.content_hash,
      metadata: this._parseJSON(row.metadata),
    }));

    const analysisRows = this._stmts.getAllAnalysis.all(id);
    const analysis = {};
    for (const row of analysisRows) {
      // Query orders by created_at DESC, so first row per type is newest
      if (!analysis[row.analysis_type]) {
        analysis[row.analysis_type] = {
          id: row.id,
          result: this._parseJSON(row.result),
          provider: row.provider,
          model: row.model,
          created_at: row.created_at,
        };
      }
    }

    const duplicates = this._stmts.getDuplicates.all(id, id, id, id);

    return {
      id: conv.id,
      title: conv.title,
      source: conv.source,
      starred: conv.starred === 1,
      created_at: conv.created_at,
      modified_at: conv.modified_at,
      message_count: conv.message_count,
      model: conv.model,
      content_hash: conv.content_hash,
      file_path: conv.file_path,
      imported_at: conv.imported_at,
      metadata: this._parseJSON(conv.metadata),
      messages,
      analysis,
      duplicates,
    };
  }

  // ---------------------------------------------------------------------------
  // Query: conversation list (no messages, for sidebar)
  // ---------------------------------------------------------------------------

  getConversationList(options) {
    const opts = options || {};
    const sort = opts.sort || 'newest';
    const source = opts.source || null;
    const hideJunk = opts.hideJunk !== false; // default true
    const hideEval = opts.hideEval !== false; // default true
    const limit = opts.limit || 100;
    const offset = opts.offset || 0;

    let orderClause;
    switch (sort) {
      case 'oldest':
        orderClause = 'c.created_at ASC';
        break;
      case 'most-messages':
        orderClause = 'c.message_count DESC';
        break;
      case 'title-az':
        orderClause = 'c.title ASC';
        break;
      case 'newest':
      default:
        orderClause = 'c.created_at DESC';
        break;
    }

    const whereParts = [];
    const params = [];

    if (source) {
      whereParts.push('c.source = ?');
      params.push(source);
    }
    if (hideJunk) whereParts.push('(c.is_junk IS NULL OR c.is_junk = 0)');
    if (hideEval) whereParts.push('(c.is_eval IS NULL OR c.is_eval = 0)');
    const whereClause = whereParts.length ? ('WHERE ' + whereParts.join(' AND ')) : '';

    const sql = `
      SELECT
        c.id,
        c.title,
        c.source,
        c.starred,
        c.created_at,
        c.modified_at,
        c.message_count,
        c.model,
        c.content_hash,
        c.file_path,
        c.imported_at,
        c.metadata,
        CASE WHEN a.id IS NOT NULL THEN 1 ELSE 0 END as has_analysis,
        CASE WHEN dp.id IS NOT NULL THEN 1 ELSE 0 END as is_duplicate
      FROM conversations c
      LEFT JOIN ai_analysis a ON a.conversation_id = c.id
      LEFT JOIN duplicate_pairs dp ON dp.conversation_id_a = c.id OR dp.conversation_id_b = c.id
      ${whereClause}
      GROUP BY c.id
      ORDER BY ${orderClause}
      LIMIT ? OFFSET ?
    `;

    params.push(limit, offset);

    const rows = this._db.prepare(sql).all(...params);

    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      source: row.source,
      starred: row.starred === 1,
      created_at: row.created_at,
      modified_at: row.modified_at,
      message_count: row.message_count,
      model: row.model,
      content_hash: row.content_hash,
      file_path: row.file_path,
      imported_at: row.imported_at,
      metadata: this._parseJSON(row.metadata),
      has_analysis: row.has_analysis === 1,
      is_duplicate: row.is_duplicate === 1,
    }));
  }

  // ---------------------------------------------------------------------------
  // Full-text search
  // ---------------------------------------------------------------------------

  search(query, options) {
    if (!query || !query.trim()) {
      return { results: [], total: 0 };
    }

    const opts = options || {};
    const source = opts.source || null;
    const limit = opts.limit || 50;
    const offset = opts.offset || 0;

    // Sanitize FTS5 query: wrap each term in quotes to avoid syntax errors
    const sanitized = this._sanitizeFTSQuery(query);
    if (!sanitized) {
      return { results: [], total: 0 };
    }

    // Search messages via FTS5
    let msgWhereExtra = '';
    const msgParams = [sanitized];

    if (source) {
      msgWhereExtra = ' AND c.source = ?';
      msgParams.push(source);
    }

    const msgSql = `
      SELECT
        m.conversation_id,
        m.sender,
        snippet(messages_fts, 0, '<mark>', '</mark>', '...', 40) as snippet
      FROM messages_fts
      JOIN messages m ON m.rowid = messages_fts.rowid
      JOIN conversations c ON c.id = m.conversation_id
      WHERE messages_fts MATCH ?${msgWhereExtra}
      ORDER BY messages_fts.rank
      LIMIT ?
    `;
    // Cap matched rows in SQL: common terms match 10^4+ messages on a large
    // corpus and snippet() per row stalls the main process. Results are the
    // best-ranked hits; `capped` tells the caller the total is a floor.
    const SEARCH_ROW_CAP = opts.rowCap || 2000;
    msgParams.push(SEARCH_ROW_CAP);

    let msgRows;
    try {
      msgRows = this._db.prepare(msgSql).all(...msgParams);
    } catch (_) {
      // FTS query syntax error - fall back to empty results
      msgRows = [];
    }

    // Search conversation titles via FTS5
    let titleWhereExtra = '';
    const titleParams = [sanitized];

    if (source) {
      titleWhereExtra = ' AND c.source = ?';
      titleParams.push(source);
    }

    const titleSql = `
      SELECT
        c.id as conversation_id,
        snippet(conversations_fts, 0, '<mark>', '</mark>', '...', 40) as snippet
      FROM conversations_fts
      JOIN conversations c ON c.rowid = conversations_fts.rowid
      WHERE conversations_fts MATCH ?${titleWhereExtra}
      ORDER BY conversations_fts.rank
      LIMIT ?
    `;
    titleParams.push(SEARCH_ROW_CAP);

    let titleRows;
    try {
      titleRows = this._db.prepare(titleSql).all(...titleParams);
    } catch (_) {
      titleRows = [];
    }

    // Group results by conversation, most matches first
    const convMap = new Map(); // convId -> {snippets: [{text, sender}], matchCount}

    for (const row of msgRows) {
      if (!convMap.has(row.conversation_id)) {
        convMap.set(row.conversation_id, { snippets: [], matchCount: 0 });
      }
      const entry = convMap.get(row.conversation_id);
      entry.snippets.push({ text: row.snippet, sender: row.sender });
      entry.matchCount++;
    }

    for (const row of titleRows) {
      if (!convMap.has(row.conversation_id)) {
        convMap.set(row.conversation_id, { snippets: [], matchCount: 0 });
      }
      const entry = convMap.get(row.conversation_id);
      entry.snippets.push({ text: row.snippet, sender: 'title' });
      entry.matchCount++;
    }

    // Sort by match count descending
    const sortedIds = Array.from(convMap.entries())
      .sort((a, b) => b[1].matchCount - a[1].matchCount);

    const total = sortedIds.length;

    // Paginate
    const paged = sortedIds.slice(offset, offset + limit);

    // Fetch conversation metadata for each result
    const results = [];
    for (const [convId, data] of paged) {
      const conv = this._stmts.getConv.get(convId);
      if (!conv) continue;

      results.push({
        conversation: {
          id: conv.id,
          title: conv.title,
          source: conv.source,
          starred: conv.starred === 1,
          created_at: conv.created_at,
          modified_at: conv.modified_at,
          message_count: conv.message_count,
          model: conv.model,
          imported_at: conv.imported_at,
          metadata: this._parseJSON(conv.metadata),
        },
        snippets: data.snippets,
      });
    }

    const capped = msgRows.length >= SEARCH_ROW_CAP || titleRows.length >= SEARCH_ROW_CAP;
    return { results, total, capped };
  }

  _sanitizeFTSQuery(query) {
    // Strip characters that break FTS5 syntax, wrap terms in double quotes
    const cleaned = query.replace(/[^\w\s]/g, ' ').trim();
    if (!cleaned) return null;

    const terms = cleaned.split(/\s+/).filter(Boolean);
    if (terms.length === 0) return null;

    // Quote each term and join with spaces (implicit AND in FTS5)
    return terms.map((t) => `"${t}"`).join(' ');
  }

  // ---------------------------------------------------------------------------
  // Stats
  // ---------------------------------------------------------------------------

  getStats() {
    const convCount = this._stmts.convCount.get().cnt;
    const msgCount = this._stmts.msgCount.get().cnt;
    const sources = this._stmts.distinctSources.all().map((r) => r.source);
    const models = this._stmts.distinctModels.all().map((r) => r.model);
    const range = this._stmts.dateRange.get();

    return {
      conversationCount: convCount,
      messageCount: msgCount,
      sources,
      models,
      dateRange: {
        from: range.min_date || null,
        to: range.max_date || null,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Sources
  // ---------------------------------------------------------------------------

  getSources() {
    return this._stmts.distinctSources.all().map((r) => r.source);
  }

  // ---------------------------------------------------------------------------
  // Duplicate detection
  // ---------------------------------------------------------------------------

  findByContentHash(hash) {
    if (!hash) return null;
    const row = this._stmts.findByHash.get(hash);
    return row ? row.id : null;
  }

  saveDuplicatePair(idA, idB, matchType, score) {
    this._stmts.insertDuplicate.run({
      conversation_id_a: idA,
      conversation_id_b: idB,
      match_type: matchType,
      similarity_score: score !== undefined ? score : null,
      created_at: new Date().toISOString(),
    });
  }

  getDuplicates(conversationId) {
    return this._stmts.getDuplicates.all(
      conversationId, conversationId, conversationId, conversationId
    ).map((row) => ({
      id: row.id,
      title: row.title,
      match_type: row.match_type,
      similarity_score: row.similarity_score,
    }));
  }

  clearDuplicatePairsByType(matchType) {
    if (!matchType) return 0;
    const r = this._db.prepare(`DELETE FROM duplicate_pairs WHERE match_type = ?`).run(matchType);
    return r.changes;
  }

  getDuplicatePairStats() {
    const total = this._db.prepare(`SELECT COUNT(*) AS n FROM duplicate_pairs`).get().n;
    const byType = this._db.prepare(`
      SELECT match_type, COUNT(*) AS n, MIN(similarity_score) AS min_sim, MAX(similarity_score) AS max_sim
      FROM duplicate_pairs GROUP BY match_type
    `).all();
    return { total, byType };
  }

  getAllDuplicatePairsWithTitles(limit = 500) {
    return this._db.prepare(`
      SELECT
        dp.id AS pair_id,
        dp.conversation_id_a AS id_a,
        ca.title AS title_a,
        ca.source AS source_a,
        ca.message_count AS msgs_a,
        dp.conversation_id_b AS id_b,
        cb.title AS title_b,
        cb.source AS source_b,
        cb.message_count AS msgs_b,
        dp.match_type,
        dp.similarity_score,
        dp.created_at
      FROM duplicate_pairs dp
      JOIN conversations ca ON ca.id = dp.conversation_id_a
      JOIN conversations cb ON cb.id = dp.conversation_id_b
      ORDER BY dp.similarity_score DESC, dp.created_at DESC
      LIMIT ?
    `).all(limit);
  }

  deleteDuplicatePair(pairId) {
    const r = this._db.prepare(`DELETE FROM duplicate_pairs WHERE id = ?`).run(pairId);
    return r.changes;
  }

  getValidConversationIdSet() {
    const rows = this._db.prepare(`SELECT id FROM conversations`).all();
    return new Set(rows.map(r => r.id));
  }

  deleteOrphanEmbeddings() {
    const r = this._db.prepare(`
      DELETE FROM embeddings
      WHERE conversation_id NOT IN (SELECT id FROM conversations)
    `).run();
    return r.changes;
  }

  /**
   * Pull the concatenated, normalized message text for a conversation.
   * Used by the Jaccard pair validator.
   */
  // ---------------------------------------------------------------------------
  // Pipeline state + summary helpers (corpus hygiene)
  // ---------------------------------------------------------------------------

  getPipelineStateCounts() {
    const total = this._db.prepare(`SELECT COUNT(*) AS n FROM conversations`).get().n;
    const row = this._db.prepare(`
      SELECT
        SUM(CASE WHEN junk_classified_at IS NOT NULL THEN 1 ELSE 0 END) AS junk_done,
        SUM(CASE WHEN retitled_at IS NOT NULL THEN 1 ELSE 0 END) AS retitle_done,
        SUM(CASE WHEN summarized_at IS NOT NULL THEN 1 ELSE 0 END) AS summary_done,
        SUM(CASE WHEN quality_scored_at IS NOT NULL THEN 1 ELSE 0 END) AS quality_done,
        SUM(CASE WHEN clustered_at IS NOT NULL THEN 1 ELSE 0 END) AS cluster_done,
        SUM(CASE WHEN threaded_at IS NOT NULL THEN 1 ELSE 0 END) AS thread_done
      FROM conversation_pipeline_state
    `).get();
    return {
      total,
      junk: row.junk_done || 0,
      retitle: row.retitle_done || 0,
      summary: row.summary_done || 0,
      quality: row.quality_done || 0,
      cluster: row.cluster_done || 0,
      thread: row.thread_done || 0,
    };
  }

  markPipelineStageDone(conversationId, stage) {
    const col = ({
      junk: 'junk_classified_at',
      retitle: 'retitled_at',
      summary: 'summarized_at',
      quality: 'quality_scored_at',
      cluster: 'clustered_at',
      thread: 'threaded_at',
    })[stage];
    if (!col) throw new Error('unknown stage: ' + stage);
    const now = new Date().toISOString();
    this._db.prepare(`
      INSERT INTO conversation_pipeline_state (conversation_id, ${col}) VALUES (?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET ${col} = excluded.${col}
    `).run(conversationId, now);
  }

  getPipelinePendingIds(stage, limit = 5000) {
    const col = ({
      junk: 'junk_classified_at',
      retitle: 'retitled_at',
      summary: 'summarized_at',
      quality: 'quality_scored_at',
      cluster: 'clustered_at',
      thread: 'threaded_at',
    })[stage];
    if (!col) throw new Error('unknown stage: ' + stage);
    return this._db.prepare(`
      SELECT c.id FROM conversations c
      LEFT JOIN conversation_pipeline_state ps ON ps.conversation_id = c.id
      WHERE ps.${col} IS NULL
      LIMIT ?
    `).all(limit).map(r => r.id);
  }

  setJunkFlag(conversationId, isJunk, reason) {
    this._db.prepare(`UPDATE conversations SET is_junk = ?, junk_reason = ? WHERE id = ?`)
      .run(isJunk ? 1 : 0, reason || null, conversationId);
  }

  setEvalFlag(conversationId, isEval) {
    this._db.prepare(`UPDATE conversations SET is_eval = ? WHERE id = ?`)
      .run(isEval ? 1 : 0, conversationId);
  }

  setQualityScore(conversationId, score) {
    this._db.prepare(`UPDATE conversations SET quality_score = ? WHERE id = ?`)
      .run(score, conversationId);
  }

  saveSummary({ conversationId, aiTitle, summary, tags, domain, provider, model }) {
    this._db.prepare(`
      INSERT INTO conversation_summaries (conversation_id, ai_title, summary, tags, domain, provider, model, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET
        ai_title = excluded.ai_title,
        summary = excluded.summary,
        tags = excluded.tags,
        domain = excluded.domain,
        provider = excluded.provider,
        model = excluded.model,
        created_at = excluded.created_at
    `).run(
      conversationId,
      aiTitle || null,
      summary || null,
      tags ? (Array.isArray(tags) ? JSON.stringify(tags) : tags) : null,
      domain || null,
      provider || null,
      model || null,
      new Date().toISOString(),
    );
  }

  getTitleRepetitionCounts() {
    // Returns Map<title, count> for titles appearing more than once
    const rows = this._db.prepare(`
      SELECT title, COUNT(*) AS n FROM conversations WHERE title IS NOT NULL GROUP BY title HAVING n > 1
    `).all();
    const m = new Map();
    for (const r of rows) m.set(r.title, r.n);
    return m;
  }

  getConversationForClassify(conversationId) {
    const conv = this._db.prepare(`SELECT id, title, source, message_count, is_junk, is_eval FROM conversations WHERE id = ?`).get(conversationId);
    if (!conv) return null;
    const msgs = this._db.prepare(`
      SELECT sender, text FROM messages WHERE conversation_id = ? ORDER BY msg_index ASC
    `).all(conversationId);
    return { ...conv, messages: msgs };
  }

  getConversationFullText(conversationId) {
    const rows = this._db.prepare(`
      SELECT text FROM messages WHERE conversation_id = ? ORDER BY msg_index ASC
    `).all(conversationId);
    return rows.map(r => r.text || '').join('\n');
  }

  /**
   * Bulk-resolve every duplicate_pairs row by deleting whichever side has
   * fewer messages. Equal-length pairs are left alone (no deterministic
   * winner). ON DELETE CASCADE cleans up the pair rows automatically.
   *
   * @returns {{ deleted: number, skippedEqual: number, pairsResolved: number, pairsRemaining: number }}
   */
  /**
   * Resolve every equal-message-count duplicate pair by applying a tiebreaker
   * chain: starred > total text length > imported_at > alphabetical id.
   * Deletes the loser side. Pairs where both msg counts differ are left for
   * bulkKeepLonger() to handle.
   *
   * @returns {{ deleted:number, resolvedByStar:number, resolvedByTextLen:number, resolvedByImportedAt:number, resolvedById:number, pairsRemaining:number }}
   */
  bulkResolveEqualLength() {
    const rows = this._db.prepare(`
      SELECT dp.id AS pair_id, dp.conversation_id_a AS id_a, dp.conversation_id_b AS id_b,
             ca.starred AS star_a, cb.starred AS star_b,
             ca.imported_at AS imp_a, cb.imported_at AS imp_b,
             (SELECT COALESCE(SUM(LENGTH(text)),0) FROM messages WHERE conversation_id = ca.id) AS txt_a,
             (SELECT COALESCE(SUM(LENGTH(text)),0) FROM messages WHERE conversation_id = cb.id) AS txt_b
      FROM duplicate_pairs dp
      JOIN conversations ca ON ca.id = dp.conversation_id_a
      JOIN conversations cb ON cb.id = dp.conversation_id_b
      WHERE ca.message_count = cb.message_count
    `).all();

    let resolvedByStar = 0, resolvedByTextLen = 0, resolvedByImportedAt = 0, resolvedById = 0;
    const toDelete = new Set();

    for (const p of rows) {
      let loser = null;
      // 1. starred wins
      if ((p.star_a ? 1 : 0) !== (p.star_b ? 1 : 0)) {
        loser = p.star_a ? p.id_b : p.id_a;
        resolvedByStar += 1;
      }
      // 2. longer total text wins
      else if (p.txt_a !== p.txt_b) {
        loser = p.txt_a > p.txt_b ? p.id_b : p.id_a;
        resolvedByTextLen += 1;
      }
      // 3. newer imported_at wins
      else if (p.imp_a !== p.imp_b && p.imp_a && p.imp_b) {
        loser = p.imp_a > p.imp_b ? p.id_b : p.id_a;
        resolvedByImportedAt += 1;
      }
      // 4. alphabetical id as final tiebreaker (deterministic)
      else if (p.id_a !== p.id_b) {
        loser = p.id_a < p.id_b ? p.id_b : p.id_a;
        resolvedById += 1;
      }
      if (loser) toDelete.add(loser);
    }

    const deleteStmt = this._stmts.deleteConv;
    const runAll = this._db.transaction((ids) => {
      for (const id of ids) deleteStmt.run(id);
    });
    runAll([...toDelete]);

    const pairsRemaining = this._db.prepare(`SELECT COUNT(*) AS n FROM duplicate_pairs`).get().n;
    return {
      deleted: toDelete.size,
      resolvedByStar, resolvedByTextLen, resolvedByImportedAt, resolvedById,
      pairsRemaining,
    };
  }

  bulkKeepLonger() {
    const pairs = this._db.prepare(`
      SELECT
        dp.id AS pair_id,
        dp.conversation_id_a AS id_a,
        ca.message_count AS msgs_a,
        dp.conversation_id_b AS id_b,
        cb.message_count AS msgs_b
      FROM duplicate_pairs dp
      JOIN conversations ca ON ca.id = dp.conversation_id_a
      JOIN conversations cb ON cb.id = dp.conversation_id_b
    `).all();

    const toDelete = new Set();
    let skippedEqual = 0;
    let pairsResolved = 0;
    for (const p of pairs) {
      if (p.msgs_a === p.msgs_b) {
        skippedEqual += 1;
        continue;
      }
      // mark the shorter side for deletion
      toDelete.add(p.msgs_a < p.msgs_b ? p.id_a : p.id_b);
      pairsResolved += 1;
    }

    // Delete in one transaction. ON DELETE CASCADE removes any duplicate_pairs
    // rows referencing the deleted conv id, plus messages/embeddings/etc.
    const deleteStmt = this._stmts.deleteConv;
    const runAll = this._db.transaction((ids) => {
      for (const id of ids) deleteStmt.run(id);
    });
    runAll([...toDelete]);

    const pairsRemaining = this._db.prepare(`SELECT COUNT(*) AS n FROM duplicate_pairs`).get().n;
    return { deleted: toDelete.size, skippedEqual, pairsResolved, pairsRemaining };
  }

  // ---------------------------------------------------------------------------
  // AI Analysis
  // ---------------------------------------------------------------------------

  saveAIAnalysis(conversationId, type, result, provider, model) {
    const resultStr = typeof result === 'string' ? result : JSON.stringify(result);
    this._stmts.insertAnalysis.run({
      conversation_id: conversationId,
      analysis_type: type,
      result: resultStr,
      provider: provider || null,
      model: model || null,
      created_at: new Date().toISOString(),
    });
  }

  getAIAnalysis(conversationId, type) {
    const row = this._stmts.getAnalysisByType.get(conversationId, type);
    if (!row) return null;
    return this._parseJSON(row.result);
  }

  getAllAnalysis(conversationId) {
    return this._stmts.getAllAnalysis.all(conversationId).map((row) => ({
      id: row.id,
      analysis_type: row.analysis_type,
      result: this._parseJSON(row.result),
      provider: row.provider,
      model: row.model,
      created_at: row.created_at,
    }));
  }

  getUnanalyzedConversations(limit) {
    const rows = this._stmts.getUnanalyzed.all(limit || 50);
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      source: row.source,
      starred: row.starred === 1,
      created_at: row.created_at,
      modified_at: row.modified_at,
      message_count: row.message_count,
      model: row.model,
      content_hash: row.content_hash,
      file_path: row.file_path,
      imported_at: row.imported_at,
      metadata: this._parseJSON(row.metadata),
    }));
  }

  // ---------------------------------------------------------------------------
  // Star toggle
  // ---------------------------------------------------------------------------

  toggleStar(id, starred) {
    this._stmts.toggleStar.run(starred ? 1 : 0, id);
  }

  // ---------------------------------------------------------------------------
  // Delete
  // ---------------------------------------------------------------------------

  deleteConversation(id) {
    // CASCADE handles messages, ai_analysis, and duplicate_pairs
    this._stmts.deleteConv.run(id);
  }

  // ---------------------------------------------------------------------------
  // Historian: Embeddings
  // ---------------------------------------------------------------------------

  insertEmbedding(conversationId, chunkIndex, chunkText, embeddingBuffer) {
    this._stmts.insertEmbedding.run({
      conversation_id: conversationId,
      chunk_index: chunkIndex,
      chunk_text: chunkText,
      embedding: embeddingBuffer,
      created_at: new Date().toISOString(),
    });
  }

  insertEmbeddingsBatch(conversationId, chunks) {
    const now = new Date().toISOString();
    const insert = this._db.transaction(() => {
      // Clear existing embeddings for this conversation
      this._stmts.deleteEmbeddingsByConv.run(conversationId);
      for (let i = 0; i < chunks.length; i++) {
        this._stmts.insertEmbedding.run({
          conversation_id: conversationId,
          chunk_index: i,
          chunk_text: chunks[i].text,
          embedding: chunks[i].embedding,
          created_at: now,
        });
      }
    });
    insert();
  }

  getEmbeddingsByConversation(conversationId) {
    return this._stmts.getEmbeddingsByConv.all(conversationId);
  }

  getAllEmbeddings() {
    return this._stmts.allEmbeddings.all();
  }

  getEmbeddedConversationIds() {
    return new Set(this._stmts.embeddedConvIds.all().map(r => r.conversation_id));
  }

  getEmbeddingCount() {
    return this._stmts.embeddingCount.get().cnt;
  }

  getUnembeddedConversations(limit) {
    return this._db.prepare(`
      SELECT c.id, c.title, c.message_count
      FROM conversations c
      LEFT JOIN (SELECT DISTINCT conversation_id FROM embeddings) e ON e.conversation_id = c.id
      WHERE e.conversation_id IS NULL
      ORDER BY c.created_at DESC
      LIMIT ?
    `).all(limit || 500);
  }

  // ---------------------------------------------------------------------------
  // Historian: Insights
  // ---------------------------------------------------------------------------

  insertInsight(type, title, body, confidence, conversationIds, metadata) {
    return this._stmts.insertInsight.run({
      type,
      title,
      body,
      confidence: confidence || 0,
      conversation_ids: JSON.stringify(conversationIds || []),
      metadata: metadata ? JSON.stringify(metadata) : null,
      created_at: new Date().toISOString(),
    });
  }

  getInsights(limit) {
    return this._stmts.getInsights.all(limit || 20).map(r => ({
      ...r,
      conversation_ids: this._parseJSON(r.conversation_ids) || [],
      metadata: this._parseJSON(r.metadata),
      dismissed: r.dismissed === 1,
    }));
  }

  getAllInsights(limit, offset) {
    return this._stmts.getAllInsights.all(limit || 50, offset || 0).map(r => ({
      ...r,
      conversation_ids: this._parseJSON(r.conversation_ids) || [],
      metadata: this._parseJSON(r.metadata),
      dismissed: r.dismissed === 1,
    }));
  }

  getInsightsByType(type, limit) {
    return this._stmts.getInsightsByType.all(type, limit || 10).map(r => ({
      ...r,
      conversation_ids: this._parseJSON(r.conversation_ids) || [],
      metadata: this._parseJSON(r.metadata),
      dismissed: r.dismissed === 1,
    }));
  }

  dismissInsight(id) {
    this._stmts.dismissInsight.run(id);
  }

  deleteInsight(id) {
    this._stmts.deleteInsight.run(id);
  }

  getInsightCount() {
    return this._stmts.insightCount.get().cnt;
  }

  // ---------------------------------------------------------------------------
  // Historian: Threads
  // ---------------------------------------------------------------------------

  insertThread(title, description, conversationIds, metadata) {
    const now = new Date().toISOString();
    return this._stmts.insertThread.run({
      title,
      description: description || '',
      status: 'open',
      conversation_ids: JSON.stringify(conversationIds || []),
      created_at: now,
      updated_at: now,
      metadata: metadata ? JSON.stringify(metadata) : null,
    });
  }

  getThreads(limit, offset) {
    return this._stmts.getThreads.all(limit || 50, offset || 0).map(r => this._hydrateThread(r));
  }

  getThreadsByStatus(status, limit) {
    return this._stmts.getThreadsByStatus.all(status, limit || 50).map(r => this._hydrateThread(r));
  }

  getThread(id) {
    const row = this._stmts.getThread.get(id);
    return row ? this._hydrateThread(row) : null;
  }

  updateThread(id, updates) {
    const existing = this._stmts.getThread.get(id);
    if (!existing) return false;

    const now = new Date().toISOString();
    this._stmts.updateThread.run({
      id,
      title: updates.title !== undefined ? updates.title : existing.title,
      description: updates.description !== undefined ? updates.description : existing.description,
      status: updates.status !== undefined ? updates.status : existing.status,
      conversation_ids: updates.conversationIds
        ? JSON.stringify(updates.conversationIds)
        : existing.conversation_ids,
      updated_at: now,
      resolved_at: updates.status === 'resolved' ? now : existing.resolved_at,
      metadata: updates.metadata
        ? JSON.stringify(updates.metadata)
        : existing.metadata,
    });
    return true;
  }

  deleteThread(id) {
    this._stmts.deleteThread.run(id);
  }

  getOpenThreadCount() {
    return this._stmts.threadCount.get().cnt;
  }

  _hydrateThread(row) {
    return {
      ...row,
      conversation_ids: this._parseJSON(row.conversation_ids) || [],
      metadata: this._parseJSON(row.metadata),
    };
  }

  // ---------------------------------------------------------------------------
  // Historian: Tags
  // ---------------------------------------------------------------------------

  addTag(conversationId, tag) {
    this._stmts.insertTag.run({
      conversation_id: conversationId,
      tag: tag.toLowerCase().trim(),
      created_at: new Date().toISOString(),
    });
  }

  removeTag(conversationId, tag) {
    this._stmts.deleteTag.run(conversationId, tag.toLowerCase().trim());
  }

  getTagsForConversation(conversationId) {
    return this._stmts.getTagsByConv.all(conversationId).map(r => r.tag);
  }

  getConversationsByTag(tag) {
    return this._stmts.getConvsByTag.all(tag.toLowerCase().trim()).map(r => r.conversation_id);
  }

  getAllTags() {
    return this._stmts.getAllTags.all().map(r => ({ tag: r.tag, count: r.cnt }));
  }

  // ---------------------------------------------------------------------------
  // Historian: Stats (extended)
  // ---------------------------------------------------------------------------

  getHistorianStats() {
    const base = this.getStats();
    return {
      ...base,
      embeddingCount: this.getEmbeddingCount(),
      insightCount: this.getInsightCount(),
      openThreadCount: this.getOpenThreadCount(),
      tagCount: this.getAllTags().length,
    };
  }

  // ---------------------------------------------------------------------------
  // Sentiment
  // ---------------------------------------------------------------------------

  saveSentimentBatch(conversationId, results) {
    const now = new Date().toISOString();
    const insert = this._db.transaction(() => {
      this._stmts.deleteSentimentByConv.run(conversationId);
      for (const r of results) {
        this._stmts.insertSentiment.run({
          conversation_id: conversationId,
          message_id: r.messageId || null,
          label: r.label,
          score: r.score,
          method: r.method || 'lexicon',
          created_at: now,
        });
      }
    });
    insert();
  }

  getSentimentForConversation(conversationId) {
    return this._stmts.getSentimentByConv.all(conversationId);
  }

  getAvgSentiment() {
    const row = this._stmts.avgSentiment.get();
    return row ? (row.avg_score || 0) : 0;
  }

  getSentimentTimeline(days) {
    const since = new Date();
    since.setDate(since.getDate() - (days || 30));
    const sinceStr = since.toISOString();

    const rows = this._db.prepare(`
      SELECT DATE(s.created_at) as date,
             AVG(CASE WHEN s.label = 'POSITIVE' THEN s.score WHEN s.label = 'NEGATIVE' THEN -s.score ELSE 0 END) as avg_score,
             COUNT(*) as count
      FROM sentiment_data s
      WHERE s.created_at >= ?
      GROUP BY DATE(s.created_at)
      ORDER BY date ASC
    `).all(sinceStr);

    return rows;
  }

  // ---------------------------------------------------------------------------
  // Skills
  // ---------------------------------------------------------------------------

  saveSkillsBatch(conversationId, skills) {
    const now = new Date().toISOString();
    const insert = this._db.transaction(() => {
      this._stmts.deleteSkillsByConv.run(conversationId);
      for (const s of skills) {
        this._stmts.insertSkill.run({
          conversation_id: conversationId,
          skill: s.skill,
          category: s.category,
          frequency: s.frequency || 1,
          confidence: s.confidence || 0,
          created_at: now,
        });
      }
    });
    insert();
  }

  getSkillsForConversation(conversationId) {
    return this._stmts.getSkillsByConv.all(conversationId);
  }

  getTopSkillsSummary(limit) {
    return this._stmts.topSkills.all(limit || 10).map(r => ({
      skill: r.skill,
      category: r.category,
      totalFrequency: r.total_freq,
      avgConfidence: r.avg_confidence,
      conversationCount: r.conv_count,
    }));
  }

  getAllSkillsSummary() {
    return this._stmts.allSkillsSummary.all().map(r => ({
      skill: r.skill,
      category: r.category,
      totalFrequency: r.total_freq,
      avgConfidence: r.avg_confidence,
    }));
  }

  // ---------------------------------------------------------------------------
  // Achievements
  // ---------------------------------------------------------------------------

  saveAchievementsBatch(conversationId, achievements) {
    const now = new Date().toISOString();
    const insert = this._db.transaction(() => {
      this._stmts.deleteAchievementsByConv.run(conversationId);
      for (const a of achievements) {
        this._stmts.insertAchievement.run({
          conversation_id: conversationId,
          text: a.text,
          score: a.score || 0,
          verb_matches: a.verbMatches || 0,
          has_impact: a.hasImpact ? 1 : 0,
          context: a.context || null,
          created_at: now,
        });
      }
    });
    insert();
  }

  getAchievementsForConversation(conversationId) {
    return this._stmts.getAchievementsByConv.all(conversationId).map(r => ({
      ...r,
      has_impact: r.has_impact === 1,
    }));
  }

  getAchievementCount() {
    return this._stmts.achievementCount.get().cnt;
  }

  // ---------------------------------------------------------------------------
  // Import Audit Trail
  // ---------------------------------------------------------------------------

  startImport(sourceType, filePath) {
    const result = this._stmts.insertImport.run({
      source_type: sourceType || 'file',
      file_path: filePath || null,
      status: 'processing',
      started_at: new Date().toISOString(),
    });
    return result.lastInsertRowid;
  }

  completeImport(importId, data) {
    this._stmts.updateImport.run({
      id: importId,
      status: data.status || 'completed',
      conversation_count: data.conversationCount || 0,
      message_count: data.messageCount || 0,
      completed_at: new Date().toISOString(),
      error_message: data.errorMessage || null,
    });
  }

  getRecentImports(limit) {
    return this._stmts.recentImports.all(limit || 10);
  }

  // ---------------------------------------------------------------------------
  // Goals
  // ---------------------------------------------------------------------------

  createGoal(data) {
    const now = new Date().toISOString();
    const result = this._stmts.insertGoal.run({
      title: data.title,
      description: data.description || null,
      target_value: data.targetValue || null,
      current_value: data.currentValue || 0,
      unit: data.unit || null,
      status: data.status || 'open',
      deadline: data.deadline || null,
      created_at: now,
      updated_at: now,
    });
    return { id: result.lastInsertRowid };
  }

  getGoal(id) {
    return this._stmts.getGoal.get(id) || null;
  }

  getGoals(options) {
    const opts = options || {};
    if (opts.status) {
      return this._stmts.getGoalsByStatus.all(opts.status);
    }
    return this._stmts.getGoals.all();
  }

  updateGoal(id, updates) {
    const existing = this._stmts.getGoal.get(id);
    if (!existing) return false;

    const now = new Date().toISOString();
    const newStatus = updates.status !== undefined ? updates.status : existing.status;

    this._stmts.updateGoalFull.run({
      id,
      title: updates.title !== undefined ? updates.title : existing.title,
      description: updates.description !== undefined ? updates.description : existing.description,
      target_value: updates.targetValue !== undefined ? updates.targetValue : existing.target_value,
      current_value: updates.currentValue !== undefined ? updates.currentValue : existing.current_value,
      unit: updates.unit !== undefined ? updates.unit : existing.unit,
      status: newStatus,
      deadline: updates.deadline !== undefined ? updates.deadline : existing.deadline,
      updated_at: now,
      completed_at: newStatus === 'completed' ? now : existing.completed_at,
    });
    return true;
  }

  deleteGoal(id) {
    this._stmts.deleteGoal.run(id);
  }

  getOpenGoalCount() {
    return this._stmts.goalCount.get().cnt;
  }

  // ---------------------------------------------------------------------------
  // App Config
  // ---------------------------------------------------------------------------

  getConfig(key) {
    const row = this._stmts.getConfig.get(key);
    return row ? row.value : null;
  }

  setConfig(key, value) {
    this._stmts.setConfig.run({
      key,
      value: String(value),
      updated_at: new Date().toISOString(),
    });
  }

  // ---------------------------------------------------------------------------
  // Analytics Aggregation
  // ---------------------------------------------------------------------------

  getActivityBySource() {
    return this._db.prepare(`
      SELECT source, COUNT(*) as count FROM conversations GROUP BY source ORDER BY count DESC
    `).all();
  }

  getConversationsOverTime(days) {
    const since = new Date();
    since.setDate(since.getDate() - (days || 30));
    const sinceStr = since.toISOString();

    return this._db.prepare(`
      SELECT DATE(created_at) as date, COUNT(*) as count
      FROM conversations
      WHERE created_at >= ?
      GROUP BY DATE(created_at)
      ORDER BY date ASC
    `).all(sinceStr);
  }

  // ---------------------------------------------------------------------------
  // Chat Sessions (Historian agent conversation persistence)
  // ---------------------------------------------------------------------------

  createChatSession(id, title) {
    const now = new Date().toISOString();
    this._db.prepare(`
      INSERT INTO chat_sessions (id, title, created_at, updated_at, message_count)
      VALUES (?, ?, ?, ?, 0)
    `).run(id, title || 'New Chat', now, now);
    return { id, title: title || 'New Chat', created_at: now, updated_at: now, message_count: 0 };
  }

  listChatSessions(limit = 50) {
    return this._db.prepare(`
      SELECT id, title, created_at, updated_at, message_count
      FROM chat_sessions
      ORDER BY updated_at DESC
      LIMIT ?
    `).all(limit);
  }

  getChatSessionMessages(sessionId) {
    return this._db.prepare(`
      SELECT role, content, tools_used, citations, created_at
      FROM chat_session_messages
      WHERE session_id = ?
      ORDER BY id ASC
    `).all(sessionId).map(m => ({
      role: m.role,
      content: m.content,
      toolsUsed: m.tools_used ? JSON.parse(m.tools_used) : [],
      citations: m.citations ? JSON.parse(m.citations) : [],
      createdAt: m.created_at,
    }));
  }

  addChatSessionMessage(sessionId, role, content, toolsUsed, citations) {
    const now = new Date().toISOString();
    this._db.prepare(`
      INSERT INTO chat_session_messages (session_id, role, content, tools_used, citations, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      sessionId, role, content,
      toolsUsed ? JSON.stringify(toolsUsed) : null,
      citations ? JSON.stringify(citations) : null,
      now
    );
    this._db.prepare(`
      UPDATE chat_sessions SET updated_at = ?, message_count = message_count + 1 WHERE id = ?
    `).run(now, sessionId);
  }

  updateChatSessionTitle(sessionId, title) {
    this._db.prepare(`UPDATE chat_sessions SET title = ? WHERE id = ?`).run(title, sessionId);
  }

  deleteChatSession(sessionId) {
    this._db.prepare(`DELETE FROM chat_sessions WHERE id = ?`).run(sessionId);
  }

  // ---------------------------------------------------------------------------
  // Utility
  // ---------------------------------------------------------------------------

  // Raw better-sqlite3 connection — for standalone scripts (scripts/import-cli.js)
  // that need their own tables/transactions on the same connection.
  get rawDb() {
    return this._db;
  }

  close() {
    if (this._db) {
      this._db.close();
      this._db = null;
    }
  }

  _parseJSON(str) {
    if (!str) return {};
    try {
      return JSON.parse(str);
    } catch (_) {
      return {};
    }
  }
}

module.exports = ConvoLensDB;
