import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.mjs';
import { withContext } from './tenant-context.mjs';
import { createCommerce } from './commerce.mjs';

const startedAtMs = Date.parse('2026-10-27T01:15:00Z');
const requestBody = JSON.stringify({ model: 'deepseek-flash', stream: false, max_tokens: 256, messages: [{ role: 'user', content: '写一句产品介绍。' }] });
const own = (source, work) => withContext({ ownerId: 'text-test-owner', clientSource: source }, work);
const job = changes => ({ id: crypto.randomUUID(), tool: 'chat', mode: 'live', model: { id: 'deepseek-flash', protocol: 'openai-chat-completions' }, textModel: { id: 'deepseek-flash', protocol: 'openai-chat-completions' }, settings: {}, status: 'queued', outputs: [], billingSubmission: 'none', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...changes });
const usage = task => ({ requestedModel: 'deepseek-flash', modelId: 'deepseek-flash', requestHash: task.providerCost.requestHash, startedAtMs, finishedAtMs: startedAtMs + 1000, usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80, completion_tokens: 50, total_tokens: 150 } });
async function fixture(t, { funded = true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-text-commerce-'));
  const config = { billing: { enabled: true, creditsPerCny: 1000, prices: [{ tool: 'chat', unit: 'task', credits: 99 }] }, redeemCodes: [{ id: 'text-test', codeHash: createHash('sha256').update('TEXT-TEST').digest('hex'), credits: 100, days: 30 }] };
  let calls = 0;
  const costResolver = () => { calls++; return { kind: 'text', modelId: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', requestBody, nowMs: startedAtMs }; };
  let store = new Store(directory); await store.init(); let commerce = createCommerce({ store, config, costResolver });
  if (funded) await own('web', () => commerce.redeem({ code: 'TEXT-TEST' }));
  t.after(async () => { await store.close(); await rm(directory, { recursive: true, force: true }); });
  return { get store() { return store; }, get commerce() { return commerce; }, get calls() { return calls; }, async restart() { await store.close(); store = new Store(directory); await store.init(); commerce = createCommerce({ store, config, costResolver }); } };
}

test('文本原价覆盖旧静态价，报价稳定且余额不足在任务入库前拦截', async t => {
  const env = await fixture(t, { funded: false }), task = job();
  const first = await own('web', () => env.commerce.quoteTask(task));
  const again = await own('web', () => env.commerce.quoteTask(task));
  assert.equal(first.fingerprint, again.fingerprint); assert.equal(first.pricing.kind, 'text'); assert.equal(first.pricing.markupRmb, 0);
  assert.equal(first.pricing.creditsPerCny, 1000); assert.ok(first.credits > 0 && first.credits < 99); assert.equal(first.sufficientBalance, false);
  await assert.rejects(own('web', () => env.commerce.reserveTask(task, { collection: 'creativeJobs', expectedQuoteFingerprint: first.fingerprint })), { code: 'INSUFFICIENT_CREDITS' });
  assert.equal(env.store.maps.creativeJobs.size, 0);
});

test('Web与小程序同余额按实际cache/input/output原价扣分、各自分账且结算幂等', async t => {
  const env = await fixture(t);
  for (const source of ['web', 'miniapp']) {
    const task = job(); await own(source, () => env.commerce.reserveTask(task, { collection: 'creativeJobs' }));
    task.status = 'succeeded'; task.metadata = { textUsage: usage(task) };
    const result = await own(source, () => env.commerce.finishTask(task));
    assert.equal(result.status, 'settled'); assert.equal(result.actualCredits, 0.57); assert.equal(result.pricing.markupRmb, 0);
    assert.equal(result.pricing.estimated, false); await own(source, () => env.commerce.finishTask(task));
  }
  const summary = await own('web', () => env.commerce.summary());
  assert.equal(summary.balance, 98.86); assert.equal(summary.sourceTotals.web.netConsumedCredits, 0.57); assert.equal(summary.sourceTotals.miniapp.netConsumedCredits, 0.57);
  await env.restart(); assert.equal((await own('miniapp', () => env.commerce.summary())).balance, 98.86);
});

test('缺失真实usage与跨峰谷调用保留review，重启和读取余额不强行按预占结算', async t => {
  const env = await fixture(t);
  for (const crossBoundary of [false, true]) {
    const task = job(); await own('web', () => env.commerce.reserveTask(task, { collection: 'creativeJobs' }));
    task.status = 'succeeded'; task.metadata = crossBoundary ? { textUsage: { ...usage(task), startedAtMs: Date.parse('2026-10-27T03:59:59Z'), finishedAtMs: Date.parse('2026-10-27T04:00:01Z') } } : {};
    const result = await own('web', () => env.commerce.finishTask(task));
    assert.equal(result.status, 'review'); assert.equal(result.reason, 'text_cost_unverified'); assert.equal(result.actualCredits, undefined);
    await env.store.persist();
  }
  const before = await own('web', () => env.commerce.summary()); await env.restart();
  const after = await own('web', () => env.commerce.summary()); assert.equal(after.reviewCredits, before.reviewCredits); assert.equal(after.balance, before.balance);
});

test('文字无提交失败全退，有真实usage的失败按原价，提交不明继续保留预占', async t => {
  const env = await fixture(t);
  for (const state of ['none', 'submitted', 'unknown']) {
    const task = job(); await own('web', () => env.commerce.reserveTask(task, { collection: 'creativeJobs' }));
    task.status = 'failed'; task.billingSubmission = state;
    if (state === 'submitted') task.metadata = { textUsage: usage(task) };
    const result = await own('web', () => env.commerce.finishTask(task));
    assert.equal(result.status, state === 'none' ? 'refunded' : state === 'submitted' ? 'settled' : 'review');
    assert.equal(result.actualCredits, state === 'none' ? 0 : state === 'submitted' ? 0.57 : undefined);
  }
  const received = job(); await own('web', () => env.commerce.reserveTask(received, { collection: 'creativeJobs' }));
  received.status = 'failed'; received.metadata = { textUsage: usage(received) };
  assert.equal((await own('web', () => env.commerce.finishTask(received))).actualCredits, 0.57);
});

test('导演选中的下游视频模型不冒充文字计费模型，已冻结文字快照不重新估价', async t => {
  const env = await fixture(t), task = job({ tool: 'director', model: { id: 'ycapi-video-example', protocol: 'ycapi' }, settings: { modelId: 'ycapi-video-example' } });
  const quote = await own('web', () => env.commerce.quoteTask(task)); assert.equal(quote.modelId, 'deepseek-flash');
  await own('web', () => env.commerce.reserveTask(task, { collection: 'creativeJobs', expectedQuoteFingerprint: quote.fingerprint }));
  const calls = env.calls; await env.restart(); const saved = await own('web', () => env.store.creativeJobs.get(task.id));
  await own('web', () => env.commerce.assertReservedTask(saved)); assert.equal(env.calls, calls);
  const reservation = [...env.store.maps.records.values()].find(record => record.type === 'commerce-credit' && record.data.taskId === saved.id);
  reservation.data.pricingSnapshot.reservedRmb += 1;
  await assert.rejects(own('web', () => env.commerce.assertReservedTask(saved)), { code: 'TEXT_PRICE_SNAPSHOT_INVALID' });
});
