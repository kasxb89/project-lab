import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, unlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { VisionAnalysisClient } from './providers/analysis.mjs';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6HhoAAAAASUVORK5CYII=', 'base64');
const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100 };
async function fixture(t, fetchImpl) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-prepared-analysis-')); t.after(() => rm(dataDir, { recursive: true, force: true })); await mkdir(join(dataDir, 'assets'));
  const reference = { id: crypto.randomUUID(), kind: 'reference', mime: 'video/mp4', duration: 1 }, frame = { id: crypto.randomUUID(), kind: 'frame', mime: 'image/png', name: 'fixture', timestamp: 0.5 };
  await writeFile(join(dataDir, 'assets', frame.id), png);
  const project = { referenceId: reference.id, frameIds: [frame.id], assetIds: [], settings: { duration: 4 }, options: {}, instruction: '忠于实际画面' };
  let asr = 0;
  const adapter = new VisionAnalysisClient({ dataDir, baseUrl: 'https://api.deepseek.com/v1', apiKey: 'fixture-only-analysis-key', model: 'deepseek-flash', maxOutputTokens: 512, fetchImpl, transcriptClient: { info: () => ({ configured: true }), async transcribe() { asr++; return { status: 'transcribed', segments: [{ start: 0, end: 1, text: '原片实际口播' }] }; } } });
  const output = { summary: '实际商品', scenes: [{ sourceStart: 0, sourceEnd: 1, start: 0, end: 4, frameId: frame.id, title: '商品', description: '商品置于桌面', camera: '固定镜头', replacementPrompt: 'Use the actual product reference.' }], notes: [] };
  return { adapter, input: { project, assets: [reference, frame] }, dataDir, frame, output, get asr() { return asr; } };
}
test('prepared analysis reuses exact request without ASR or image reads and emits receipt before validation', async t => {
  let sent, env, saved;
  env = await fixture(t, async (_url, options) => { sent = options.body; return Response.json({ model: 'deepseek-flash', usage, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(env.output) } }] }); });
  const prepared = await env.adapter.prepare(env.input); assert.equal(env.asr, 1);
  assert.doesNotMatch(JSON.stringify(prepared.metadata), /fixture-only-analysis-key|data:image|Authorization/);
  await unlink(join(env.dataDir, 'assets', env.frame.id));
  const result = await env.adapter.analyze({ preparedInput: prepared, onTextUsage: async evidence => { saved = structuredClone(evidence); } });
  assert.equal(sent, prepared.requestBody); assert.equal(env.asr, 1); assert.equal(result.scenes[0].dialogue, '原片实际口播');
  assert.equal(saved.requestHash, createHash('sha256').update(sent).digest('hex')); assert.deepEqual(saved.usage, usage); assert.equal(saved.modelId, 'deepseek-flash');
});

test('invalid content, invalid scene timelines and non-2xx preserve usage before throwing', async t => {
  for (const kind of ['invalid-json', 'invalid-scenes', 'http']) {
    let saved, calls = 0;
    const env = await fixture(t, async () => {
      calls++;
      const content = kind === 'invalid-json' ? '{broken JSON' : JSON.stringify({ summary: '缺少时间轴', scenes: [] });
      return Response.json({ model: 'deepseek-flash', usage: { ...usage, untrusted_cost: 'must-not-retain' }, choices: [{ finish_reason: 'stop', message: { content } }], error: kind === 'http' ? { message: 'must-not-retain' } : undefined }, { status: kind === 'http' ? 429 : 200 });
    });
    const preparedInput = await env.adapter.prepare(env.input);
    await assert.rejects(env.adapter.analyze({ preparedInput, onTextUsage: async evidence => { saved = structuredClone(evidence); } }), { code: kind === 'http' ? 'UPSTREAM_HTTP_ERROR' : 'INVALID_RESPONSE' });
    assert.deepEqual(saved.usage, usage); assert.equal(saved.requestedModel, 'deepseek-flash'); assert.equal(calls, 1);
    assert.doesNotMatch(JSON.stringify(saved), /must-not-retain|fixture-only-analysis-key/);
  }
});

test('missing/invalid receipt fields and network failure remain unknown without fabricated zero counts', async t => {
  for (const kind of ['missing', 'network']) {
    let saved, calls = 0, env;
    env = await fixture(t, async () => {
      calls++; if (kind === 'network') throw new Error('private exception fixture-only-analysis-key');
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(env.output) } }], usage: { prompt_tokens: -1, completion_tokens: '10', total_tokens: 110, prompt_cache_miss_tokens: Number.MAX_VALUE } });
    });
    const preparedInput = await env.adapter.prepare(env.input);
    try { await env.adapter.analyze({ preparedInput, onTextUsage: async evidence => { saved = evidence; } }); assert.equal(kind, 'missing'); }
    catch (error) { assert.equal(kind, 'network'); assert.equal(error.code, 'NETWORK_ERROR'); assert.doesNotMatch(error.message, /private exception|fixture-only-analysis-key/); }
    assert.equal(saved.modelId, undefined); assert.equal(saved.usage.prompt_tokens, undefined); assert.equal(saved.usage.completion_tokens, undefined);
    assert.equal(saved.usage.prompt_cache_hit_tokens, undefined); assert.equal(saved.usage.prompt_cache_miss_tokens, undefined); assert.equal(calls, 1);
  }
});

test('tampered body/configuration or context fails before a model submission', async t => {
  let calls = 0;
  const env = await fixture(t, async () => { calls++; throw new Error('must not submit'); });
  const prepared = await env.adapter.prepare(env.input);
  for (const change of [
    value => { value.requestBody += ' '; },
    value => { value.metadata.modelId = 'different-model'; },
    value => { value.metadata.baseUrl = 'https://other.invalid/v1'; },
    value => { value.metadata.maxOutputTokens++; },
    value => { value.metadata.inputContext.project.frameIds = []; },
    value => { value.metadata.inputContext.audioStatus = 'silent'; },
  ]) {
    const value = structuredClone(prepared); change(value);
    await assert.rejects(env.adapter.analyze({ preparedInput: value }), { code: 'INVALID_INPUT' });
  }
  assert.equal(calls, 0); assert.equal(env.asr, 1);
});

test('usage persistence is awaited once and a failed save never triggers another POST', async t => {
  let calls = 0, saves = 0, env;
  env = await fixture(t, async () => { calls++; return Response.json({ model: 'deepseek-flash', usage, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(env.output) } }] }); });
  const preparedInput = await env.adapter.prepare(env.input);
  await assert.rejects(env.adapter.analyze({ preparedInput, onTextUsage: async () => { saves++; await Promise.resolve(); throw new Error('private persistence failure'); } }), { code: 'PERSISTENCE_ERROR' });
  assert.equal(calls, 1); assert.equal(saves, 1);
});
