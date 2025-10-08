/**
 * Conversations Page — Neo-Noir Glass Monitor
 */

import { useState } from 'react';
import { MessageSquare } from 'lucide-react';
import ConversationsList from './ConversationsList';
import ConversationDetail from './ConversationDetail';

export default function ConversationsPage() {
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);

  return (
    <div style={{ display: 'flex', height: '100%', gap: 16 }}>
      {/* Conversations list panel */}
      <div
        style={{
          width: 300,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          overflowY: 'auto',
        }}
      >
        <div>
          <h1 className="page-title">Conversations</h1>
          <p className="page-subtitle">Browse and analyze imported conversations</p>
        </div>
        <ConversationsList
          onSelectConversation={setSelectedConversationId}
          selectedId={selectedConversationId}
        />
      </div>

      {/* Detail panel */}
      <div style={{ flex: 1, minWidth: 0 }}>
        {selectedConversationId ? (
          <ConversationDetail conversationId={selectedConversationId} />
        ) : (
          <div
            className="glass-card"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: '100%',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <MessageSquare size={48} style={{ color: 'var(--text-dim)', opacity: 0.5 }} />
            <p style={{ color: 'var(--text-muted)', fontSize: 14 }}>
              Select a conversation to view
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
