/**
 * Database IPC Handlers
 *
 * IPC handlers for SQLite database operations.
 * Uses better-sqlite3 for synchronous database access.
 */

import { ipcMain, IpcMainInvokeEvent } from 'electron';
import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

/**
 * Initialize database schema
 */
function initializeSchema(db: Database.Database): void {
  // Users table
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT,
      avatar_url TEXT,
      created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      updated_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
    );
  `);

  // Conversations table (merged from LifeLens and AlignedMindMirror)
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      title TEXT,
      platform TEXT,
      conversation_import_id TEXT,
      message_count INTEGER DEFAULT 0,
      imported_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      updated_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (conversation_import_id) REFERENCES conversation_imports(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_conversations_user_id ON conversations(user_id);
    CREATE INDEX IF NOT EXISTS idx_conversations_import_id ON conversations(conversation_import_id);
    CREATE INDEX IF NOT EXISTS idx_conversations_created_at ON conversations(created_at DESC);
  `);

  // Messages table
  db.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system')),
      content TEXT NOT NULL,
      metadata TEXT,
      created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_messages_conversation_id ON messages(conversation_id);
    CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at);
  `);

  // Conversation imports table
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversation_imports (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      file_name TEXT NOT NULL,
      file_path TEXT,
      platform TEXT,
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'processing', 'completed', 'failed')),
      message_count INTEGER DEFAULT 0,
      error_message TEXT,
      created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      updated_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      completed_at INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_imports_user_id ON conversation_imports(user_id);
    CREATE INDEX IF NOT EXISTS idx_imports_status ON conversation_imports(status);
  `);

  // Insights table (from LifeLens)
  db.exec(`
    CREATE TABLE IF NOT EXISTS insights (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      conversation_id TEXT,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      sentiment_score REAL,
      confidence REAL,
      metadata TEXT,
      created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_insights_user_id ON insights(user_id);
    CREATE INDEX IF NOT EXISTS idx_insights_conversation_id ON insights(conversation_id);
    CREATE INDEX IF NOT EXISTS idx_insights_type ON insights(type);
  `);

  // Goals table (from LifeLens)
  db.exec(`
    CREATE TABLE IF NOT EXISTS goals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      target_value INTEGER,
      current_value INTEGER DEFAULT 0,
      unit TEXT,
      deadline INTEGER,
      status TEXT DEFAULT 'active' CHECK(status IN ('active', 'completed', 'paused', 'cancelled')),
      created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      updated_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      completed_at INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_goals_user_id ON goals(user_id);
    CREATE INDEX IF NOT EXISTS idx_goals_status ON goals(status);
  `);

  // Behavior patterns table (from LifeLens)
  db.exec(`
    CREATE TABLE IF NOT EXISTS behavior_patterns (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      pattern_type TEXT NOT NULL,
      pattern_name TEXT NOT NULL,
      description TEXT,
      frequency INTEGER DEFAULT 1,
      last_detected INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      sentiment_impact REAL,
      metadata TEXT,
      created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      updated_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_patterns_user_id ON behavior_patterns(user_id);
    CREATE INDEX IF NOT EXISTS idx_patterns_type ON behavior_patterns(pattern_type);
  `);

  // Sentiment data table (from resume-builder)
  db.exec(`
    CREATE TABLE IF NOT EXISTS sentiment_data (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      message_id TEXT,
      timestamp INTEGER NOT NULL,
      message_type TEXT CHECK(message_type IN ('user', 'assistant')),
      label TEXT CHECK(label IN ('POSITIVE', 'NEGATIVE', 'NEUTRAL')),
      score REAL NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_sentiment_conversation_id ON sentiment_data(conversation_id);
    CREATE INDEX IF NOT EXISTS idx_sentiment_timestamp ON sentiment_data(timestamp);
  `);

  // Extracted skills table (from resume-builder)
  db.exec(`
    CREATE TABLE IF NOT EXISTS extracted_skills (
      id TEXT PRIMARY KEY,
      conversation_id TEXT,
      user_id TEXT,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      frequency INTEGER DEFAULT 1,
      confidence REAL NOT NULL,
      sources TEXT,
      created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(conversation_id, name)
    );

    CREATE INDEX IF NOT EXISTS idx_skills_conversation_id ON extracted_skills(conversation_id);
    CREATE INDEX IF NOT EXISTS idx_skills_user_id ON extracted_skills(user_id);
    CREATE INDEX IF NOT EXISTS idx_skills_category ON extracted_skills(category);
  `);

  // Extracted achievements table (from resume-builder)
  db.exec(`
    CREATE TABLE IF NOT EXISTS extracted_achievements (
      id TEXT PRIMARY KEY,
      conversation_id TEXT,
      user_id TEXT,
      description TEXT NOT NULL,
      context TEXT,
      sentiment_score REAL,
      date INTEGER,
      skills TEXT,
      created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_achievements_conversation_id ON extracted_achievements(conversation_id);
    CREATE INDEX IF NOT EXISTS idx_achievements_user_id ON extracted_achievements(user_id);
  `);

  // FAISS chunks table (from AlignedMindMirror)
  db.exec(`
    CREATE TABLE IF NOT EXISTS faiss_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      text TEXT NOT NULL,
      embedding BLOB,
      insights TEXT,
      created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      UNIQUE(conversation_id, chunk_index)
    );

    CREATE INDEX IF NOT EXISTS idx_faiss_conversation_id ON faiss_chunks(conversation_id);
  `);
}

/**
 * Get database connection
 */
function getDatabase(dbPath: string): Database.Database {
  const dbDir = path.dirname(dbPath);

  // Ensure directory exists
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  const db = new Database(dbPath);

  // Enable foreign keys
  db.pragma('foreign_keys = ON');

  // Set journal mode to WAL for better concurrency
  db.pragma('journal_mode = WAL');

  // Initialize schema
  initializeSchema(db);

  return db;
}

/**
 * Register database IPC handlers
 */
export function registerDatabaseHandlers(ipcMain: typeof Electron.ipcMain, dbPath: string): void {
  const db = getDatabase(dbPath);

  console.log('[MindSight] Database handlers registered');

  // Generic query
  ipcMain.handle('db:query', (_event: IpcMainInvokeEvent, sql: string, params: any[] = []) => {
    try {
      const stmt = db.prepare(sql);
      const results = stmt.all(...params);
      return { success: true, data: results };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Generic execute
  ipcMain.handle('db:execute', (_event: IpcMainInvokeEvent, sql: string, params: any[] = []) => {
    try {
      const stmt = db.prepare(sql);
      const result = stmt.run(...params);
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Get conversations
  ipcMain.handle('db:getConversations', (_event: IpcMainInvokeEvent, options: any = {}) => {
    try {
      const rawLimit = Number(options?.limit ?? 50);
      const rawOffset = Number(options?.offset ?? 0);
      const limit = Math.min(Math.max(isNaN(rawLimit) ? 50 : rawLimit, 1), 500);
      const offset = Math.max(isNaN(rawOffset) ? 0 : rawOffset, 0);
      const { userId, search } = options || {};

      let sql = 'SELECT * FROM conversations';
      const params: any[] = [];

      const conditions: string[] = [];
      if (userId) {
        conditions.push('user_id = ?');
        params.push(userId);
      }
      if (search) {
        conditions.push('title LIKE ?');
        params.push(`%${search}%`);
      }

      if (conditions.length > 0) {
        sql += ' WHERE ' + conditions.join(' AND ');
      }

      sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
      params.push(limit, offset);

      const stmt = db.prepare(sql);
      const conversations = stmt.all(...params);

      return { success: true, data: conversations };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Get single conversation
  ipcMain.handle('db:getConversation', (_event: IpcMainInvokeEvent, id: string) => {
    try {
      const stmt = db.prepare('SELECT * FROM conversations WHERE id = ?');
      const conversation = stmt.get(id);
      return { success: true, data: conversation };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Create conversation
  ipcMain.handle('db:createConversation', (_event: IpcMainInvokeEvent, data: any) => {
    try {
      const stmt = db.prepare(`
        INSERT INTO conversations (id, user_id, title, platform, conversation_import_id, message_count)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const result = stmt.run(
        data.id,
        data.userId || null,
        data.title || 'New Conversation',
        data.platform || null,
        data.importId || null,
        data.messageCount || 0
      );
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Update conversation
  ipcMain.handle('db:updateConversation', (_event: IpcMainInvokeEvent, id: string, data: any) => {
    try {
      const updates: string[] = [];
      const params: any[] = [];

      if (data.title !== undefined) {
        updates.push('title = ?');
        params.push(data.title);
      }
      if (data.messageCount !== undefined) {
        updates.push('message_count = ?');
        params.push(data.messageCount);
      }

      updates.push("updated_at = strftime('%s', 'now') * 1000");

      params.push(id);

      const stmt = db.prepare(`UPDATE conversations SET ${updates.join(', ')} WHERE id = ?`);
      const result = stmt.run(...params);
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Delete conversation
  ipcMain.handle('db:deleteConversation', (_event: IpcMainInvokeEvent, id: string) => {
    try {
      const stmt = db.prepare('DELETE FROM conversations WHERE id = ?');
      const result = stmt.run(id);
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Get messages for conversation
  ipcMain.handle('db:getMessages', (_event: IpcMainInvokeEvent, conversationId: string) => {
    try {
      const stmt = db.prepare(
        'SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC'
      );
      const messages = stmt.all(conversationId);
      return { success: true, data: messages };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Create message
  ipcMain.handle('db:createMessage', (_event: IpcMainInvokeEvent, data: any) => {
    try {
      const stmt = db.prepare(`
        INSERT INTO messages (id, conversation_id, role, content, metadata)
        VALUES (?, ?, ?, ?, ?)
      `);
      const result = stmt.run(
        data.id,
        data.conversationId,
        data.role,
        data.content,
        JSON.stringify(data.metadata || {})
      );
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Get insights
  ipcMain.handle('db:getInsights', (_event: IpcMainInvokeEvent, options: any = {}) => {
    try {
      const rawLimit = Number(options?.limit ?? 20);
      const limit = Math.min(Math.max(isNaN(rawLimit) ? 20 : rawLimit, 1), 500);
      const { userId, conversationId, type } = options || {};

      let sql = 'SELECT * FROM insights';
      const params: any[] = [];
      const conditions: string[] = [];

      if (userId) {
        conditions.push('user_id = ?');
        params.push(userId);
      }
      if (conversationId) {
        conditions.push('conversation_id = ?');
        params.push(conversationId);
      }
      if (type) {
        conditions.push('type = ?');
        params.push(type);
      }

      if (conditions.length > 0) {
        sql += ' WHERE ' + conditions.join(' AND ');
      }

      sql += ' ORDER BY created_at DESC LIMIT ?';
      params.push(limit);

      const stmt = db.prepare(sql);
      const insights = stmt.all(...params);

      return { success: true, data: insights };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Create insight
  ipcMain.handle('db:createInsight', (_event: IpcMainInvokeEvent, data: any) => {
    try {
      const stmt = db.prepare(`
        INSERT INTO insights (id, user_id, conversation_id, type, title, content, sentiment_score, confidence, metadata)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const result = stmt.run(
        data.id,
        data.userId || null,
        data.conversationId || null,
        data.type,
        data.title,
        data.content,
        data.sentimentScore || null,
        data.confidence || null,
        JSON.stringify(data.metadata || {})
      );
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Get goals
  ipcMain.handle('db:getGoals', (_event: IpcMainInvokeEvent, options: any = {}) => {
    try {
      const { userId, status } = options;

      let sql = 'SELECT * FROM goals';
      const params: any[] = [];
      const conditions: string[] = [];

      if (userId) {
        conditions.push('user_id = ?');
        params.push(userId);
      }
      if (status) {
        conditions.push('status = ?');
        params.push(status);
      }

      if (conditions.length > 0) {
        sql += ' WHERE ' + conditions.join(' AND ');
      }

      sql += ' ORDER BY created_at DESC';

      const stmt = db.prepare(sql);
      const goals = stmt.all(...params);

      return { success: true, data: goals };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Update goal
  ipcMain.handle('db:updateGoal', (_event: IpcMainInvokeEvent, id: string, data: any) => {
    try {
      const updates: string[] = [];
      const params: any[] = [];

      if (data.currentValue !== undefined) {
        updates.push('current_value = ?');
        params.push(data.currentValue);
      }
      if (data.status !== undefined) {
        updates.push('status = ?');
        params.push(data.status);
        if (data.status === 'completed') {
          updates.push("completed_at = strftime('%s', 'now') * 1000");
        }
      }

      updates.push("updated_at = strftime('%s', 'now') * 1000");

      params.push(id);

      const stmt = db.prepare(`UPDATE goals SET ${updates.join(', ')} WHERE id = ?`);
      const result = stmt.run(...params);
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Create goal
  ipcMain.handle('db:createGoal', (_event: IpcMainInvokeEvent, data: any) => {
    try {
      const stmt = db.prepare(`
        INSERT INTO goals (id, user_id, title, description, target_value, current_value, unit, deadline, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const result = stmt.run(
        data.id,
        data.userId || null,
        data.title,
        data.description || null,
        data.targetValue || 1,
        data.currentValue || 0,
        data.unit || null,
        data.deadline || null,
        data.status || 'active'
      );
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Get last import timestamp (completed_at of the most recent successful import)
  ipcMain.handle('db:getLastImportTime', async () => {
    try {
      const stmt = db.prepare(
        "SELECT completed_at FROM conversation_imports WHERE status = 'completed' ORDER BY completed_at DESC LIMIT 1"
      );
      const row = stmt.get() as { completed_at: number | null } | undefined;
      return { success: true, data: row?.completed_at ?? null };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });
}
