#!/usr/bin/env node
'use strict';

// ---------------------------------------------------------------------------
// import-cli.js — headless ConvoLens importer.
//
// Imports many chat files into a ConvoLens SQLite DB without the GUI, with
// NO AI calls by default.
//
// Usage:
//   ELECTRON_RUN_AS_NODE=1 npx electron scripts/import-cli.js --db <path> \
//     --list <files.tsv> [--dry-run] [--ai] [--report <out.json>] \
//     [--create] [--live-i-am-sure]
//
// --list is a TSV, one row per file: "path<TAB>format". Format is one of the
// harvest formats: claude-code-jsonl, chatgpt-export, chat-json, transcript,
// chat-html, sqlite-chat-db, leveldb-chat, opencode, codex-jsonl, gemini-cli,
// hermes, generic-jsonl, jsonl-chat, anthropic-export, librechat, openwebui,
// grok-export. Any other value is treated as unknown and skipped.
// Relative paths are resolved against the current working directory.
//
// Routing goes through lib/importer.js, which calls the existing
// deterministic parsers (lib/source-adapters.js, lib/parsers.js). Unknown or
// unparseable files are skipped and recorded — never guessed. --ai (off by
// default) enables the ImportAgent fallback for files without a
// deterministic parser; its structure mapping cache is keyed per structure
// signature so it never bleeds across different file structures.
//
// Safety:
//   - refuses the live ConvoLens DB (~/.config/ConvoLens/convo-lens.db) and
//     anything under /home/user/RAID/Artificial-Intelligence/
//     ConvoLens/ unless --live-i-am-sure is passed (exit code 2);
//   - never deletes rows, never modifies source files;
//   - idempotent + resumable: file path + sha256 recorded in the
//     import_files table; files already imported with the same hash are
//     skipped (errored files are retried on the next run).
//
// NOTE: better-sqlite3 in this repo is electron-rebuild'd to the Electron
// ABI, so plain `node` cannot load it. Run through Electron's Node runtime:
//   ELECTRON_RUN_AS_NODE=1 npx electron scripts/import-cli.js ...
// (same pattern as scripts/run-dedupe.js)
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const importer = require('../lib/importer');

// sha256 over file content, streamed (never loads the file into memory).
function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (d) => hash.update(d));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db') args.db = argv[++i];
    else if (a === '--list') args.list = argv[++i];
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--strict') args.strict = true;
    else if (a === '--ai') args.ai = true;
    else if (a === '--report') args.report = argv[++i];
    else if (a === '--create') args.create = true;
    else if (a === '--live-i-am-sure') args.liveIAmSure = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else {
      process.stderr.write(`[import-cli] unknown argument: ${a}\n`);
      args.help = true;
      args.badArg = true;
    }
  }
  return args;
}

function printHelp() {
  process.stdout.write(`import-cli — headless ConvoLens importer (no AI by default)

Usage:
  ELECTRON_RUN_AS_NODE=1 npx electron scripts/import-cli.js --db <path> \\
    --list <files.tsv> [--dry-run] [--ai] [--report <out.json>] \\
    [--create] [--live-i-am-sure]

Options:
  --db <path>        ConvoLens SQLite DB (refused if it is the live DB; use a copy)
  --list <files.tsv> TSV, one row per file: "path<TAB>format"
  --dry-run          Parse and report only — write nothing
  --ai               Enable ImportAgent fallback for files without a
                     deterministic parser (makes AI API calls!)
  --report <path>    Write a JSON report
  --create           Create the DB if it does not exist (default: refuse)
  --strict          Keep only conversations with both a person and an assistant message
  --live-i-am-sure   Override the live-DB refusal (you almost never want this)
  --help             This text

Formats: claude-code-jsonl chatgpt-export chat-json transcript chat-html
sqlite-chat-db leveldb-chat opencode codex-jsonl gemini-cli hermes
generic-jsonl jsonl-chat anthropic-export librechat openwebui grok-export
(anything else: treated as unknown, skipped unless --ai)
`);
}

// Parse the --list TSV: "path<TAB>format" per row.
function readList(listPath) {
  const raw = fs.readFileSync(listPath, 'utf-8');
  const rows = [];
  for (const line of raw.split('\n')) {
    const trimmedEnd = line.replace(/\r$/, '');
    if (!trimmedEnd.trim()) continue;
    const tab = trimmedEnd.indexOf('\t');
    if (tab === -1) {
      rows.push({ raw: trimmedEnd, path: null, format: null, malformed: true });
      continue;
    }
    const rawPath = trimmedEnd.slice(0, tab).trim();
    const format = (trimmedEnd.slice(tab + 1).trim().toLowerCase() || 'unknown');
    if (!rawPath) {
      rows.push({ raw: trimmedEnd, path: null, format, malformed: true });
      continue;
    }
    rows.push({ raw: trimmedEnd, path: path.resolve(rawPath), format, malformed: false });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Core run — exported for tests. Returns the report object; throws
// Error({code: 'LIVE_DB_REFUSAL'}) on live-DB refusal.
// ---------------------------------------------------------------------------
async function runImport(opts) {
  if (!opts.db) throw new Error('missing --db');
  if (!opts.list) throw new Error('missing --list');

  // ── Safety: live-DB refusal happens before anything is opened ──────────
  const refusal = importer.liveDbRefusal(opts.db);
  if (refusal && !opts.liveIAmSure) {
    const err = new Error(refusal);
    err.code = 'LIVE_DB_REFUSAL';
    throw err;
  }

  const dryRun = !!opts.dryRun;
  const strict = !!opts.strict;
  const dbExists = fs.existsSync(opts.db);
  if (!dbExists && !opts.create) {
    throw new Error(`DB not found: ${opts.db} (pass --create to make a new one)`);
  }

  const started = Date.now();
  const ConvoLensDB = require('../lib/database');
  const db = new ConvoLensDB(opts.db);
  const rawDb = db.rawDb;

  // ── AI fallback agent (only with --ai; reused across files, cache keyed
  //    per structure signature inside ImportAgent) ─────────────────────────
  let aiAgent = null;
  if (opts.ai) {
    const ImportAgent = require('../lib/import-agent');
    const AIClient = require('../lib/ai-client');
    aiAgent = new ImportAgent(db, new AIClient(), {});
  }

  // ── Resume state (never in dry-run — that must write nothing) ──────────
  if (!dryRun) {
    importer.ensureImportFilesTable(rawDb);
  }

  // ── List rows, deduped by resolved path ────────────────────────────────
  const rows = readList(opts.list);
  const seen = new Set();
  const files = [];
  const errors = [];
  const skipped = [];

  let auditImportId = null;
  try {
    auditImportId = db.startImport('import-cli', opts.list);
  } catch (_) {}

  // Per-format counters
  const perFormat = new Map();
  const fmtStats = (fmt) => {
    let s = perFormat.get(fmt);
    if (!s) {
      s = {
        files: 0, ok: 0, skipped: 0, errored: 0, alreadyImported: 0,
        conversationsInserted: 0, conversationsDuplicate: 0, messages: 0,
      };
      perFormat.set(fmt, s);
    }
    return s;
  };

  const totals = {
    files: 0, ok: 0, skipped: 0, errored: 0, alreadyImported: 0,
  };
  const conversations = { inserted: 0, updated: 0, duplicate: 0 };
  let messages = 0;

  let filesProcessed = 0;

  for (const row of rows) {
    totals.files++;

    if (row.malformed || !row.path) {
      totals.errored++;
      filesProcessed++;
      errors.push({
        path: row.raw, format: row.format || 'unknown',
        reason: 'malformed list row (expected "path<TAB>format")',
      });
      continue;
    }
    if (seen.has(row.path)) {
      totals.skipped++;
      filesProcessed++;
      skipped.push({ path: row.path, format: row.format, reason: 'duplicate list row' });
      continue;
    }
    seen.add(row.path);
    const s = fmtStats(row.format);
    s.files++;

    let stat;
    try {
      stat = fs.statSync(row.path);
      if (!stat.isFile()) {
        throw new Error('not a regular file');
      }
    } catch (err) {
      totals.errored++;
      s.errored++;
      errors.push({
        path: row.path,
        format: row.format,
        reason: err.code === 'ENOENT' ? 'file not found: ' + row.path : err.message,
      });
      filesProcessed++;
      continue;
    }

    // Resume: same path + same sha256 and previously ok → skip.
    let sha = '';
    try {
      sha = await sha256File(row.path);
    } catch (err) {
      totals.errored++;
      s.errored++;
      errors.push({ path: row.path, format: row.format, reason: 'failed to hash: ' + err.message });
      filesProcessed++;
      continue;
    }
    if (!dryRun) {
      const prev = importer.getImportFile(rawDb, row.path);
      if (prev && prev.status === 'ok' && prev.sha256 === sha) {
        totals.skipped++;
        totals.alreadyImported++;
        s.skipped++;
        s.alreadyImported++;
        skipped.push({ path: row.path, format: row.format, reason: 'already imported (sha256 match)' });
        filesProcessed++;
        continue;
      }
    }

    // Route to the deterministic parser for this format.
    const parsed = await importer.parseHarvestFile(row.format, row.path, {
      aiAgent,
      maxBytes: importer.WHOLE_FILE_LIMIT,
    });

    if (parsed.error) {
      totals.errored++;
      s.errored++;
      errors.push({ path: row.path, format: row.format, reason: parsed.error });
      if (!dryRun) {
        importer.recordImportFile(rawDb, {
          file_path: row.path, sha256: sha, format: row.format,
          status: 'error', conversations: 0, messages: 0, error: parsed.error,
        });
      }
      filesProcessed++;
      continue;
    }

    if (parsed.skipped) {
      totals.skipped++;
      s.skipped++;
      skipped.push({ path: row.path, format: row.format, reason: parsed.skipped });
      filesProcessed++;
      continue;
    }

    if (strict) {
      const before = parsed.conversations.length;
      parsed.conversations = parsed.conversations.filter(importer.isRealChat);
      if (parsed.conversations.length === 0) {
        totals.skipped++;
        s.skipped++;
        skipped.push({ path: row.path, format: row.format,
          reason: 'strict: no conversation with both person and assistant messages (' + before + ' parsed)' });
        filesProcessed++;
        continue;
      }
    }

    // ── Insert (or count, in dry-run) ────────────────────────────────────
    if (dryRun) {
      // Read-only twin of insertConversation's checks — writes nothing.
      for (const conv of parsed.conversations) {
        try {
          const would = db.wouldInsert(conv);
          if (would.insert) {
            conversations.inserted++;
            s.conversationsInserted++;
            const n = Array.isArray(conv.messages) ? conv.messages.length : 0;
            messages += n;
            s.messages += n;
          } else {
            conversations.duplicate++;
            s.conversationsDuplicate++;
          }
        } catch (err) {
          totals.errored++;
          s.errored++;
          errors.push({
            path: row.path, format: row.format,
            reason: ((conv && conv.title) || 'Untitled') + ': ' + err.message,
          });
        }
      }
      totals.ok++;
      s.ok++;
      filesProcessed++;
    } else {
      // One transaction per file: conversations + import_files row commit or
      // roll back together, so an interrupted run resumes cleanly.
      const commit = rawDb.transaction(() => {
        const res = importer.insertConversations(db, parsed.conversations, { filePath: row.path });
        importer.recordImportFile(rawDb, {
          file_path: row.path,
          sha256: sha,
          format: row.format,
          status: res.errors > 0 ? 'partial' : 'ok',
          conversations: res.inserted,
          messages: res.messages,
          error: res.errors > 0 ? res.errorDetails.join('; ') : null,
        });
        return res;
      });

      let res;
      try {
        res = commit();
      } catch (err) {
        totals.errored++;
        s.errored++;
        errors.push({ path: row.path, format: row.format, reason: 'transaction failed: ' + err.message });
        filesProcessed++;
        continue;
      }

      conversations.inserted += res.inserted;
      conversations.duplicate += res.duplicates;
      messages += res.messages;
      s.conversationsInserted += res.inserted;
      s.conversationsDuplicate += res.duplicates;
      s.messages += res.messages;
      totals.ok++;
      s.ok++;
      filesProcessed++;

      if (res.errors > 0) {
        totals.errored += res.errors;
        s.errored += res.errors;
        for (const detail of res.errorDetails) {
          errors.push({ path: row.path, format: row.format, reason: detail });
        }
      }
    }

    // Progress line to stderr every 500 files.
    if (filesProcessed % 500 === 0) {
      process.stderr.write(
        `[import-cli] ${filesProcessed}/${rows.length} files: ok=${totals.ok} skipped=${totals.skipped} ` +
        `errors=${totals.errored} inserted=${conversations.inserted} duplicate=${conversations.duplicate}\n`
      );
    }
  }

  if (aiAgent) aiAgent.clearMappingCache();

  if (auditImportId) {
    try {
      db.completeImport(auditImportId, {
        status: totals.errored > 0 && conversations.inserted === 0 ? 'failed' : 'completed',
        conversationCount: conversations.inserted,
        messageCount: messages,
        errorMessage: errors.length > 0 ? errors.map((e) => e.path + ': ' + e.reason).join('; ') : null,
      });
    } catch (_) {}
  }
  db.close();

  const report = {
    tool: 'import-cli',
    generatedAt: new Date().toISOString(),
    db: path.resolve(opts.db),
    list: path.resolve(opts.list),
    dryRun,
    ai: !!opts.ai,
    totals,
    conversations,
    messages,
    perFormat: Object.fromEntries(perFormat),
    skipped,
    errors,
    durationMs: Date.now() - started,
  };

  if (opts.report) {
    fs.writeFileSync(opts.report, JSON.stringify(report, null, 2) + '\n');
  }

  return report;
}

function summaryLine(report) {
  const parts = [
    'import-cli:',
    `files=${report.totals.files}`,
    `ok=${report.totals.ok}`,
    `skipped=${report.totals.skipped}`,
    `errors=${report.totals.errored}`,
    `already-imported=${report.totals.alreadyImported}`,
    `inserted=${report.conversations.inserted}`,
    `duplicate=${report.conversations.duplicate}`,
    `messages=${report.messages}`,
    `duration=${(report.durationMs / 1000).toFixed(1)}s`,
  ];
  if (report.dryRun) parts.push('(dry-run)');
  return parts.join(' ');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.db || !opts.list) {
    printHelp();
    process.exitCode = opts.badArg || (!opts.help && (!opts.db || !opts.list)) ? 1 : 0;
    return;
  }
  try {
    const report = await runImport(opts);
    process.stdout.write(summaryLine(report) + '\n');
  } catch (err) {
    process.stderr.write(`[import-cli] ${err.message}\n`);
    process.exitCode = err.code === 'LIVE_DB_REFUSAL' ? 2 : 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { runImport, summaryLine, parseArgs, readList, sha256File };
