/**
 * Goals Page — Neo-Noir Glass Monitor
 */

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Target, Plus, Check, Clock } from 'lucide-react';

interface Goal {
  id: string;
  title: string;
  description?: string;
  target_value: number;
  current_value: number;
  unit?: string;
  deadline?: number;
  status: 'active' | 'completed' | 'paused' | 'cancelled';
  created_at: number;
  completed_at?: number;
}

export default function GoalsPage() {
  const [filter, setFilter] = useState<'all' | 'active' | 'completed' | 'paused'>('all');

  const { data: goals, isLoading } = useQuery<Goal[]>({
    queryKey: ['goals', { status: filter === 'all' ? undefined : filter }],
    queryFn: async () => {
      const result = await window.mindsight.db.getGoals({});
      return result.success && Array.isArray(result.data) ? result.data : [];
    },
  });

  const activeGoals = goals?.filter((g) => g.status === 'active') || [];
  const completedGoals = goals?.filter((g) => g.status === 'completed') || [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Page header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
        <div>
          <h1 className="page-title">Goals</h1>
          <p className="page-subtitle">Track your personal growth and achievements.</p>
        </div>
        <button className="btn-neo-primary">
          <Plus size={14} />
          New Goal
        </button>
      </div>

      {/* Filter Tabs */}
      <div className="neo-tabs">
        {(['all', 'active', 'completed', 'paused'] as const).map((f) => (
          <button
            key={f}
            className={`neo-tab${filter === f ? ' active' : ''}`}
            onClick={() => setFilter(f)}
            style={{ textTransform: 'capitalize' }}
          >
            {f}
          </button>
        ))}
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
          Loading goals...
        </div>
      ) : !goals || goals.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '48px 0' }}>
          <Target
            size={48}
            style={{
              color: 'var(--text-dim)',
              margin: '0 auto 16px',
              display: 'block',
              opacity: 0.5,
            }}
          />
          <p style={{ color: 'var(--text-muted)', fontSize: 14, margin: 0 }}>
            No goals yet. Create your first goal to start tracking your progress.
          </p>
        </div>
      ) : (
        <>
          {activeGoals.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <h2
                style={{ color: 'var(--text-heading)', fontSize: 15, fontWeight: 600, margin: 0 }}
              >
                Active Goals
              </h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
                {activeGoals.map((goal) => (
                  <GoalCard key={goal.id} goal={goal} />
                ))}
              </div>
            </div>
          )}

          {completedGoals.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, opacity: 0.65 }}>
              <h2
                style={{ color: 'var(--text-heading)', fontSize: 15, fontWeight: 600, margin: 0 }}
              >
                Completed
              </h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
                {completedGoals.map((goal) => (
                  <GoalCard key={goal.id} goal={goal} />
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function GoalCard({ goal }: { goal: Goal }) {
  const progress = Math.min(100, (goal.current_value / goal.target_value) * 100);
  const isCompleted = goal.status === 'completed';

  return (
    <div
      className="glass-card"
      style={isCompleted ? { borderLeft: '2px solid var(--success)' } : undefined}
    >
      {/* Card top */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          marginBottom: 12,
        }}
      >
        <div style={{ flex: 1 }}>
          <h3 style={{ color: 'var(--text-heading)', fontSize: 14, fontWeight: 600, margin: 0 }}>
            {goal.title}
          </h3>
          {goal.description && (
            <p style={{ color: 'var(--text-muted)', fontSize: 12, margin: '4px 0 0' }}>
              {goal.description}
            </p>
          )}
        </div>
        {isCompleted && (
          <div
            style={{
              padding: 4,
              borderRadius: '50%',
              background: 'rgba(16, 185, 129, 0.15)',
              flexShrink: 0,
              marginLeft: 8,
            }}
          >
            <Check size={14} style={{ color: 'var(--success)' }} />
          </div>
        )}
      </div>

      {/* Progress */}
      <div style={{ marginBottom: 12 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 12,
            marginBottom: 6,
          }}
        >
          <span style={{ color: 'var(--text-muted)' }}>Progress</span>
          <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
            {goal.current_value} / {goal.target_value} {goal.unit}
          </span>
        </div>
        <div className="neo-progress-track">
          <div
            className="neo-progress-fill"
            style={{
              width: `${progress}%`,
              background: isCompleted
                ? 'linear-gradient(135deg, var(--success), #0d9488)'
                : undefined,
            }}
          />
        </div>
        <div style={{ textAlign: 'right', fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
          {progress.toFixed(0)}% complete
        </div>
      </div>

      {/* Footer */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: 11,
          color: 'var(--text-dim)',
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <Clock size={10} />
          {new Date(goal.created_at).toLocaleDateString()}
        </span>
        {goal.deadline && <span>Due: {new Date(goal.deadline).toLocaleDateString()}</span>}
      </div>
    </div>
  );
}
