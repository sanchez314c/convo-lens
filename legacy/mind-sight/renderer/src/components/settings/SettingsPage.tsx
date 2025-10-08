/**
 * Settings Page — Neo-Noir Glass Monitor
 */

import { useState, useEffect } from 'react';
import { Settings as SettingsIcon, Cpu, Database, Bell, Palette } from 'lucide-react';

interface AppInfo {
  name: string;
  version: string;
  platform: string;
  electronVersion: string;
  nodeVersion: string;
}

export default function SettingsPage() {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [pythonStatus, setPythonStatus] = useState<string>('unknown');
  const [activeTab, setActiveTab] = useState('general');

  useEffect(() => {
    loadAppInfo();
    checkPythonStatus();
  }, []);

  async function loadAppInfo() {
    const info = await window.mindsight.app.getInfo();
    setAppInfo(info);
  }

  async function checkPythonStatus() {
    const status = await window.mindsight.python.getStatus();
    setPythonStatus(status.data?.status || 'unknown');
  }

  const tabs = [
    { id: 'general', label: 'General', icon: <SettingsIcon size={16} /> },
    { id: 'nlp', label: 'NLP Service', icon: <Cpu size={16} /> },
    { id: 'data', label: 'Data', icon: <Database size={16} /> },
    { id: 'notifications', label: 'Notifications', icon: <Bell size={16} /> },
    { id: 'appearance', label: 'Appearance', icon: <Palette size={16} /> },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Page header */}
      <div>
        <h1 className="page-title">Settings</h1>
        <p className="page-subtitle">
          Configure application preferences and view system information.
        </p>
      </div>

      {/* Neo-Noir Tabs */}
      <div className="neo-tabs">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            className={`neo-tab${activeTab === tab.id ? ' active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {/* Tab Content */}
      <div>
        {activeTab === 'general' && <GeneralSettings appInfo={appInfo} />}
        {activeTab === 'nlp' && (
          <NLPSettings pythonStatus={pythonStatus} onRefresh={checkPythonStatus} />
        )}
        {activeTab === 'data' && <DataSettings />}
        {activeTab === 'notifications' && <NotificationsSettings />}
        {activeTab === 'appearance' && <AppearanceSettings />}
      </div>
    </div>
  );
}

function GeneralSettings({ appInfo }: { appInfo: AppInfo | null }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="glass-card">
        <div className="section-label">Application Information</div>
        <div>
          <div className="info-row">
            <span className="info-row-label">Name</span>
            <span className="info-row-value">{appInfo?.name || 'MindSight'}</span>
          </div>
          <div className="info-row">
            <span className="info-row-label">Version</span>
            <span className="info-row-value" style={{ color: 'var(--accent-teal)' }}>
              {appInfo?.version || '1.0.0'}
            </span>
          </div>
          <div className="info-row">
            <span className="info-row-label">Platform</span>
            <span className="info-row-value">{appInfo?.platform || 'Unknown'}</span>
          </div>
          <div className="info-row">
            <span className="info-row-label">Electron</span>
            <span className="info-row-value">{appInfo?.electronVersion || 'Unknown'}</span>
          </div>
          <div className="info-row">
            <span className="info-row-label">Node.js</span>
            <span className="info-row-value">{appInfo?.nodeVersion || 'Unknown'}</span>
          </div>
        </div>
      </div>

      <div className="glass-card">
        <div className="section-label">Preferences</div>
        <div>
          <NeoSettingRow
            label="Auto-start Python service"
            description="Automatically start NLP service on app launch"
            defaultValue={true}
          />
          <NeoSettingRow
            label="Hardware acceleration"
            description="Use GPU for NLP processing when available"
            defaultValue={true}
          />
          <NeoSettingRow
            label="Analytics"
            description="Help improve MindSight by sharing anonymous usage data"
            defaultValue={false}
          />
        </div>
      </div>
    </div>
  );
}

function NLPSettings({ pythonStatus, onRefresh }: { pythonStatus: string; onRefresh: () => void }) {
  const [isStarting, setIsStarting] = useState(false);

  const handleToggleService = async () => {
    if (pythonStatus === 'running') {
      await window.mindsight.python.stop();
      onRefresh();
    } else {
      setIsStarting(true);
      await window.mindsight.python.start();
      onRefresh();
      setIsStarting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="glass-card">
        <div className="section-label">Python NLP Service</div>
        <NeoStatusIndicator status={pythonStatus} />
        <button
          onClick={handleToggleService}
          disabled={isStarting}
          className="btn-neo-primary"
          style={{ marginTop: 16 }}
        >
          {isStarting
            ? 'Starting...'
            : pythonStatus === 'running'
              ? 'Stop Service'
              : 'Start Service'}
        </button>
      </div>

      <div className="glass-card">
        <div className="section-label">Service Information</div>
        <div>
          <div className="info-row">
            <span className="info-row-label">Port</span>
            <span className="info-row-value">61188</span>
          </div>
          <div className="info-row">
            <span className="info-row-label">Host</span>
            <span className="info-row-value">127.0.0.1</span>
          </div>
          <div className="info-row">
            <span className="info-row-label">Device</span>
            <span className="info-row-value">Auto-detected (CUDA/MPS/CPU)</span>
          </div>
          <div className="info-row">
            <span className="info-row-label">Models</span>
            <span className="info-row-value">DistilBERT, spaCy, SentenceTransformer</span>
          </div>
        </div>
        <button onClick={onRefresh} className="btn-neo-secondary" style={{ marginTop: 16 }}>
          Refresh Status
        </button>
      </div>
    </div>
  );
}

function DataSettings() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="glass-card">
        <div className="section-label">Data Storage</div>
        <div>
          <div className="info-row">
            <span className="info-row-label">Database</span>
            <span className="info-row-value">SQLite</span>
          </div>
          <div className="info-row">
            <span className="info-row-label">Location</span>
            <span className="info-row-value">~/Desktop/data_library</span>
          </div>
          <div className="info-row">
            <span className="info-row-label">Index</span>
            <span className="info-row-value">FAISS (GPU-accelerated)</span>
          </div>
        </div>
      </div>

      <div className="glass-card">
        <div className="section-label">Data Management</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <button className="btn-neo-secondary" style={{ justifyContent: 'center' }}>
            Export All Data
          </button>
          <button className="btn-neo-secondary" style={{ justifyContent: 'center' }}>
            Import Data
          </button>
          <button className="btn-neo-danger">Clear All Data</button>
        </div>
      </div>
    </div>
  );
}

function NotificationsSettings() {
  return (
    <div className="glass-card">
      <div className="section-label">Notification Preferences</div>
      <div>
        <NeoSettingRow
          label="Import complete"
          description="Notify when conversation import is finished"
          defaultValue={true}
        />
        <NeoSettingRow
          label="Analysis ready"
          description="Notify when SWARM analysis is complete"
          defaultValue={true}
        />
        <NeoSettingRow
          label="System tray"
          description="Show notifications in system tray"
          defaultValue={true}
        />
        <NeoSettingRow
          label="Sound effects"
          description="Play sounds for notifications"
          defaultValue={false}
        />
      </div>
    </div>
  );
}

function AppearanceSettings() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="glass-card">
        <div className="section-label">Theme</div>
        <div>
          <NeoSettingRow
            label="Dark mode"
            description="Use dark theme for the application"
            defaultValue={true}
            disabled
          />
          <NeoSettingRow
            label="Compact mode"
            description="Use more compact UI elements"
            defaultValue={false}
          />
        </div>
      </div>

      <div className="glass-card">
        <div className="section-label">Font Size</div>
        <select className="neo-select" style={{ width: '100%' }}>
          <option>Small</option>
          <option>Medium</option>
          <option>Large</option>
        </select>
      </div>
    </div>
  );
}

function NeoSettingRow({
  label,
  description,
  defaultValue,
  disabled,
}: {
  label: string;
  description: string;
  defaultValue?: boolean;
  disabled?: boolean;
}) {
  const [value, setValue] = useState(defaultValue ?? false);

  return (
    <div className="setting-row">
      <div style={{ flex: 1 }}>
        <div
          style={{
            color: disabled ? 'var(--text-muted)' : 'var(--text-primary)',
            fontSize: 13,
            fontWeight: 500,
          }}
        >
          {label}
        </div>
        <div style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 2 }}>{description}</div>
      </div>
      <button
        className={`neo-toggle-track${value ? ' active' : ''}`}
        onClick={() => !disabled && setValue(!value)}
        disabled={disabled}
        style={{ opacity: disabled ? 0.4 : 1 }}
      >
        <div className="neo-toggle-thumb" />
      </button>
    </div>
  );
}

function NeoStatusIndicator({ status }: { status: string }) {
  const config: Record<string, { color: string; label: string; glow: string }> = {
    running: { color: 'var(--success)', label: 'Running', glow: '0 0 8px var(--success)' },
    starting: { color: 'var(--warning)', label: 'Starting...', glow: '0 0 8px var(--warning)' },
    stopped: { color: 'var(--error)', label: 'Stopped', glow: '0 0 8px var(--error)' },
    unknown: { color: '#52525b', label: 'Unknown', glow: 'none' },
  };

  const c = config[status] ?? config.unknown;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 0' }}>
      <div
        className={`status-dot${status === 'running' ? ' online' : ''}`}
        style={{ background: c.color, boxShadow: c.glow }}
      />
      <span style={{ color: 'var(--text-primary)', fontSize: 14 }}>{c.label}</span>
    </div>
  );
}
