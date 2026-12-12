const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Mirror of lib/windowChrome.js detectWindowChrome() — sandboxed preloads cannot
// require local files, so keep the two in sync (tests cover the lib copy).
const chromeArg = process.argv.find((a) => a.startsWith('--window-chrome='));
const windowChrome = chromeArg
  ? chromeArg.slice('--window-chrome='.length)
  : process.platform !== 'linux'
    ? 'app'
    : process.env.HYPRLAND_INSTANCE_SIGNATURE || /\bhyprland\b/i.test(process.env.XDG_CURRENT_DESKTOP || '')
      ? 'compositor'
      : 'app';

contextBridge.exposeInMainWorld('electronAPI', {
  windowChrome,
  // ─── Source Adapters ────────────────────────────────────────────────
  getImportSources: () => ipcRenderer.invoke('get-import-sources'),
  importSource: (sourceType, customPath) => ipcRenderer.invoke('import-source', sourceType, customPath),

  // ─── File Import ───────────────────────────────────────────────────
  importFiles: () => ipcRenderer.invoke('import-files'),
  importDirectory: () => ipcRenderer.invoke('import-directory'),

  // ─── Individual File Operations ────────────────────────────────────
  getFileContent: (filePath) => ipcRenderer.invoke('get-file-content', filePath),
  importDroppedPaths: (paths) => ipcRenderer.invoke('import-dropped-paths', paths),

  // ─── Database Queries ─────────────────────────────────────────────
  dbSearch: (query, options) => ipcRenderer.invoke('db-search', query, options),
  dbGetConversations: (options) => ipcRenderer.invoke('db-get-conversations', options),
  dbGetConversation: (id) => ipcRenderer.invoke('db-get-conversation', id),
  dbGetStats: () => ipcRenderer.invoke('db-get-stats'),
  dbGetSources: () => ipcRenderer.invoke('db-get-sources'),
  dbGetAnalysis: (convId, type) => ipcRenderer.invoke('db-get-analysis', convId, type),
  dbGetAllAnalysis: (convId) => ipcRenderer.invoke('db-get-all-analysis', convId),
  dbGetDuplicates: (convId) => ipcRenderer.invoke('db-get-duplicates', convId),
  dbDeleteConversation: (id) => ipcRenderer.invoke('db-delete-conversation', id),

  // ─── AI Status & Control ──────────────────────────────────────────
  aiGetStatus: () => ipcRenderer.invoke('ai-get-status'),
  aiGetConfig: () => ipcRenderer.invoke('ai-get-config'),
  aiTestConnection: (provider, model) => ipcRenderer.invoke('ai-test-connection', provider, model),
  aiSetProvider: (provider, model) => ipcRenderer.invoke('ai-set-provider', provider, model),
  aiGetQueueStatus: () => ipcRenderer.invoke('ai-get-queue-status'),
  aiAnalyzeAll: () => ipcRenderer.invoke('ai-analyze-all'),
  aiSetEnabled: (enabled) => ipcRenderer.invoke('ai-set-enabled', enabled),

  // ─── Historian Agent ─────────────────────────────────────────────
  historianQuery: (query) => ipcRenderer.invoke('historian-query', query),
  historianGetSession: () => ipcRenderer.invoke('historian-get-session'),
  historianClearSession: () => ipcRenderer.invoke('historian-clear-session'),
  chatSessionsList: () => ipcRenderer.invoke('chat-sessions-list'),
  chatSessionsLoad: (id) => ipcRenderer.invoke('chat-sessions-load', id),
  chatSessionsNew: () => ipcRenderer.invoke('chat-sessions-new'),
  chatSessionsDelete: (id) => ipcRenderer.invoke('chat-sessions-delete', id),
  chatSessionsRename: (id, title) => ipcRenderer.invoke('chat-sessions-rename', id, title),
  historianGetThreads: (options) => ipcRenderer.invoke('historian-get-threads', options),
  historianGetInsights: (options) => ipcRenderer.invoke('historian-get-insights', options),
  historianDismissInsight: (id) => ipcRenderer.invoke('historian-dismiss-insight', id),
  historianEmbedStatus: () => ipcRenderer.invoke('historian-embed-status'),
  historianEmbedAll: () => ipcRenderer.invoke('historian-embed-all'),
  historianEmbedHealth: () => ipcRenderer.invoke('historian-embed-health'),
  historianRunInsights: (options) => ipcRenderer.invoke('historian-run-insights', options),
  historianInsightCounts: () => ipcRenderer.invoke('historian-insight-counts'),

  // ─── Event Listeners ──────────────────────────────────────────────
  onFilesImported: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('files-imported', handler);
    return () => ipcRenderer.removeListener('files-imported', handler);
  },

  onImportProgress: (callback) => {
    const handler = (_event, progress) => callback(progress);
    ipcRenderer.on('import-progress', handler);
    return () => ipcRenderer.removeListener('import-progress', handler);
  },

  onAIAnalysisUpdate: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('ai-analysis-update', handler);
    return () => ipcRenderer.removeListener('ai-analysis-update', handler);
  },

  onShowSettings: (callback) => {
    const handler = (_event) => callback();
    ipcRenderer.on('show-settings', handler);
    return () => ipcRenderer.removeListener('show-settings', handler);
  },

  onHistorianToolCall: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('historian-tool-call', handler);
    return () => ipcRenderer.removeListener('historian-tool-call', handler);
  },

  onHistorianResponse: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('historian-response', handler);
    return () => ipcRenderer.removeListener('historian-response', handler);
  },

  onEmbeddingProgress: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('embedding-progress', handler);
    return () => ipcRenderer.removeListener('embedding-progress', handler);
  },

  onEmbeddingComplete: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('embedding-complete', handler);
    return () => ipcRenderer.removeListener('embedding-complete', handler);
  },

  onNewInsight: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('new-insight', handler);
    return () => ipcRenderer.removeListener('new-insight', handler);
  },

  // ─── Duplicate Detection ─────────────────────────────────────────
  dupScanEmbeddings: (opts) => ipcRenderer.invoke('dup-scan-embeddings', opts),
  dupListPairs: (limit) => ipcRenderer.invoke('dup-list-pairs', limit),
  dupDeletePair: (pairId) => ipcRenderer.invoke('dup-delete-pair', pairId),
  dupClearType: (matchType) => ipcRenderer.invoke('dup-clear-type', matchType),
  dupValidateText: (opts) => ipcRenderer.invoke('dup-validate-text', opts),
  dupKeepLonger: () => ipcRenderer.invoke('dup-keep-longer'),
  dupResolveEqual: () => ipcRenderer.invoke('dup-resolve-equal'),
  pipelineStatus: () => ipcRenderer.invoke('pipeline-status'),
  pipelineBackfill: (opts) => ipcRenderer.invoke('pipeline-backfill', opts),
  pipelineSetStageEnabled: (name, enabled) => ipcRenderer.invoke('pipeline-set-stage-enabled', name, enabled),
  pipelineRunStage: (name) => ipcRenderer.invoke('pipeline-run-stage', name),
  pipelineRunCorpusStage: (name, opts) => ipcRenderer.invoke('pipeline-run-corpus-stage', name, opts),
  pipelineGetClusters: () => ipcRenderer.invoke('pipeline-get-clusters'),
  onPipelineProgress: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('pipeline-progress', handler);
    return () => ipcRenderer.removeListener('pipeline-progress', handler);
  },
  onDupScanProgress: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('dup-scan-progress', handler);
    return () => ipcRenderer.removeListener('dup-scan-progress', handler);
  },
  onDupAutoScanComplete: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('dup-auto-scan-complete', handler);
    return () => ipcRenderer.removeListener('dup-auto-scan-complete', handler);
  },

  // ─── File Utilities ──────────────────────────────────────────────────
  getPathForFile: (file) => webUtils.getPathForFile(file),

  // ─── Window Controls ─────────────────────────────────────────────
  windowMinimize: () => ipcRenderer.send('window-minimize'),
  windowMaximize: () => ipcRenderer.send('window-maximize'),
  windowClose: () => ipcRenderer.send('window-close'),
  windowGetBounds: () => ipcRenderer.invoke('window-get-bounds'),
  windowSetBounds: (bounds) => ipcRenderer.invoke('window-set-bounds', bounds),

  // ─── Platform Info ─────────────────────────────────────────────────
  platform: process.platform,

    // ── Analytics ──────────────────────────────────────────────────────
    analyticsGetData: () => ipcRenderer.invoke('analytics-get-data'),
    analyticsReprocessAll: () => ipcRenderer.invoke('analytics-reprocess-all'),

    // ── Goals ──────────────────────────────────────────────────────────
    goalsGet: (options) => ipcRenderer.invoke('goals-get', options),
    goalsCreate: (data) => ipcRenderer.invoke('goals-create', data),
    goalsUpdate: (id, updates) => ipcRenderer.invoke('goals-update', id, updates),
    goalsDelete: (id) => ipcRenderer.invoke('goals-delete', id),

    // ── Settings / Config ──────────────────────────────────────────────
    settingsGet: (key) => ipcRenderer.invoke('settings-get', key),
    settingsSet: (key, value) => ipcRenderer.invoke('settings-set', key, value),
    traySetEnabled: (enabled) => ipcRenderer.invoke('tray-set-enabled', enabled),

    // ── API Key Management ────────────────────────────────────────────
    apiKeysGet: () => ipcRenderer.invoke('api-keys-get'),
    apiKeysSave: (keys) => ipcRenderer.invoke('api-keys-save', keys),

    // ── Import History ─────────────────────────────────────────────────
    importsGetRecent: (limit) => ipcRenderer.invoke('imports-get-recent', limit),

    // ── App Info ───────────────────────────────────────────────────────
    getVersions: () => ipcRenderer.invoke('get-versions'),

    // ── Auto Updater ───────────────────────────────────────────────────
    updaterCheck: () => ipcRenderer.invoke('updater-check'),
    updaterDownload: () => ipcRenderer.invoke('updater-download'),
    updaterInstall: () => ipcRenderer.invoke('updater-install'),

    // ── Analysis Events (push from main) ───────────────────────────────
    onAnalysisComplete: (callback) => {
      const handler = (_event, data) => callback(data);
      ipcRenderer.on('analysis-complete', handler);
      return () => ipcRenderer.removeListener('analysis-complete', handler);
    },
    onAnalysisProgress: (callback) => {
      const handler = (_event, data) => callback(data);
      ipcRenderer.on('analysis-progress', handler);
      return () => ipcRenderer.removeListener('analysis-progress', handler);
    },
    onUpdateAvailable: (callback) => {
      const handler = (_event) => callback();
      ipcRenderer.on('update-available', handler);
      return () => ipcRenderer.removeListener('update-available', handler);
    },
    onUpdateDownloaded: (callback) => {
      const handler = (_event) => callback();
      ipcRenderer.on('update-downloaded', handler);
      return () => ipcRenderer.removeListener('update-downloaded', handler);
    },
    onUpdateError: (callback) => {
      const handler = (_event, msg) => callback(msg);
      ipcRenderer.on('update-error', handler);
      return () => ipcRenderer.removeListener('update-error', handler);
    },
});
