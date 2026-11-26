'use strict';

// ---------------------------------------------------------------------------
// Stage: Auto-Retitle + Summary (Z.AI GLM-5.1 via lib/ai-client)
// ---------------------------------------------------------------------------
// For every non-junk conversation, ask an LLM to produce:
//   { ai_title, summary, tags[], domain }
// Writes to the conversation_summaries table. Skips junk convs. Runs N
// concurrent REST calls against Z.AI for throughput.
// ---------------------------------------------------------------------------

const DEFAULT_MAX_TEXT = 6000; // chars of conv text fed to the model
const DEFAULT_CONCURRENCY = 3;
const DEFAULT_PROVIDER = 'zai';
const DEFAULT_MODEL = 'glm-4.7-flash'; // free tier, friendlier rate limits

// NOTE on "summary": the `summary` field below is a PREVIEW LINE, a
// one-sentence description used as a hover-tooltip in the conversation
// list. It never replaces the conversation's actual messages — those stay
// fully intact in the messages table. This stage is metadata-only,
// non-destructive.
const PROMPT = `You are generating metadata annotations for a conversation. Read the conversation below and output STRICT JSON, no prose, no markdown fence. The annotations are parallel metadata displayed alongside the original conversation — they never replace the source. Be specific, not generic.
{
  "ai_title": "short descriptive title, 3-8 words, sentence case, no trailing punctuation",
  "summary": "one-sentence pointer (under 200 chars) to what this conversation is about — used as a hover preview, NOT a replacement for the content",
  "tags": ["3-6 short lowercase tags, kebab-case"],
  "domain": "one domain slug like typescript-tooling, hackintosh-setup, adhd-meds, bitcoin-trading, etc."
}

Conversation:
`;

function buildConvText(conv, maxChars) {
  const parts = [];
  for (const m of (conv.messages || [])) {
    const sender = m.sender === 'user' || m.sender === 'human' ? 'User' : 'Assistant';
    const text = (m.text || '').trim();
    if (text) parts.push(`${sender}: ${text}`);
    const joined = parts.join('\n\n');
    if (joined.length > maxChars) break;
  }
  let text = parts.join('\n\n');
  if (text.length > maxChars) text = text.slice(0, maxChars) + '\n…(truncated)';
  return text;
}

function parseLLMOutput(raw) {
  if (!raw) return null;
  // Strip markdown code fences if present
  const cleaned = String(raw).replace(/^```(?:json)?\s*/m, '').replace(/```\s*$/m, '').trim();
  // Find outermost {...} block
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch (_) {
    return null;
  }
}

async function processOne({ db, aiClient, conversationId, opts }) {
  const conv = db.getConversationForClassify(conversationId);
  if (!conv) return { skip: 'not_found' };
  if (conv.is_junk) { db.markPipelineStageDone(conversationId, 'retitle'); return { skip: 'junk' }; }

  const convText = buildConvText(conv, opts.maxChars || DEFAULT_MAX_TEXT);
  if (!convText.trim()) { db.markPipelineStageDone(conversationId, 'retitle'); return { skip: 'empty' }; }

  const prompt = PROMPT + convText;
  const raw = await aiClient.complete(prompt, {
    provider: opts.provider || DEFAULT_PROVIDER,
    model: opts.model || DEFAULT_MODEL,
    maxTokens: 400,
    temperature: 0.3,
  });
  const parsed = parseLLMOutput(raw);
  if (!parsed || typeof parsed.ai_title !== 'string') {
    return { skip: 'parse_failed' };
  }
  db.saveSummary({
    conversationId,
    aiTitle: (parsed.ai_title || '').slice(0, 200),
    summary: (parsed.summary || '').slice(0, 500),
    tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 8) : null,
    domain: typeof parsed.domain === 'string' ? parsed.domain.slice(0, 80) : null,
    provider: 'zai',
    model: opts.model || DEFAULT_MODEL,
  });
  db.markPipelineStageDone(conversationId, 'retitle');
  return { ok: true };
}

async function run({ db, aiClient, conversationIds, onProgress, config }) {
  if (!aiClient) throw new Error('retitle stage requires aiClient in context');
  const concurrency = (config && config.concurrency) || DEFAULT_CONCURRENCY;
  const opts = {
    maxChars: (config && config.maxChars) || DEFAULT_MAX_TEXT,
    provider: (config && config.provider) || DEFAULT_PROVIDER,
    model: (config && config.model) || DEFAULT_MODEL,
  };

  let processed = 0, ok = 0, skipped = 0, errors = 0;
  const total = conversationIds.length;
  let idx = 0;
  const reportEvery = Math.max(1, Math.floor(total / 200));

  async function worker() {
    while (true) {
      const myIdx = idx++;
      if (myIdx >= total) return;
      const id = conversationIds[myIdx];
      try {
        const r = await processOne({ db, aiClient, conversationId: id, opts });
        if (r && r.ok) ok += 1;
        else if (r && r.skip) skipped += 1;
        else errors += 1;
      } catch (err) {
        errors += 1;
        if (errors <= 5) console.error('[retitle]', id, err.message || err);
      }
      processed += 1;
      if (onProgress && (processed % reportEvery === 0 || processed === total)) {
        onProgress({ phase: 'scanning', current: processed, total, ok, skipped, errors });
      }
    }
  }

  const workers = Array.from({ length: concurrency }, () => worker());
  await Promise.all(workers);

  onProgress && onProgress({ phase: 'done', total, processed, ok, skipped, errors });
  return { processed, ok, skipped, errors };
}

module.exports = {
  name: 'retitle',
  label: 'Auto-Retitle + Summary',
  perConv: true,
  run,
  parseLLMOutput,
  buildConvText,
};
