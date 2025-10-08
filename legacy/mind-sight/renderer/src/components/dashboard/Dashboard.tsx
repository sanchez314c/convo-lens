/**
 * Dashboard — Neo-Noir Glass Monitor
 */

import { useQuery } from '@tanstack/react-query';

interface DashboardStats {
  totalConversations: number;
  totalMessages: number;
  totalInsights: number;
  activeGoals: number;
}

export default function Dashboard() {
  const { data: stats } = useQuery<DashboardStats>({
    queryKey: ['dashboard-stats'],
    queryFn: async () => {
      const [convs, insights, goals] = await Promise.all([
        window.mindsight.db.getConversations({ limit: 1 }),
        window.mindsight.db.getInsights({ limit: 1 }),
        window.mindsight.db.getGoals({ status: 'active' }),
      ]);
      const totalConversations = convs.success && Array.isArray(convs.data) ? convs.data.length : 0;
      const totalInsights =
        insights.success && Array.isArray(insights.data) ? insights.data.length : 0;
      const activeGoals = goals.success && Array.isArray(goals.data) ? goals.data.length : 0;
      return {
        totalConversations,
        totalMessages: 0, // messages require per-conversation query; leave 0 for now
        totalInsights,
        activeGoals,
      };
    },
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Page header */}
      <div>
        <h1 className="page-title">Dashboard</h1>
        <p className="page-subtitle">AI-powered conversation analysis and insights</p>
      </div>

      {/* Hero welcome card */}
      <div className="glass-card hero-card" style={{ padding: '24px 28px' }}>
        <div style={{ position: 'relative', zIndex: 2 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8 }}>
            <div
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                background: 'linear-gradient(135deg, #14b8a6, #8b5cf6)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 16,
                flexShrink: 0,
              }}
            >
              🧠
            </div>
            <h2 style={{ color: 'var(--text-heading)', fontSize: 18, fontWeight: 600, margin: 0 }}>
              Welcome to MindSight
            </h2>
          </div>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14, margin: 0 }}>
            Import your AI conversations and unlock behavioral patterns, sentiment trends, and
            actionable insights using CUDA-accelerated NLP.
          </p>
        </div>
      </div>

      {/* Stats grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12 }}>
        <StatCard
          title="Conversations"
          value={stats?.totalConversations ?? 0}
          icon="💬"
          accentColor="#14b8a6"
        />
        <StatCard
          title="Messages"
          value={stats?.totalMessages ?? 0}
          icon="📝"
          accentColor="#8b5cf6"
        />
        <StatCard
          title="Insights"
          value={stats?.totalInsights ?? 0}
          icon="💡"
          accentColor="#f59e0b"
        />
        <StatCard
          title="Active Goals"
          value={stats?.activeGoals ?? 0}
          icon="🎯"
          accentColor="#10b981"
        />
      </div>

      {/* Quick Actions */}
      <div className="glass-card">
        <div className="section-label">Quick Actions</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
          <QuickActionCard
            icon="📥"
            title="Import Conversations"
            description="Import from Claude, ChatGPT, or other sources"
          />
          <QuickActionCard
            icon="🔍"
            title="Semantic Search"
            description="Search conversations using AI-powered semantic search"
          />
          <QuickActionCard
            icon="🧠"
            title="Generate Insights"
            description="Run SWARM analysis on your conversations"
          />
        </div>
      </div>

      {/* Recent Activity */}
      <div className="glass-card">
        <div className="section-label">Recent Activity</div>
        <div
          style={{
            textAlign: 'center',
            padding: '32px 0',
            color: 'var(--text-muted)',
            fontSize: 14,
          }}
        >
          No recent activity. Import your first conversation to get started.
        </div>
      </div>
    </div>
  );
}

function StatCard({
  title,
  value,
  icon,
  accentColor,
}: {
  title: string;
  value: number;
  icon: string;
  accentColor: string;
}) {
  return (
    <div className="glass-card stat-card" style={{ borderLeftColor: accentColor }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
        <div>
          <div className="stat-label">{title}</div>
          <div className="stat-value" style={{ color: accentColor }}>
            {value}
          </div>
        </div>
        <span style={{ fontSize: 24, lineHeight: 1, opacity: 0.7 }}>{icon}</span>
      </div>
    </div>
  );
}

function QuickActionCard({
  icon,
  title,
  description,
}: {
  icon: string;
  title: string;
  description: string;
}) {
  return (
    <div className="list-item-card" style={{ padding: '16px', borderRadius: 'var(--radius-md)' }}>
      <span style={{ fontSize: 22 }}>{icon}</span>
      <h3
        style={{
          color: 'var(--text-heading)',
          fontSize: 14,
          fontWeight: 600,
          margin: '8px 0 4px',
        }}
      >
        {title}
      </h3>
      <p style={{ color: 'var(--text-muted)', fontSize: 12, margin: 0 }}>{description}</p>
    </div>
  );
}
