'use strict';

// ---------------------------------------------------------------------------
// Stage: Cross-Source Conversation Dedupe (non-destructive)
// ---------------------------------------------------------------------------
// The same conversation often arrives several times through different export
// paths (claude-code vs codexlens-claude vs claude-lens, openai vs ce-openai,
// boltai vs boltai-sqlite, hermes vs hermes-vm, ...). This stage annotates the
// DB with duplicate groups WITHOUT deleting or merging anything:
//
//   - conversations.canonical_id  TEXT  (NULL = row is canonical)
//   - conversations.dup_reason    TEXT  (e.g. "fingerprint:score=1.0000")
//   - dedupe_groups(group_id, conversation_id, role, match_type, score)
//
// Matching tiers (strongest first):
//   1. content_hash  — identical DB content hash
//   2. fingerprint   — sha1 over the ordered first 20 user/assistant message
//                      texts after whitespace/markdown normalization
//   3. subset        — shorter conversation's normalized message sequence is a
//                      contained run of a longer one with >=90% of the
//                      shorter's messages matched (truncated exports)
//   4. near_dup      — shingled near-identity: MinHash (64 perm, 16x4 LSH
//                      bands) candidates verified by exact Jaccard >= 0.90 on
//                      5-word shingles AND created_at within 48h
//
// Blocking for tiers 3/4: created_at day ±1 x message_count bucket
// (log2 buckets, adjacent allowed). Tier 4 additionally uses LSH banding so
// candidate generation stays linear-ish; tiers 1/2 are exact keys and need no
// blocking. On a ~28k-row / ~1GB corpus this runs in minutes.
//
// Canonical choice per group: most messages -> richest source (native
// exporters beat re-exports/viewers) -> earliest import.
//
// Re-running the stage resets its own annotations first; it never touches
// message rows and never deletes conversation rows.
// ---------------------------------------------------------------------------

const crypto = require('crypto');

const MATCH_TIERS = ['content_hash', 'fingerprint', 'subset', 'near_dup'];
const TIER_RANK = { content_hash: 4, fingerprint: 3, subset: 2, near_dup: 1 };

const UA_SENDERS = new Set(['user', 'human', 'assistant']);

const NEARDUP_JACCARD = 0.90;
const NEARDUP_MIN_WORDS = 10;
const SUBSET_THRESHOLD = 0.90;
const NEARDUP_WINDOW_MS = 48 * 60 * 60 * 1000;
const FINGERPRINT_MSGS = 20;

// ---------------------------------------------------------------------------
// Source richness: native exporters first, re-exports/viewers last.
// Only used to break ties when message counts are equal.
// ---------------------------------------------------------------------------
const SOURCE_RANK = {
  // native / canonical exporters
  'claude-code': 100,
  anthropic: 95,
  opencode: 90,
  openai: 90,
  'boltai-sqlite': 88,
  codex: 85,
  grok: 85,
  hermes: 82,
  google: 80,
  boltai: 80,
  imessage: 75,
  zai: 75,
  betterclaw: 65,
  'gemini-vault': 60,
  'hermes-local': 60,
  'betterclaw-jsonl': 60,
  'grok-jack': 60,
  macai: 60,
  'chatgpt-tsv': 55,
  snippetslab: 50,
  'ce-openai': 50,
  // re-exports / viewers / stray files
  'codexlens-claude': 30,
  'codexlens-codex': 30,
  'claude-lens': 30,
  'oc-viewer': 20,
  text: 20,
  synthesizer: 15,
  'raid-stray': 10,
  'stray-tsv': 10,
  'r2-archive': 10,
  generic: 5,
  unknown: 5,
};
const DEFAULT_SOURCE_RANK = 10;

function sourceRank(source) {
  const s = source || 'unknown';
  return SOURCE_RANK[s] !== undefined ? SOURCE_RANK[s] : DEFAULT_SOURCE_RANK;
}

// ---------------------------------------------------------------------------
// Schema migration (idempotent)
// ---------------------------------------------------------------------------
function ensureSchema(db) {
  const cols = db
    .prepare("SELECT name FROM pragma_table_info('conversations')")
    .all()
    .map((r) => r.name);
  if (!cols.includes('canonical_id')) {
    db.exec('ALTER TABLE conversations ADD COLUMN canonical_id TEXT');
  }
  if (!cols.includes('dup_reason')) {
    db.exec('ALTER TABLE conversations ADD COLUMN dup_reason TEXT');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS dedupe_groups (
      group_id TEXT NOT NULL,
      conversation_id TEXT PRIMARY KEY,
      role TEXT NOT NULL CHECK (role IN ('canonical','duplicate','subset')),
      match_type TEXT,
      score REAL
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_dedupe_groups_group ON dedupe_groups(group_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_conversations_canonical_id ON conversations(canonical_id)');
}

// ---------------------------------------------------------------------------
// Normalization + hashing primitives
// ---------------------------------------------------------------------------

// Whitespace/markdown normalization for matching (not for display).
function normalizeText(s) {
  if (!s) return '';
  let t = String(s).toLowerCase();
  if (t.length > 200000) t = t.slice(0, 200000); // cap pathological messages
  t = t
    .replace(/```[a-zA-Z0-9_-]*\n?/g, ' ') // fence markers, keep code content
    .replace(/`+/g, '')
    .replace(/^#{1,6}\s+/gm, ' ')
    .replace(/^>\s?/gm, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, '$1')
    .replace(/[*_~>|]+/g, '')
    .replace(/#{1,6}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t;
}

function fnv1a32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function sha1(str) {
  return crypto.createHash('sha1').update(str).digest('hex');
}

// Fingerprint: sha1 of the ordered first N normalized user/assistant texts.
// Returns null for degenerate conversations (<2 non-empty messages, or less
// than 20 normalized chars total) so tiny smalltalk doesn't collide.
function fingerprintOf(normalizedTexts) {
  if (!normalizedTexts || normalizedTexts.length < 2) return null;
  const joined = normalizedTexts.join('\n');
  if (joined.replace(/ /g, '').length < 20) return null;
  return sha1(joined);
}

// ---------------------------------------------------------------------------
// MinHash (64 permutations, deterministic seed) over 5-word shingle hashes.
// Signatures are updated streaming — shingle sets are only materialized for
// candidate verification.
// ---------------------------------------------------------------------------
const MH_N = 64;
const MH_ROWS = 4;
const MH_BANDS = MH_N / MH_ROWS;
const MH_MAX = 0xffffffff;
const MH_A = new Uint32Array(MH_N);
const MH_B = new Uint32Array(MH_N);
(function initMinhash() {
  let s = 0x9e3779b9 >>> 0;
  const rnd = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s;
  };
  for (let i = 0; i < MH_N; i++) {
    MH_A[i] = (rnd() | 1) >>> 0; // odd multiplier
    MH_B[i] = rnd() >>> 0;
  }
})();

function newSignature() {
  const sig = new Uint32Array(MH_N);
  sig.fill(MH_MAX);
  return sig;
}

function updateSignature(sig, shingleHash) {
  for (let i = 0; i < MH_N; i++) {
    const v = (Math.imul(MH_A[i], shingleHash) + MH_B[i]) >>> 0;
    if (v < sig[i]) sig[i] = v;
  }
}

// Estimated Jaccard from signatures.
function signatureJaccard(a, b) {
  let agree = 0;
  for (let i = 0; i < MH_N; i++) if (a[i] === b[i]) agree++;
  return agree / MH_N;
}

// LSH band keys: 16 bands x 4 rows.
function bandKeys(sig) {
  const keys = new Array(MH_BANDS);
  for (let b = 0; b < MH_BANDS; b++) {
    const off = b * MH_ROWS;
    keys[b] = sig[off] + ',' + sig[off + 1] + ',' + sig[off + 2] + ',' + sig[off + 3];
  }
  return keys;
}

// 5-word shingle set from a normalized text (for exact verification).
function shingleSet(normalizedText) {
  const words = normalizedText.split(' ');
  const set = new Set();
  if (words.length < 5) {
    const joined = words.join(' ');
    if (joined) set.add(fnv1a32(joined));
    return set;
  }
  const win = words.slice(0, 5);
  set.add(fnv1a32(win.join(' ')));
  for (let i = 5; i < words.length; i++) {
    win.shift();
    win.push(words[i]);
    set.add(fnv1a32(win.join(' ')));
  }
  return set;
}

function jaccard(a, b) {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const x of small) if (large.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

// ---------------------------------------------------------------------------
// Subset containment: shorter's hash sequence appears inside longer's as a
// contiguous run (any offset) with >=90% of the shorter's elements matched
// at the aligned positions. Anchored on the first two shorter hashes so the
// scan stays cheap.
// ---------------------------------------------------------------------------
function subsetContainment(shorter, longer, longerIndex) {
  const a = shorter.hashes;
  const b = longer.hashes;
  const n = a.length;
  const m = b.length;
  if (n < 2 || m < n) return 0;

  const need = Math.ceil(n * SUBSET_THRESHOLD);
  const anchors = [];
  const positions0 = longerIndex.get(a[0]);
  if (positions0) for (const p of positions0) anchors.push(p);
  const positions1 = n > 1 ? longerIndex.get(a[1]) : null;
  if (positions1) for (const p of positions1) { if (p >= 1) anchors.push(p - 1); }

  let best = 0;
  for (const s of anchors) {
    if (s < 0 || s + n > m) continue;
    let matched = 0;
    for (let i = 0; i < n; i++) {
      if (a[i] === b[s + i]) matched++;
    }
    if (matched > best) best = matched;
    if (best === n) break;
  }
  return best >= need && best >= 2 ? best / n : 0;
}

// message_count blocking bucket (log2 scale; adjacent buckets compared).
function msgBucket(n) {
  return Math.floor(Math.log2(n + 1));
}

// Deterministic RNG for stable report sampling.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseTs(s) {
  if (!s) return NaN;
  const t = Date.parse(s);
  return Number.isNaN(t) ? NaN : t;
}

function dayOf(created_at) {
  if (!created_at || typeof created_at !== 'string' || created_at.length < 10) return null;
  const d = created_at.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

function pickCanonical(members) {
  const sorted = members.slice().sort((x, y) => {
    if (y.messageCount !== x.messageCount) return y.messageCount - x.messageCount;
    const rs = sourceRank(y.source) - sourceRank(x.source);
    if (rs !== 0) return rs;
    const ix = String(x.importedAt || '').localeCompare(String(y.importedAt || ''));
    if (ix !== 0) return ix;
    return String(x.id).localeCompare(String(y.id));
  });
  return sorted[0];
}

// ---------------------------------------------------------------------------
// Pass 1: single streaming pass over conversations x messages. Computes, per
// conversation: UA message hash sequence (subset tier), fingerprint (tier 2),
// word count + MinHash signature (tier 4 candidate generation).
// ---------------------------------------------------------------------------
function scanConversations(db, onProgress) {
  const convs = new Map();
  // `model` / `file_path` exist in the real schema but tests use minimal DBs.
  const convCols = new Set(
    db.prepare("SELECT name FROM pragma_table_info('conversations')").all().map((r) => r.name)
  );
  const modelSel = convCols.has('model') ? ', c.model AS model' : '';
  const pathSel = convCols.has('file_path') ? ', c.file_path AS file_path' : '';
  const rowIter = db
    .prepare(
      `SELECT c.id AS cid, c.title AS title, c.source AS source,
              c.created_at AS created_at, c.imported_at AS imported_at,
              c.message_count AS message_count, c.content_hash AS content_hash
              ${modelSel} ${pathSel},
              m.sender AS sender, m.text AS text
       FROM conversations c
       LEFT JOIN messages m ON m.conversation_id = c.id
       ORDER BY c.id, m.msg_index`
    )
    .iterate();

  let cur = null;
  let i = 0;
  let total = db.prepare('SELECT COUNT(*) AS n FROM conversations').get().n;

  const finalize = (c) => {
    if (!c) return;
    c.hashes = new Uint32Array(c._hashes);
    c._hashes = null;
    c.fingerprint = fingerprintOf(c._fpTexts);
    c._fpTexts = null;
    convs.set(c.id, c);
  };

  for (const row of rowIter) {
    if (!cur || cur.id !== row.cid) {
      finalize(cur);
      cur = {
        id: row.cid,
        title: row.title || 'Untitled',
        source: row.source || 'unknown',
        createdAt: row.created_at || null,
        createdAtMs: parseTs(row.created_at),
        importedAt: row.imported_at || null,
        messageCount: row.message_count || 0,
        contentHash: row.content_hash || null,
        model: row.model || null,
        filePath: row.file_path || null,
        day: dayOf(row.created_at),
        hashes: null,
        _hashes: [],
        _fpTexts: [],
        fingerprint: null,
        words: 0,
        sig: newSignature(),
      };
      i++;
      if (onProgress && i % 2000 === 0) onProgress({ phase: 'scan', current: i, total });
    }
    if (row.sender === null && row.text === null) continue; // LEFT JOIN miss
    if (!UA_SENDERS.has(row.sender)) continue;
    const n = normalizeText(row.text);
    if (!n) continue;
    cur._hashes.push(fnv1a32(n));
    if (cur._fpTexts.length < FINGERPRINT_MSGS) cur._fpTexts.push(n);
    // streaming 5-word shingles -> minhash signature
    const words = n.split(' ');
    if (!cur._pending) cur._pending = [];
    const pend = cur._pending;
    for (const w of words) {
      pend.push(w);
      cur.words++;
      if (pend.length === 5) {
        updateSignature(cur.sig, fnv1a32(pend.join(' ')));
        pend.shift();
      }
    }
  }
  finalize(cur);
  if (onProgress) onProgress({ phase: 'scan', current: total, total });
  return convs;
}

// ---------------------------------------------------------------------------
// Main run
// ---------------------------------------------------------------------------
function run({ db, onProgress, sampleSeed = 20261125, sampleSize = 30 }) {
  const t0 = Date.now();
  const log = (p) => { if (onProgress) onProgress(p); };

  ensureSchema(db);

  // Reset this stage's own annotations from any previous run.
  const resetTx = db.transaction(() => {
    db.prepare('DELETE FROM dedupe_groups').run();
    db.prepare('UPDATE conversations SET canonical_id = NULL, dup_reason = NULL WHERE canonical_id IS NOT NULL OR dup_reason IS NOT NULL').run();
  });
  resetTx();

  // ── Pass 1: scan ──────────────────────────────────────────────────────
  log({ phase: 'scan:start' });
  const convs = scanConversations(db, log);
  const ids = Array.from(convs.keys());
  const pairTouched = new Map(); // pairKey -> {aId, bId, type, score} (strongest tier wins)

  const addPair = (aId, bId, type, score) => {
    const key = aId < bId ? aId + '|' + bId : bId + '|' + aId;
    const prev = pairTouched.get(key);
    if (!prev || TIER_RANK[type] > TIER_RANK[prev.type] || (TIER_RANK[type] === TIER_RANK[prev.type] && score > prev.score)) {
      pairTouched.set(key, { aId: aId < bId ? aId : bId, bId: aId < bId ? bId : aId, type, score });
    }
  };

  // ── Tier 1: content_hash ──────────────────────────────────────────────
  log({ phase: 'tier1:content_hash' });
  const byHash = new Map();
  for (const c of convs.values()) {
    if (!c.contentHash) continue;
    let g = byHash.get(c.contentHash);
    if (!g) { g = []; byHash.set(c.contentHash, g); }
    g.push(c);
  }
  for (const g of byHash.values()) {
    if (g.length < 2) continue;
    const head = pickCanonical(g);
    for (const c of g) if (c !== head) addPair(head.id, c.id, 'content_hash', 1.0);
  }

  // ── Tier 2: fingerprint ───────────────────────────────────────────────
  log({ phase: 'tier2:fingerprint' });
  const byFp = new Map();
  for (const c of convs.values()) {
    if (!c.fingerprint) continue;
    let g = byFp.get(c.fingerprint);
    if (!g) { g = []; byFp.set(c.fingerprint, g); }
    g.push(c);
  }
  for (const g of byFp.values()) {
    if (g.length < 2) continue;
    const head = pickCanonical(g);
    for (const c of g) if (c !== head) addPair(head.id, c.id, 'fingerprint', 1.0);
  }

  // ── Blocking index: day x message_count bucket ────────────────────────
  log({ phase: 'blocking' });
  const NULL_DAY = '\u0000null';
  const cells = new Map(); // `${day}|${bucket}` -> [conv]
  for (const c of convs.values()) {
    if (c.hashes.length < 1) continue;
    const d = c.day || NULL_DAY;
    const key = d + '|' + msgBucket(c.messageCount);
    let list = cells.get(key);
    if (!list) { list = []; cells.set(key, list); }
    list.push(c);
  }

  const longIndexCache = new Map(); // convId -> Map hash -> [positions]
  function getLongerIndex(c) {
    let idx = longIndexCache.get(c.id);
    if (!idx) {
      idx = new Map();
      for (let p = 0; p < c.hashes.length; p++) {
        const h = c.hashes[p];
        let arr = idx.get(h);
        if (!arr) { arr = []; idx.set(h, arr); }
        arr.push(p);
      }
      if (longIndexCache.size > 4000) longIndexCache.clear();
      longIndexCache.set(c.id, idx);
    }
    return idx;
  }

  function subsetCandidate(c1, c2) {
    let shorter = c1.hashes.length <= c2.hashes.length ? c1 : c2;
    let longer = shorter === c1 ? c2 : c1;
    if (shorter.hashes.length < 2) return;
    if (longer.words < shorter.words * SUBSET_THRESHOLD) return;
    const frac = subsetContainment(shorter, longer, getLongerIndex(longer));
    if (frac > 0) addPair(shorter.id, longer.id, 'subset', frac);
  }

  // ── Tier 3: subset containment (blocked: day ±1 x bucket ±1) ─────────
  log({ phase: 'tier3:subset' });
  const byDay = new Map(); // day -> Map(bucket -> [conv])
  for (const [key, list] of cells) {
    const [day, b] = key.split('|');
    let dayMap = byDay.get(day);
    if (!dayMap) { dayMap = new Map(); byDay.set(day, dayMap); }
    const bucket = Number(b);
    let arr = dayMap.get(bucket);
    if (!arr) { arr = []; dayMap.set(bucket, arr); }
    arr.push(...list);
  }
  const dayNames = Array.from(byDay.keys()).sort();
  let subsetScanned = 0;
  for (const day of dayNames) {
    // unordered day pairs: (day, day) and (day, nextDay) — covers day ±1
    const dayPairList = [day];
    if (day !== NULL_DAY) {
      const idx = dayNames.indexOf(day) + 1;
      if (idx < dayNames.length && dayNames[idx] !== NULL_DAY) dayPairList.push(dayNames[idx]);
    }
    for (let di = 0; di < dayPairList.length; di++) {
      const mapA = byDay.get(day);
      const mapB = di === 0 ? mapA : byDay.get(dayPairList[di]);
      const sameDay = di === 0;
      const bA = Array.from(mapA.keys()).sort((x, y) => x - y);
      const bB = sameDay ? bA : Array.from(mapB.keys()).sort((x, y) => x - y);
      for (const b1 of bA) {
        for (const b2 of bB) {
          if (sameDay && b2 < b1) continue; // enforce unordered pairs
          const listA = mapA.get(b1);
          const listB = mapB.get(b2);
          if (!listB) continue;
          const sameList = sameDay && b1 === b2;
          for (let x = 0; x < listA.length; x++) {
            for (let y = sameList ? x + 1 : 0; y < listB.length; y++) {
              subsetScanned++;
              subsetCandidate(listA[x], listB[y]);
            }
          }
        }
      }
    }
  }
  longIndexCache.clear();
  log({ phase: 'tier3:done', subsetScanned });

  // ── Tier 4: near-dup via MinHash LSH + exact Jaccard verify ───────────
  log({ phase: 'tier4:near_dup' });
  const nearDupEligible = (c) => c.words >= NEARDUP_MIN_WORDS && !Number.isNaN(c.createdAtMs);
  const bandMap = new Map(); // bandKey -> [convId]
  const sigMap = new Map(); // exact-signature -> [conv] (hot-band fallback)
  for (const c of convs.values()) {
    if (!nearDupEligible(c)) continue;
    for (const k of bandKeys(c.sig)) {
      let arr = bandMap.get(k);
      if (!arr) { arr = []; bandMap.set(k, arr); }
      arr.push(c.id);
    }
    const sk = c.sig.join(',');
    let sarr = sigMap.get(sk);
    if (!sarr) { sarr = []; sigMap.set(sk, sarr); }
    sarr.push(c);
  }
  const addLshPair = (a, b) => lshPairSet.add(a.id < b.id ? a.id + '|' + b.id : b.id + '|' + a.id);
  const lshPairSet = new Set();
  for (const [key, arr] of bandMap) {
    if (arr.length < 2 || arr.length > 200) continue; // hot band = uninformative
    for (let x = 0; x < arr.length; x++) {
      for (let y = x + 1; y < arr.length; y++) {
        lshPairSet.add(arr[x] < arr[y] ? arr[x] + '|' + arr[y] : arr[y] + '|' + arr[x]);
      }
    }
  }
  bandMap.clear();
  // Identical-signature groups: catches big duplicate clusters whose bands
  // were skipped as hot (e.g. thousands of identical eval conversations).
  for (const sarr of sigMap.values()) {
    if (sarr.length < 2) continue;
    if (sarr.length <= 200) {
      for (let x = 0; x < sarr.length; x++) {
        for (let y = x + 1; y < sarr.length; y++) addLshPair(sarr[x], sarr[y]);
      }
    } else {
      // star: verify each member against the first, keep the pair set linear
      const star = sarr[0];
      for (let y = 1; y < sarr.length; y++) addLshPair(star, sarr[y]);
      log({ phase: 'tier4:large_sig_group', size: sarr.length, starId: star.id });
    }
  }

  // verify: |minhash estimate >= 0.7| -> day window -> exact Jaccard
  //                        -> aligned head agreement
  const msgCache = new Map(); // convId -> [normalized UA message texts]
  function getConvMsgs(id) {
    let arr = msgCache.get(id);
    if (arr === undefined) {
      const rows = db.prepare('SELECT sender, text FROM messages WHERE conversation_id = ? ORDER BY msg_index').all(id);
      arr = rows
        .filter((r) => UA_SENDERS.has(r.sender))
        .map((r) => normalizeText(r.text))
        .filter((x) => x);
      if (msgCache.size > 500) msgCache.clear();
      msgCache.set(id, arr);
    }
    return arr;
  }

  // Aligned head agreement: conversations with very different openings but a
  // huge shared boilerplate message can reach overall Jaccard >= 0.9 while
  // being different conversations. True re-exports agree on the opening
  // messages too. Require >= min(2, n) of the first n=min(3,len) aligned
  // messages to match with shingle Jaccard >= HEAD_JACCARD.
  const HEAD_JACCARD = 0.7;
  function headAgreement(msgsA, msgsB) {
    const n = Math.min(3, msgsA.length, msgsB.length);
    if (n === 0) return false;
    const need = Math.min(2, n);
    let hits = 0;
    for (let i = 0; i < n && hits < need; i++) {
      if (jaccard(shingleSet(msgsA[i]), shingleSet(msgsB[i])) >= HEAD_JACCARD) hits++;
    }
    return hits >= need;
  }

  let nearDupScanned = 0;
  for (const key of lshPairSet) {
    const [idA, idB] = key.split('|');
    const a = convs.get(idA);
    const b = convs.get(idB);
    if (!a || !b) continue;
    if (signatureJaccard(a.sig, b.sig) < 0.7) continue;
    if (Number.isNaN(a.createdAtMs) || Number.isNaN(b.createdAtMs)) continue;
    if (Math.abs(a.createdAtMs - b.createdAtMs) > NEARDUP_WINDOW_MS) continue;
    const wa = a.words, wb = b.words;
    if (wa < NEARDUP_MIN_WORDS || wb < NEARDUP_MIN_WORDS) continue;
    const ratio = wa <= wb ? wb / wa : wa / wb;
    if (ratio > 1 / NEARDUP_JACCARD + 0.15) continue;
    nearDupScanned++;
    const msgsA = getConvMsgs(idA);
    const msgsB = getConvMsgs(idB);
    const jac = jaccard(shingleSet(msgsA.join(' ')), shingleSet(msgsB.join(' ')));
    if (jac < NEARDUP_JACCARD) continue;
    if (!headAgreement(msgsA, msgsB)) continue;
    addPair(idA, idB, 'near_dup', jac);
  }
  lshPairSet.clear();
  msgCache.clear();
  log({ phase: 'tier4:done', nearDupScanned });

  // ── Union-find over matched pairs ─────────────────────────────────────
  log({ phase: 'grouping' });
  const parent = new Map();
  for (const id of ids) parent.set(id, id);
  const find = (x) => {
    let r = parent.get(x);
    while (r !== parent.get(r)) r = parent.get(r);
    return r;
  };
  const union = (x, y) => {
    const rx = find(x), ry = find(y);
    if (rx !== ry) parent.set(rx < ry ? rx : ry, rx < ry ? ry : rx);
  };
  for (const p of pairTouched.values()) union(p.aId, p.bId);

  const components = new Map(); // root -> [conv]
  for (const id of ids) {
    const r = find(id);
    let arr = components.get(r);
    if (!arr) { arr = []; components.set(r, arr); }
    arr.push(convs.get(id));
  }

  // strongest pair per member (for role/match_type annotation)
  const bestPairFor = new Map();
  for (const p of pairTouched.values()) {
    for (const id of [p.aId, p.bId]) {
      const prev = bestPairFor.get(id);
      if (!prev || TIER_RANK[p.type] > TIER_RANK[prev.type] || (TIER_RANK[p.type] === TIER_RANK[prev.type] && p.score > prev.score)) {
        bestPairFor.set(id, p);
      }
    }
  }

  // ── Build groups + report data ────────────────────────────────────────
  const tierPairCounts = { content_hash: 0, fingerprint: 0, subset: 0, near_dup: 0 };
  for (const p of pairTouched.values()) tierPairCounts[p.type]++;

  const groups = [];
  for (const members of components.values()) {
    const canonical = pickCanonical(members);
    const groupId = 'dg' + sha1(members.map((m) => m.id).sort().join(',')).slice(0, 12);
    const bestTier = members.reduce((acc, m) => {
      if (m === canonical) return acc;
      const p = bestPairFor.get(m.id);
      if (p && (!acc || TIER_RANK[p.type] > TIER_RANK[acc])) return p.type;
      return acc;
    }, null);

    const rows = [];
    for (const m of members) {
      let role = 'canonical';
      let matchType = null;
      let score = null;
      if (m !== canonical) {
        const p = bestPairFor.get(m.id);
        matchType = p ? p.type : 'fingerprint';
        score = p ? p.score : 1.0;
        role = matchType === 'subset' ? 'subset' : 'duplicate';
      }
      rows.push({
        id: m.id,
        title: m.title,
        source: m.source,
        createdAt: m.createdAt,
        importedAt: m.importedAt,
        messageCount: m.messageCount,
        uaMessages: m.hashes.length,
        model: m.model,
        filePath: m.filePath,
        role,
        matchType,
        score,
      });
    }

    // metadata union (recorded, never merged into text)
    const metaUnion = {
      titles: Array.from(new Set(members.map((m) => m.title))).slice(0, 10),
      sources: Array.from(new Set(members.map((m) => m.source))),
      models: Array.from(new Set(members.map((m) => m.model).filter(Boolean))).slice(0, 10),
      filePaths: Array.from(new Set(members.map((m) => m.filePath).filter(Boolean))).slice(0, 10),
      createdAtRange: [
        members.map((m) => m.createdAt).filter(Boolean).sort()[0] || null,
        members.map((m) => m.createdAt).filter(Boolean).sort().pop() || null,
      ],
      contentHashes: Array.from(new Set(members.map((m) => m.contentHash).filter(Boolean))).slice(0, 5),
    };

    groups.push({ groupId, canonicalId: canonical.id, bestTier, size: members.length, rows, metaUnion });
  }

  groups.sort((a, b) => b.size - a.size || a.groupId.localeCompare(b.groupId));

  // per-source-pair overlap matrix (canonical source x duplicate source)
  const overlap = new Map(); // `${canonSrc}\u0001${dupSrc}` -> count
  for (const g of groups) {
    const canonSrc = convs.get(g.canonicalId).source;
    for (const r of g.rows) {
      if (r.role === 'canonical') continue;
      const key = canonSrc + '\u0001' + r.source;
      overlap.set(key, (overlap.get(key) || 0) + 1);
    }
  }

  // borderline tier-4 matches (for human audit)
  const borderline = [];
  for (const p of pairTouched.values()) {
    if (p.type !== 'near_dup' || p.score >= 0.95) continue;
    const a = convs.get(p.aId), b = convs.get(p.bId);
    borderline.push({
      aId: a.id, aTitle: a.title, aSource: a.source, aCreated: a.createdAt,
      bId: b.id, bTitle: b.title, bSource: b.source, bCreated: b.createdAt,
      score: p.score,
    });
  }
  borderline.sort((x, y) => y.score - x.score);

  // random sample for human audit
  const multi = groups.filter((g) => g.size >= 2);
  const rand = mulberry32(sampleSeed);
  const shuffled = multi.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const sampled = shuffled.slice(0, sampleSize);

  const canonicalRows = groups.reduce((n, g) => n + g.rows.filter((r) => r.role === 'canonical').length, 0);
  const dupRows = groups.reduce((n, g) => n + g.rows.filter((r) => r.role === 'duplicate').length, 0);
  const subsetRows = groups.reduce((n, g) => n + g.rows.filter((r) => r.role === 'subset').length, 0);

  const stats = {
    totalRows: ids.length,
    uniqueGroups: groups.length,
    canonicalRows,
    duplicateRows: dupRows,
    subsetRows,
    singletonGroups: groups.length - multi.length,
    multiGroups: multi.length,
    tierPairCounts,
    groupsByBestTier: groups.reduce((acc, g) => {
      if (g.size >= 2) acc[g.bestTier || 'unknown'] = (acc[g.bestTier || 'unknown'] || 0) + 1;
      return acc;
    }, {}),
    matchedPairs: pairTouched.size,
    subsetScanned,
    nearDupScanned,
    elapsedMs: Date.now() - t0,
  };

  // ── Write annotations (single transaction; rows never deleted) ────────
  log({ phase: 'write' });
  const insertGroup = db.prepare(
    'INSERT INTO dedupe_groups (group_id, conversation_id, role, match_type, score) VALUES (?, ?, ?, ?, ?)'
  );
  const updateConv = db.prepare('UPDATE conversations SET canonical_id = ?, dup_reason = ? WHERE id = ?');
  const writeTx = db.transaction(() => {
    for (const g of groups) {
      for (const r of g.rows) {
        insertGroup.run(
          g.groupId,
          r.id,
          r.role,
          r.role === 'canonical' ? null : r.matchType,
          r.role === 'canonical' ? null : r.score
        );
        if (r.role !== 'canonical') {
          updateConv.run(g.canonicalId, `${r.matchType}:score=${r.score.toFixed(4)}`, r.id);
        }
      }
    }
  });
  writeTx();

  log({ phase: 'done', stats });
  return { stats, groups, overlap, borderline, sampled };
}

// ---------------------------------------------------------------------------
// Report writer
// ---------------------------------------------------------------------------
function writeReport(result, reportPath, dbPath) {
  const { stats, groups, overlap, borderline, sampled } = result;
  const lines = [];
  const push = (s) => lines.push(s);

  push('# ConvoLens Cross-Source Dedupe Report');
  push('');
  push(`- Generated: ${new Date().toISOString()}`);
  push(`- Database: \`${dbPath}\``);
  push('- Mode: **non-destructive** — rows are annotated (`conversations.canonical_id`, `conversations.dup_reason`, `dedupe_groups`); nothing is deleted or merged. `messages` is read-only.');
  push('');
  push('## Summary');
  push('');
  push(`- Conversation rows scanned: **${stats.totalRows}**`);
  push(`- Unique conversations (dedupe groups): **${stats.uniqueGroups}** (canonical rows: ${stats.canonicalRows})`);
  push(`- Duplicate rows: **${stats.duplicateRows}**, subset (truncated) rows: **${stats.subsetRows}**`);
  push(`- Groups with 2+ members: ${stats.multiGroups}; singletons: ${stats.singletonGroups}`);
  push(`- Matched pairs: ${stats.matchedPairs} — by tier: content_hash ${stats.tierPairCounts.content_hash}, fingerprint ${stats.tierPairCounts.fingerprint}, subset ${stats.tierPairCounts.subset}, near_dup ${stats.tierPairCounts.near_dup}`);
  push(`- Multi-member groups by best tier: ${Object.entries(stats.groupsByBestTier).map(([k, v]) => `${k} ${v}`).join(', ') || 'n/a'}`);
  push(`- Candidate scans: subset pairs ${stats.subsetScanned}, near-dup verifications ${stats.nearDupScanned}; elapsed ${(stats.elapsedMs / 1000).toFixed(1)}s`);
  push('');
  push('## Groups per tier');
  push('');
  push('| Tier | Matched pairs | Multi-member groups (best tier) |');
  push('|------|--------------:|--------------------------------:|');
  for (const t of MATCH_TIERS) {
    push(`| ${t} | ${stats.tierPairCounts[t]} | ${stats.groupsByBestTier[t] || 0} |`);
  }
  push('');

  // Overlap matrix
  const srcSet = new Set();
  for (const key of overlap.keys()) {
    const [a, b] = key.split('\u0001');
    srcSet.add(a); srcSet.add(b);
  }
  const srcs = Array.from(srcSet).sort();
  const cell = (a, b) => overlap.get(a + '\u0001' + b) || 0;
  push('## Source-pair overlap matrix');
  push('');
  push('Rows = canonical source, columns = duplicate source (where the duplicate row came from).');
  push('');
  push('| canonical \\ dup | ' + srcs.join(' | ') + ' |');
  push('|---' + srcs.map(() => '---:').join('|') + '|');
  for (const a of srcs) {
    push(`| **${a}** | ` + srcs.map((b) => cell(a, b) || '·').join(' | ') + ' |');
  }
  push('');

  push(`## Sampled groups for human audit (${sampled.length} random, seed-stable)`);
  push('');
  for (const g of sampled) {
    push(`### ${g.groupId} — ${g.size} rows (tier: ${g.bestTier})`);
    for (const r of g.rows) {
      push(`- \`${r.id}\` [${r.role}${r.matchType ? '/' + r.matchType : ''}${r.score != null ? ' ' + r.score.toFixed(3) : ''}] src=${r.source} msgs=${r.messageCount} — "${r.title}"`);
    }
    push(`- metadata union: titles=${g.metaUnion.titles.length}, sources=[${g.metaUnion.sources.join(', ')}], created ${g.metaUnion.createdAtRange[0]} → ${g.metaUnion.createdAtRange[1]}`);
    push('');
  }

  push(`## Borderline tier-4 matches (Jaccard in [0.90, 0.95)) — ${borderline.length} found${borderline.length > 300 ? ', showing 300' : ''}`);
  push('');
  if (borderline.length === 0) push('None.');
  for (const b of borderline.slice(0, 300)) {
    push(`- j=${b.score.toFixed(4)} — A \`${b.aId}\` [${b.aSource}, ${b.aCreated}] "${b.aTitle}" ↔ B \`${b.bId}\` [${b.bSource}, ${b.bCreated}] "${b.bTitle}"`);
  }
  push('');

  push('## Appendix: all multi-member groups (one line each)');
  push('');
  const cap = 5000;
  const multi = groups.filter((g) => g.size >= 2);
  for (const g of multi.slice(0, cap)) {
    const canon = g.rows.find((r) => r.role === 'canonical');
    push(`- ${g.groupId} (${g.size}) tier=${g.bestTier} — canon \`${canon.id}\` [${canon.source}, ${canon.messageCount} msgs] "${canon.title}" + ${g.size - 1} dup/subset`);
  }
  if (multi.length > cap) push(`- … ${multi.length - cap} more groups omitted`);
  push('');

  require('fs').writeFileSync(reportPath, lines.join('\n'), 'utf8');
  return reportPath;
}

module.exports = {
  name: 'cross_source_dedupe',
  label: 'Cross-Source Dedupe (non-destructive)',
  run,
  ensureSchema,
  writeReport,
  normalizeText,
  fingerprintOf,
  shingleSet,
  jaccard,
  signatureJaccard,
  subsetContainment,
  pickCanonical,
  sourceRank,
  mulberry32,
  // exported for testing / tuning
  SOURCE_RANK,
  TIER_RANK,
  MATCH_TIERS,
  MH_N,
  MH_BANDS,
  MH_ROWS,
};
