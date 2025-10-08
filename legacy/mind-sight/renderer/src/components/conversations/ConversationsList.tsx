/**
 * Conversations List — Neo-Noir Glass Monitor
 */

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { MessageSquare, Search } from 'lucide-react';

interface Conversation {
  id: string;
  title: string;
  platform: string;
  message_count: number;
  created_at: number;
  updated_at: number;
}

interface ConversationsListProps {
  onSelectConversation: (id: string) => void;
  selectedId: string | null;
}

export default function ConversationsList({
  onSelectConversation,
  selectedId,
}: ConversationsListProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [platformFilter, setPlatformFilter] = useState('all');

  const { data: conversations, isLoading } = useQuery<Conversation[]>({
    queryKey: ['conversations', { search: searchQuery, platform: platformFilter }],
    queryFn: async () => {
      const result = await window.mindsight.db.getConversations({ limit: 200 });
      return result.success && Array.isArray(result.data) ? result.data : [];
    },
  });

  const filtered =
    conversations?.filter((c) => {
      const matchSearch = c.title.toLowerCase().includes(searchQuery.toLowerCase());
      const matchPlatform = platformFilter === 'all' || c.platform === platformFilter;
      return matchSearch && matchPlatform;
    }) ?? [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* Search */}
      <div style={{ position: 'relative' }}>
        <Search
          size={14}
          style={{
            position: 'absolute',
            left: 10,
            top: '50%',
            transform: 'translateY(-50%)',
            color: 'var(--text-dim)',
          }}
        />
        <input
          type="text"
          placeholder="Search conversations..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="neo-input"
          style={{ paddingLeft: 32 }}
        />
      </div>

      {/* Platform filter */}
      <select
        value={platformFilter}
        onChange={(e) => setPlatformFilter(e.target.value)}
        className="neo-select"
      >
        <option value="all">All Platforms</option>
        <option value="claude">Claude AI</option>
        <option value="chatgpt">ChatGPT</option>
        <option value="generic">Generic</option>
      </select>

      {/* List */}
      {isLoading ? (
        <div
          style={{
            color: 'var(--text-muted)',
            fontSize: 13,
            padding: '16px 0',
            textAlign: 'center',
          }}
        >
          Loading conversations...
        </div>
      ) : filtered.length === 0 ? (
        <div
          style={{
            color: 'var(--text-muted)',
            fontSize: 13,
            padding: '16px 0',
            textAlign: 'center',
          }}
        >
          {searchQuery || platformFilter !== 'all'
            ? 'No conversations match your filters'
            : 'No conversations yet. Import your first conversation to get started.'}
        </div>
      ) : (
        filtered.map((conv) => (
          <div
            key={conv.id}
            className={`list-item-card ${selectedId === conv.id ? 'selected' : ''}`}
            onClick={() => onSelectConversation(conv.id)}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <div
                style={{
                  padding: 6,
                  borderRadius: 6,
                  background: 'var(--glass-bg)',
                  border: '1px solid var(--glass-border)',
                  flexShrink: 0,
                }}
              >
                <MessageSquare size={14} style={{ color: 'var(--text-muted)' }} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    color: 'var(--text-primary)',
                    fontSize: 13,
                    fontWeight: 500,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {conv.title}
                </div>
                <div
                  style={{
                    display: 'flex',
                    gap: 8,
                    marginTop: 3,
                    color: 'var(--text-dim)',
                    fontSize: 11,
                  }}
                >
                  <span style={{ textTransform: 'capitalize' }}>{conv.platform}</span>
                  <span>•</span>
                  <span>{conv.message_count} msgs</span>
                  <span>•</span>
                  <span>{new Date(conv.created_at).toLocaleDateString()}</span>
                </div>
              </div>
            </div>
          </div>
        ))
      )}
    </div>
  );
}
