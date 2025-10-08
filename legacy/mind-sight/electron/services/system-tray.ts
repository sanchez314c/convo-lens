/**
 * System Tray Service
 *
 * Creates and manages the application's system tray icon
 * with context menu for quick actions.
 */

import { Tray, Menu, BrowserWindow, nativeImage } from 'electron';
import path from 'path';

/**
 * Create system tray with context menu
 */
export function createSystemTray(mainWindow: BrowserWindow | null): Tray | null {
  // Tray icon path - for now using a placeholder
  // In production, this should be a proper icon file
  const iconPath = path.join(__dirname, '../../resources/icons/tray-icon.png');

  let tray: Tray | null = null;

  try {
    // Create tray icon
    // Note: On Linux, we might need to use a different approach
    const icon = nativeImage.createFromPath(iconPath);
    tray = new Tray(icon);

    // Create context menu
    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Show MindSight',
        click: () => {
          if (mainWindow) {
            if (mainWindow.isMinimized()) {
              mainWindow.restore();
            }
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      {
        label: 'Hide to Tray',
        click: () => {
          if (mainWindow) {
            mainWindow.hide();
          }
        },
      },
      { type: 'separator' },
      {
        label: 'Import Conversations',
        click: () => {
          if (mainWindow) {
            if (mainWindow.isMinimized()) {
              mainWindow.restore();
            }
            mainWindow.show();
            // Send event to open import dialog
            mainWindow.webContents.send('open-import');
          }
        },
      },
      {
        label: 'New Analysis',
        click: () => {
          if (mainWindow) {
            if (mainWindow.isMinimized()) {
              mainWindow.restore();
            }
            mainWindow.show();
            mainWindow.webContents.send('open-analysis');
          }
        },
      },
      { type: 'separator' },
      {
        label: 'Check for Updates',
        click: () => {
          if (mainWindow) {
            mainWindow.webContents.send('check-updates');
          }
        },
      },
      {
        label: 'Settings',
        click: () => {
          if (mainWindow) {
            if (mainWindow.isMinimized()) {
              mainWindow.restore();
            }
            mainWindow.show();
            mainWindow.webContents.send('open-settings');
          }
        },
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          // This will trigger app.before-quit
          const { app } = require('electron');
          app.quit();
        },
      },
    ]);

    tray.setToolTip('MindSight - AI Conversation Analysis');
    tray.setContextMenu(contextMenu);

    // Handle double-click to show window
    tray.on('double-click', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) {
          mainWindow.restore();
        }
        mainWindow.show();
        mainWindow.focus();
      }
    });

    console.log('[MindSight] System tray created');
    return tray;
  } catch (error) {
    console.error('[MindSight] Failed to create system tray:', error);
    return null;
  }
}
