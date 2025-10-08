/**
 * Import Page — Neo-Noir Glass Monitor
 */

import { useState, useCallback } from 'react';
import { Upload, FileText, CheckCircle, XCircle, Loader2 } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';

interface ImportJob {
  id: string;
  fileName: string;
  platform: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  progress: number;
  messageCount?: number;
  error?: string;
}

export default function ImportPage() {
  const [dragActive, setDragActive] = useState(false);
  const [importJobs, setImportJobs] = useState<ImportJob[]>([]);

  const importMutation = useMutation({
    mutationFn: async (filePath: string) => {
      // Step 1: Parse the file
      const parseResult = await window.mindsight.file.parseConversations(filePath, 'default');
      if (!parseResult.success) {
        throw new Error(parseResult.error || 'Failed to parse file');
      }

      const conversations = parseResult.data as any[];
      if (!Array.isArray(conversations) || conversations.length === 0) {
        throw new Error('No conversations found in file');
      }

      // Step 2: Persist each conversation and its messages to SQLite
      let totalMessages = 0;
      for (const conv of conversations) {
        // Create conversation record
        const convResult = await window.mindsight.db.createConversation({
          id: conv.id,
          title: conv.title || 'Imported Conversation',
          platform: conv.platform || 'generic',
          messageCount: conv.messages?.length || 0,
        });

        if (!convResult.success) {
          console.warn('[ImportPage] Failed to create conversation:', convResult.error);
          continue;
        }

        // Create message records
        if (Array.isArray(conv.messages)) {
          for (const msg of conv.messages) {
            const msgResult = await window.mindsight.db.createMessage({
              id: msg.id,
              conversationId: conv.id,
              role: msg.role || 'user',
              content: msg.content || msg.text || '',
              metadata: msg.metadata || {},
            });
            if (msgResult.success) {
              totalMessages++;
            }
          }
        }
      }

      return { conversations, totalMessages };
    },
    onSuccess: (data, variables) => {
      const jobId = Date.now().toString();
      setImportJobs((prev) => [
        ...prev,
        {
          id: jobId,
          fileName: variables.split('/').pop() || 'Unknown',
          platform: 'detected',
          status: 'completed',
          progress: 100,
          messageCount: data?.totalMessages ?? 0,
        },
      ]);
    },
    onError: (error, variables) => {
      const jobId = Date.now().toString();
      setImportJobs((prev) => [
        ...prev,
        {
          id: jobId,
          fileName: variables.split('/').pop() || 'Unknown',
          platform: 'unknown',
          status: 'failed',
          progress: 0,
          error: (error as Error).message,
        },
      ]);
    },
  });

  const handleFileSelect = useCallback(async () => {
    const filePath = await window.mindsight.file.selectFile({
      title: 'Select conversation file to import',
      filters: [
        { name: 'JSON Files', extensions: ['json'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (filePath) importMutation.mutate(filePath);
  }, []);

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setDragActive(false);
      const files = Array.from(e.dataTransfer.files);
      if (files.length > 0 && (files[0] as any).path) {
        importMutation.mutate((files[0] as any).path);
        return;
      }
      handleFileSelect();
    },
    [handleFileSelect, importMutation]
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Page header */}
      <div>
        <h1 className="page-title">Import Conversations</h1>
        <p className="page-subtitle">
          Import conversation data from Claude AI, ChatGPT, or other sources.
        </p>
      </div>

      {/* Drop Zone */}
      <div
        className={`drop-zone${dragActive ? ' drag-active' : ''}`}
        onDragEnter={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          setDragActive(false);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={handleDrop}
      >
        <Upload
          size={48}
          style={{ color: 'var(--text-dim)', margin: '0 auto 16px', display: 'block' }}
        />
        <h3
          style={{ color: 'var(--text-heading)', fontSize: 16, fontWeight: 600, margin: '0 0 8px' }}
        >
          Drop your conversation file here
        </h3>
        <p style={{ color: 'var(--text-muted)', fontSize: 14, margin: '0 0 20px' }}>
          Supports JSON exports from Claude AI and ChatGPT
        </p>
        <button
          onClick={handleFileSelect}
          disabled={importMutation.isPending}
          className="btn-neo-primary"
        >
          {importMutation.isPending ? (
            <>
              <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} />
              Importing...
            </>
          ) : (
            <>
              <FileText size={14} />
              Browse Files
            </>
          )}
        </button>
      </div>

      {/* Import History */}
      {importJobs.length > 0 && (
        <div className="glass-card">
          <div className="section-label">Import History</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {importJobs.map((job) => (
              <ImportJobItem key={job.id} job={job} />
            ))}
          </div>
        </div>
      )}

      {/* Platform Info */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
        <PlatformCard
          name="Claude AI"
          description="Export your conversations from Claude.ai"
          icon="🤖"
          accentColor="var(--accent-teal)"
        />
        <PlatformCard
          name="ChatGPT"
          description="Export your data from ChatGPT settings"
          icon="💬"
          accentColor="var(--success)"
        />
        <PlatformCard
          name="Generic JSON"
          description="Import any JSON conversation format"
          icon="📄"
          accentColor="var(--accent-blue)"
        />
      </div>
    </div>
  );
}

function ImportJobItem({ job }: { job: ImportJob }) {
  const iconColor =
    job.status === 'completed'
      ? 'var(--success)'
      : job.status === 'failed'
        ? 'var(--error)'
        : 'var(--accent-blue)';

  return (
    <div className="list-item-card" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      {job.status === 'completed' ? (
        <CheckCircle size={18} style={{ color: iconColor, flexShrink: 0 }} />
      ) : job.status === 'failed' ? (
        <XCircle size={18} style={{ color: iconColor, flexShrink: 0 }} />
      ) : (
        <Loader2 size={18} style={{ color: iconColor, flexShrink: 0 }} />
      )}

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
          {job.fileName}
        </div>
        <div style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 2 }}>
          {job.status === 'completed' && `${job.messageCount} messages imported`}
          {job.status === 'failed' && job.error}
          {job.status === 'processing' && 'Processing...'}
        </div>
      </div>
    </div>
  );
}

function PlatformCard({
  name,
  description,
  icon,
  accentColor,
}: {
  name: string;
  description: string;
  icon: string;
  accentColor: string;
}) {
  return (
    <div className="glass-card" style={{ borderLeft: `2px solid ${accentColor}` }}>
      <span style={{ fontSize: 24 }}>{icon}</span>
      <h3
        style={{
          color: 'var(--text-heading)',
          fontSize: 14,
          fontWeight: 600,
          margin: '10px 0 4px',
        }}
      >
        {name}
      </h3>
      <p style={{ color: 'var(--text-muted)', fontSize: 12, margin: 0 }}>{description}</p>
    </div>
  );
}
