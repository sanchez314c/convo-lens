/**
 * MindSight Renderer Entry Point
 */

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/globals.css';

// Type declaration for MindSight API
declare global {
  interface Window {
    mindsight: {
      app: {
        getInfo: () => Promise<any>;
        getPath: (name: string) => Promise<string>;
        quit: () => void;
        getVersion: () => any;
      };
      db: {
        getConversations: (options?: any) => Promise<any>;
        getConversation: (id: string) => Promise<any>;
        createConversation: (data: any) => Promise<any>;
        updateConversation: (id: string, data: any) => Promise<any>;
        deleteConversation: (id: string) => Promise<any>;
        getMessages: (conversationId: string) => Promise<any>;
        createMessage: (data: any) => Promise<any>;
        getInsights: (options?: any) => Promise<any>;
        createInsight: (data: any) => Promise<any>;
        getGoals: (options?: any) => Promise<any>;
        updateGoal: (id: string, data: any) => Promise<any>;
        getLastImportTime: () => Promise<any>;
      };
      file: {
        selectFile: (options?: any) => Promise<string | null>;
        selectFiles: (options?: any) => Promise<string[]>;
        selectDirectory: (options?: any) => Promise<string | null>;
        readFile: (filePath: string) => Promise<string>;
        writeFile: (filePath: string, content: string) => Promise<string>;
        parseConversations: (filePath: string, type: string) => Promise<any[]>;
      };
      python: {
        start: () => Promise<any>;
        stop: () => Promise<any>;
        restart: () => Promise<any>;
        getStatus: () => Promise<any>;
        ingest: (filePath: string) => Promise<any>;
        query: (query: string, options?: any) => Promise<any>;
        analyze: (text: string, options?: any) => Promise<any>;
        getHealth: () => Promise<any>;
        onProgress: (callback: (data: any) => void) => () => void;
        onStatus: (callback: (data: any) => void) => () => void;
        onError: (callback: (data: any) => void) => () => void;
      };
      window: {
        minimize: () => void;
        maximize: () => void;
        close: () => void;
        toggleDevTools: () => void;
        getBounds: () => Promise<any>;
        setBounds: (bounds: any) => Promise<any>;
      };
    };
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
