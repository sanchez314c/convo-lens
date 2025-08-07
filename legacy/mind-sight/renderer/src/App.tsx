/**
 * MindSight Main Application
 * Neo-Noir Glass Monitor Design System
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, useEffect } from 'react';
import Dashboard from './components/dashboard/Dashboard';
import Sidebar from './components/layout/Sidebar';
import ConversationsPage from './components/conversations/ConversationsPage';
import ImportPage from './components/import/ImportPage';
import InsightsPage from './components/insights/InsightsPage';
import GoalsPage from './components/goals/GoalsPage';
import AnalyticsPage from './components/analytics/AnalyticsPage';
import SettingsPage from './components/settings/SettingsPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      refetchOnWindowFocus: false,
    },
  },
});

type View =
  | 'dashboard'
  | 'conversations'
  | 'import'
  | 'insights'
  | 'goals'
  | 'analytics'
  | 'settings';

// ─── About Modal ────────────────────────────────────────────────────────────

function AboutModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    if (open) document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  function handleGitHub() {
    const url = 'https://github.com/sanchez314c/mind-sight';
    (window as any).mindsight?.shell?.openExternal(url).catch(() => {
      window.open(url, '_blank');
    });
  }

  return (
    <div
      className="about-overlay active"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="about-modal animate-fade-in">
        <button className="about-close-btn" onClick={onClose}>
          &#x2715;
        </button>

        {/* App icon — teal/purple gradient box */}
        <div className="about-app-icon">M</div>

        <h2 className="about-app-name">MindSight</h2>
        <div className="about-version">v1.0.0</div>
        <div className="about-desc">AI Conversation Analysis with CUDA-Accelerated NLP</div>
        <div className="about-license">MIT License | Jason Paul Michaels</div>

        <button className="about-github-badge" onClick={handleGitHub}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
            <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
          </svg>
          GitHub
        </button>

        <div className="about-email">software@jasonpaulmichaels.co</div>
      </div>
    </div>
  );
}

// ─── Title Bar ───────────────────────────────────────────────────────────────

function TitleBar({
  onAboutOpen,
  onSettingsOpen,
}: {
  onAboutOpen: () => void;
  onSettingsOpen: () => void;
}) {
  function minimize() {
    window.mindsight?.window.minimize();
  }
  function maximize() {
    window.mindsight?.window.maximize();
  }
  function close() {
    window.mindsight?.window.close();
  }

  return (
    <div className="title-bar">
      {/* App identity */}
      <div
        style={{
          width: 18,
          height: 18,
          borderRadius: 4,
          background: 'linear-gradient(135deg, #14b8a6, #8b5cf6)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 10,
          fontWeight: 700,
          color: '#0a0b0e',
          marginRight: 10,
          flexShrink: 0,
        }}
      >
        M
      </div>
      <span className="title-bar-name">MindSight</span>
      <span className="title-bar-tagline">AI Conversation Analysis</span>

      <div className="title-bar-spacer" />

      {/* Controls group */}
      <div className="title-bar-controls">
        {/* Flat action icons */}
        <div className="title-bar-actions">
          <button className="title-bar-action about-btn" title="About" onClick={onAboutOpen}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="16" x2="12" y2="12" />
              <line x1="12" y1="8" x2="12.01" y2="8" />
            </svg>
          </button>
          <button className="title-bar-action" title="Settings" onClick={onSettingsOpen}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </div>

        {/* Circular window controls */}
        <div className="title-bar-window-controls">
          <button className="window-ctrl-btn" title="Minimize" onClick={minimize}>
            &#x2500;
          </button>
          <button className="window-ctrl-btn" title="Maximize" onClick={maximize}>
            &#x25A1;
          </button>
          <button className="window-ctrl-btn close-btn" title="Close" onClick={close}>
            &#x2715;
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Status Bar ──────────────────────────────────────────────────────────────

interface StatusInfo {
  python: 'running' | 'starting' | 'stopped' | 'unknown';
  db: 'connected' | 'error' | 'unknown';
  lastImport: number | null;
}

function StatusBar({ conversationCount }: { conversationCount: number }) {
  const [status, setStatus] = useState<StatusInfo>({
    python: 'unknown',
    db: 'unknown',
    lastImport: null,
  });

  // Poll Python + DB status every 15 seconds
  useEffect(() => {
    async function poll() {
      try {
        const pyRaw = await window.mindsight?.python.getStatus();
        const py: StatusInfo['python'] =
          pyRaw?.data?.status === 'running'
            ? 'running'
            : pyRaw?.data?.status === 'starting'
              ? 'starting'
              : 'stopped';
        setStatus((prev) => ({ ...prev, python: py }));
      } catch {
        setStatus((prev) => ({ ...prev, python: 'unknown' }));
      }

      try {
        // Probe DB by fetching conversation count — success = connected
        const dbRaw = await window.mindsight?.db.getConversations({ limit: 1 });
        setStatus((prev) => ({ ...prev, db: dbRaw?.success ? 'connected' : 'error' }));
      } catch {
        setStatus((prev) => ({ ...prev, db: 'error' }));
      }

      try {
        const importRaw = await window.mindsight?.db.getLastImportTime();
        setStatus((prev) => ({
          ...prev,
          lastImport: importRaw?.data ?? null,
        }));
      } catch {
        // non-fatal — last import stays as-is
      }
    }

    poll();
    const id = setInterval(poll, 15000);
    return () => clearInterval(id);
  }, []);

  const pyDot =
    status.python === 'running'
      ? 'online'
      : status.python === 'starting'
        ? 'warning'
        : status.python === 'stopped'
          ? 'error'
          : 'offline';

  const pyLabel =
    status.python === 'running'
      ? 'NLP: Running'
      : status.python === 'starting'
        ? 'NLP: Starting'
        : status.python === 'stopped'
          ? 'NLP: Stopped'
          : 'NLP: Unknown';

  const dbDot = status.db === 'connected' ? 'online' : status.db === 'error' ? 'error' : 'offline';
  const dbLabel =
    status.db === 'connected'
      ? 'DB: Connected'
      : status.db === 'error'
        ? 'DB: Error'
        : 'DB: Unknown';

  const lastImportLabel = status.lastImport
    ? `Last import: ${new Date(status.lastImport).toLocaleTimeString()}`
    : null;

  return (
    <div className="status-bar">
      <div className="status-bar-left">
        <div className={`status-dot ${pyDot}`} />
        <span>{pyLabel}</span>
        <span style={{ color: 'var(--text-dim)' }}>|</span>
        <div className={`status-dot ${dbDot}`} />
        <span>{dbLabel}</span>
        {lastImportLabel && (
          <>
            <span style={{ color: 'var(--text-dim)' }}>|</span>
            <span>{lastImportLabel}</span>
          </>
        )}
      </div>
      <div className="status-bar-right">
        <span>
          {conversationCount} conversation{conversationCount !== 1 ? 's' : ''}
        </span>
        <span style={{ color: 'var(--text-dim)' }}>|</span>
        <span className="app-version">v1.0.0</span>
      </div>
    </div>
  );
}

// ─── App Root ────────────────────────────────────────────────────────────────

function App() {
  const [currentView, setCurrentView] = useState<View>('dashboard');
  const [aboutOpen, setAboutOpen] = useState(false);

  // Listen for system tray menu events forwarded from main process
  useEffect(() => {
    const handleOpenImport = () => setCurrentView('import');
    const handleOpenAnalysis = () => setCurrentView('analytics');
    const handleOpenSettings = () => setCurrentView('settings');

    const unsubs: Array<() => void> = [];
    const api = (window as any).mindsight;
    if (api) {
      unsubs.push(api.on('open-import', handleOpenImport));
      unsubs.push(api.on('open-analysis', handleOpenAnalysis));
      unsubs.push(api.on('open-settings', handleOpenSettings));
    }
    return () => unsubs.forEach((fn) => fn());
  }, []);

  function handleSettingsOpen() {
    setCurrentView('settings');
  }

  return (
    <QueryClientProvider client={queryClient}>
      <div className="app-container">
        {/* Invisible drag handle — sits above content */}
        <div className="drag-handle" />

        {/* Title Bar */}
        <TitleBar onAboutOpen={() => setAboutOpen(true)} onSettingsOpen={handleSettingsOpen} />

        {/* App Body: Sidebar + Main Content */}
        <div className="app-body">
          <Sidebar currentView={currentView} onViewChange={setCurrentView} />

          <main className="main-content">
            {currentView === 'dashboard' && <Dashboard />}
            {currentView === 'conversations' && <ConversationsPage />}
            {currentView === 'import' && <ImportPage />}
            {currentView === 'insights' && <InsightsPage />}
            {currentView === 'goals' && <GoalsPage />}
            {currentView === 'analytics' && <AnalyticsPage />}
            {currentView === 'settings' && <SettingsPage />}
          </main>
        </div>

        {/* Status Bar */}
        <StatusBar conversationCount={0} />

        {/* About Modal */}
        <AboutModal open={aboutOpen} onClose={() => setAboutOpen(false)} />
      </div>
    </QueryClientProvider>
  );
}

export default App;
