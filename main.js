const { app, BrowserWindow, dialog, ipcMain, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

// Linux Electron sandbox fix
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-setuid-sandbox');

// Linux transparency flags
app.commandLine.appendSwitch('enable-transparent-visuals');
app.commandLine.appendSwitch('disable-gpu-compositing');

let mainWindow = null;
let db = null;
let aiClient = null;
let importAgent = null;
let historian = null;
let embeddingsPipeline = null;
let insightEngine = null;
let SentimentAnalyzer = null;
let SkillExtractor = null;
let AchievementDetector = null;
let DeviceDetector = null;
let sentimentAnalyzer = null;
let skillExtractor = null;
let achievementDetector = null;
let tray = null;

app.isQuitting = false;

const SUPPORTED_EXTENSIONS = new Set(['.json', '.txt', '.md', '.pdf']);
const MAX_FILE_SIZE = 200 * 1024 * 1024; // 200MB

// ─── Late-loaded modules (after app ready) ────────────────────────────

let ConvoLensDB, AIClient, ImportAgent, parsers, sourceAdapters, Historian, EmbeddingsPipeline, InsightEngine;

function loadModules() {
  ConvoLensDB = require('./lib/database');
  AIClient = require('./lib/ai-client');
  ImportAgent = require('./lib/import-agent');
  parsers = require('./lib/parsers');
  sourceAdapters = require('./lib/source-adapters');
  Historian = require('./lib/historian');
  EmbeddingsPipeline = require('./lib/embeddings');
  InsightEngine = require('./lib/insights');
  SentimentAnalyzer = require('./lib/sentiment');
  SkillExtractor = require('./lib/skills');
  AchievementDetector = require('./lib/achievements');
  DeviceDetector = require('./lib/device');
}

// ─── Window ───────────────────────────────────────────────────────────

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    frame: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  if (process.env.NODE_ENV === 'development') {
    mainWindow.webContents.openDevTools();
  }

  // Right-click context menu for copy
  mainWindow.webContents.on('context-menu', (_event, params) => {
    if (params.selectionText) {
      const ctxMenu = Menu.buildFromTemplate([
        { label: 'Copy', role: 'copy' },
        { type: 'separator' },
        { label: 'Select All', role: 'selectAll' },
      ]);
      ctxMenu.popup();
    }
  });

  mainWindow.on('close', (e) => {
    if (!app.isQuitting) {
      try {
        const trayEnabled = db && db.getConfig('tray_enabled');
        if (trayEnabled === 'true') {
          e.preventDefault();
          mainWindow.hide();
          return;
        }
      } catch (_) {}
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ─── Menu ─────────────────────────────────────────────────────────────

function buildMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Import Files',
          accelerator: 'CmdOrCtrl+O',
          click: () => handleImportFiles()
        },
        {
          label: 'Import Directory',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => handleImportDirectory()
        },
        { type: 'separator' },
        {
          label: 'Settings',
          accelerator: 'CmdOrCtrl+,',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('show-settings');
            }
          }
        },
        { type: 'separator' },
        {
          label: 'Exit',
          accelerator: 'CmdOrCtrl+Q',
          click: () => app.quit()
        }
      ]
    },
    {
      label: 'AI',
      submenu: [
        {
          label: 'Re-analyze All Conversations',
          click: () => {
            if (importAgent) {
              importAgent.analyzeAll();
            }
          }
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

// ─── File Type Detection ──────────────────────────────────────────────

function getFileType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.json': return 'json';
    case '.txt': return 'text';
    case '.md': return 'markdown';
    case '.pdf': return 'pdf';
    default: return 'unknown';
  }
}

// ─── Single File Processing ───────────────────────────────────────────

async function processFile(filePath) {
  const stat = await fsp.stat(filePath);

  if (stat.size > MAX_FILE_SIZE) {
    return {
      path: filePath,
      name: path.basename(filePath),
      type: getFileType(filePath),
      size: stat.size,
      error: `File exceeds 200MB limit (${(stat.size / 1024 / 1024).toFixed(1)}MB)`
    };
  }

  const type = getFileType(filePath);
  const result = {
    path: filePath,
    name: path.basename(filePath),
    type,
    size: stat.size,
    modifiedAt: stat.mtime.toISOString()
  };

  try {
    if (type === 'json') {
      const raw = await fsp.readFile(filePath, 'utf-8');
      result.content = JSON.parse(raw);
    } else if (type === 'text' || type === 'markdown') {
      result.content = await fsp.readFile(filePath, 'utf-8');
    } else if (type === 'pdf') {
      const pdfParse = require('pdf-parse');
      const buffer = await fsp.readFile(filePath);
      const pdfData = await pdfParse(buffer);
      result.content = pdfData.text;
    }
  } catch (err) {
    result.error = `Failed to process: ${err.message}`;
  }

  return result;
}

// ─── Recursive Directory Walk ─────────────────────────────────────────

async function walkDirectory(dirPath) {
  const files = [];

  async function walk(currentPath) {
    let entries;
    try {
      entries = await fsp.readdir(currentPath, { withFileTypes: true });
    } catch (_err) {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentPath, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (SUPPORTED_EXTENSIONS.has(ext)) {
          files.push(fullPath);
        }
      }
    }
  }

  await walk(dirPath);
  return files;
}

// ─── Import Pipeline (File -> Parse -> DB -> AI Queue) ────────────────

async function importFilesToDB(filePaths) {
  const total = filePaths.length;
  let inserted = 0;
  let duplicates = 0;
  let errors = 0;
  const errorDetails = [];
  const newConvIds = [];

  let importId = null;
  try {
    importId = db.startImport('file', filePaths && filePaths[0] ? filePaths[0] : null);
  } catch (_) {}

  // Clear mapping cache for fresh batch detection (reused across same-format files)
  if (importAgent) importAgent.clearMappingCache();

  for (let i = 0; i < total; i++) {
    const filePath = filePaths[i];
    const fileName = path.basename(filePath);

    // Send progress
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('import-progress', {
        current: i + 1,
        total,
        fileName
      });
    }

    // Step 1: Read file
    const fileResult = await processFile(filePath);
    if (fileResult.error) {
      errors++;
      console.error('Import error:', fileName, fileResult.error);
      continue;
    }

    // Step 2: Detect known formats first, fall back to AI agent
    let conversations = [];
    try {
      if (fileResult.type === 'json' && sourceAdapters.isBoltAIExport(fileResult.content)) {
        // BoltAI format detected — use direct parser (no AI needed)
        conversations = sourceAdapters.parseBoltAIExport(fileResult.content);
        console.log('[Import] BoltAI format detected, extracted', conversations.length, 'conversations from', fileName);
      } else {
        // Unknown format — AI agent analyzes structure and extracts
        const aiResult = await importAgent.detectAndExtract(fileResult.content, fileName);
        if (aiResult && aiResult.length > 0) {
          conversations = aiResult;
          console.log('[Import] AI extracted', conversations.length, 'conversations from', fileName);
        } else {
          errors++;
          errorDetails.push(fileName + ': AI could not extract conversations');
          console.error('[Import] AI agent could not extract conversations from', fileName);
          continue;
        }
      }
    } catch (err) {
      errors++;
      errorDetails.push(fileName + ': ' + err.message);
      console.error('[Import] extraction failed for', fileName, ':', err.message);
      continue;
    }

    // Step 3: Insert each conversation into DB
    for (const conv of conversations) {
      try {
        conv.filePath = filePath;
        const result = db.insertConversation(conv);
        if (result.inserted) {
          inserted++;
          newConvIds.push(result.id);
        } else {
          duplicates++;
        }
      } catch (err) {
        errors++;
        errorDetails.push((conv.title || 'Untitled') + ': ' + err.message);
        console.error('DB insert error:', conv.title, err.message);
      }
    }
  }

  // Step 4: Queue new conversations for AI analysis
  if (newConvIds.length > 0 && importAgent) {
    importAgent.enqueue(newConvIds);
  }

  // Step 5: Queue new conversations for embedding generation (background)
  if (newConvIds.length > 0 && embeddingsPipeline && !embeddingsPipeline.isProcessing()) {
    embeddingsPipeline.embedAll().then(stats => {
      console.log('[Import] Embedding pass:', stats.embedded, 'embedded,', stats.errors, 'errors');
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('embedding-complete', stats);
      }
    }).catch(err => {
      console.error('[Import] Embedding error:', err.message);
    });
  }

  // Step 6: Run insight engine on newly imported conversations (background)
  if (newConvIds.length > 0 && insightEngine && !insightEngine.isProcessing()) {
    insightEngine.runPostImport(newConvIds).then(result => {
      console.log('[Import] Insight scan:', JSON.stringify(result));
    }).catch(err => {
      console.error('[Import] Insight error:', err.message);
    });
  }

  // Step 7: Sentiment analysis
  if (newConvIds.length > 0 && sentimentAnalyzer && !sentimentAnalyzer.isProcessing()) {
    sentimentAnalyzer.runPostImport(newConvIds).then(result => {
      console.log('[Import] Sentiment analysis:', JSON.stringify(result));
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('analysis-complete', { type: 'sentiment', ...result });
      }
    }).catch(err => {
      console.error('[Import] Sentiment error:', err.message);
    });
  }

  // Step 8: Skill extraction
  if (newConvIds.length > 0 && skillExtractor && !skillExtractor.isProcessing()) {
    skillExtractor.runPostImport(newConvIds).then(result => {
      console.log('[Import] Skill extraction:', JSON.stringify(result));
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('analysis-complete', { type: 'skills', ...result });
      }
    }).catch(err => {
      console.error('[Import] Skills error:', err.message);
    });
  }

  // Step 9: Achievement detection
  if (newConvIds.length > 0 && achievementDetector && !achievementDetector.isProcessing()) {
    achievementDetector.runPostImport(newConvIds).then(result => {
      console.log('[Import] Achievement detection:', JSON.stringify(result));
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('analysis-complete', { type: 'achievements', ...result });
      }
    }).catch(err => {
      console.error('[Import] Achievements error:', err.message);
    });
  }

  // Clear mapping cache after batch
  if (importAgent) importAgent.clearMappingCache();

  if (importId) {
    try {
      db.completeImport(importId, {
        status: errors > 0 && inserted === 0 ? 'failed' : 'completed',
        conversationCount: inserted,
        messageCount: 0,
        errorMessage: errorDetails.length > 0 ? errorDetails.map(e => e.error || e).join('; ') : null,
      });
    } catch (_) {}
  }

  return { inserted, duplicates, errors, errorDetails, total: inserted + duplicates + errors };
}

// ─── Menu Click Handlers ──────────────────────────────────────────────

async function handleImportFiles() {
  if (!mainWindow) return;

  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Conversation Files',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Supported Files', extensions: ['json', 'txt', 'md', 'pdf'] },
      { name: 'JSON Files', extensions: ['json'] },
      { name: 'Text Files', extensions: ['txt', 'md'] },
      { name: 'PDF Files', extensions: ['pdf'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });

  if (result.canceled || result.filePaths.length === 0) return;

  try {
    const importResult = await importFilesToDB(result.filePaths);
    mainWindow.webContents.send('files-imported', importResult);
  } catch (err) {
    mainWindow.webContents.send('files-imported', {
      inserted: 0, duplicates: 0, errors: 1, error: err.message
    });
  }
}

async function handleImportDirectory() {
  if (!mainWindow) return;

  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Directory',
    properties: ['openDirectory']
  });

  if (result.canceled || result.filePaths.length === 0) return;

  try {
    const dirPath = result.filePaths[0];
    const filePaths = await walkDirectory(dirPath);

    if (filePaths.length === 0) {
      mainWindow.webContents.send('files-imported', {
        inserted: 0, duplicates: 0, errors: 0, total: 0
      });
      return;
    }

    const importResult = await importFilesToDB(filePaths);
    mainWindow.webContents.send('files-imported', importResult);
  } catch (err) {
    mainWindow.webContents.send('files-imported', {
      inserted: 0, duplicates: 0, errors: 1, error: err.message
    });
  }
}

// ─── Path Security ────────────────────────────────────────────────────

function isPathAllowed(filePath) {
  const resolved = path.resolve(filePath);
  const allowedRoots = [
    app.getPath('userData'),
    app.getPath('temp'),
    app.getPath('downloads'),
    app.getPath('documents'),
    app.getPath('desktop'),
  ];
  return allowedRoots.some(root => resolved.startsWith(path.resolve(root) + path.sep) || resolved === path.resolve(root));
}

// ─── IPC: Source Adapters ─────────────────────────────────────────────

ipcMain.handle('get-import-sources', async () => {
  return sourceAdapters.getAvailableSources();
});

ipcMain.handle('import-source', async (_event, sourceType, customPath) => {
  try {
    let conversations = [];

    if (sourceType === 'claude-code') {
      conversations = sourceAdapters.extractClaudeCodeSessions(customPath || undefined);
    } else if (sourceType === 'opencode') {
      const Database = require('better-sqlite3');
      conversations = sourceAdapters.extractOpenCodeSessions(customPath || undefined, Database);
    } else if (sourceType === 'boltai') {
      conversations = sourceAdapters.extractBoltAISessions(customPath);
    } else {
      return { inserted: 0, duplicates: 0, errors: 1, errorDetails: ['Unknown source: ' + sourceType] };
    }

    // Insert into DB
    let inserted = 0, duplicates = 0, errors = 0;
    const errorDetails = [];

    for (let i = 0; i < conversations.length; i++) {
      try {
        const result = db.insertConversation(conversations[i]);
        if (result.inserted) inserted++;
        else duplicates++;
      } catch (err) {
        errors++;
        if (errorDetails.length < 5) {
          errorDetails.push((conversations[i].title || 'Untitled') + ': ' + err.message);
        }
      }

      // Send progress every 50
      if (i % 50 === 0 && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('import-progress', {
          current: i + 1,
          total: conversations.length,
          fileName: sourceType + ' sessions'
        });
      }
    }

    const result = { inserted, duplicates, errors, errorDetails, total: inserted + duplicates + errors };

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('files-imported', result);
    }

    return result;
  } catch (err) {
    const result = { inserted: 0, duplicates: 0, errors: 1, errorDetails: [err.message], total: 1 };
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('files-imported', result);
    }
    return result;
  }
});

// ─── IPC: File Import ─────────────────────────────────────────────────

ipcMain.handle('import-files', async () => {
  await handleImportFiles();
});

ipcMain.handle('import-directory', async () => {
  await handleImportDirectory();
});

ipcMain.handle('import-dropped-paths', async (_event, paths) => {
  if (!Array.isArray(paths) || paths.length === 0) {
    return { inserted: 0, duplicates: 0, errors: 0, total: 0 };
  }
  try {
    const result = await importFilesToDB(paths);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('files-imported', result);
    }
    return result;
  } catch (err) {
    return { inserted: 0, duplicates: 0, errors: 1, error: err.message };
  }
});

ipcMain.handle('get-file-content', async (_event, filePath) => {
  try {
    if (!filePath || typeof filePath !== 'string') {
      return { error: 'Invalid file path' };
    }
    const resolvedPath = path.resolve(filePath);
    if (!isPathAllowed(resolvedPath || filePath)) {
      return { error: 'Access denied: path not in allowed locations' };
    }
    const stat = await fsp.stat(resolvedPath);
    if (stat.size > MAX_FILE_SIZE) {
      return { error: `File exceeds 200MB limit` };
    }
    const type = getFileType(resolvedPath);
    if (type === 'pdf') {
      const pdfParse = require('pdf-parse');
      const buffer = await fsp.readFile(resolvedPath);
      const pdfData = await pdfParse(buffer);
      return { path: resolvedPath, name: path.basename(resolvedPath), type, content: pdfData.text };
    }
    const raw = await fsp.readFile(resolvedPath, 'utf-8');
    if (type === 'json') {
      return { path: resolvedPath, name: path.basename(resolvedPath), type, content: JSON.parse(raw) };
    }
    return { path: resolvedPath, name: path.basename(resolvedPath), type, content: raw };
  } catch (err) {
    return { error: `Failed to read file: ${err.message}` };
  }
});

// ─── IPC: Database Queries ────────────────────────────────────────────

ipcMain.handle('db-search', async (_event, query, options) => {
  try {
    return db.search(query, options || {});
  } catch (err) {
    return { results: [], total: 0, error: err.message };
  }
});

ipcMain.handle('db-get-conversations', async (_event, options) => {
  try {
    return db.getConversationList(options || {});
  } catch (err) {
    return [];
  }
});

ipcMain.handle('db-get-conversation', async (_event, id) => {
  console.log('[DEBUG-MAIN] db-get-conversation called with id:', id);
  try {
    const result = db.getConversation(id);
    console.log('[DEBUG-MAIN] db-get-conversation result:', result ? 'conv with ' + (result.messages ? result.messages.length : 0) + ' msgs' : 'NULL');
    return result;
  } catch (err) {
    console.error('[DEBUG-MAIN] db-get-conversation ERROR:', err);
    return null;
  }
});

ipcMain.handle('db-get-stats', async () => {
  try {
    return db.getStats();
  } catch (err) {
    return { conversationCount: 0, messageCount: 0, sources: [], models: [] };
  }
});

ipcMain.handle('db-get-sources', async () => {
  try {
    return db.getSources();
  } catch (err) {
    return [];
  }
});

ipcMain.handle('db-get-analysis', async (_event, convId, type) => {
  try {
    return db.getAIAnalysis(convId, type);
  } catch (err) {
    return null;
  }
});

ipcMain.handle('db-get-all-analysis', async (_event, convId) => {
  try {
    return db.getAllAnalysis(convId);
  } catch (err) {
    return [];
  }
});

ipcMain.handle('db-get-duplicates', async (_event, convId) => {
  try {
    return db.getDuplicates(convId);
  } catch (err) {
    return [];
  }
});

ipcMain.handle('db-delete-conversation', async (_event, id) => {
  try {
    db.deleteConversation(id);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ─── IPC: AI Status & Control ─────────────────────────────────────────

ipcMain.handle('ai-get-status', async () => {
  try {
    return aiClient ? aiClient.getProviderStatus() : { zai: { configured: false }, minimax: { configured: false } };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('ai-get-config', async () => {
  try {
    return aiClient ? aiClient.getConfig() : null;
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('ai-test-connection', async (_event, provider, model) => {
  try {
    if (!aiClient) return { ok: false, error: 'AI client not initialized' };
    return await aiClient.testConnection(provider, model);
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('ai-set-provider', async (_event, provider, model) => {
  if (aiClient) {
    aiClient.setProviderAndModel(provider, model);
  }
  return { ok: true };
});

ipcMain.handle('ai-get-queue-status', async () => {
  if (!importAgent) return { processing: false, queueLength: 0 };
  return {
    processing: importAgent.isProcessing(),
    queueLength: importAgent.getQueueLength()
  };
});

ipcMain.handle('ai-analyze-all', async () => {
  if (importAgent) {
    importAgent.analyzeAll();
  }
  return { ok: true };
});

ipcMain.handle('ai-set-enabled', async (_event, enabled) => {
  if (importAgent) {
    if (enabled) importAgent.resume();
    else importAgent.pause();
  }
  return { ok: true };
});

// ─── IPC: Historian Agent ─────────────────────────────────────────

ipcMain.handle('historian-query', async (_event, query) => {
  try {
    if (!historian) return { error: 'Historian not initialized' };
    return await historian.query(query);
  } catch (err) {
    console.error('[Historian] Query error:', err);
    return { error: err.message, content: 'Sorry, I encountered an error processing your query.' };
  }
});

ipcMain.handle('historian-get-session', async () => {
  return historian ? historian.getSession() : [];
});

ipcMain.handle('historian-clear-session', async () => {
  if (historian) historian.clearSession();
  return { ok: true };
});

ipcMain.handle('historian-get-threads', async (_event, options) => {
  try {
    const status = (options && options.status) || 'all';
    const limit = (options && options.limit) || 20;
    if (status === 'all') {
      return db.getThreads(limit, 0);
    }
    return db.getThreadsByStatus(status, limit);
  } catch (err) {
    return [];
  }
});

ipcMain.handle('historian-get-insights', async (_event, options) => {
  try {
    const limit = (options && options.limit) || 20;
    const type = options && options.type;
    if (type) {
      return db.getInsightsByType(type, limit);
    }
    return db.getInsights(limit, 0);
  } catch (err) {
    return [];
  }
});

ipcMain.handle('historian-dismiss-insight', async (_event, insightId) => {
  try {
    db.dismissInsight(insightId);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('historian-embed-status', async () => {
  try {
    if (!embeddingsPipeline) return { processing: false, error: 'Not initialized' };
    return embeddingsPipeline.getStatus();
  } catch (err) {
    return { processing: false, error: err.message };
  }
});

ipcMain.handle('historian-embed-all', async () => {
  try {
    if (!embeddingsPipeline) return { error: 'Not initialized' };
    if (embeddingsPipeline.isProcessing()) return { error: 'Already processing' };
    const result = await embeddingsPipeline.embedAll();
    return result;
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('historian-run-insights', async (_event, options) => {
  try {
    if (!insightEngine) return { error: 'Not initialized' };
    if (insightEngine.isProcessing()) return { error: 'Already processing' };
    return await insightEngine.runFullScan(options || {});
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('historian-insight-counts', async () => {
  try {
    if (!insightEngine) return {};
    return insightEngine.getInsightCounts();
  } catch (err) {
    return {};
  }
});

ipcMain.handle('historian-embed-health', async () => {
  try {
    if (!embeddingsPipeline) return { ok: false, error: 'Not initialized' };
    return await embeddingsPipeline.checkHealth();
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ─── IPC: Analytics ──────────────────────────────────────────────────────

ipcMain.handle('analytics-get-data', async () => {
  try {
    return {
      sentimentTimeline: db.getSentimentTimeline(30),
      topSkills: db.getTopSkillsSummary(10),
      activityBySource: db.getActivityBySource(),
      conversationsOverTime: db.getConversationsOverTime(30),
      stats: {
        totalMessages: db.getStats().messageCount,
        avgSentiment: db.getAvgSentiment(),
        topSkill: (db.getTopSkillsSummary(1)[0] || {}).skill || 'None',
        achievementCount: db.getAchievementCount(),
      }
    };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('analytics-reprocess-all', async () => {
  try {
    const allConvs = db.getConversationList({ limit: 9999 });
    const ids = allConvs.map(c => c.id);
    if (ids.length === 0) return { error: 'No conversations to process' };

    const promises = [];
    if (sentimentAnalyzer && !sentimentAnalyzer.isProcessing()) {
      promises.push(sentimentAnalyzer.runPostImport(ids));
    }
    if (skillExtractor && !skillExtractor.isProcessing()) {
      promises.push(skillExtractor.runPostImport(ids));
    }
    if (achievementDetector && !achievementDetector.isProcessing()) {
      promises.push(achievementDetector.runPostImport(ids));
    }
    const results = await Promise.all(promises);
    return { ok: true, results };
  } catch (err) {
    return { error: err.message };
  }
});

// ─── IPC: Goals ──────────────────────────────────────────────────────

ipcMain.handle('goals-get', async (_event, options) => {
  try {
    return db.getGoals(options || {});
  } catch (err) {
    return [];
  }
});

ipcMain.handle('goals-create', async (_event, goalData) => {
  try {
    return db.createGoal(goalData);
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('goals-update', async (_event, id, updates) => {
  try {
    return db.updateGoal(id, updates);
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('goals-delete', async (_event, id) => {
  try {
    db.deleteGoal(id);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ─── IPC: Settings / Config ──────────────────────────────────────────

ipcMain.handle('settings-get', async (_event, key) => {
  try {
    return db.getConfig(key);
  } catch (_) {
    return null;
  }
});

ipcMain.handle('settings-set', async (_event, key, value) => {
  try {
    db.setConfig(key, value);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('tray-set-enabled', async (_event, enabled) => {
  try {
    db.setConfig('tray_enabled', enabled ? 'true' : 'false');
    if (enabled) {
      if (!tray) buildTray();
    } else {
      destroyTray();
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ─── IPC: Import History ─────────────────────────────────────────────

ipcMain.handle('imports-get-recent', async (_event, limit) => {
  try {
    return db.getRecentImports(limit || 10);
  } catch (err) {
    return [];
  }
});

// ─── IPC: App Info ───────────────────────────────────────────────────

ipcMain.handle('get-versions', async () => {
  return {
    electron: process.versions.electron,
    node: process.versions.node,
    v8: process.versions.v8,
  };
});

// ─── IPC: Window Controls ─────────────────────────────────────────

ipcMain.on('window-minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
});

ipcMain.on('window-maximize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
  }
});

ipcMain.on('window-close', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
});

// ---------------------------------------------------------------------------
// System Tray
// ---------------------------------------------------------------------------

function buildTray() {
  try {
    const { Tray, Menu, nativeImage } = require('electron');
    const iconPath = path.join(__dirname, 'resources', 'tray-icon.png');

    let icon;
    try {
      icon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
    } catch (_) {
      console.warn('[Tray] Icon not found at', iconPath);
      return;
    }

    if (icon.isEmpty()) {
      console.warn('[Tray] Icon is empty, tray disabled');
      return;
    }

    tray = new Tray(icon);
    const contextMenu = Menu.buildFromTemplate([
      { label: 'Show ConvoLens', click: () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } } },
      { type: 'separator' },
      { label: 'Import Files', click: () => { if (mainWindow) { mainWindow.show(); } handleImportFiles(); } },
      { label: 'Settings', click: () => { if (mainWindow) { mainWindow.show(); mainWindow.webContents.send('show-settings'); } } },
      { type: 'separator' },
      { label: 'Quit', click: () => { app.isQuitting = true; app.quit(); } }
    ]);
    tray.setToolTip('ConvoLens');
    tray.setContextMenu(contextMenu);
    tray.on('click', () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } });
  } catch (err) {
    console.error('[Tray] Failed to create:', err.message);
    tray = null;
  }
}

function destroyTray() {
  if (tray) {
    tray.destroy();
    tray = null;
  }
}

// ---------------------------------------------------------------------------
// Auto Updater (only in packaged builds)
// ---------------------------------------------------------------------------

function setupAutoUpdater() {
  if (!app.isPackaged) return;
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('update-available', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update-available');
    });
    autoUpdater.on('update-downloaded', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update-downloaded');
    });
    autoUpdater.on('error', (err) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update-error', err.message);
    });

    ipcMain.handle('updater-check', async () => {
      try { return await autoUpdater.checkForUpdates(); } catch (err) { return { error: err.message }; }
    });
    ipcMain.handle('updater-download', async () => {
      try { return await autoUpdater.downloadUpdate(); } catch (err) { return { error: err.message }; }
    });
    ipcMain.handle('updater-install', async () => {
      autoUpdater.quitAndInstall();
    });
  } catch (_) {
    console.log('[AutoUpdater] electron-updater not available');
  }
}

// ─── App Lifecycle ────────────────────────────────────────────────────

app.whenReady().then(() => {
  loadModules();

  // Initialize database
  const dbPath = path.join(app.getPath('userData'), 'convo-lens.db');
  db = new ConvoLensDB(dbPath);

  // Initialize AI client (default: MiniMax M2.7)
  aiClient = new AIClient({ provider: 'minimax', model: 'MiniMax-M2.7' });

  // Initialize import agent
  importAgent = new ImportAgent(db, aiClient, {
    onProgress: (convId, type, result) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('ai-analysis-update', { convId, type, result });
      }
    },
    onError: (convId, error) => {
      console.error('AI analysis error for', convId, error.message || error);
    }
  });

  // Initialize embeddings pipeline (nomic-embed-text via ollama)
  embeddingsPipeline = new EmbeddingsPipeline(db, {
    onProgress: (progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('embedding-progress', progress);
      }
    },
  });

  // Initialize historian agent (Z.ai GLM-5Turbo brain)
  historian = new Historian(db, aiClient, embeddingsPipeline, {
    onToolCall: (info) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('historian-tool-call', info);
      }
    },
    onResponse: (info) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('historian-response', info);
      }
    },
  });

  // Initialize insight engine (medium aggressiveness: post-import + scheduled)
  insightEngine = new InsightEngine(db, embeddingsPipeline, aiClient, {
    onInsight: (insight) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('new-insight', insight);
      }
    },
  });

  sentimentAnalyzer = new SentimentAnalyzer(db, {
    onProgress: (data) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('analysis-progress', { type: 'sentiment', ...data });
      }
    }
  });
  skillExtractor = new SkillExtractor(db);
  achievementDetector = new AchievementDetector(db, sentimentAnalyzer);

  // Initialize system tray if enabled
  try {
    const trayEnabled = db.getConfig('tray_enabled');
    if (trayEnabled === 'true') buildTray();
  } catch (_) {}

  // Check ollama health for embedding availability
  embeddingsPipeline.checkHealth().then(health => {
    if (health.ok) {
      console.log('[App] Ollama + nomic-embed-text ready for embeddings');
    } else {
      console.warn('[App] Embeddings unavailable:', health.error);
    }
  });

  buildMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });

  setupAutoUpdater();
});

app.on('before-quit', () => {
  app.isQuitting = true;
});

app.on('window-all-closed', () => {
  if (db) {
    try { db.close(); } catch (_) {}
  }
  app.quit();
});
