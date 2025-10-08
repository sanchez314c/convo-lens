/**
 * MindSight Preload Script Generator
 *
 * Generates the preload script that exposes secure IPC APIs
 * to the renderer process via contextBridge.
 */

import path from 'path';
import fs from 'fs';

/**
 * Generate preload script content
 */
function generatePreloadContent(): string {
  return `/**
 * MindSight Preload Script
 *
 * Secure IPC bridge between main and renderer processes.
 * All APIs are exposed via contextBridge as 'mindsight'.
 */

const { contextBridge, ipcRenderer } = require('electron');

// =============================================================================
// API CHANNELS - Define all valid IPC channels
// =============================================================================

const API_CHANNELS = {
  // App info
  'app:getInfo': true,
  'app:getPath': true,
  'app:quit': true,

  // Database operations — db:query and db:execute intentionally excluded (arbitrary SQL injection risk)
  'db:getConversations': true,
  'db:getConversation': true,
  'db:createConversation': true,
  'db:updateConversation': true,
  'db:deleteConversation': true,
  'db:getMessages': true,
  'db:createMessage': true,
  'db:getInsights': true,
  'db:createInsight': true,
  'db:getGoals': true,
  'db:updateGoal': true,

  // File operations
  'file:selectFile': true,
  'file:selectFiles': true,
  'file:selectDirectory': true,
  'file:readFile': true,
  'file:writeFile': true,
  'file:parseConversations': true,

  // Shell operations
  'shell:openExternal': true,

  // Python service
  'python:start': true,
  'python:stop': true,
  'python:restart': true,
  'python:getStatus': true,
  'python:ingest': true,
  'python:query': true,
  'python:analyze': true,
  'python:getHealth': true,

  // Window operations
  'window:minimize': true,
  'window:maximize': true,
  'window:close': true,
  'window:toggleDevTools': true,
  'window:getBounds': true,
  'window:setBounds': true,

  // Progress tracking
  'progress:subscribe': true,
  'progress:unsubscribe': true,

  // System tray events (main → renderer)
  'open-import': true,
  'open-analysis': true,
  'open-settings': true,
  'check-updates': true,
};

// =============================================================================
// CONTEXT BRIDGE - Expose secure APIs to renderer
// =============================================================================

contextBridge.exposeInMainWorld('mindsight', {
  // -------------------------------------------------------------------------
  // App Information
  // -------------------------------------------------------------------------
  app: {
    getInfo: () => ipcRenderer.invoke('app:getInfo'),
    getPath: (name) => ipcRenderer.invoke('app:getPath', name),
    quit: () => ipcRenderer.send('app:quit'),
    getVersion: () => process.versions,
  },

  // -------------------------------------------------------------------------
  // Shell / External Links
  // -------------------------------------------------------------------------
  shell: {
    openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  },

  // -------------------------------------------------------------------------
  // Database Operations
  // -------------------------------------------------------------------------
  db: {
    // Conversations
    getConversations: (options) => ipcRenderer.invoke('db:getConversations', options),
    getConversation: (id) => ipcRenderer.invoke('db:getConversation', id),
    createConversation: (data) => ipcRenderer.invoke('db:createConversation', data),
    updateConversation: (id, data) => ipcRenderer.invoke('db:updateConversation', id, data),
    deleteConversation: (id) => ipcRenderer.invoke('db:deleteConversation', id),

    // Messages
    getMessages: (conversationId) => ipcRenderer.invoke('db:getMessages', conversationId),
    createMessage: (data) => ipcRenderer.invoke('db:createMessage', data),

    // Insights
    getInsights: (options) => ipcRenderer.invoke('db:getInsights', options),
    createInsight: (data) => ipcRenderer.invoke('db:createInsight', data),

    // Goals
    getGoals: (options) => ipcRenderer.invoke('db:getGoals', options),
    updateGoal: (id, data) => ipcRenderer.invoke('db:updateGoal', id, data),
    createGoal: (data) => ipcRenderer.invoke('db:createGoal', data),
  },

  // -------------------------------------------------------------------------
  // File Operations
  // -------------------------------------------------------------------------
  file: {
    selectFile: (options) => ipcRenderer.invoke('file:selectFile', options),
    selectFiles: (options) => ipcRenderer.invoke('file:selectFiles', options),
    selectDirectory: (options) => ipcRenderer.invoke('file:selectDirectory', options),
    readFile: (filePath) => ipcRenderer.invoke('file:readFile', filePath),
    writeFile: (filePath, content) => ipcRenderer.invoke('file:writeFile', filePath, content),
    parseConversations: (filePath, type) => ipcRenderer.invoke('file:parseConversations', filePath, type),
  },

  // -------------------------------------------------------------------------
  // Python Microservice
  // -------------------------------------------------------------------------
  python: {
    start: () => ipcRenderer.invoke('python:start'),
    stop: () => ipcRenderer.invoke('python:stop'),
    restart: () => ipcRenderer.invoke('python:restart'),
    getStatus: () => ipcRenderer.invoke('python:getStatus'),

    // Analysis endpoints
    ingest: (filePath) => ipcRenderer.invoke('python:ingest', filePath),
    query: (query, options) => ipcRenderer.invoke('python:query', query, options),
    analyze: (text, options) => ipcRenderer.invoke('python:analyze', text, options),
    getHealth: () => ipcRenderer.invoke('python:getHealth'),

    // Progress events
    onProgress: (callback) => {
      const listener = (_event, data) => callback(data);
      ipcRenderer.on('python:progress', listener);
      return () => ipcRenderer.removeListener('python:progress', listener);
    },

    // Status events
    onStatus: (callback) => {
      const listener = (_event, data) => callback(data);
      ipcRenderer.on('python-service:status', listener);
      return () => ipcRenderer.removeListener('python-service:status', listener);
    },

    // Error events
    onError: (callback) => {
      const listener = (_event, data) => callback(data);
      ipcRenderer.on('python-service:error', listener);
      return () => ipcRenderer.removeListener('python-service:error', listener);
    },
  },

  // -------------------------------------------------------------------------
  // Window Operations
  // -------------------------------------------------------------------------
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close'),
    toggleDevTools: () => ipcRenderer.send('window:toggleDevTools'),
    getBounds: () => ipcRenderer.invoke('window:getBounds'),
    setBounds: (bounds) => ipcRenderer.invoke('window:setBounds', bounds),
  },

  // -------------------------------------------------------------------------
  // Shell Operations
  // -------------------------------------------------------------------------
  shell: {
    openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  },

  // -------------------------------------------------------------------------
  // Event Listeners (General)
  // -------------------------------------------------------------------------
  on: (channel, callback) => {
    if (!API_CHANNELS[channel]) {
      console.warn(\`[MindSight] Unknown IPC channel: \${channel}\`);
      return () => {};
    }
    const listener = (_event, ...args) => callback(...args);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },

  once: (channel, callback) => {
    if (!API_CHANNELS[channel]) {
      console.warn(\`[MindSight] Unknown IPC channel: \${channel}\`);
      return () => {};
    }
    const listener = (_event, ...args) => callback(...args);
    ipcRenderer.once(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});

// =============================================================================
// Type Definitions for TypeScript
// =============================================================================

/**
 * @typedef {Object} MindSightAPI
 * @property {Object} app - App information
 * @property {Object} db - Database operations
 * @property {Object} file - File operations
 * @property {Object} python - Python microservice
 * @property {Object} window - Window operations
 * @property {Function} on - Event listener
 * @property {Function} once - One-time event listener
 */

console.log('[MindSight] Preload script loaded');
`;
}

/**
 * Register and compile preload script
 */
export function registerPreload(): void {
  const preloadDir = path.join(__dirname, '../preload');
  const preloadPath = path.join(preloadDir, 'preload.cjs');

  // Ensure preload directory exists
  if (!fs.existsSync(preloadDir)) {
    fs.mkdirSync(preloadDir, { recursive: true });
  }

  // Generate preload content
  const content = generatePreloadContent();

  // Write preload script
  fs.writeFileSync(preloadPath, content, 'utf-8');

  console.log(`[MindSight] Preload script registered: ${preloadPath}`);
}

export { generatePreloadContent };
