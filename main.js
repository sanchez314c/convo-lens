const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

// Optional userData override (testing / alternate profiles). Must run before
// app ready. Default is unchanged (~/.config/ConvoLens).
if (process.env.CONVOLENS_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.CONVOLENS_USER_DATA));
}

// DB path: $CONVOLENS_DB, else {userData}/convo-lens.db (default unchanged).
function resolveDbPath() {
  if (process.env.CONVOLENS_DB) return path.resolve(process.env.CONVOLENS_DB);
  return path.join(app.getPath('userData'), 'convo-lens.db');
}

// .env lookup: userData first (writable in packaged builds), then the
// project root (source checkouts). Shell env always wins.
function envFileCandidates() {
  return [path.join(app.getPath('userData'), '.env'), path.join(__dirname, '.env')];
}

function parseEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf-8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    out[trimmed.slice(0, eqIdx).trim()] = trimmed.slice(eqIdx + 1).trim();
  }
  return out;
}

for (const envPath of envFileCandidates()) {
  if (!fs.existsSync(envPath)) continue;
  const envContent = fs.readFileSync(envPath, 'utf-8');
  for (const line of envContent.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

// Chromium sandbox is on by default. CONVOLENS_NO_SANDBOX=1 restores the old
// --no-sandbox behaviour for systems where the SUID/userns sandbox fails.
if (process.env.CONVOLENS_NO_SANDBOX === '1') {
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-setuid-sandbox');
}

// Linux transparency flags
app.commandLine.appendSwitch('enable-transparent-visuals');

// ─── Window chrome detection ──────────────────────────────────────────
// Hyprland draws the frameless window's edge and shadow itself (compositor chrome);
// everywhere else the renderer draws an app-drawn rounded shadow inside a transparent
// margin. Native Wayland cannot move a window, so desktops that need app-drawn resize
// (GNOME, KDE...) run through XWayland instead. Must run before app ready.
const { detectWindowChrome, usesAppDrawnResize, needsX11ForAppResize } = require('./lib/windowChrome');
const { sanitizeBounds, MIN_WINDOW_SIZE } = require('./lib/windowResize');
const { HyprlandWindowControls } = require('./lib/hyprlandWindowControls');
const windowChrome = detectWindowChrome(process.platform, process.env);
// disable-gpu-compositing keeps transparency working on non-Hyprland desktops, but on
// native Wayland (Hyprland) it can stop a frameless window ever compositing a frame.
if (windowChrome !== 'compositor') app.commandLine.appendSwitch('disable-gpu-compositing');
// Renderer dies at startup where /dev/shm is restricted.
if (process.platform === 'linux') app.commandLine.appendSwitch('disable-dev-shm-usage');
if (needsX11ForAppResize(process.platform, process.env)) {
  app.commandLine.appendSwitch('ozone-platform', 'x11');
}
// Hyprland ignores Electron's minimize()/maximize(); use the desktop's own commands,
// addressed to this window. Resolves false on failure so callers fall back to Electron.
const hyprlandControls =
  windowChrome === 'compositor' ? new HyprlandWindowControls(null, process.pid) : null;

// Ctrl+= / Ctrl+- / Ctrl+0 zoom on every surface (window, BrowserView, webview).
const { attachZoomShortcuts } = require('./lib/zoomShortcuts');
app.on('web-contents-created', (_e, contents) => {
  if (['window', 'browserView', 'webview'].includes(contents.getType())) {
    attachZoomShortcuts(contents, process.platform);
  }
});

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

const SUPPORTED_EXTENSIONS = new Set(['.json', '.jsonl', '.txt', '.md', '.pdf']);
const MAX_FILE_SIZE = 200 * 1024 * 1024; // 200MB

// Files that are never conversation data — skip during directory walks
const SKIP_FILENAMES = new Set([
  'claude.md', 'claude_cortant.md', 'commands.md', 'flags.md', 'mcp.md',
  'modes.md', 'orchestrator.md', 'personas.md', 'principles.md', 'rules.md',
  'readme.md', 'license.md', 'changelog.md', 'contributing.md',
  'package.json', 'package-lock.json', 'tsconfig.json', 'bun.lock',
  '.ds_store', 'mcp.json', '.superclaude-metadata.json',
  'implement.md', 'todo.md', 'implement-improve.md',
]);

// ─── Late-loaded modules (after app ready) ────────────────────────────

let ConvoLensDB, AIClient, ImportAgent, parsers, sourceAdapters, Historian, EmbeddingsPipeline, InsightEngine;
let importer = null;

function loadModules() {
  ConvoLensDB = require('./lib/database');
  AIClient = require('./lib/ai-client');
  ImportAgent = require('./lib/import-agent');
  parsers = require('./lib/parsers');
  sourceAdapters = require('./lib/source-adapters');
  importer = require('./lib/importer');
  Historian = require('./lib/historian');
  EmbeddingsPipeline = require('./lib/embeddings');
  InsightEngine = require('./lib/insights');
  SentimentAnalyzer = require('./lib/sentiment');
  SkillExtractor = require('./lib/skills');
  AchievementDetector = require('./lib/achievements');
  DeviceDetector = require('./lib/device');
  PostImportPipeline = require('./lib/post_import_pipeline');
  junkClassifyStage = require('./lib/stages/junk_classify');
  retitleStage = require('./lib/stages/retitle_summarize');
  qualityStage = require('./lib/stages/quality_score');
  topicClustersStage = require('./lib/corpus_stages/topic_clusters');
  threadChainsStage = require('./lib/corpus_stages/thread_chains');
}

let PostImportPipeline = null;
let junkClassifyStage = null;
let retitleStage = null;
let qualityStage = null;
let topicClustersStage = null;
let threadChainsStage = null;
let postImportPipeline = null;

// ─── Window ───────────────────────────────────────────────────────────

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 900,
    frame: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    // App-drawn chrome: the system border sits in the transparent margin, so the
    // renderer's own grab strips on the visible edge do the resizing instead.
    resizable: !usesAppDrawnResize(process.platform, windowChrome),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Chrome mode computed here from the real env; the preload reads it from argv.
      additionalArguments: [`--window-chrome=${windowChrome}`],
      webSecurity: true,
      backgroundThrottling: false
    }
  });

  // Never open new Electron windows or navigate away from the app page.
  // http(s)/mailto links from conversation content go to the system browser.
  const openExternalSafe = (url) => {
    try {
      const u = new URL(url);
      if (['https:', 'http:', 'mailto:'].includes(u.protocol)) shell.openExternal(u.toString());
    } catch (_) {}
  };
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url !== mainWindow.webContents.getURL()) {
      e.preventDefault();
      openExternalSafe(url);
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
    case '.jsonl': return 'jsonl';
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
    } else if (type === 'jsonl') {
      const raw = await fsp.readFile(filePath, 'utf-8');
      const lines = raw.split('\n').filter(l => l.trim());
      const parsed = [];
      for (const line of lines) {
        try { parsed.push(JSON.parse(line)); } catch (_) {}
      }
      result.content = parsed;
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

// For directory scans, only pick up structured chat data formats
const DIRECTORY_SCAN_EXTENSIONS = new Set(['.json', '.jsonl']);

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
        const dirName = entry.name.toLowerCase();
        if (entry.name.startsWith('.') || dirName === 'node_modules' ||
            dirName === 'cache' || dirName === 'logs' || dirName === 'hooks' ||
            dirName === 'commands' || dirName === 'ide' || dirName === 'backups' ||
            dirName === 'downloads' || dirName === 'debug') continue;
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (SKIP_FILENAMES.has(entry.name.toLowerCase())) continue;
        if (DIRECTORY_SCAN_EXTENSIONS.has(ext)) {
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

    // Step 1.5: Skip files that are clearly not conversation data
    // (heuristics shared with the headless import CLI via lib/importer.js)
    const content = fileResult.content;
    const nonChat = importer.nonChatReason(content);
    if (nonChat) {
      console.log('[Import] Skipping ' + nonChat + ':', fileName);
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
      console.error('[Import] extraction failed for', fileName, ':', err.message, err.stack ? err.stack.split('\n').slice(0,3).join(' | ') : '');
      continue;
    }

    // Step 3: Insert each conversation into DB
    // (shared insert loop — same code path as the headless import CLI)
    const insertStats = importer.insertConversations(db, conversations, { filePath });
    inserted += insertStats.inserted;
    duplicates += insertStats.duplicates;
    errors += insertStats.errors;
    errorDetails.push(...insertStats.errorDetails);
    newConvIds.push(...insertStats.newConvIds);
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
      // Step 5b: Auto-scan for near-duplicates — two-stage pipeline:
      // (1) centroid cosine-sim at 0.95 surfaces candidates,
      // (2) Jaccard text-overlap at 0.8 drops eval-repeat noise.
      const sendDupProgress = (p) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('dup-scan-progress', p);
        }
      };
      return embeddingsPipeline.findDuplicatesForConversations(newConvIds, {
        threshold: 0.95,
        onProgress: (p) => sendDupProgress({ ...p, stage: 'centroid' }),
      }).then(async dupStats => {
        const validateStats = await embeddingsPipeline.validatePairsByTextOverlap({
          minJaccard: 0.8,
          onProgress: (p) => sendDupProgress({ ...p, stage: 'validate' }),
        });
        const combined = {
          trigger: 'import',
          candidates: dupStats.pairsFound,
          kept: validateStats.kept,
          dropped: validateStats.dropped,
          durationMs: (dupStats.durationMs || 0) + (validateStats.durationMs || 0),
        };
        console.log('[Import] Dup auto-scan:', combined.candidates, 'candidates,', combined.kept, 'kept,', combined.dropped, 'dropped,', combined.durationMs, 'ms');
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('dup-auto-scan-complete', combined);
        }
        // Step 5c: Run Tier 1 corpus-hygiene pipeline (junk classify, retitle, etc.) on the new convs
        if (postImportPipeline && !postImportPipeline.isRunning()) {
          postImportPipeline.runForConversations(newConvIds).then(result => {
            console.log('[Import] Post-import pipeline:', JSON.stringify(result.totals));
          }).catch(err => {
            console.error('[Import] Post-import pipeline error:', err.message);
          });
        }
      }).catch(err => {
        console.error('[Import] Dup auto-scan error:', err.message);
      });
    }).catch(err => {
      console.error('[Import] Embedding error:', err.message);
    });
  }

  // Step 6: Run insight engine on newly imported conversations (background)
  // Skip auto-insights for large imports (>100) to avoid flooding the feed
  if (newConvIds.length > 0 && newConvIds.length <= 100 && insightEngine && !insightEngine.isProcessing()) {
    insightEngine.runPostImport(newConvIds).then(result => {
      console.log('[Import] Insight scan:', JSON.stringify(result));
    }).catch(err => {
      console.error('[Import] Insight error:', err.message);
    });
  } else if (newConvIds.length > 100) {
    console.log('[Import] Skipping auto-insights for large import (' + newConvIds.length + ' conversations). Run manually from Settings.');
  }

  // Steps 7-9: Post-import analysis — skip for large imports to avoid freezing
  if (newConvIds.length > 0 && newConvIds.length <= 100) {
    // Step 7: Sentiment analysis
    if (sentimentAnalyzer && !sentimentAnalyzer.isProcessing()) {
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
    if (skillExtractor && !skillExtractor.isProcessing()) {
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
    if (achievementDetector && !achievementDetector.isProcessing()) {
      achievementDetector.runPostImport(newConvIds).then(result => {
        console.log('[Import] Achievement detection:', JSON.stringify(result));
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('analysis-complete', { type: 'achievements', ...result });
      }
    }).catch(err => {
      console.error('[Import] Achievements error:', err.message);
    });
    }
  } else if (newConvIds.length > 100) {
    console.log('[Import] Skipping post-import analysis for large batch (' + newConvIds.length + '). Use Settings > Reprocess All.');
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
      { name: 'Supported Files', extensions: ['json', 'jsonl', 'txt', 'md', 'pdf'] },
      { name: 'JSON Files', extensions: ['json', 'jsonl'] },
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
  // realpath so a symlink inside an allowed root cannot point outside it.
  let resolved;
  try {
    resolved = fs.realpathSync(path.resolve(filePath));
  } catch (_) {
    return false;
  }
  const allowedRoots = [
    app.getPath('userData'),
    app.getPath('temp'),
    app.getPath('downloads'),
    app.getPath('documents'),
    app.getPath('desktop'),
  ];
  return allowedRoots.some((root) => {
    let r;
    try { r = fs.realpathSync(root); } catch (_) { r = path.resolve(root); }
    return resolved.startsWith(r + path.sep) || resolved === r;
  });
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

    // Insert into DB (shared insert loop from lib/importer.js; errorDetails
    // capped at 5 and the every-50 progress events preserved as before)
    const insertStats = importer.insertConversations(db, conversations, {
      maxErrorDetails: 5,
      onProgress: (i, total) => {
        if (i % 50 === 0 && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('import-progress', {
            current: i + 1,
            total,
            fileName: sourceType + ' sessions'
          });
        }
      },
    });
    const inserted = insertStats.inserted, duplicates = insertStats.duplicates, errors = insertStats.errors;
    const errorDetails = insertStats.errorDetails;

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
    // Separate files from directories, walk directories to find importable files
    const filePaths = [];
    for (const p of paths) {
      try {
        const stat = await fsp.stat(p);
        if (stat.isDirectory()) {
          const found = await walkDirectory(p);
          filePaths.push(...found);
        } else if (stat.isFile()) {
          const ext = path.extname(p).toLowerCase();
          if (SUPPORTED_EXTENSIONS.has(ext)) {
            filePaths.push(p);
          }
        }
      } catch (_) {
        // Skip inaccessible paths
      }
    }

    if (filePaths.length === 0) {
      const result = { inserted: 0, duplicates: 0, errors: 0, total: 0 };
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('files-imported', result);
      }
      return result;
    }

    const result = await importFilesToDB(filePaths);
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

ipcMain.handle('dup-scan-embeddings', async (_event, opts) => {
  if (!embeddingsPipeline) return { error: 'embeddings pipeline not initialized' };
  // Two-stage pipeline: (1) centroid cosine-sim produces candidate pairs,
  // (2) Jaccard text-overlap validator filters false positives (eval repeats
  // with identical prompts but different answers). User sees final count.
  const minJaccard = (opts && typeof opts.minJaccard === 'number') ? opts.minJaccard : 0.8;
  const centroidThreshold = 0.95; // broad candidate filter; Jaccard is the real gate
  const sendProgress = (p) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('dup-scan-progress', p);
    }
  };

  try {
    // Stage 1: centroid candidates (wipes prior rows, finds semantic neighbors)
    const centroidStats = await embeddingsPipeline.findDuplicatesByCentroid({
      threshold: centroidThreshold,
      clearExisting: true,
      onProgress: (p) => sendProgress({ ...p, stage: 'centroid' }),
    });

    // Stage 2: Jaccard text-overlap validator (drops eval-repeat noise)
    const validateStats = await embeddingsPipeline.validatePairsByTextOverlap({
      minJaccard,
      onProgress: (p) => sendProgress({ ...p, stage: 'validate' }),
    });

    const combined = {
      candidates: centroidStats.pairsFound,
      kept: validateStats.kept,
      dropped: validateStats.dropped,
      centroidThreshold,
      minJaccard,
      durationMs: (centroidStats.durationMs || 0) + (validateStats.durationMs || 0),
    };
    sendProgress({ phase: 'done', stage: 'validate', kept: combined.kept, dropped: combined.dropped, durationMs: combined.durationMs });
    return combined;
  } catch (err) {
    console.error('[DupScan] error:', err);
    return { error: err.message };
  }
});

ipcMain.handle('dup-list-pairs', async (_event, limit) => {
  try {
    return {
      stats: db.getDuplicatePairStats(),
      pairs: db.getAllDuplicatePairsWithTitles(limit || 500),
    };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('dup-delete-pair', async (_event, pairId) => {
  try {
    const removed = db.deleteDuplicatePair(pairId);
    return { removed };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('dup-validate-text', async (_event, opts) => {
  if (!embeddingsPipeline) return { error: 'embeddings pipeline not initialized' };
  const minJaccard = (opts && typeof opts.minJaccard === 'number') ? opts.minJaccard : 0.8;
  try {
    const stats = await embeddingsPipeline.validatePairsByTextOverlap({
      minJaccard,
      onProgress: (p) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('dup-scan-progress', p);
        }
      },
    });
    return stats;
  } catch (err) {
    console.error('[DupValidate] error:', err);
    return { error: err.message };
  }
});

// ─── Pipeline IPC handlers (corpus hygiene) ────────────────────────────

ipcMain.handle('pipeline-status', async () => {
  try {
    const counts = db.getPipelineStateCounts();
    const stages = postImportPipeline ? postImportPipeline.getRegisteredStages() : [];
    const enabledMap = {};
    for (const s of stages) {
      const row = db._db.prepare(`SELECT value FROM app_config WHERE key = ?`).get(`pipeline.${s.name}.enabled`);
      enabledMap[s.name] = !(row && row.value === 'false');
    }
    const running = postImportPipeline ? postImportPipeline.isRunning() : false;
    return { counts, stages, enabled: enabledMap, running };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('pipeline-backfill', async (_event, opts) => {
  if (!postImportPipeline) return { error: 'pipeline not initialized' };
  try {
    const result = await postImportPipeline.backfillAll(opts || {});
    return result;
  } catch (err) {
    console.error('[Pipeline backfill] error:', err);
    return { error: err.message };
  }
});

ipcMain.handle('pipeline-set-stage-enabled', async (_event, stageName, enabled) => {
  try {
    const now = new Date().toISOString();
    db._db.prepare(`INSERT OR REPLACE INTO app_config (key, value, updated_at) VALUES (?, ?, ?)`)
      .run(`pipeline.${stageName}.enabled`, enabled ? 'true' : 'false', now);
    return { ok: true };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('pipeline-run-corpus-stage', async (_event, stageName, opts) => {
  if (!postImportPipeline) return { error: 'pipeline not initialized' };
  try {
    return await postImportPipeline.runCorpusStage(stageName, opts || {});
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('pipeline-get-clusters', async () => {
  try {
    const snap = db._db.prepare(`SELECT * FROM cluster_snapshots ORDER BY version DESC LIMIT 1`).get();
    if (!snap) return { snapshot: null, clusters: [] };
    const labels = JSON.parse(snap.labels || '{}');
    const members = db._db.prepare(`
      SELECT cluster_id, COUNT(*) AS n FROM conversations
      WHERE cluster_version = ? AND cluster_id IS NOT NULL
      GROUP BY cluster_id ORDER BY n DESC
    `).all(snap.version);
    const clusters = members.map(m => ({
      cluster_id: m.cluster_id,
      label: labels[m.cluster_id] || `cluster-${m.cluster_id}`,
      count: m.n,
    }));
    return { snapshot: snap, clusters };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('pipeline-run-stage', async (_event, stageName) => {
  if (!postImportPipeline) return { error: 'pipeline not initialized' };
  try {
    // Run against pending conv ids for the named stage only
    const pending = db.getPipelinePendingIds(stageName, 100000);
    if (pending.length === 0) return { processed: 0, note: 'nothing pending' };
    // Find just that stage
    const stage = postImportPipeline._stages.find(s => s.name === stageName);
    if (!stage) return { error: 'unknown stage' };
    const r = await stage.run({
      db,
      conversationIds: pending,
      onProgress: (p) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('pipeline-progress', { ...p, stage: stageName });
        }
      },
    });
    return r;
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('dup-keep-longer', async () => {
  try {
    const stats = db.bulkKeepLonger();
    return stats;
  } catch (err) {
    console.error('[KeepLonger] error:', err);
    return { error: err.message };
  }
});

ipcMain.handle('dup-resolve-equal', async () => {
  try {
    const stats = db.bulkResolveEqualLength();
    return stats;
  } catch (err) {
    console.error('[ResolveEqual] error:', err);
    return { error: err.message };
  }
});

ipcMain.handle('dup-clear-type', async (_event, matchType) => {
  try {
    const removed = db.clearDuplicatePairsByType(matchType || 'embedding_centroid');
    return { removed };
  } catch (err) {
    return { error: err.message };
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
    // Auto-create a session if none is active
    if (!historian._currentSessionId) {
      const crypto = require('crypto');
      const sessionId = crypto.randomUUID();
      const title = query.slice(0, 60) + (query.length > 60 ? '...' : '');
      db.createChatSession(sessionId, title);
      historian.setActiveSession(sessionId, []);
    }
    return await historian.query(query);
  } catch (err) {
    console.error('[Historian] Query error:', err);
    return { error: err.message, content: 'Error: ' + err.message };
  }
});

ipcMain.handle('chat-sessions-list', async () => {
  try {
    return db.listChatSessions(100);
  } catch (err) {
    return [];
  }
});

ipcMain.handle('chat-sessions-load', async (_event, sessionId) => {
  try {
    const messages = db.getChatSessionMessages(sessionId);
    if (historian) historian.setActiveSession(sessionId, messages.map(m => ({ role: m.role, content: m.content })));
    return { sessionId, messages };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('chat-sessions-new', async () => {
  try {
    const crypto = require('crypto');
    const sessionId = crypto.randomUUID();
    const session = db.createChatSession(sessionId, 'New Chat');
    if (historian) historian.setActiveSession(sessionId, []);
    return session;
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('chat-sessions-delete', async (_event, sessionId) => {
  try {
    db.deleteChatSession(sessionId);
    if (historian && historian._currentSessionId === sessionId) {
      historian.setActiveSession(null, []);
    }
    return { ok: true };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('chat-sessions-rename', async (_event, sessionId, title) => {
  try {
    db.updateChatSessionTitle(sessionId, title);
    return { ok: true };
  } catch (err) {
    return { error: err.message };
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
    // Capture which convs were un-embedded BEFORE the run so we can auto-scan just those
    const preIds = Array.from(db.getEmbeddedConversationIds());
    const result = await embeddingsPipeline.embedAll();
    const postIds = Array.from(db.getEmbeddedConversationIds());
    const preSet = new Set(preIds);
    const newlyEmbedded = postIds.filter(id => !preSet.has(id));

    if (newlyEmbedded.length > 0) {
      const sendDupProgress = (p) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('dup-scan-progress', p);
        }
      };
      embeddingsPipeline.findDuplicatesForConversations(newlyEmbedded, {
        threshold: 0.95,
        onProgress: (p) => sendDupProgress({ ...p, stage: 'centroid' }),
      }).then(async dupStats => {
        const validateStats = await embeddingsPipeline.validatePairsByTextOverlap({
          minJaccard: 0.8,
          onProgress: (p) => sendDupProgress({ ...p, stage: 'validate' }),
        });
        const combined = {
          trigger: 'embed-all',
          candidates: dupStats.pairsFound,
          kept: validateStats.kept,
          dropped: validateStats.dropped,
          durationMs: (dupStats.durationMs || 0) + (validateStats.durationMs || 0),
        };
        console.log('[EmbedAll] Dup auto-scan:', combined.candidates, 'candidates,', combined.kept, 'kept,', combined.dropped, 'dropped,', combined.durationMs, 'ms');
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('dup-auto-scan-complete', combined);
        }
      }).catch(err => {
        console.error('[EmbedAll] Dup auto-scan error:', err.message);
      });
    }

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

// ─── IPC: API Key Management ─────────────────────────────────────────

// Never hand plaintext keys to the renderer: only whether one is set plus a
// masked tail for display.
function maskKey(v) {
  if (!v) return '';
  return v.length > 8 ? '\u2022\u2022\u2022\u2022' + v.slice(-4) : '\u2022\u2022\u2022\u2022';
}

ipcMain.handle('api-keys-get', async () => {
  return {
    zai: maskKey(process.env.ZAI_API_KEY),
    minimax: maskKey(process.env.MINIMAX_API_KEY),
    zaiConfigured: !!process.env.ZAI_API_KEY,
    minimaxConfigured: !!process.env.MINIMAX_API_KEY,
  };
});

ipcMain.handle('api-keys-save', async (_event, keys) => {
  try {
    keys = keys || {};
    // Writable location (the asar is read-only in packaged builds). Merge with
    // existing contents; empty or masked values mean "leave unchanged".
    const envFile = path.join(app.getPath('userData'), '.env');
    const current = parseEnvFile(envFile);
    const updates = {};
    const isReal = (v) => typeof v === 'string' && v.trim() && !v.includes('\u2022') && !/[\r\n]/.test(v);
    if (isReal(keys.zai)) updates.ZAI_API_KEY = keys.zai.trim();
    if (isReal(keys.minimax)) updates.MINIMAX_API_KEY = keys.minimax.trim();
    if (Object.keys(updates).length === 0) return { ok: true, unchanged: true };
    const merged = { ...current, ...updates };
    const body = Object.entries(merged).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
    fs.mkdirSync(path.dirname(envFile), { recursive: true });
    fs.writeFileSync(envFile, body, { encoding: 'utf-8', mode: 0o600 });
    fs.chmodSync(envFile, 0o600);

    // Update process.env so current session picks them up immediately
    Object.assign(process.env, updates);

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

ipcMain.on('window-minimize', async () => {
  if (hyprlandControls && (await hyprlandControls.minimize().catch(() => false))) return;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
});

ipcMain.on('window-maximize', async () => {
  if (hyprlandControls && (await hyprlandControls.toggleMaximize().catch(() => false))) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
  }
});

// App-drawn resize (see lib/windowResize.js): the renderer's grab strips ask for
// the window bounds and push new ones, validated and clamped to the minimum size.
ipcMain.handle('window-get-bounds', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  return mainWindow.getBounds();
});

ipcMain.handle('window-set-bounds', (_event, value) => {
  const bounds = sanitizeBounds(value, MIN_WINDOW_SIZE);
  if (bounds && mainWindow && !mainWindow.isDestroyed()) mainWindow.setBounds(bounds);
  return bounds;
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

// ---------------------------------------------------------------------------
// HTTP API Server — exposes semantic search + DB queries for external apps
// ---------------------------------------------------------------------------

const http = require('http');
const API_PORT = 18792;

function startAPIServer() {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');

    // Local tools only. No CORS headers, and reject anything a web page could
    // send: requests carrying an Origin header (cross-site fetch) or a Host
    // other than loopback (DNS rebinding).
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    if (req.headers.origin || !['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
      res.writeHead(403);
      res.end(JSON.stringify({ error: 'forbidden' }));
      return;
    }

    const url = new URL(req.url, `http://localhost:${API_PORT}`);
    const route = url.pathname;

    try {
      // GET /health
      if (route === '/health') {
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, conversations: db ? db.getStats().conversationCount : 0 }));
        return;
      }

      // POST /search — semantic vector search
      if (route === '/search' && req.method === 'POST') {
        const body = await readBody(req);
        const { query, topK } = JSON.parse(body);
        if (!query) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: 'query required' }));
          return;
        }
        if (!embeddingsPipeline) {
          res.writeHead(503);
          res.end(JSON.stringify({ error: 'embeddings not initialized' }));
          return;
        }
        const results = await embeddingsPipeline.search(query, topK || 20);
        res.writeHead(200);
        res.end(JSON.stringify({ results }));
        return;
      }

      // GET /conversations?limit=N&source=X&sort=newest
      if (route === '/conversations' && req.method === 'GET') {
        const limit = parseInt(url.searchParams.get('limit') || '50', 10);
        const source = url.searchParams.get('source') || null;
        const sort = url.searchParams.get('sort') || 'newest';
        const convos = db.getConversationList({ limit, source, sort });
        res.writeHead(200);
        res.end(JSON.stringify({ conversations: convos, total: convos.length }));
        return;
      }

      // GET /conversation/:id
      if (route.startsWith('/conversation/') && req.method === 'GET') {
        const id = route.split('/conversation/')[1];
        const conv = db.getConversation(id);
        if (!conv) {
          res.writeHead(404);
          res.end(JSON.stringify({ error: 'not found' }));
          return;
        }
        res.writeHead(200);
        res.end(JSON.stringify(conv));
        return;
      }

      // GET /stats
      if (route === '/stats') {
        const stats = db.getStats();
        const sources = db.getSources();
        res.writeHead(200);
        res.end(JSON.stringify({ ...stats, sources }));
        return;
      }

      // POST /query — full text search
      if (route === '/query' && req.method === 'POST') {
        const body = await readBody(req);
        const { query, limit } = JSON.parse(body);
        if (!query) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: 'query required' }));
          return;
        }
        const results = db.search(query, { limit: limit || 20 });
        res.writeHead(200);
        res.end(JSON.stringify(results));
        return;
      }

      // POST /embed — generate embedding for arbitrary text
      if (route === '/embed' && req.method === 'POST') {
        const body = await readBody(req);
        const { text } = JSON.parse(body);
        if (!text) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: 'text required' }));
          return;
        }
        if (!embeddingsPipeline) {
          res.writeHead(503);
          res.end(JSON.stringify({ error: 'embeddings not initialized' }));
          return;
        }
        const vector = await embeddingsPipeline._embed(text, true);
        res.writeHead(200);
        res.end(JSON.stringify({ vector: vector ? Array.from(vector) : null, dim: vector ? vector.length : 0 }));
        return;
      }

      res.writeHead(404);
      res.end(JSON.stringify({ error: 'not found' }));
    } catch (err) {
      res.writeHead(500);
      res.end(JSON.stringify({ error: err.message }));
    }
  });

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let data = '';
      const MAX_BODY = 1024 * 1024; // 1 MB
      req.on('data', chunk => {
        data += chunk;
        if (data.length > MAX_BODY) {
          reject(new Error('request body too large'));
          req.destroy();
        }
      });
      req.on('end', () => resolve(data));
      req.on('error', reject);
    });
  }

  server.listen(API_PORT, '127.0.0.1', () => {
    console.log(`[API] ConvoLens API server listening on http://127.0.0.1:${API_PORT}`);
  });

  server.on('error', (err) => {
    console.error('[API] Server failed to start:', err.message);
  });
}

// ─── App Lifecycle ────────────────────────────────────────────────────

app.whenReady().then(() => {
  loadModules();

  // Initialize database
  const dbPath = resolveDbPath();
  console.log('[DB] Using', dbPath);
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

  // Initialize post-import pipeline (corpus hygiene: junk classify, retitle, quality, etc.)
  postImportPipeline = new PostImportPipeline({
    db,
    aiClient,
    onProgress: (p) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('pipeline-progress', p);
      }
    },
  });
  postImportPipeline.register(junkClassifyStage);
  postImportPipeline.register(retitleStage);
  postImportPipeline.register(qualityStage);
  postImportPipeline.register(topicClustersStage);
  postImportPipeline.register(threadChainsStage);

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
  startAPIServer();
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
