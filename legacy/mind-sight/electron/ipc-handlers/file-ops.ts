/**
 * File Operations IPC Handlers
 *
 * IPC handlers for file dialog operations, reading, writing,
 * and parsing conversation JSON files.
 */

import { ipcMain, dialog, app, IpcMainInvokeEvent } from 'electron';
import fs from 'fs/promises';
import path from 'path';
import { existsSync } from 'fs';

/**
 * Validate that a file path is within an allowed directory.
 * Prevents path traversal attacks from renderer-supplied paths.
 */
function isPathAllowed(filePath: string): boolean {
  const resolved = path.resolve(filePath);
  const allowedRoots = [
    app.getPath('userData'),
    app.getPath('temp'),
    app.getPath('downloads'),
    app.getPath('documents'),
    app.getPath('desktop'),
  ];
  return allowedRoots.some((root) => resolved.startsWith(path.resolve(root)));
}

const MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024; // 100 MB

/**
 * Register file operations IPC handlers
 */
export function registerFileOpsHandlers(ipcMain: typeof Electron.ipcMain): void {
  console.log('[MindSight] File operations handlers registered');

  // Select single file
  ipcMain.handle('file:selectFile', async (_event: IpcMainInvokeEvent, options: any = {}) => {
    try {
      const result = await dialog.showOpenDialog({
        title: options.title || 'Select a file',
        filters: options.filters || [
          { name: 'JSON Files', extensions: ['json'] },
          { name: 'All Files', extensions: ['*'] },
        ],
        properties: ['openFile'],
      });

      if (result.canceled || result.filePaths.length === 0) {
        return { success: true, data: null };
      }

      return { success: true, data: result.filePaths[0] };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Select multiple files
  ipcMain.handle('file:selectFiles', async (_event: IpcMainInvokeEvent, options: any = {}) => {
    try {
      const result = await dialog.showOpenDialog({
        title: options.title || 'Select files',
        filters: options.filters || [
          { name: 'JSON Files', extensions: ['json'] },
          { name: 'All Files', extensions: ['*'] },
        ],
        properties: ['openFile', 'multiSelections'],
      });

      if (result.canceled || result.filePaths.length === 0) {
        return { success: true, data: [] };
      }

      return { success: true, data: result.filePaths };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Select directory
  ipcMain.handle('file:selectDirectory', async (_event: IpcMainInvokeEvent, options: any = {}) => {
    try {
      const result = await dialog.showOpenDialog({
        title: options.title || 'Select a directory',
        properties: ['openDirectory', 'createDirectory'],
      });

      if (result.canceled || result.filePaths.length === 0) {
        return { success: true, data: null };
      }

      return { success: true, data: result.filePaths[0] };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Read file — path must be within allowed user directories
  ipcMain.handle('file:readFile', async (_event: IpcMainInvokeEvent, filePath: string) => {
    try {
      if (typeof filePath !== 'string' || !filePath) {
        return { success: false, error: 'Invalid file path' };
      }

      if (!isPathAllowed(filePath)) {
        return { success: false, error: 'Access denied: path is outside allowed directories' };
      }

      if (!existsSync(filePath)) {
        return { success: false, error: 'File not found' };
      }

      // Guard against reading enormous files into memory
      const stat = await fs.stat(filePath);
      if (stat.size > MAX_FILE_SIZE_BYTES) {
        return {
          success: false,
          error: `File too large (${(stat.size / 1024 / 1024).toFixed(1)} MB). Maximum is 100 MB.`,
        };
      }

      const content = await fs.readFile(filePath, 'utf-8');
      return { success: true, data: content };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // Write file — destination must be within allowed user directories
  ipcMain.handle(
    'file:writeFile',
    async (_event: IpcMainInvokeEvent, filePath: string, content: string) => {
      try {
        if (typeof filePath !== 'string' || !filePath) {
          return { success: false, error: 'Invalid file path' };
        }

        if (!isPathAllowed(filePath)) {
          return { success: false, error: 'Access denied: path is outside allowed directories' };
        }

        const dir = path.dirname(filePath);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(filePath, content, 'utf-8');
        return { success: true, data: filePath };
      } catch (error) {
        return { success: false, error: (error as Error).message };
      }
    }
  );

  // Parse conversations from JSON file
  ipcMain.handle(
    'file:parseConversations',
    async (_event: IpcMainInvokeEvent, filePath: string, type: string) => {
      try {
        if (!existsSync(filePath)) {
          return { success: false, error: 'File not found' };
        }

        const content = await fs.readFile(filePath, 'utf-8');
        const data = JSON.parse(content);

        // Parse based on type
        switch (type) {
          case 'claude':
            return { success: true, data: parseClaudeConversations(data) };
          case 'chatgpt':
            return { success: true, data: parseChatGPTConversations(data) };
          default:
            return { success: true, data: parseGenericConversations(data) };
        }
      } catch (error) {
        return { success: false, error: (error as Error).message };
      }
    }
  );
}

/**
 * Parse Claude AI conversation JSON
 */
function parseClaudeConversations(data: any): any[] {
  const conversations: any[] = [];

  // Handle single conversation
  if (data.conversation && data.conversation.length > 0) {
    const conversation = {
      id: data.uuid || generateId(),
      title: data.name || extractTitle(data.conversation),
      platform: 'claude',
      messages: data.conversation.map((msg: any) => ({
        id: msg.uuid || generateId(),
        role: msg.role || 'user',
        content: msg.content || msg.text || '',
        timestamp: msg.timestamp || msg.created_at || Date.now(),
        metadata: {
          model: msg.model,
          usage: msg.usage,
        },
      })),
    };
    conversations.push(conversation);
  }

  // Handle array of conversations
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item.conversation) {
        const conversation = {
          id: item.uuid || generateId(),
          title: item.name || extractTitle(item.conversation),
          platform: 'claude',
          messages: item.conversation.map((msg: any) => ({
            id: msg.uuid || generateId(),
            role: msg.role || 'user',
            content: msg.content || msg.text || '',
            timestamp: msg.timestamp || msg.created_at || Date.now(),
            metadata: {
              model: msg.model,
              usage: msg.usage,
            },
          })),
        };
        conversations.push(conversation);
      }
    }
  }

  return conversations;
}

/**
 * Parse ChatGPT conversation JSON
 */
function parseChatGPTConversations(data: any): any[] {
  const conversations: any[] = [];

  // Handle ChatGPT export format
  if (Array.isArray(data)) {
    for (const item of data) {
      const conversation = {
        id: item.id || item.conversation_id || generateId(),
        title: item.title || extractTitleFromMapping(item.mapping),
        platform: 'chatgpt',
        messages: parseChatGPTMapping(item.mapping || {}),
        timestamp: item.create_time || Date.now(),
        metadata: {
          model: item.model,
          currentUser: item.current_user,
        },
      };
      conversations.push(conversation);
    }
  }

  return conversations;
}

/**
 * Parse ChatGPT mapping format
 */
function parseChatGPTMapping(mapping: Record<string, any>): any[] {
  const messages: any[] = [];

  for (const [id, node] of Object.entries(mapping)) {
    const message = node as any;
    if (message.message) {
      messages.push({
        id: id,
        role: message.message.author?.role || 'user',
        content: message.message.content?.parts?.[0] || message.message.content?.content || '',
        timestamp: message.create_time || Date.now(),
        metadata: {
          model: message.message?.metadata?.model,
        },
      });
    }
  }

  return messages.sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Parse generic conversation JSON
 */
function parseGenericConversations(data: any): any[] {
  const conversations: any[] = [];

  // Handle array of messages
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item.messages || item.message) {
        const messages = item.messages || [item.message];
        conversations.push({
          id: item.id || generateId(),
          title: item.title || 'Imported Conversation',
          platform: 'generic',
          messages: Array.isArray(messages)
            ? messages.map(normalizeMessage)
            : [normalizeMessage(messages)],
        });
      } else if (item.role && item.content) {
        // Single message
        conversations.push({
          id: generateId(),
          title: 'Imported Conversation',
          platform: 'generic',
          messages: [normalizeMessage(item)],
        });
      }
    }
  }

  // Handle single message
  if (data.role && data.content) {
    conversations.push({
      id: generateId(),
      title: 'Imported Conversation',
      platform: 'generic',
      messages: [normalizeMessage(data)],
    });
  }

  return conversations;
}

/**
 * Normalize a message to standard format
 */
function normalizeMessage(msg: any): any {
  return {
    id: msg.id || msg.uuid || generateId(),
    role: msg.role || 'user',
    content: msg.content || msg.text || '',
    timestamp: msg.timestamp || msg.created_at || msg.date || Date.now(),
    metadata: msg.metadata || {},
  };
}

/**
 * Extract title from conversation messages
 */
function extractTitle(messages: any[]): string {
  if (!messages || messages.length === 0) {
    return 'New Conversation';
  }

  // Get first user message
  const firstUserMessage = messages.find((m: any) => m.role === 'user');
  if (firstUserMessage) {
    const content = firstUserMessage.content || '';
    return content.slice(0, 50) + (content.length > 50 ? '...' : '');
  }

  return 'New Conversation';
}

/**
 * Extract title from ChatGPT mapping
 */
function extractTitleFromMapping(mapping: Record<string, any>): string {
  for (const node of Object.values(mapping)) {
    if ((node as any).message?.author?.role === 'user') {
      const content = (node as any).message?.content?.parts?.[0] || '';
      if (content) {
        return content.slice(0, 50) + (content.length > 50 ? '...' : '');
      }
    }
  }
  return 'New Conversation';
}

/**
 * Generate a cryptographically random unique ID.
 */
function generateId(): string {
  return crypto.randomUUID();
}
