'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ConvoLensDB = require('../lib/database');

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-msgid-'));
  return { db: new ConvoLensDB(path.join(dir, 'x.db')), dir };
}
const conv = (id, title, msgs) => ({ id, title, source: 'chatgpt', messages: msgs });

test('same message id in two different conversations: both are stored', () => {
  const { db, dir } = freshDb();
  const a = db.insertConversation(conv('c1', 'A', [
    { id: 'm1', sender: 'human', text: 'shared question' },
    { id: 'm2', sender: 'assistant', text: 'answer one' }]));
  const b = db.insertConversation(conv('c2', 'B', [
    { id: 'm1', sender: 'human', text: 'shared question' },
    { id: 'm3', sender: 'assistant', text: 'a different answer' }]));
  assert.strictEqual(a.inserted, true);
  assert.strictEqual(b.inserted, true);
  const texts = db._db.prepare('SELECT text FROM messages WHERE conversation_id = ? ORDER BY msg_index').all('c2').map((r) => r.text);
  assert.deepStrictEqual(texts, ['shared question', 'a different answer']);
  db.close && db.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('repeated id inside one conversation does not abort it', () => {
  const { db, dir } = freshDb();
  const r = db.insertConversation(conv('c3', 'C', [
    { id: 'dup', sender: 'human', text: 'q' },
    { id: 'dup', sender: 'assistant', text: 'a' }]));
  assert.strictEqual(r.inserted, true);
  assert.strictEqual(db._db.prepare('SELECT count(*) n FROM messages WHERE conversation_id = ?').get('c3').n, 2);
  db.close && db.close(); fs.rmSync(dir, { recursive: true, force: true });
});
