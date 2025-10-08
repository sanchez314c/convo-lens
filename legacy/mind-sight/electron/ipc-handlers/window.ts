/**
 * Window IPC Handlers
 *
 * IPC handlers for window management operations.
 */

import { ipcMain, BrowserWindow, app } from 'electron';

/**
 * Register window IPC handlers
 */
export function registerWindowHandlers(ipcMain: typeof Electron.ipcMain): void {
  console.log('[MindSight] Window handlers registered');

  // Minimize window
  ipcMain.on('window:minimize', () => {
    const focusedWindow = BrowserWindow.getFocusedWindow();
    if (focusedWindow) {
      focusedWindow.minimize();
    }
  });

  // Maximize/restore window
  ipcMain.on('window:maximize', () => {
    const focusedWindow = BrowserWindow.getFocusedWindow();
    if (focusedWindow) {
      if (focusedWindow.isMaximized()) {
        focusedWindow.unmaximize();
      } else {
        focusedWindow.maximize();
      }
    }
  });

  // Close window
  ipcMain.on('window:close', () => {
    const focusedWindow = BrowserWindow.getFocusedWindow();
    if (focusedWindow) {
      focusedWindow.close();
    }
  });

  // Toggle DevTools — development only
  ipcMain.on('window:toggleDevTools', () => {
    if (app.isPackaged) {
      console.warn('[MindSight] DevTools toggle blocked in production');
      return;
    }
    const focusedWindow = BrowserWindow.getFocusedWindow();
    if (focusedWindow) {
      if (focusedWindow.webContents.isDevToolsOpened()) {
        focusedWindow.webContents.closeDevTools();
      } else {
        focusedWindow.webContents.openDevTools();
      }
    }
  });

  // Get window bounds
  ipcMain.handle('window:getBounds', () => {
    const focusedWindow = BrowserWindow.getFocusedWindow();
    if (focusedWindow) {
      return {
        success: true,
        data: focusedWindow.getBounds(),
      };
    }
    return { success: false, error: 'No focused window' };
  });

  // Set window bounds
  ipcMain.handle('window:setBounds', (_event, bounds: any) => {
    const focusedWindow = BrowserWindow.getFocusedWindow();
    if (focusedWindow) {
      focusedWindow.setBounds(bounds);
      return { success: true, data: focusedWindow.getBounds() };
    }
    return { success: false, error: 'No focused window' };
  });
}
