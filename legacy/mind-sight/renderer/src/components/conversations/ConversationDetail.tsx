/**
 * Conversation Detail — Neo-Noir Glass Monitor
 */

import { useQuery } from '@tanstack/react-query';
import { User, Bot, Smile, Meh, Frown } from 'lucide-react';

interface Message {
  id: string;
  role: string;
  content: string;
  timestamp: number;
  sentiment?: {
    label: string;
    score: number;
  };
}

interface ConversationDetailProps {
  conversationId: string;
}

export default function ConversationDetail({ conversationId }: ConversationDetailProps) {
  const { data: messages, isLoading } = useQuery<Message[]>({
    queryKey: ['messages', conversationId],
    queryFn: async () => {
      const result = await window.mindsight.db.getMessages(conversationId);
      return result.success && Array.isArray(result.data) ? result.data : [];
    },
    enabled: !!conversationId,
  });

  const { data: conversation } = useQuery({
    queryKey: ['conversation', conversationId],
    queryFn: async () => {
      const result = await window.mindsight.db.getConversation(conversationId);
      return result.success ? result.data : { title: 'Conversation', platform: 'unknown' };
    },
    enabled: !!conversationId,
  });

  if (isLoading) {
    return (
      <div
        className="glass-card"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100%',
        }}
      >
        <span style={{ color: 'var(--text-muted)', fontSize: 14 }}>Loading conversation...</span>
      </div>
    );
  }

  if (!messages || messages.length === 0) {
    return (
      <div
        className="glass-card"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100%',
        }}
      >
        <span style={{ color: 'var(--text-muted)', fontSize: 14 }}>No messages found</span>
      </div>
    );
  }

  return (
    <div
      className="glass-card"
      style={{ display: 'flex', flexDirection: 'column', height: '100%', padding: 0 }}
    >
      {/* Header */}
      <div
        style={{
          padding: '14px 20px',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <h2 style={{ color: 'var(--text-heading)', fontSize: 16, fontWeight: 600, margin: 0 }}>
          {conversation?.title}
        </h2>
        <p
          style={{
            color: 'var(--text-muted)',
            fontSize: 12,
            margin: '2px 0 0',
            textTransform: 'capitalize',
          }}
        >
          {conversation?.platform} &bull; {messages.length} messages
        </p>
      </div>

      {/* Messages */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '16px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        {messages.map((message) => (
          <MessageBubble key={message.id} message={message} />
        ))}
      </div>
    </div>
  );
}

function MessageBubble({ message }: { message: Message }) {
  const isUser = message.role === 'user';
  const sentimentIcon = getSentimentIcon(message.sentiment?.label);

  return (
    <div style={{ display: 'flex', gap: 10, flexDirection: isUser ? 'row-reverse' : 'row' }}>
      {/* Avatar */}
      <div
        style={{
          width: 28,
          height: 28,
          borderRadius: '50%',
          background: isUser
            ? 'linear-gradient(135deg, #14b8a6, #0d9488)'
            : 'linear-gradient(135deg, #8b5cf6, #7c3aed)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        {isUser ? (
          <User size={13} style={{ color: '#0a0b0e' }} />
        ) : (
          <Bot size={13} style={{ color: '#fff' }} />
        )}
      </div>

      {/* Content */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          maxWidth: '80%',
          alignItems: isUser ? 'flex-end' : 'flex-start',
        }}
      >
        <div className={isUser ? 'message-user' : 'message-bot'} style={{ padding: '10px 14px' }}>
          <p style={{ fontSize: 13, margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {message.content}
          </p>
        </div>

        {/* Metadata */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            marginTop: 3,
            fontSize: 11,
            color: 'var(--text-dim)',
          }}
        >
          {message.timestamp && <span>{new Date(message.timestamp).toLocaleString()}</span>}
          {message.sentiment && (
            <>
              <span>&bull;</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                {sentimentIcon}
                <span>{(message.sentiment.score * 100).toFixed(0)}%</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function getSentimentIcon(label?: string) {
  switch (label) {
    case 'POSITIVE':
      return <Smile size={11} style={{ color: 'var(--success)' }} />;
    case 'NEGATIVE':
      return <Frown size={11} style={{ color: 'var(--error)' }} />;
    default:
      return <Meh size={11} style={{ color: 'var(--warning)' }} />;
  }
}
