/**
 * Python Service IPC Handlers
 *
 * IPC handlers for managing the Python CUDA NLP microservice,
 * including process lifecycle, health checks, and API proxying.
 */

import { ipcMain, IpcMainInvokeEvent, BrowserWindow } from 'electron';
import http from 'http';
import fs from 'fs';
import path from 'path';

/**
 * Python Manager interface
 */
interface PythonManager {
  start(): Promise<void>;
  stop(): Promise<void>;
  restart(): Promise<void>;
  getStatus(): string;
  isRunning(): boolean;
  getPort(): number | null;
  on(event: string, callback: (...args: any[]) => void): void;
}

/**
 * HTTP request helper
 */
function httpRequest(method: string, path: string, data?: any, port: number = 61188): Promise<any> {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: {
        'Content-Type': 'application/json',
      },
    };

    const req = http.request(options, (res) => {
      let body = '';

      res.on('data', (chunk) => {
        body += chunk;
      });

      res.on('end', () => {
        try {
          const response = JSON.parse(body);
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(response.detail || response.message || 'Request failed'));
          } else {
            resolve(response);
          }
        } catch (e) {
          resolve(body);
        }
      });
    });

    req.on('error', reject);

    if (data) {
      req.write(JSON.stringify(data));
    }

    req.end();
  });
}

/**
 * Multipart file upload helper.
 * Sends file content as multipart/form-data to the Python backend's /ingest endpoint.
 */
function multipartUpload(filePath: string, port: number = 61188): Promise<any> {
  return new Promise((resolve, reject) => {
    const fileName = path.basename(filePath);
    let bodyBuffer: Buffer;

    try {
      bodyBuffer = fs.readFileSync(filePath);
    } catch (readErr) {
      reject(new Error(`Failed to read file: ${(readErr as Error).message}`));
      return;
    }

    const boundary = `----MindSightBoundary${Date.now()}`;
    const header = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: application/json\r\n\r\n`,
      'utf8'
    );
    const footer = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const body = Buffer.concat([header, bodyBuffer, footer]);

    const options = {
      hostname: '127.0.0.1',
      port,
      path: '/ingest',
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': body.byteLength,
      },
    };

    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          const response = JSON.parse(body);
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(response.detail || response.message || 'Request failed'));
          } else {
            resolve(response);
          }
        } catch {
          resolve(body);
        }
      });
    });

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// Track progress subscribers
const progressSubscribers = new Set<BrowserWindow>();

/**
 * Forward PythonManager progress events to all subscribed renderer windows.
 */
function setupProgressForwarding(pythonManager: PythonManager | null): void {
  if (!pythonManager) return;

  pythonManager.on('progress', (data: any) => {
    progressSubscribers.forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send('python:progress', data);
      }
    });
  });
}

/**
 * Register Python service IPC handlers
 */
export function registerPythonServiceHandlers(
  ipcMain: typeof Electron.ipcMain,
  pythonManager: PythonManager | null
): void {
  console.log('[MindSight] Python service handlers registered');

  // Start Python service
  ipcMain.handle('python:start', async () => {
    try {
      if (!pythonManager) {
        return { success: false, error: 'Python manager not initialized' };
      }

      if (pythonManager.isRunning()) {
        return {
          success: true,
          data: { status: 'already_running', port: pythonManager.getPort() },
        };
      }

      await pythonManager.start();

      // Wait for service to be ready
      await new Promise((resolve) => setTimeout(resolve, 2000));

      return {
        success: true,
        data: { status: 'started', port: pythonManager.getPort() },
      };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Stop Python service
  ipcMain.handle('python:stop', async () => {
    try {
      if (!pythonManager) {
        return { success: false, error: 'Python manager not initialized' };
      }

      if (!pythonManager.isRunning()) {
        return { success: true, data: { status: 'not_running' } };
      }

      await pythonManager.stop();
      return { success: true, data: { status: 'stopped' } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Restart Python service
  ipcMain.handle('python:restart', async () => {
    try {
      if (!pythonManager) {
        return { success: false, error: 'Python manager not initialized' };
      }

      await pythonManager.restart();

      // Wait for service to be ready
      await new Promise((resolve) => setTimeout(resolve, 2000));

      return {
        success: true,
        data: { status: 'restarted', port: pythonManager.getPort() },
      };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Get Python service status
  ipcMain.handle('python:getStatus', async () => {
    try {
      if (!pythonManager) {
        return { success: true, data: { status: 'not_initialized' } };
      }

      const port = pythonManager.getPort();
      const isRunning = pythonManager.isRunning();

      // Check health endpoint
      if (isRunning && port) {
        try {
          const health = await httpRequest('GET', '/health');
          return {
            success: true,
            data: {
              status: 'running',
              port,
              health,
            },
          };
        } catch (e) {
          // Service not responding
          return {
            success: true,
            data: { status: 'starting', port },
          };
        }
      }

      return {
        success: true,
        data: { status: isRunning ? 'running' : 'stopped', port },
      };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Ingest file for analysis — sends file as multipart/form-data (FastAPI expects UploadFile)
  ipcMain.handle('python:ingest', async (_event: IpcMainInvokeEvent, filePath: string) => {
    try {
      const port = pythonManager?.getPort() || 61188;
      const result = await multipartUpload(filePath, port);
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Query conversations (semantic search)
  ipcMain.handle(
    'python:query',
    async (_event: IpcMainInvokeEvent, query: string, options: any = {}) => {
      try {
        const port = pythonManager?.getPort() || 61188;
        const result = await httpRequest(
          'POST',
          '/query',
          {
            query,
            top_k: options.topK || 5,
          },
          port
        );

        return { success: true, data: result };
      } catch (error) {
        return { success: false, error: (error as Error).message };
      }
    }
  );

  // Analyze conversation — calls the /analyze endpoint for full conversation sentiment analysis
  ipcMain.handle(
    'python:analyze',
    async (_event: IpcMainInvokeEvent, text: string, options: any = {}) => {
      try {
        const port = pythonManager?.getPort() || 61188;
        const result = await httpRequest(
          'POST',
          '/analyze',
          {
            conversation_id: options.conversationId || '',
            text,
            options,
          },
          port
        );

        return { success: true, data: result };
      } catch (error) {
        return { success: false, error: (error as Error).message };
      }
    }
  );

  // Get health status
  ipcMain.handle('python:getHealth', async () => {
    try {
      const port = pythonManager?.getPort() || 61188;
      const result = await httpRequest('GET', '/health', undefined, port);

      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Subscribe to Python progress events (forwarded from PythonManager stdout parsing)
  ipcMain.on('progress:subscribe', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
      progressSubscribers.add(win);
    }
  });

  // Unsubscribe from Python progress events
  ipcMain.on('progress:unsubscribe', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
      progressSubscribers.delete(win);
    }
  });

  // Wire PythonManager progress events to subscribed renderer windows
  setupProgressForwarding(pythonManager);
}
