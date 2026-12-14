import { test } from 'node:test';
import assert from 'node:assert/strict';
import { automaticDraftAllowed, messageKey } from './drafts.mjs';

const sample = { body:'明天上午可以沟通吗？', source_kind:'conversation', sources:[],
  status:'draft', auto_send_allowed:true, expires_at:'2099-01-01T00:00:00Z' };

test('fresh draft and context identity', () => {
  assert.ok(automaticDraftAllowed(sample));
  assert.notEqual(messageKey('a','b','c'), messageKey('a','b','d'));
});
test('text or metadata that needs attention', () => {
  for (const change of [
    { body:'' }, { body:'保证录用。' }, { body:'请核对薪资。' }, { body:'我还没确认。' },
    { needs_human:true }, { expires_at:'2000-01-01' }, { source_kind:'faq' }
  ]) assert.equal(automaticDraftAllowed({...sample, ...change}), false);
});
