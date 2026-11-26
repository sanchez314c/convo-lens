'use strict';

// ---------------------------------------------------------------------------
// Stage: Quality Score (heuristic, 0-100)
// ---------------------------------------------------------------------------
// Derived per-conversation signal representing "how substantive is this?"
// Pure local computation, no LLM. Factors (weighted sum, clamped to 0-100):
//
//   engagement  (max 30)  — log-scaled message count
//   depth       (max 20)  — avg message length (longer = more detail)
//   novelty     (max 20)  — unique-token ratio (vs boilerplate)
//   code        (max 15)  — presence of code blocks / fenced snippets
//   iteration   (max 15)  — user correction signals ("no wait", "actually",
//                            "scratch that", "let me rephrase") = teaching
//                            moment = higher value
//
// Junk convs get score 0. Eval convs get computed score (might still be 80+
// if the actual conversation IS substantive, even though it's a repeat).
// ---------------------------------------------------------------------------

const CORRECTION_PATTERNS = [
  /\b(no wait|actually no|scratch that|let me rephrase|let me retry|never mind, )/i,
  /\bI meant\b/i,
  /\bwait[,.]? /i,
  /\bcorrection:/i,
  /\b(sorry,|my bad,) /i,
];

function scoreConversation(conv) {
  if (!conv || !conv.messages) return 0;
  if (conv.is_junk) return 0;

  const msgs = conv.messages;
  if (msgs.length < 2) return 0;

  // engagement: log-scaled msg count, cap at 30 pts
  const engagement = Math.min(30, Math.round(Math.log2(msgs.length + 1) * 6));

  // depth: avg message length, cap at 20 pts (at 2000+ chars = full)
  let totalLen = 0;
  for (const m of msgs) totalLen += (m.text || '').length;
  const avgLen = totalLen / msgs.length;
  const depth = Math.min(20, Math.round(avgLen / 100));

  // novelty: unique tokens / total tokens ratio
  const fullText = msgs.map(m => m.text || '').join(' ');
  const tokens = fullText.toLowerCase().split(/\s+/).filter(Boolean);
  const unique = new Set(tokens);
  let novelty = 0;
  if (tokens.length > 0) {
    // Ratio 0-1 mapped to 0-20 pts; bonus for larger absolute unique count
    const ratio = unique.size / tokens.length;
    novelty = Math.min(20, Math.round(ratio * 25));
  }

  // code: presence of fenced blocks or lots of indented code
  let code = 0;
  const fenced = (fullText.match(/```/g) || []).length;
  if (fenced >= 2) code = Math.min(15, 5 + Math.floor(fenced / 2) * 2);

  // iteration: user correction signals (only from user-role messages)
  let corrections = 0;
  for (const m of msgs) {
    if (m.sender !== 'user' && m.sender !== 'human') continue;
    const t = m.text || '';
    for (const pat of CORRECTION_PATTERNS) {
      if (pat.test(t)) { corrections += 1; break; }
    }
  }
  const iteration = Math.min(15, corrections * 5);

  return Math.min(100, engagement + depth + novelty + code + iteration);
}

async function run({ db, conversationIds, onProgress }) {
  let processed = 0, errors = 0;
  const total = conversationIds.length;
  const reportEvery = Math.max(1, Math.floor(total / 50));

  for (let i = 0; i < total; i++) {
    const id = conversationIds[i];
    try {
      const conv = db.getConversationForClassify(id);
      if (!conv) { errors += 1; continue; }
      const score = scoreConversation(conv);
      db.setQualityScore(id, score);
      db.markPipelineStageDone(id, 'quality');
      processed += 1;
    } catch (err) {
      errors += 1;
    }
    if (onProgress && (i % reportEvery === 0 || i === total - 1)) {
      onProgress({ phase: 'scanning', current: i + 1, total, processed });
    }
    if (i % 1000 === 999) await new Promise(r => setImmediate(r));
  }

  onProgress && onProgress({ phase: 'done', total, processed, errors });
  return { processed, errors };
}

module.exports = {
  name: 'quality',
  label: 'Quality Score',
  perConv: true,
  run,
  scoreConversation,
};
