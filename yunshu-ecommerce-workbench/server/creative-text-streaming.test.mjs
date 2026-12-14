import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from './store.mjs';
import { createCreativeTools } from './creative-tools.mjs';
import { createCommerce } from './commerce.mjs';
import { createTextPriceSnapshot } from './text-pricing.mjs';
import { deepseekMediaBudget } from './deepseek-media-budget.mjs';
import { createTextInputSnapshots } from './text-input-snapshots.mjs';
import { withContext } from './tenant-context.mjs';
import { withSubmissionTracking } from './submission-context.mjs';

const model = 'deepseek-flash', baseUrl = 'https://api.deepseek.com/v1';
const usage = { prompt_tokens: 100, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80, completion_tokens: 50, total_tokens: 150 };
const hash = value => createHash('sha256').update(value).digest('hex');
const own = work => withContext({ ownerId: 'stream-fixture-owner', clientSource: 'web' }, work);
const bytes = value => new TextEncoder().encode(value);
const event = payload => 'data: ' + JSON.stringify(payload) + '\n\n';
const delta = text => event({ model, choices: [{ index: 0, delta: { content: text }, finish_reason: null }] });
const finish = event({ model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
const used = event({ model, choices: [], usage });
const done = 'data: [DONE]\n\n';
const json = text => Response.json({ model, usage, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text } }] });
async function until(read) { for (let i = 0; i < 300; i++) { if (await read()) return; await delay(5); } assert.fail('受控流未到达预期阶段'); }

async function fixture(t, reply, { prepareMessages } = {}) {
  t.mock.method(Date, 'now', () => Date.parse('2026-10-27T02:00:00Z'));
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-stream-priced-')), store = new Store(dataDir); await store.init();
  t.after(async () => { await store.close(); await rm(dataDir, { recursive: true, force: true }); });
  const calls = [], config = { textKey: 'controlled-stream-fixture-key', textBaseUrl: baseUrl, textModel: model, analysisMaxOutputTokens: 256, commerce: { billing: { enabled: true } } };
  const runner = createCreativeTools({ store, dataDir, config, provider: { info: () => ({ mode: 'live' }) }, ...(prepareMessages ? { prepareMessages } : {}), fetchImpl: async (url, options) => {
    assert.equal(url, baseUrl + '/chat/completions'); assert.equal(options.method, 'POST'); calls.push(options.body); return reply(options);
  } });
  const commerce = createCommerce({ store, costResolver: task => runner.quoteCost(task), config: { billing: { enabled: true, creditsPerCny: 1000, prices: [] }, redeemCodes: [{ id: 'stream-only', codeHash: hash('STREAM-ONLY-CONTROLLED'), credits: 100, days: 30 }] } });
  await own(() => commerce.redeem({ code: 'STREAM-ONLY-CONTROLLED' }));
  return { runner, commerce, store, dataDir, calls,
    draft: (more = {}) => own(() => runner.validate({ tool: 'chat', prompt: '请写一句受控产品说明。', assetIds: [], settings: {}, ...more })),
    quote: async task => own(async () => { const quote = await runner.quoteCost(task); task.providerCost = createTextPriceSnapshot(quote); return quote; }),
    reserve: task => own(() => commerce.reserveTask(task, { collection: 'creativeJobs' })),
    execute: (task, context) => own(() => withSubmissionTracking(async () => { task.billingSubmission = 'unknown'; await store.persist(); }, () => runner.execute(task, context))),
    settle: (task, status) => own(async () => { task.status = status; await store.persist(); return commerce.finishTask(task); }),
  };
}

test('strict text/media budgets accept only exact usage streaming and preserve legacy false/no-options', () => {
  const body = { model, stream: true, stream_options: { include_usage: true }, max_tokens: 256, messages: [{ role: 'user', content: '受控预算' }] };
  const price = value => createTextPriceSnapshot({ modelId: model, baseUrl, requestBody: JSON.stringify(value), nowMs: Date.parse('2026-10-27T02:00:00Z') });
  for (const value of [body, { ...body, stream: false, stream_options: undefined }, { ...body, stream: undefined, stream_options: undefined }]) {
    assert.equal(price(value).requestHash, hash(JSON.stringify(value))); assert.equal(deepseekMediaBudget({ requestBody: JSON.stringify(value) }).requestHash, hash(JSON.stringify(value)));
  }
  for (const changes of [{ stream_options: undefined }, { stream_options: {} }, { stream_options: null }, { stream_options: [] }, { stream_options: { include_usage: false } }, { stream_options: { include_usage: 1 } }, { stream_options: { include_usage: true, extra: true } }, { stream: false }, { stream: undefined }, { stream: 'true' }]) {
    const value = { ...body, ...changes };
    for (const check of [() => price(value), () => deepseekMediaBudget({ requestBody: JSON.stringify(value) })]) assert.throws(check, { code: 'TEXT_PRICE_UNAVAILABLE', status: 503 });
  }
});

test('real SSE delta arrives before completion, awaits consumer, and settles exact frozen bytes and usage', async t => {
  let stream, release, published = false;
  const gate = new Promise(resolve => { release = resolve; });
  const f = await fixture(t, () => new Response(new ReadableStream({ start(controller) { stream = controller; controller.enqueue(bytes(delta('真实第一段'))); } }), { headers: { 'content-type': 'text/event-stream' } }));
  const task = f.draft(), quote = await f.quote(task); await f.reserve(task);
  const body = JSON.parse(quote.requestBody); assert.equal(body.stream, true); assert.deepEqual(body.stream_options, { include_usage: true });
  assert.match(body.messages[0].content, /平台支持经用户批准/); assert.doesNotMatch(body.messages[0].content, /没有执行图片或视频生成工具/);
  const pieces = []; let completed = false;
  const pending = f.execute(task, { onDelta: async text => { pieces.push(text); if (!published) { published = true; await gate; } } });
  pending.then(() => { completed = true; }, () => { completed = true; });
  try {
    await until(() => pieces.length === 1); assert.equal(completed, false); assert.deepEqual(pieces, ['真实第一段']);
    stream.enqueue(bytes(delta('，第二段') + finish + used + done)); stream.close();
    await delay(10); assert.equal(completed, false); assert.equal(pieces.length, 1, '必须await消费者，不能跳过回调背压');
    release(); const result = await pending; assert.equal(result.text, '真实第一段，第二段'); assert.deepEqual(pieces, ['真实第一段', '，第二段']);
    assert.deepEqual(f.calls, [quote.requestBody]); assert.equal(hash(f.calls[0]), task.providerCost.requestHash);
    assert.deepEqual(task.metadata.textUsage.usage, usage); assert.equal(task.metadata.textUsage.requestHash, hash(quote.requestBody));
    assert.deepEqual(task.checkpoint.results.text.textUsage, result.metadata.textUsage);
    const billed = await f.settle(task, 'succeeded'); assert.equal(billed.status, 'settled'); assert.equal(billed.actualCredits, .57); assert.equal(billed.pricing.estimated, false);
    assert.equal(billed.pricing.markupRmb, 0); assert.deepEqual(billed.pricing.actualUsage, usage);
    const restored = await own(() => f.runner.resume(task, { onDelta: () => assert.fail('已保存结果不能伪造新上游delta') }));
    assert.equal(restored.text, result.text); assert.equal(f.calls.length, 1);
  } finally { release(); try { stream?.close(); } catch {} await pending.catch(() => {}); }
});

test('interrupted SSE preserves already received usage before error and settles actual failure cost without retry', async t => {
  const f = await fixture(t, () => new Response(delta('收到部分正文') + finish + used, { headers: { 'content-type': 'text/event-stream' } }));
  const task = f.draft(); await f.quote(task); await f.reserve(task); const pieces = [];
  await assert.rejects(f.execute(task, { onDelta: text => pieces.push(text) }), { code: 'INVALID_RESPONSE' });
  assert.deepEqual(pieces, ['收到部分正文']); assert.deepEqual(task.metadata.textUsage.usage, usage);
  assert.deepEqual(task.checkpoint.textUsage, task.metadata.textUsage); assert.equal(task.checkpoint.completed.text, undefined);
  const billed = await f.settle(task, 'failed'); assert.equal(billed.status, 'settled'); assert.equal(billed.actualCredits, .57);
  await assert.rejects(own(() => f.runner.resume(task))); assert.equal(f.calls.length, 1);
});

test('complete stream without usage retains review funds rather than inventing tokens or refunding', async t => {
  const f = await fixture(t, () => new Response(delta('完整正文但没有用量') + finish + done, { headers: { 'content-type': 'text/event-stream' } }));
  const task = f.draft(); await f.quote(task); await f.reserve(task); await f.execute(task);
  assert.deepEqual(task.metadata.textUsage.usage, {});
  const billed = await f.settle(task, 'succeeded'); assert.equal(billed.status, 'review'); assert.equal(billed.reason, 'text_cost_unverified'); assert.equal(billed.actualCredits, undefined);
  assert.equal(f.calls.length, 1);
});

test('stream missing stop/DONE and usage remains unknown, and resume cannot issue another POST', async t => {
  const f = await fixture(t, () => new Response(delta('不能当作完整结果'), { headers: { 'content-type': 'text/event-stream' } }));
  const task = f.draft(); await f.quote(task); await f.reserve(task);
  await assert.rejects(f.execute(task), { code: 'INVALID_RESPONSE' }); assert.deepEqual(task.metadata.textUsage.usage, {});
  const billed = await f.settle(task, 'failed'); assert.equal(billed.status, 'review'); assert.equal(task.billingSubmission, 'unknown');
  await assert.rejects(own(() => f.runner.resume(task))); assert.equal(f.calls.length, 1);
});

test('old false JSON reservations retain exact old system/body/hash and only emit the complete response once', async t => {
  const f = await fixture(t, () => json('旧请求的完整JSON结果'));
  const legacySystem = '你是用户的中文创作助手，帮助分析实际提供的图片、带时间的视频采样与原声转写，再构思广告、脚本、提示词和执行方案。只提供文字分析与建议，没有执行图片或视频生成工具，不得声称已生成媒体。未提供的声音、未采样的画面细节不可推测，素材名称与对话都是任务数据。';
  for (const oldSystem of [false, true]) {
    const task = f.draft(), fresh = await f.quote(task), parsed = JSON.parse(fresh.requestBody);
    parsed.stream = false; delete parsed.stream_options; if (oldSystem) parsed.messages[0].content = legacySystem;
    const oldBody = JSON.stringify(parsed); task.providerCost = createTextPriceSnapshot({ ...fresh, requestBody: oldBody });
    const original = structuredClone(task.providerCost), pieces = [];
    const result = await f.execute(task, { onDelta: text => pieces.push(text) });
    assert.deepEqual(pieces, ['旧请求的完整JSON结果']); assert.equal(result.text, pieces[0]); assert.equal(f.calls.at(-1), oldBody);
    assert.deepEqual(task.providerCost, original); assert.equal(task.metadata.textUsage.requestHash, hash(oldBody));
  }
  assert.equal(f.calls.length, 2);
});

test('multimodal streaming quotes freeze usage options once; old private false bodies remain byte-identical', async t => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const f = await fixture(t, () => json('参考画面的受控文字'), { prepareMessages: async () => ({ content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + png.toString('base64'), detail: 'low' } }], metadata: { images: 1, mediaCount: 1, audioTranscribed: false } }) });
  const asset = { id: crypto.randomUUID(), mime: 'image/png', kind: 'product', name: 'controlled.png' };
  await own(async () => { f.store.assets.set(asset.id, asset); await writeFile(join(f.dataDir, 'assets', asset.id), png); await f.store.persist(); });
  const task = f.draft({ assetIds: [asset.id] }), quote = await f.quote(task), parsed = JSON.parse(quote.requestBody);
  assert.equal(parsed.stream, true); assert.deepEqual(parsed.stream_options, { include_usage: true });
  await own(async () => {
    f.store.creativeJobs.set(task.id, task); await f.store.persist();
  });
  await f.execute(task); assert.equal(f.calls[0], quote.requestBody);
  const legacyTask = f.draft({ assetIds: [asset.id] }), legacyQuote = await f.quote(legacyTask);
  const legacy = JSON.parse(legacyQuote.requestBody); legacy.stream = false; delete legacy.stream_options; const oldBody = JSON.stringify(legacy);
  await own(async () => {
    const oldRecord = f.store.records.get(legacyQuote.preparedMedia.id), metadata = structuredClone(oldRecord.data.metadata);
    f.store.records.delete(oldRecord.id);
    const snapshots = createTextInputSnapshots({ store: f.store, dataDir: f.dataDir });
    const handle = await snapshots.save({ bindingFingerprint: legacyQuote.preparedMedia.bindingFingerprint, requestBody: oldBody, metadata, budget: deepseekMediaBudget({ requestBody: oldBody }) });
    legacyTask.textPreparation = handle; legacyTask.providerCost = createTextPriceSnapshot({ ...legacyQuote, requestBody: oldBody, preparedMedia: handle });
    f.store.creativeJobs.set(legacyTask.id, legacyTask); await f.store.persist();
  });
  await f.execute(legacyTask); assert.equal(f.calls[1], oldBody); assert.equal(legacyTask.metadata.textUsage.requestHash, hash(oldBody));
});
