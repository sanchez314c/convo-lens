'use strict';

// ---------------------------------------------------------------------------
// Stage: Junk + Eval Classification (heuristic-only, no LLM)
// ---------------------------------------------------------------------------
// Flags conversations as low-signal junk or as benchmark/eval data so the UI
// can filter them out of default views. Pure pattern-matching; runs in
// milliseconds per conversation.
//
// Junk reasons (first match wins, reported verbatim in UI tooltip):
//   - too_short           msg_count < 2
//   - empty               total text length < 500 chars
//   - tool_call_spam      >70% of msg text matches tool/command patterns
//   - init_boilerplate    single <command-message>init style bootstrap
//   - error_only          >50% of content is stack traces with no resolution
//
// Eval flag (not mutually exclusive with junk):
//   - title appears in corpus >= 5 times identically AND source is boltai
// ---------------------------------------------------------------------------

const TOOL_CALL_PATTERNS = [
  /^<bash[\s>]/im,
  /^<tool_call[\s>]/im,
  /^<tool_result[\s>]/im,
  /^<function_calls>/im,
  /^\$\s+\w+/m,                     // shell prompt lines
  /^Running command:/im,
  /^Executing:/im,
  /^\[tool\]/im,
  /^```(?:bash|sh|shell)\n/im,
];

const ERROR_STACK_PATTERNS = [
  /^\s*at [\w.<>]+\s*\(/m,
  /^Traceback \(most recent/im,
  /^\s*File "[^"]+", line \d+/m,
  /^Error: /im,
  /^TypeError: /im,
  /^SyntaxError: /im,
];

const INIT_BOILERPLATE = /^<command-message>init<\/command-message>/i;

function classifyConversation(conv, titleReps) {
  // conv = { id, title, source, message_count, messages: [{sender, text}, ...] }
  const msgCount = (conv.messages || []).length;
  const concat = (conv.messages || []).map(m => m.text || '').join('\n');
  const totalLen = concat.length;

  // ── Junk checks ──
  if (msgCount < 2) return { junk: true, reason: 'too_short' };
  if (totalLen < 500) return { junk: true, reason: 'empty' };

  if (INIT_BOILERPLATE.test(concat) && msgCount <= 4) {
    return { junk: true, reason: 'init_boilerplate' };
  }

  // Tool-call density: fraction of characters inside tool-call blocks or
  // lines matching tool patterns.
  let toolChars = 0;
  for (const msg of (conv.messages || [])) {
    const t = msg.text || '';
    for (const pat of TOOL_CALL_PATTERNS) {
      if (pat.test(t)) { toolChars += t.length; break; }
    }
  }
  if (totalLen > 0 && (toolChars / totalLen) > 0.70) {
    return { junk: true, reason: 'tool_call_spam' };
  }

  // Error-stack density
  let errorHits = 0;
  for (const pat of ERROR_STACK_PATTERNS) {
    const matches = concat.match(new RegExp(pat.source, pat.flags.includes('g') ? pat.flags : pat.flags + 'g'));
    if (matches) errorHits += matches.length;
  }
  // Rough heuristic: >= 8 stack-trace markers in a conv that's mostly errors
  if (errorHits >= 8 && msgCount <= 6) {
    return { junk: true, reason: 'error_only' };
  }

  // ── Eval detection ──
  const isEval = Boolean(conv.title && titleReps.has(conv.title) && titleReps.get(conv.title) >= 5 && conv.source === 'boltai');
  return { junk: false, reason: null, eval: isEval };
}

async function run({ db, conversationIds, onProgress }) {
  const titleReps = db.getTitleRepetitionCounts();
  let processed = 0;
  let markedJunk = 0;
  let markedEval = 0;
  let errors = 0;

  const total = conversationIds.length;
  const reportEvery = Math.max(1, Math.floor(total / 50));

  for (let i = 0; i < total; i++) {
    const id = conversationIds[i];
    try {
      const conv = db.getConversationForClassify(id);
      if (!conv) {
        errors += 1;
        continue;
      }
      const result = classifyConversation(conv, titleReps);
      if (result.junk) {
        db.setJunkFlag(id, true, result.reason);
        markedJunk += 1;
      } else {
        // Always write — clears stale flag if classifier ever downgrades
        db.setJunkFlag(id, false, null);
        if (result.eval) {
          db.setEvalFlag(id, true);
          markedEval += 1;
        } else {
          db.setEvalFlag(id, false);
        }
      }
      db.markPipelineStageDone(id, 'junk');
      processed += 1;
    } catch (err) {
      console.error('[junk_classify]', id, err.message);
      errors += 1;
    }
    if (onProgress && (i % reportEvery === 0 || i === total - 1)) {
      onProgress({ phase: 'scanning', current: i + 1, total, markedJunk, markedEval });
    }
    if (i % 500 === 499) await new Promise(r => setImmediate(r));
  }

  onProgress && onProgress({ phase: 'done', total, processed, markedJunk, markedEval, errors });
  return { processed, markedJunk, markedEval, errors };
}

module.exports = {
  name: 'junk',
  label: 'Junk + Eval Classification',
  perConv: true,
  run,
  // exported for testing
  classifyConversation,
};
