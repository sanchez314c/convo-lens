'use strict';

// ---------------------------------------------------------------------------
// Corpus Stage: Topic Clustering (Tier 2)
// ---------------------------------------------------------------------------
// Groups conversations by semantic similarity of their centroid embeddings.
// Uses DBSCAN with cosine distance (1 - cosine_similarity). Non-destructive:
// writes `cluster_id` to conversations, versioned via `cluster_snapshots`.
// Junk convs skipped. LLM is used once per cluster to coin a short label,
// pulling titles of the 5 most-central convs as context.
//
// Parameters (tunable via config):
//   eps       (default 0.20)  — max cosine distance between neighbors
//   minPts    (default 3)     — min cluster size; smaller clusters are noise
//   maxChars  (default 6000)  — truncation for the LLM labeler prompt
// ---------------------------------------------------------------------------

const DEFAULT_EPS = 0.05;        // = cosine_sim >= 0.95 (tight; nomic-embed has high sim floor)
const DEFAULT_MIN_PTS = 3;
const DEFAULT_PROVIDER = 'zai';
const DEFAULT_MODEL = 'glm-4.7-flash';

function bufferToFloat32(buf) {
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Float32Array(ab);
}

function buildCentroids(db) {
  // Skip junk + eval convs entirely — neither belongs in topic clusters
  const validIds = new Set(
    db._db.prepare(`
      SELECT id FROM conversations
      WHERE (is_junk = 0 OR is_junk IS NULL)
        AND (is_eval = 0 OR is_eval IS NULL)
    `).all().map(r => r.id)
  );
  const rows = db.getAllEmbeddings();
  const groups = new Map();
  for (const row of rows) {
    if (!validIds.has(row.conversation_id)) continue;
    const v = bufferToFloat32(row.embedding);
    let g = groups.get(row.conversation_id);
    if (!g) { g = { sum: new Float32Array(v.length), count: 0 }; groups.set(row.conversation_id, g); }
    for (let i = 0; i < v.length; i++) g.sum[i] += v[i];
    g.count += 1;
  }
  const out = [];
  for (const [id, g] of groups.entries()) {
    const c = new Float32Array(g.sum.length);
    const inv = g.count > 0 ? 1 / g.count : 0;
    let norm = 0;
    for (let i = 0; i < g.sum.length; i++) { c[i] = g.sum[i] * inv; norm += c[i]*c[i]; }
    out.push({ id, vec: c, norm: Math.sqrt(norm) });
  }
  return out;
}

function cosineDist(a, b) {
  let dot = 0;
  const len = a.vec.length;
  for (let i = 0; i < len; i++) dot += a.vec[i] * b.vec[i];
  if (a.norm === 0 || b.norm === 0) return 1;
  return 1 - (dot / (a.norm * b.norm));
}

/**
 * Brute-force DBSCAN. O(N^2) distance computes, fine for N <= 20K.
 * Returns { labels: Int32Array, clusterCount } where labels[i]:
 *   -1 = noise, 0..K-1 = cluster id
 */
function dbscan(points, eps, minPts, onProgress) {
  const N = points.length;
  const labels = new Int32Array(N); for (let i = 0; i < N; i++) labels[i] = -2; // unvisited
  // Precompute neighbor lists row by row to save scan time
  const neighbors = new Array(N);
  for (let i = 0; i < N; i++) {
    const nb = [];
    for (let j = 0; j < N; j++) {
      if (i === j) continue;
      if (cosineDist(points[i], points[j]) <= eps) nb.push(j);
    }
    neighbors[i] = nb;
    if (onProgress && (i % 500 === 0 || i === N - 1)) {
      onProgress({ phase: 'neighbors', current: i + 1, total: N });
    }
  }

  let clusterId = 0;
  for (let i = 0; i < N; i++) {
    if (labels[i] !== -2) continue; // already processed
    const nb = neighbors[i];
    if (nb.length < minPts) { labels[i] = -1; continue; } // noise for now

    labels[i] = clusterId;
    const seedSet = [...nb];
    let sIdx = 0;
    while (sIdx < seedSet.length) {
      const q = seedSet[sIdx++];
      if (labels[q] === -1) labels[q] = clusterId; // noise → border
      if (labels[q] !== -2) continue;
      labels[q] = clusterId;
      const qn = neighbors[q];
      if (qn.length >= minPts) {
        for (const r of qn) if (!seedSet.includes(r)) seedSet.push(r);
      }
    }
    clusterId += 1;
    if (onProgress) onProgress({ phase: 'clustering', clusterCount: clusterId });
  }
  return { labels, clusterCount: clusterId };
}

async function labelClusterViaLLM({ aiClient, db, convIds, clusterIdx, opts }) {
  // Pick up to 5 "central" convs by message_count (rough proxy for substance)
  const sample = db._db.prepare(`
    SELECT id, title, message_count FROM conversations
    WHERE id IN (${convIds.slice(0, 20).map(() => '?').join(',')})
    ORDER BY message_count DESC LIMIT 5
  `).all(...convIds.slice(0, 20));
  const bullets = sample.map(c => `- ${c.title} (${c.message_count} msgs)`).join('\n');
  const prompt = `Below are conversation titles from one semantic cluster. Output a short 2-5 word label (kebab-case) that captures the common topic. Just the label, nothing else.

Titles:
${bullets}

Label:`;
  try {
    const raw = await aiClient.complete(prompt, {
      provider: opts.provider || DEFAULT_PROVIDER,
      model: opts.model || DEFAULT_MODEL,
      maxTokens: 30,
      temperature: 0.2,
    });
    const label = String(raw || '').trim().split('\n')[0].replace(/^[-*•]\s*/, '').slice(0, 80);
    return label || `cluster-${clusterIdx}`;
  } catch (_) {
    return `cluster-${clusterIdx}`;
  }
}

async function run({ db, aiClient, onProgress, config }) {
  const eps = (config && config.eps) || DEFAULT_EPS;
  const minPts = (config && config.minPts) || DEFAULT_MIN_PTS;
  const labelWithLLM = (config && config.labelWithLLM !== false);
  const opts = { provider: (config && config.provider), model: (config && config.model) };
  const startedAt = Date.now();

  if (onProgress) onProgress({ phase: 'loading' });
  const points = buildCentroids(db);
  const N = points.length;
  if (N === 0) return { error: 'no embeddings available' };

  if (onProgress) onProgress({ phase: 'dbscan_start', total: N, eps, minPts });

  const { labels, clusterCount } = dbscan(points, eps, minPts, onProgress);

  // Write cluster_id + cluster_version + mark pipeline done
  const version = db._db.prepare(`SELECT COALESCE(MAX(version), 0) + 1 AS next FROM cluster_snapshots`).get().next;
  const updateConv = db._db.prepare(`UPDATE conversations SET cluster_id = ?, cluster_version = ? WHERE id = ?`);
  const clusterMembers = new Map(); // cluster_id -> [convIds]

  const runAll = db._db.transaction(() => {
    for (let i = 0; i < N; i++) {
      const cid = labels[i] >= 0 ? labels[i] : null;
      updateConv.run(cid, version, points[i].id);
      db.markPipelineStageDone(points[i].id, 'cluster');
      if (cid !== null) {
        let arr = clusterMembers.get(cid);
        if (!arr) { arr = []; clusterMembers.set(cid, arr); }
        arr.push(points[i].id);
      }
    }
  });
  runAll();

  // Label clusters
  const labelsMap = {};
  let labeledCount = 0;
  for (const [cid, members] of clusterMembers.entries()) {
    if (labelWithLLM && aiClient && members.length >= minPts) {
      const lbl = await labelClusterViaLLM({ aiClient, db, convIds: members, clusterIdx: cid, opts });
      labelsMap[cid] = lbl;
    } else {
      labelsMap[cid] = `cluster-${cid}`;
    }
    labeledCount += 1;
    if (onProgress && labeledCount % 5 === 0) {
      onProgress({ phase: 'labeling', current: labeledCount, total: clusterMembers.size });
    }
  }

  db._db.prepare(`
    INSERT INTO cluster_snapshots (version, created_at, algorithm, params, cluster_count, labels)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    version,
    new Date().toISOString(),
    'dbscan-cosine',
    JSON.stringify({ eps, minPts }),
    clusterCount,
    JSON.stringify(labelsMap),
  );

  const noiseCount = labels.reduce((a, l) => a + (l === -1 ? 1 : 0), 0);
  const durationMs = Date.now() - startedAt;
  onProgress && onProgress({ phase: 'done', clusterCount, noiseCount, version, durationMs });
  return { clusterCount, noiseCount, total: N, version, durationMs, labels: labelsMap };
}

module.exports = {
  name: 'cluster',
  label: 'Topic Clustering',
  perConv: false,
  run,
  dbscan, // export for testing
  cosineDist,
};
