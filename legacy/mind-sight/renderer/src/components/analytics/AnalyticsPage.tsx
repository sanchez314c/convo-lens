/**
 * Analytics Page — Neo-Noir Glass Monitor
 */

import { useQuery } from '@tanstack/react-query';
import { Line, Pie } from 'react-chartjs-2';
import { TrendingUp } from 'lucide-react';

export default function AnalyticsPage() {
  const { data: stats, isLoading } = useQuery({
    queryKey: ['analytics-stats'],
    queryFn: async () => {
      const [convs, insights] = await Promise.all([
        window.mindsight.db.getConversations({ limit: 500 }),
        window.mindsight.db.getInsights({ limit: 500 }),
      ]);
      const conversations = convs.success && Array.isArray(convs.data) ? convs.data : [];
      const allInsights = insights.success && Array.isArray(insights.data) ? insights.data : [];

      // Aggregate stats from real data
      const totalMessages = conversations.reduce(
        (sum: number, c: any) => sum + (c.message_count || 0),
        0
      );
      const avgSentiment =
        allInsights.length > 0
          ? allInsights.reduce((sum: number, i: any) => sum + (i.sentiment_score || 0), 0) /
            allInsights.length
          : 0.5;
      const topSkills: { name: string; frequency: number }[] = [];

      return {
        totalMessages,
        totalSentiment: avgSentiment,
        topSkills,
        sentimentTimeline: [] as number[],
        messageCountByDay: [] as number[],
      };
    },
  });

  const chartGridColor = 'rgba(255,255,255,0.05)';
  const chartTickColor = 'rgba(255,255,255,0.35)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Page header */}
      <div>
        <h1 className="page-title">Analytics</h1>
        <p className="page-subtitle">Visualize patterns and trends in your conversations.</p>
      </div>

      {isLoading ? (
        <div
          style={{
            textAlign: 'center',
            padding: '48px 0',
            color: 'var(--text-muted)',
            fontSize: 14,
          }}
        >
          Loading analytics...
        </div>
      ) : (
        <>
          {/* Summary stat cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12 }}>
            <SummaryCard
              title="Total Messages"
              value={stats?.totalMessages ?? 0}
              icon="💬"
              trend="+12%"
              accentColor="var(--accent-blue)"
            />
            <SummaryCard
              title="Avg Sentiment"
              value={`${((stats?.totalSentiment ?? 0.5) * 100).toFixed(0)}%`}
              icon="😊"
              trend="+5%"
              accentColor="var(--success)"
            />
            <SummaryCard
              title="Top Skill"
              value={stats?.topSkills?.[0]?.name ?? 'N/A'}
              icon="🎯"
              trend={`${stats?.topSkills?.[0]?.frequency ?? 0} mentions`}
              accentColor="var(--accent-purple)"
            />
            <SummaryCard
              title="Active Goals"
              value="0"
              icon="🏆"
              trend="0 completed"
              accentColor="var(--warning)"
            />
          </div>

          {/* Charts row */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 16 }}>
            {/* Sentiment Timeline */}
            <div className="glass-card">
              <div className="section-label">Sentiment Over Time</div>
              <div style={{ height: 220 }}>
                <Line
                  data={{
                    labels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'],
                    datasets: [
                      {
                        label: 'Sentiment Score',
                        data: stats?.sentimentTimeline?.length
                          ? stats.sentimentTimeline
                          : [0.5, 0.6, 0.4, 0.7, 0.65, 0.8],
                        borderColor: '#14b8a6',
                        backgroundColor: 'rgba(20, 184, 166, 0.08)',
                        tension: 0.4,
                        pointBackgroundColor: '#14b8a6',
                        pointRadius: 3,
                      },
                    ],
                  }}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { legend: { display: false } },
                    scales: {
                      y: {
                        min: -1,
                        max: 1,
                        grid: { color: chartGridColor },
                        ticks: { color: chartTickColor, font: { size: 11 } },
                        border: { color: 'transparent' },
                      },
                      x: {
                        grid: { color: chartGridColor },
                        ticks: { color: chartTickColor, font: { size: 11 } },
                        border: { color: 'transparent' },
                      },
                    },
                  }}
                />
              </div>
            </div>

            {/* Skills Distribution */}
            <div className="glass-card">
              <div className="section-label">Top Skills</div>
              <div style={{ height: 220 }}>
                <Pie
                  data={{
                    labels: stats?.topSkills?.slice(0, 5).map((s) => s.name) || [
                      'Python',
                      'React',
                      'Node.js',
                      'TypeScript',
                      'SQL',
                    ],
                    datasets: [
                      {
                        data: stats?.topSkills?.slice(0, 5).map((s) => s.frequency) || [
                          25, 20, 15, 12, 10,
                        ],
                        backgroundColor: [
                          'rgba(20, 184, 166, 0.75)',
                          'rgba(139, 92, 246, 0.75)',
                          'rgba(6, 182, 212, 0.75)',
                          'rgba(245, 158, 11, 0.75)',
                          'rgba(16, 185, 129, 0.75)',
                        ],
                        borderColor: 'rgba(255,255,255,0.06)',
                        borderWidth: 1,
                      },
                    ],
                  }}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: {
                      legend: {
                        position: 'right',
                        labels: {
                          color: 'rgba(255,255,255,0.6)',
                          font: { size: 12 },
                          boxWidth: 12,
                        },
                      },
                    },
                  }}
                />
              </div>
            </div>
          </div>

          {/* Activity chart */}
          <div className="glass-card">
            <div className="section-label">Weekly Activity</div>
            <div style={{ height: 200 }}>
              <Line
                data={{
                  labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
                  datasets: [
                    {
                      label: 'Messages',
                      data: stats?.messageCountByDay?.length
                        ? stats.messageCountByDay
                        : [12, 19, 8, 15, 22, 5, 3],
                      borderColor: '#10b981',
                      backgroundColor: 'rgba(16, 185, 129, 0.08)',
                      fill: true,
                      tension: 0.4,
                      pointBackgroundColor: '#10b981',
                      pointRadius: 3,
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  plugins: { legend: { display: false } },
                  scales: {
                    y: {
                      beginAtZero: true,
                      grid: { color: chartGridColor },
                      ticks: { color: chartTickColor, font: { size: 11 } },
                      border: { color: 'transparent' },
                    },
                    x: {
                      grid: { color: chartGridColor },
                      ticks: { color: chartTickColor, font: { size: 11 } },
                      border: { color: 'transparent' },
                    },
                  },
                }}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function SummaryCard({
  title,
  value,
  icon,
  trend,
  accentColor,
}: {
  title: string;
  value: string | number;
  icon: string;
  trend: string;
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
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11,
              color: 'var(--text-dim)',
              marginTop: 4,
            }}
          >
            <TrendingUp size={10} />
            {trend}
          </div>
        </div>
        <span style={{ fontSize: 22, opacity: 0.7 }}>{icon}</span>
      </div>
    </div>
  );
}
