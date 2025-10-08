/**
 * Sidebar — Neo-Noir Glass Monitor
 * No logo section. Nav items directly at top.
 */

import { Home, MessageSquare, Upload, Lightbulb, Target, BarChart3, Settings } from 'lucide-react';

type View =
  | 'dashboard'
  | 'conversations'
  | 'import'
  | 'insights'
  | 'goals'
  | 'analytics'
  | 'settings';

interface SidebarProps {
  currentView: string;
  onViewChange: (view: View) => void;
}

interface NavItem {
  id: View;
  label: string;
  icon: React.ReactNode;
}

const mainNavItems: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: <Home size={18} /> },
  { id: 'conversations', label: 'Conversations', icon: <MessageSquare size={18} /> },
  { id: 'import', label: 'Import', icon: <Upload size={18} /> },
  { id: 'insights', label: 'Insights', icon: <Lightbulb size={18} /> },
];

const analysisNavItems: NavItem[] = [
  { id: 'goals', label: 'Goals', icon: <Target size={18} /> },
  { id: 'analytics', label: 'Analytics', icon: <BarChart3 size={18} /> },
];

const systemNavItems: NavItem[] = [
  { id: 'settings', label: 'Settings', icon: <Settings size={18} /> },
];

export default function Sidebar({ currentView, onViewChange }: SidebarProps) {
  function NavButton({ item }: { item: NavItem }) {
    const isActive = currentView === item.id;
    return (
      <button
        className={`nav-item ${isActive ? 'active' : ''}`}
        onClick={() => onViewChange(item.id)}
        title={item.label}
      >
        {item.icon}
        <span>{item.label}</span>
      </button>
    );
  }

  return (
    <aside className="sidebar">
      {/* MAIN section — starts at top, no logo */}
      <div className="nav-section">
        <div className="nav-section-title">Main</div>
        {mainNavItems.map((item) => (
          <NavButton key={item.id} item={item} />
        ))}
      </div>

      <div className="nav-section">
        <div className="nav-section-title">Analysis</div>
        {analysisNavItems.map((item) => (
          <NavButton key={item.id} item={item} />
        ))}
      </div>

      {/* Push system nav to bottom */}
      <div style={{ flex: 1 }} />

      <div className="nav-section" style={{ marginBottom: 8 }}>
        {systemNavItems.map((item) => (
          <NavButton key={item.id} item={item} />
        ))}
      </div>
    </aside>
  );
}
