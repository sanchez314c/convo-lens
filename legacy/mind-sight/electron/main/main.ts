/**
 * MindSight Electron Main Process
 *
 * Main entry point for the MindSight desktop application.
 * Manages window lifecycle, IPC communication, Python microservice,
 * and system integration features.
 */

import { app, BrowserWindow, ipcMain, shell } from 'electron';
import path from 'path';
import fs from 'fs';

// Import services
import { registerDatabaseHandlers } from '../ipc-handlers/database';
import { registerFileOpsHandlers } from '../ipc-handlers/file-ops';
import { registerPythonServiceHandlers } from '../ipc-handlers/python-service';
import { registerWindowHandlers } from '../ipc-handlers/window';
import { createSystemTray } from '../services/system-tray';
import { setupAutoUpdater } from '../services/auto-updater';
import { PythonManager } from '../services/python-manager';

// Import preload script path
import { registerPreload } from './preload';

// Linux platform flags — must be set before app.whenReady()
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-transparent-visuals');
  app.commandLine.appendSwitch('disable-gpu-compositing');
  app.commandLine.appendSwitch('no-sandbox');
}

// Application paths
const RESOURCES_PATH = path.join(__dirname, '../../resources');
const DATABASE_PATH = path.join(app.getPath('userData'), 'mindsight.db');
const LOGS_PATH = path.join(app.getPath('userData'), 'logs');
const DEV_PORT = parseInt(process.env.MINDSIGHT_DEV_PORT || '55579', 10);

// Global references
let mainWindow: BrowserWindow | null = null;
let pythonManager: PythonManager | null = null;

/**
 * Initialize application directories
 */
function initializeDirectories(): void {
  // Ensure required directories exist
  [LOGS_PATH].forEach((dir) => {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  });

  console.log(`[MindSight] Database path: ${DATABASE_PATH}`);
  console.log(`[MindSight] Logs path: ${LOGS_PATH}`);
}

/**
 * Create the main application window
 */
function createMainWindow(): BrowserWindow {
  console.log('[MindSight] Creating main window...');

  const isMac = process.platform === 'darwin';

  const window = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 700,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: true,
    roundedCorners: true,
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const } : {}),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
    },
    title: 'MindSight',
    icon: path.join(RESOURCES_PATH, 'icons', 'icon.png'),
  });

  // Load renderer
  if (process.env.NODE_ENV === 'development') {
    window.loadURL(`http://localhost:${DEV_PORT}`);
    window.webContents.openDevTools();
  } else {
    window.loadFile(path.join(__dirname, '../../renderer/dist/index.html'));
  }

  // Show window when ready
  window.once('ready-to-show', () => {
    window.show();
    console.log('[MindSight] Main window ready');
  });

  // Handle window close
  window.on('closed', () => {
    mainWindow = null;
  });

  // Prevent external navigation
  window.webContents.setWindowOpenHandler(({ url }) => {
    console.warn(`[MindSight] Blocked external navigation to: ${url}`);
    return { action: 'deny' };
  });

  return window;
}

/**
 * Initialize Python microservice manager
 */
function initializePythonManager(): void {
  pythonManager = new PythonManager({
    scriptPath: path.join(__dirname, '../../backend-python/main.py'),
    port: 61188,
    autoStart: true,
  });

  pythonManager.on('started', (port: number) => {
    console.log(`[MindSight] Python microservice started on port ${port}`);
    if (mainWindow) {
      mainWindow.webContents.send('python-service:status', {
        status: 'running',
        port,
      });
    }
  });

  pythonManager.on('stopped', () => {
    console.log('[MindSight] Python microservice stopped');
    if (mainWindow) {
      mainWindow.webContents.send('python-service:status', {
        status: 'stopped',
      });
    }
  });

  pythonManager.on('error', (error: Error) => {
    console.error('[MindSight] Python microservice error:', error);
    if (mainWindow) {
      mainWindow.webContents.send('python-service:error', {
        message: error.message,
      });
    }
  });
}

/**
 * Register all IPC handlers
 */
function registerIPCHandlers(): void {
  // Register individual handler modules
  registerDatabaseHandlers(ipcMain, DATABASE_PATH);
  registerFileOpsHandlers(ipcMain);
  registerPythonServiceHandlers(ipcMain, pythonManager);
  registerWindowHandlers(ipcMain);

  // Generic app info handler
  ipcMain.handle('app:getInfo', async () => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    userDataPath: app.getPath('userData'),
  }));

  // App path handlers
  ipcMain.handle('app:getPath', async (_event, name: string) => {
    return app.getPath(name as any);
  });

  // Open external URL with protocol validation
  ipcMain.handle('shell:openExternal', async (_event, url: string) => {
    try {
      const parsed = new URL(url);
      if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
        await shell.openExternal(url);
        return { success: true };
      }
      return { success: false, error: 'Invalid protocol' };
    } catch {
      return { success: false, error: 'Invalid URL' };
    }
  });

  // Quit application (called from renderer via window.mindsight.app.quit())
  ipcMain.on('app:quit', () => {
    app.quit();
  });

  console.log('[MindSight] IPC handlers registered');
}

/**
 * Setup system integration
 */
function setupSystemIntegration(): void {
  // Create system tray
  createSystemTray(mainWindow);

  // Setup auto-updater (only in production)
  if (app.isPackaged) {
    setupAutoUpdater(mainWindow);
  }

  // Handle second instance
  const gotLock = app.requestSingleInstanceLock();

  if (!gotLock) {
    console.log('[MindSight] Another instance is running, quitting...');
    app.quit();
  } else {
    app.on('second-instance', (_event, commandLine, workingDirectory) => {
      console.log('[MindSight] Second instance detected, focusing main window');
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });
  }
}

/**
 * Application lifecycle - When Ready
 */
app.whenReady().then(() => {
  console.log('[MindSight] Application ready');
  console.log('[MindSight] Electron version:', process.versions.electron);
  console.log('[MindSight] Platform:', process.platform);
  console.log('[MindSight] Arch:', process.arch);

  // Initialize directories
  initializeDirectories();

  // Create preload script
  registerPreload();

  // Create main window
  mainWindow = createMainWindow();

  // Initialize Python manager
  initializePythonManager();

  // Register IPC handlers
  registerIPCHandlers();

  // Setup system integration
  setupSystemIntegration();

  // macOS: create window when clicking dock icon
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

/**
 * Application lifecycle - Before Quit
 */
app.on('before-quit', async () => {
  console.log('[MindSight] Application quitting...');

  // Stop Python microservice
  if (pythonManager) {
    await pythonManager.stop();
  }
});

/**
 * Application lifecycle - Window All Closed
 */
app.on('window-all-closed', () => {
  console.log('[MindSight] All windows closed');

  // On macOS, keep app running
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

/**
 * Handle unhandled errors
 */
process.on('uncaughtException', (error) => {
  console.error('[MindSight] Uncaught exception:', error);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('[MindSight] Unhandled rejection at:', promise, 'reason:', reason);
});

/**
 * Export for testing
 */
export { mainWindow, pythonManager };
