const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // ─── Source Adapters ────────────────────────────────────────────────
  getImportSources: () => ipcRenderer.invoke('get-import-sources'),
  importSource: (sourceType, customPath) => ipcRenderer.invoke('import-source', sourceType, customPath),

  // ─── File Import ───────────────────────────────────────────────────
  importFiles: () => ipcRenderer.invoke('import-files'),
  importDirectory: () => ipcRenderer.invoke('import-directory'),

  // ─── Individual File Operations ────────────────────────────────────
  getFileContent: (filePath) => ipcRenderer.invoke('get-file-content', filePath),
  parsePdf: (filePath) => ipcRenderer.invoke('parse-pdf', filePath),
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

  // ─── File Utilities ──────────────────────────────────────────────────
  getPathForFile: (file) => webUtils.getPathForFile(file),

  // ─── Window Controls ─────────────────────────────────────────────
  windowMinimize: () => ipcRenderer.send('window-minimize'),
  windowMaximize: () => ipcRenderer.send('window-maximize'),
  windowClose: () => ipcRenderer.send('window-close'),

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
