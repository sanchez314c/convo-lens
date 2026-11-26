#!/usr/bin/env node
'use strict';

// ---------------------------------------------------------------------------
// run-dedupe.js — CLI for the non-destructive cross-source dedupe stage.
//
// Usage:
//   ELECTRON_RUN_AS_NODE=1 npx electron scripts/run-dedupe.js --db <path> \
//       [--report <path>] [--quiet]
//
// NOTE: better-sqlite3 in this repo is electron-rebuild'd to the Electron
// ABI, so plain `node` usually cannot load it. Run through Electron's Node
// runtime: ELECTRON_RUN_AS_NODE=1 npx electron scripts/run-dedupe.js ...
//
// The stage never deletes rows and reads `messages` read-only. It writes:
//   - conversations.canonical_id / dup_reason columns (annotations)
//   - dedupe_groups table
//   - a markdown report (default: <db dir>/DEDUPE-REPORT.md)
// ---------------------------------------------------------------------------

const path = require('path');
const fs = require('fs');

function parseArgs(argv) {
  const args = { quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db') args.db = argv[++i];
    else if (a === '--report') args.report = argv[++i];
    else if (a === '--quiet' || a === '-q') args.quiet = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else {
      console.error(`Unknown argument: ${a}`);
      args.help = true;
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.db) {
    console.error('Usage: ELECTRON_RUN_AS_NODE=1 npx electron scripts/run-dedupe.js --db <path> [--report <path>] [--quiet]');
    process.exit(args.help ? 0 : 1);
  }
  if (!fs.existsSync(args.db)) {
    console.error(`DB not found: ${args.db}`);
    process.exit(1);
  }
  // UNREVIEWED stage: hard-refuse the live archive until it has been reviewed.
  const LIVE_DIR = '/home/user/RAID/Artificial-Intelligence/ConvoLens';
  if (fs.realpathSync(args.db).startsWith(LIVE_DIR + path.sep) && process.env.CONVOLENS_DEDUPE_ALLOW_LIVE !== '1') {
    console.error(`Refusing to run against the live ConvoLens DB (${args.db}). Use a copy.`);
    process.exit(2);
  }

  let Database;
  try {
    // eslint-disable-next-line global-require
    Database = require('better-sqlite3');
  } catch (err) {
    console.error('Failed to load better-sqlite3 (ABI mismatch?).');
    console.error('Run via Electron\'s Node runtime:');
    console.error('  ELECTRON_RUN_AS_NODE=1 npx electron scripts/run-dedupe.js --db <path>');
    process.exit(1);
  }

  const stage = require(path.join(__dirname, '..', 'lib', 'stages', 'cross_source_dedupe.js'));

  const db = new Database(args.db); // read-write: the stage annotates the DB
  db.pragma('busy_timeout = 5000');

  const reportPath = args.report || path.join(path.dirname(args.db), 'DEDUPE-REPORT.md');

  const onProgress = args.quiet
    ? null
    : (p) => {
        if (p.phase === 'done') return;
        console.error(`[dedupe] ${p.phase}${p.current != null ? ` ${p.current}/${p.total ?? '?'}` : ''}`);
      };

  console.error(`[dedupe] stage: ${stage.label}`);
  console.error(`[dedupe] db: ${args.db}`);
  const result = stage.run({ db, onProgress });
  stage.writeReport(result, reportPath, args.db);
  db.close();

  const s = result.stats;
  console.log(`[dedupe] rows=${s.totalRows} unique=${s.uniqueGroups} duplicates=${s.duplicateRows} subsets=${s.subsetRows}`);
  console.log(`[dedupe] pairs by tier: content_hash=${s.tierPairCounts.content_hash} fingerprint=${s.tierPairCounts.fingerprint} subset=${s.tierPairCounts.subset} near_dup=${s.tierPairCounts.near_dup}`);
  console.log(`[dedupe] elapsed=${(s.elapsedMs / 1000).toFixed(1)}s`);
  console.log(`[dedupe] report: ${reportPath}`);
}

main();
