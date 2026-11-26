'use strict';

// ---------------------------------------------------------------------------
// Corpus Stage: Thread Chains (Tier 2)
// ---------------------------------------------------------------------------
// Within each topic cluster, group conversations that are likely the SAME
// project continued over time. Non-destructive: writes `thread_id` to each
// member conversation; each conv stays intact as its own row. The UI
// renders a "project timeline" view that lists full chats chronologically
// when you click a thread.
//
// Chaining rule (conservative, no LLM):
//   - Both convs must be in the same cluster
//   - Time gap between consecutive convs' created_at must be <= maxGapDays
//   - Both convs must have msg_count >= 3 (filter noise)
//   - Convs with messagecount<3 are never chained (too weak a signal)
//
// Each connected component in this graph becomes one thread. Members
// stored ordered by created_at ASC in thread_chains.conversation_ids (JSON).
// ---------------------------------------------------------------------------

const DEFAULT_MAX_GAP_DAYS = 30;
const DEFAULT_MIN_MSGS = 3;

function daysBetween(aIso, bIso) {
  const a = new Date(aIso).getTime();
  const b = new Date(bIso).getTime();
  if (!isFinite(a) || !isFinite(b)) return Infinity;
  return Math.abs(a - b) / (1000 * 60 * 60 * 24);
}

async function run({ db, onProgress, config }) {
  const maxGapDays = (config && config.maxGapDays) || DEFAULT_MAX_GAP_DAYS;
  const minMsgs = (config && config.minMsgs) || DEFAULT_MIN_MSGS;
  const startedAt = Date.now();

  const currentVersion = db._db.prepare(`SELECT COALESCE(MAX(version), 0) AS v FROM cluster_snapshots`).get().v;
  if (!currentVersion) return { error: 'no cluster snapshot found; run topic clustering first' };

  onProgress && onProgress({ phase: 'loading' });

  // Pull all clustered convs sorted by cluster_id, then created_at ASC
  const rows = db._db.prepare(`
    SELECT id, cluster_id, created_at, message_count
    FROM conversations
    WHERE cluster_version = ? AND cluster_id IS NOT NULL
      AND message_count >= ?
    ORDER BY cluster_id ASC, created_at ASC
  `).all(currentVersion, minMsgs);

  // Group by cluster
  const byCluster = new Map();
  for (const r of rows) {
    let arr = byCluster.get(r.cluster_id);
    if (!arr) { arr = []; byCluster.set(r.cluster_id, arr); }
    arr.push(r);
  }

  // Clear old threads: reset thread_id for all convs
  db._db.prepare(`UPDATE conversations SET thread_id = NULL`).run();
  db._db.prepare(`DELETE FROM thread_chains`).run();

  let threadsCreated = 0;
  let convsThreaded = 0;

  const insertThread = db._db.prepare(`
    INSERT INTO thread_chains (thread_id, label, created_at, conversation_ids)
    VALUES (?, ?, ?, ?)
  `);
  const updateConvThread = db._db.prepare(`UPDATE conversations SET thread_id = ? WHERE id = ?`);

  const runAll = db._db.transaction(() => {
    for (const [clusterId, members] of byCluster.entries()) {
      if (members.length < 2) continue;
      // Walk ordered list, break threads on large gaps
      let currentChain = [members[0]];
      for (let i = 1; i < members.length; i++) {
        const prev = currentChain[currentChain.length - 1];
        const cur = members[i];
        const gap = daysBetween(prev.created_at, cur.created_at);
        if (gap <= maxGapDays) {
          currentChain.push(cur);
        } else {
          if (currentChain.length >= 2) flushChain(currentChain, clusterId);
          currentChain = [cur];
        }
      }
      if (currentChain.length >= 2) flushChain(currentChain, clusterId);
    }

    function flushChain(chain, clusterId) {
      const threadId = `t-${clusterId}-${chain[0].id.slice(0, 8)}`;
      const ids = chain.map(c => c.id);
      insertThread.run(threadId, `thread-${clusterId}-${threadsCreated}`, new Date().toISOString(), JSON.stringify(ids));
      for (const c of chain) updateConvThread.run(threadId, c.id);
      threadsCreated += 1;
      convsThreaded += chain.length;
    }
  });
  runAll();

  // Mark pipeline stage done for every conv that got threaded
  const markDone = db._db.prepare(`
    INSERT INTO conversation_pipeline_state (conversation_id, threaded_at) VALUES (?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET threaded_at = excluded.threaded_at
  `);
  const now = new Date().toISOString();
  for (const r of rows) markDone.run(r.id, now);

  const durationMs = Date.now() - startedAt;
  onProgress && onProgress({ phase: 'done', threadsCreated, convsThreaded, durationMs });
  return { threadsCreated, convsThreaded, total: rows.length, durationMs, maxGapDays };
}

module.exports = {
  name: 'thread',
  label: 'Thread Chains',
  perConv: false,
  run,
};
