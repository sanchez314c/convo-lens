'use strict';

// Tests for lib/database.js fixes. Run with Electron's Node runtime:
//   ELECTRON_RUN_AS_NODE=1 npx electron --test test/*.test.js

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ConvoLensDB = require('../lib/database');

function tmpDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convolens-db-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new ConvoLensDB(path.join(dir, 'test.db'));
  t.after(() => { try { db.close(); } catch (_) {} });
  return db;
}

function conv(id, texts, title) {
  return {
    id,
    title: title || id,
    source: 'test',
    createTime: '2026-01-01T00:00:00Z',
    messages: texts.map((text, i) => ({ text, sender: i % 2 ? 'assistant' : 'human' })),
  };
}

async function ready(db) {
  // FTS setup may run async; wait for the tables to exist.
  for (let i = 0; i < 50; i++) {
    const r = db._db.prepare("SELECT 1 FROM sqlite_master WHERE name='messages_fts'").get();
    if (r) return;
    await new Promise((res) => setTimeout(res, 20));
  }
}

test('empty-text conversations are not collapsed as hash duplicates', async (t) => {
  const db = tmpDb(t);
  await ready(db);
  const a = db.insertConversation(conv('a', ['', '']));
  const b = db.insertConversation(conv('b', ['']));
  assert.equal(a.inserted, true);
  assert.equal(b.inserted, true);
});

test('identical non-empty conversations are still deduped by hash', async (t) => {
  const db = tmpDb(t);
  await ready(db);
  assert.equal(db.insertConversation(conv('a', ['hello', 'world'])).inserted, true);
  const dup = db.insertConversation(conv('b', ['hello', 'world']));
  assert.equal(dup.inserted, false);
  assert.equal(dup.duplicateOf, 'a');
});

test('search caps matched rows in SQL and reports capped', async (t) => {
  const db = tmpDb(t);
  await ready(db);
  for (let i = 0; i < 30; i++) {
    db.insertConversation(conv(`c${i}`, [`needle number ${i}`, `answer ${i} needle`]));
  }
  const full = db.search('needle', { limit: 100 });
  assert.equal(full.total, 30);
  assert.equal(full.capped, false);
  const capped = db.search('needle', { limit: 100, rowCap: 10 });
  assert.equal(capped.capped, true);
  assert.ok(capped.total <= 10);
});

test('search snippets keep raw HTML (renderer must escape)', async (t) => {
  const db = tmpDb(t);
  await ready(db);
  db.insertConversation(conv('x', ['payload <img src=x onerror=alert(1)> needle']));
  const r = db.search('needle');
  assert.equal(r.results.length, 1);
  const snip = r.results[0].snippets[0].text;
  assert.match(snip, /<mark>needle<\/mark>/);
});
