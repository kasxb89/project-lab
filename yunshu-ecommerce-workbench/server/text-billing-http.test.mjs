import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';

test('真实HTTP报价与积分预占链使用受控文字响应结算；无资金不触发provider POST', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-text-http-'));
  let submissions = 0;
  const app = await createApp({ dataDir: directory, providerMode: 'live', stepMs: 0, ossArtifactBridge: null,
    providerConfig: { textKey: 'fixture-only-not-real', textBaseUrl: 'https://api.deepseek.com', textModel: 'deepseek-flash', analysisMaxOutputTokens: 256,
      commerce: { billing: { enabled: true, creditsPerCny: 1000, prices: [] }, redeemCodes: [{ id: 'fixture', codeHash: createHash('sha256').update('HTTP-TEXT-TEST').digest('hex'), credits: 100, days: 30 }] } },
    fetchImpl: async (address, init) => {
      assert.equal(address, 'https://api.deepseek.com/chat/completions'); assert.equal(init.method, 'POST'); submissions++;
      const body = JSON.parse(init.body); assert.equal(body.model, 'deepseek-flash'); assert.equal(body.max_tokens, 256);
      return new Response(JSON.stringify({ id: 'controlled-text-only', model: 'deepseek-flash', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '这是受控的文字结果。' } }], usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80, completion_tokens: 50, total_tokens: 150 } }), { headers: { 'content-type': 'application/json' } });
    } });
  const address = await app.listen(0), base = `http://127.0.0.1:${address.port}`;
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const call = async (path, body, expected = 200) => {
    const result = await fetch(base + '/api' + path, { ...(body ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });
    const value = await result.json(); assert.equal(result.status, expected, JSON.stringify(value)); return value;
  };
  const input = { tool: 'chat', prompt: '写一句产品介绍。', assetIds: [], settings: {} };
  const emptyQuote = await call('/creative/quote', input); assert.equal(emptyQuote.pricing.kind, 'text'); assert.equal(emptyQuote.sufficientBalance, false);
  assert.equal((await call('/creative/jobs', { ...input, quoteFingerprint: emptyQuote.fingerprint }, 402)).code, 'INSUFFICIENT_CREDITS'); assert.equal(submissions, 0);
  await call('/account/redeem', { code: 'HTTP-TEXT-TEST' });
  const quote = await call('/creative/quote', input); assert.equal(quote.pricing.markupRmb, 0);
  const created = await call('/creative/jobs', { ...input, quoteFingerprint: quote.fingerprint }, 202);
  let final;
  for (let attempt = 0; attempt < 300; attempt++) { final = await call('/creative/jobs/' + created.id); if (!['queued', 'running'].includes(final.status)) break; await delay(5); }
  assert.equal(final.status, 'succeeded', JSON.stringify(final)); assert.equal(submissions, 1); assert.equal(final.billing.status, 'settled');
  assert.ok([0.29, 0.57].includes(final.billing.actualCredits)); assert.equal(final.billing.pricing.markupRmb, 0);
  const summary = await call('/account/summary'); assert.equal(summary.balance, 100 - final.billing.actualCredits);
  assert.equal(summary.creditsPerCny, 1000); assert.equal(summary.billingEnabled, true);
});
