/**
 * Insights Page — Neo-Noir Glass Monitor
 */

import { useQuery } from '@tanstack/react-query';
import { Lightbulb, TrendingUp, Sparkles } from 'lucide-react';

interface Insight {
  id: string;
  type: string;
  title: string;
  content: string;
  sentiment_score?: number;
  confidence?: number;
  created_at: number;
}

export default function InsightsPage() {
  const { data: insights, isLoading } = useQuery<Insight[]>({
    queryKey: ['insights'],
    queryFn: async () => {
      const result = await window.mindsight.db.getInsights({ limit: 100 });
      return result.success && Array.isArray(result.data) ? result.data : [];
    },
  });

  const insightsByType =
    insights?.reduce(
      (acc, insight) => {
        if (!acc[insight.type]) acc[insight.type] = [];
        acc[insight.type].push(insight);
        return acc;
      },
      {} as Record<string, Insight[]>
    ) || {};

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Page header */}
      <div>
        <h1 className="page-title">Insights</h1>
        <p className="page-subtitle">
          AI-powered analysis and actionable insights from your conversations.
        </p>
      </div>

      {/* Quick Actions */}
      <div style={{ display: 'flex', gap: 10 }}>
        <button className="btn-neo-primary">
          <Sparkles size={14} />
          Generate New Insights
        </button>
        <button className="btn-neo-secondary">
          <TrendingUp size={14} />
          View All Patterns
        </button>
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
          Loading insights...
        </div>
      ) : !insights || insights.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '48px 0' }}>
          <Lightbulb
            size={48}
            style={{
              color: 'var(--text-dim)',
              margin: '0 auto 16px',
              display: 'block',
              opacity: 0.5,
            }}
          />
          <p style={{ color: 'var(--text-muted)', fontSize: 14, margin: 0 }}>
            No insights yet. Import conversations and run analysis to generate insights.
          </p>
        </div>
      ) : (
        <>
          {insightsByType['pattern'] && insightsByType['pattern'].length > 0 && (
            <InsightSection
              title="Behavioral Patterns"
              icon="🔄"
              insights={insightsByType['pattern']}
              accentColor="var(--accent-blue)"
            />
          )}
          {insightsByType['sentiment'] && insightsByType['sentiment'].length > 0 && (
            <InsightSection
              title="Sentiment Analysis"
              icon="😊"
              insights={insightsByType['sentiment']}
              accentColor="var(--warning)"
            />
          )}
          {insightsByType['risk'] && insightsByType['risk'].length > 0 && (
            <InsightSection
              title="Risk Assessment"
              icon="⚠️"
              insights={insightsByType['risk']}
              accentColor="var(--error)"
            />
          )}
          {insightsByType['general'] && insightsByType['general'].length > 0 && (
            <InsightSection
              title="General Insights"
              icon="💡"
              insights={insightsByType['general']}
              accentColor="var(--accent-purple)"
            />
          )}
        </>
      )}
    </div>
  );
}

function InsightSection({
  title,
  icon,
  insights,
  accentColor,
}: {
  title: string;
  icon: string;
  insights: Insight[];
  accentColor: string;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h2
        style={{
          color: 'var(--text-heading)',
          fontSize: 15,
          fontWeight: 600,
          margin: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <span>{icon}</span>
        {title}
      </h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 }}>
        {insights.map((insight) => (
          <InsightCard key={insight.id} insight={insight} accentColor={accentColor} />
        ))}
      </div>
    </div>
  );
}

function InsightCard({ insight, accentColor }: { insight: Insight; accentColor: string }) {
  return (
    <div className="glass-card" style={{ borderLeft: `2px solid ${accentColor}` }}>
      <h3
        style={{ color: 'var(--text-heading)', fontSize: 14, fontWeight: 600, margin: '0 0 8px' }}
      >
        {insight.title}
      </h3>
      <p style={{ color: 'var(--text-secondary)', fontSize: 13, margin: 0 }}>{insight.content}</p>
      {insight.confidence !== undefined && (
        <div style={{ marginTop: 12 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 11,
              color: 'var(--text-muted)',
              marginBottom: 6,
            }}
          >
            <span>Confidence</span>
            <span>{(insight.confidence * 100).toFixed(0)}%</span>
          </div>
          <div className="neo-progress-track">
            <div className="neo-progress-fill" style={{ width: `${insight.confidence * 100}%` }} />
          </div>
        </div>
      )}
    </div>
  );
}
