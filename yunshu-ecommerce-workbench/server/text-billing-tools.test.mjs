import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createCreativeTools } from './creative-tools.mjs';
import { createTextPriceSnapshot } from './text-pricing.mjs';
import { withSubmissionTracking } from './submission-context.mjs';

const baseUrl = 'https://api.deepseek.com/v1', modelId = 'deepseek-flash';
const usage = { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 20 };
const payload = (content = '固定主体与构图，保持自然光。') => ({ model: modelId, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], usage });
async function fixture(t, fetchImpl, overrides = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-text-tools-')); t.after(() => rm(dataDir, { recursive: true, force: true }));
  const store = { assets: new Map(), records: new Map(), creativeJobs: new Map(), async persist() {} };
  const config = { textBaseUrl: baseUrl, textModel: modelId, textKey: 'synthetic-text-key-not-real', analysisMaxOutputTokens: 512, commerce: { billing: { enabled: true } }, ...overrides };
  const runner = createCreativeTools({ store, dataDir, config, provider: { info: () => ({ mode: 'live' }) }, fetchImpl });
  const task = tool => runner.validate({ tool, prompt: '写出简洁的商品构图建议。', assetIds: [], settings: { duration: 4, audio: false } });
  const price = async task => { const quote = await runner.quoteCost(task); task.providerCost = createTextPriceSnapshot(quote); return quote; };
  return { runner, task, price, config, store, dataDir };
}

test('pure text quote and POST share exact request bytes and persist safe usage', async t => {
  let request, calls = 0;
  const env = await fixture(t, async (url, options) => { calls++; assert.equal(url, baseUrl + '/chat/completions'); request = options.body; return Response.json(payload()); });
  for (const tool of ['chat', 'prompt']) {
    const task = env.task(tool), quote = await env.price(task);
    assert.equal(quote.kind, 'text'); assert.equal(task.textModel.id, modelId);
    assert.equal(quote.modelId, modelId); assert.equal(typeof quote.requestBody, 'string');
    const result = await env.runner.execute(task);
    assert.equal(request, quote.requestBody);
    assert.equal(task.metadata.textUsage.requestHash, createHash('sha256').update(request).digest('hex'));
    assert.deepEqual(task.metadata.textUsage.usage, usage);
    assert.deepEqual(result.metadata.textUsage, task.metadata.textUsage);
    assert.deepEqual(task.checkpoint.results.text.textUsage, task.metadata.textUsage);
  }
  assert.equal(calls, 2);
});

test('snapshot/input/model changes and missing price fail before pending or POST', async t => {
  let calls = 0;
  const env = await fixture(t, async () => { calls++; return Response.json(payload()); });
  const forged = env.runner.validate({ tool: 'chat', prompt: '只写建议', providerCost: { kind: 'text', totalRmb: 0 }, textModel: { id: 'forged' }, assetIds: [] });
  assert.equal(forged.providerCost, undefined); assert.equal(forged.textModel.id, modelId);
  for (const change of [
    task => { delete task.providerCost; },
    task => { task.prompt += '改变实际输入'; },
    task => { task.providerCost.requestHash = '0'.repeat(64); },
    task => { task.providerCost.modelId = 'other'; },
    task => { task.providerCost.baseUrl = 'https://other.invalid/v1'; },
    task => { task.providerCost.endpoint += '/other'; },
    task => { task.providerCost.maxOutputTokens++; },
  ]) {
    const task = env.task('chat'); await env.price(task); change(task);
    await assert.rejects(env.runner.execute(task), { code: 'TEXT_PRICE_SNAPSHOT_INVALID', status: 409 });
    assert.equal(task.checkpoint?.pending?.text, undefined);
  }
  const changed = env.task('chat'); await env.price(changed); env.config.textKey = 'different-synthetic-key';
  await assert.rejects(env.runner.preflight(changed), { code: 'MODEL_IDENTITY_CHANGED' });
  await assert.rejects(env.runner.execute(changed), { code: 'MODEL_IDENTITY_CHANGED' });
  assert.equal(calls, 0);
});

test('unverified multimodal endpoints and missing preparation are rejected before POST', async t => {
  let calls = 0;
  const env = await fixture(t, async () => { calls++; throw new Error('unexpected POST'); });
  env.config.analysisBaseUrl = 'https://unverified-fixture.invalid/v1';
  const asset = { id: '51000000-0000-4000-8000-000000000001', name: 'fixture.png', kind: 'product', mime: 'image/png' };
  env.store.assets.set(asset.id, asset);
  for (const input of [
    { tool: 'chat', prompt: '分析参考', assetIds: [asset.id] },
    { tool: 'prompt', prompt: '写建议', messages: [{ role: 'user', content: '参考图片', assetIds: [asset.id] }], assetIds: [] },
    { tool: 'director', prompt: '策划', assetIds: [asset.id] },
    { tool: 'image-plan', prompt: '策划', assetIds: [asset.id] },
  ]) {
    const task = env.runner.validate(input);
    await assert.rejects(env.runner.quoteCost(task), { code: 'TEXT_PRICE_UNAVAILABLE', status: 503 });
    await assert.rejects(env.runner.execute(task), { code: 'TEXT_INPUT_SNAPSHOT_INVALID', status: 409 });
    assert.equal(task.checkpoint?.pending?.text, undefined);
  }
  assert.equal(calls, 0);
});

test('failed content and non-2xx retain numeric usage without becoming completed or retryable', async t => {
  for (const response of [
    () => Response.json({ ...payload(''), private: 'never-retain-this', usage: { ...usage, private_cost: 'never-retain-this' } }),
    () => Response.json({ ...payload(), choices: [{ finish_reason: 'length', message: { content: 'truncated' } }] }),
    () => Response.json({ model: modelId, error: { message: 'private upstream text' }, usage }, { status: 429 }),
  ]) {
    let calls = 0;
    const env = await fixture(t, async () => { calls++; return response(); });
    const task = env.task('prompt'); await env.price(task);
    await assert.rejects(env.runner.execute(task));
    assert.deepEqual(task.metadata.textUsage.usage, usage);
    assert.deepEqual(task.checkpoint.textUsage, task.metadata.textUsage);
    assert.equal(task.checkpoint.results.text, undefined); assert.equal(task.checkpoint.completed.text, undefined);
    assert.equal(task.checkpoint.pending.text, true);
    assert.equal(env.runner.recoveryInfo(task).code, 'AMBIGUOUS_UPSTREAM_SUBMISSION');
    await assert.rejects(env.runner.resume(task), { code: 'AMBIGUOUS_UPSTREAM_SUBMISSION' });
    assert.equal(calls, 1); assert.doesNotMatch(JSON.stringify(task), /never-retain-this|private upstream text/);
  }
});

test('missing or invalid usage is left unknown; failed network does not invent zero receipt fields', async t => {
  for (const [getResponse, errorCode] of [
    [() => Response.json({ ...payload(), model: undefined, usage: { prompt_tokens: -1, completion_tokens: '5', total_tokens: 25, prompt_cache_hit_tokens: Infinity, extra: 2 } }), 'INVALID_RESPONSE'],
    [() => { throw new Error('synthetic connection lost'); }, 'NETWORK_ERROR'],
  ]) {
    let calls = 0;
    const env = await fixture(t, async () => { calls++; return getResponse(); });
    const task = env.task('chat'); await env.price(task);
    await assert.rejects(env.runner.execute(task), { code: errorCode });
    const evidence = task.metadata.textUsage;
    assert.equal(evidence.modelId, undefined); assert.equal(evidence.usage.prompt_tokens, undefined);
    assert.equal(evidence.usage.completion_tokens, undefined); assert.equal(evidence.usage.prompt_cache_hit_tokens, undefined);
    assert.equal(evidence.usage.prompt_cache_miss_tokens, undefined);
    assert.ok(Number.isSafeInteger(evidence.startedAtMs)); assert.ok(evidence.finishedAtMs >= evidence.startedAtMs);
    assert.equal(calls, 1);
  }
});

test('completed chat/prompt restore exact receipt without current credentials or another POST', async t => {
  let calls = 0;
  const env = await fixture(t, async () => { calls++; return Response.json(payload()); });
  for (const tool of ['chat', 'prompt']) {
    const task = env.task(tool); await env.price(task);
    const first = await env.runner.execute(task), saved = structuredClone(task.checkpoint.results.text.textUsage);
    first.metadata.textUsage.usage.prompt_tokens = 999;
    assert.deepEqual(task.metadata.textUsage, saved); assert.deepEqual(task.checkpoint.results.text.textUsage, saved);
    delete task.metadata;
    const restored = createCreativeTools({ store: env.store, dataDir: env.dataDir, config: {}, provider: { info: () => ({ mode: 'live' }) }, fetchImpl: async () => { throw new Error('must not POST'); } });
    const result = await restored.resume(task);
    assert.equal(result.text, first.text); assert.deepEqual(result.metadata.textUsage, saved);
    assert.deepEqual(task.metadata.textUsage, saved);
  }
  assert.equal(calls, 2);
});


test('submission-boundary refusal sends no POST, receipt or ambiguous pending marker', async t => {
  let calls = 0;
  const env = await fixture(t, async () => { calls++; return Response.json(payload()); });
  const task = env.task('chat'); await env.price(task);
  await assert.rejects(withSubmissionTracking(async () => { throw new Error('synthetic durable boundary failure'); }, () => env.runner.execute(task)));
  assert.equal(calls, 0); assert.equal(task.checkpoint?.pending?.text, undefined);
  assert.equal(task.checkpoint?.textUsage, undefined); assert.equal(task.metadata?.textUsage, undefined);
});
