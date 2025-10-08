/**
 * Auto-Updater Service
 *
 * Handles automatic updates for the MindSight application
 * using electron-updater.
 */

import { autoUpdater, BrowserWindow, ipcMain } from 'electron';
import log from 'electron-log';

// electron-updater types are incomplete; cast to any for full runtime API access
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const updater = autoUpdater as any;

/**
 * Setup auto-updater
 */
export function setupAutoUpdater(mainWindow: BrowserWindow | null): void {
  // Configure auto-updater
  updater.logger = log;
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;

  // Check for updates on startup (only in production)
  if (process.env.NODE_ENV !== 'development') {
    updater.checkForUpdatesAndNotify();
  }

  // Update available
  updater.on('update-available', (info: unknown) => {
    log.info('[MindSight] Update available:', info);
    if (mainWindow) {
      mainWindow.webContents.send('update-available', info);
    }
  });

  // Update not available
  updater.on('update-not-available', (info: unknown) => {
    log.info('[MindSight] No update available');
    if (mainWindow) {
      mainWindow.webContents.send('update-not-available', info);
    }
  });

  // Download progress
  updater.on('download-progress', (progress: unknown) => {
    log.info('[MindSight] Update download progress:', progress);
    if (mainWindow) {
      mainWindow.webContents.send('update-download-progress', progress);
    }
  });

  // Update downloaded
  updater.on('update-downloaded', (info: unknown) => {
    log.info('[MindSight] Update downloaded:', info);
    if (mainWindow) {
      mainWindow.webContents.send('update-downloaded', info);
    }
  });

  // Update error
  updater.on('error', (error: unknown) => {
    log.error('[MindSight] Update error:', error);
    if (mainWindow) {
      mainWindow.webContents.send('update-error', error);
    }
  });

  // Register IPC handlers for manual update control
  ipcMain.handle('updater:checkForUpdates', async () => {
    try {
      const result = await updater.checkForUpdates();
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle('updater:downloadUpdate', async () => {
    try {
      await updater.downloadUpdate();
      return { success: true };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle('updater:installAndRestart', async () => {
    try {
      updater.quitAndInstall();
      return { success: true };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  console.log('[MindSight] Auto-updater configured');
}
