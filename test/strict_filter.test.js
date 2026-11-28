'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { isRealChat } = require('../lib/importer');

const msg = (sender, text) => ({ sender, text });

test('real chat: person + assistant', () => {
  assert.strictEqual(isRealChat({ messages: [msg('human', 'hi'), msg('assistant', 'hello')] }), true);
  assert.strictEqual(isRealChat({ messages: [msg('user', 'hi'), msg('model', 'hello')] }), true);
});

test('single blob (a note saved whole) is not a chat', () => {
  assert.strictEqual(isRealChat({ messages: [msg('assistant', '# README\nlots of text')] }), false);
  assert.strictEqual(isRealChat({ messages: [msg('human', 'just a note')] }), false);
});

test('only one side, even with many messages, is not a chat', () => {
  assert.strictEqual(isRealChat({ messages: [msg('human', 'a'), msg('human', 'b'), msg('system', 'c')] }), false);
});

test('empty or whitespace text does not count', () => {
  assert.strictEqual(isRealChat({ messages: [msg('human', '   '), msg('assistant', 'x')] }), false);
  assert.strictEqual(isRealChat({ messages: [msg('human', 'q'), msg('assistant', null)] }), false);
});

test('malformed input is rejected, never throws', () => {
  for (const bad of [null, undefined, {}, { messages: null }, { messages: [null, 5] }]) {
    assert.strictEqual(isRealChat(bad), false);
  }
});
