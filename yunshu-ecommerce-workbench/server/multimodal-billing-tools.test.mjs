import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createCreativeTools, IMAGE_SET_MODULES } from './creative-tools.mjs';
import { createTextPriceSnapshot, settleTextPrice } from './text-pricing.mjs';
import { findFfmpeg } from './providers/media-files.mjs';
import { OwnedMap, withOwner } from './tenant-context.mjs';

const run = promisify(execFile), baseUrl = 'https://api.deepseek.com/v1', modelId = 'deepseek-flash';
const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100 };
const response = content => Response.json({ model: modelId, usage, choices: [{ finish_reason: 'stop', message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] });
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-media-tools-')); t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets')); const ffmpeg = await findFfmpeg();
  const raw = { assets: new Map(), records: new Map(), creativeJobs: new Map() };
  const store = { ...Object.fromEntries(Object.entries(raw).map(([key, map]) => [key, new OwnedMap(map)])), async persist() {} };
  const state = { calls: [], asr: 0, info: { provider: 'qwen-local', configured: true, asr: { provider: 'whisper-local', protocol: 'private-whisper-http', configured: true }, endpoint: 'http://127.0.0.1:4191' }, content: '实际参考中的商品置于纯色背景。' };
  const provider = { info: () => ({ mode: 'live' }), speech: { info: () => state.info, async transcribe({ audio }) { state.asr++; assert.equal(audio.bytes.toString('ascii', 0, 4), 'RIFF'); return state.asrResult || { provider: 'whisper-local', model: 'fixture-whisper-local', segments: [{ start: 0, end: 1, text: '本地实际口播' }] }; } } };
  const config = { textBaseUrl: baseUrl, textKey: 'fixture-only-text-key', textModel: modelId, analysisBaseUrl: baseUrl, analysisKey: 'fixture-only-analysis-key', analysisModel: modelId, analysisMaxOutputTokens: 512, ffmpegPath: ffmpeg, commerce: { billing: { enabled: true } } };
  const fetchImpl = async (url, options) => { assert.equal(url, baseUrl + '/chat/completions'); assert.equal(options.method, 'POST'); state.calls.push(options.body); if (state.error) throw new Error('fixture lost response'); return state.reply ? state.reply() : response(state.content); };
  const runner = createCreativeTools({ store, dataDir, config, provider, fetchImpl });
  async function asset(kind = 'image') {
    const value = { id: crypto.randomUUID(), name: 'owned-fixture', kind: kind === 'image' ? 'product' : kind === 'audio' ? 'audio' : 'reference', mime: kind === 'image' ? 'image/png' : kind === 'audio' ? 'audio/wav' : 'video/mp4', ...(kind === 'image' ? {} : { duration: 1 }) };
    const target = join(dataDir, 'assets', value.id);
    const args = kind === 'image' ? ['-f', 'lavfi', '-i', 'color=c=blue:s=64x64', '-frames:v', '1', '-f', 'image2'] : kind === 'audio' ? ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-f', 'wav'] : ['-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=12:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-f', 'mp4', '-shortest'];
    await run(ffmpeg, ['-nostdin', '-loglevel', 'error', ...args, target]); store.assets.set(value.id, value); return value;
  }
  const draft = (asset, tool = 'chat', more = {}) => runner.validate({ tool, prompt: '根据实际素材写简短建议', assetIds: [asset.id], settings: { duration: 4, audio: false }, ...more });
  const quote = async task => { const value = await runner.quoteCost(task); task.providerCost = createTextPriceSnapshot(value); store.creativeJobs.set(task.id, task); return value; };
  return { runner, quote, draft, asset, store, raw, state, config, dataDir, provider, fetchImpl };
}

test('decoded image, video samples and local ASR are frozen once and POST exact quoted bytes', async t => {
  const env = await fixture(t), image = await env.asset(), video = await env.asset('video'), audio = await env.asset('audio');
  const task = env.draft(image, 'chat', { assetIds: [image.id, video.id, audio.id] });
  const quote = await env.quote(task), body = JSON.parse(quote.requestBody);
  assert.equal(env.state.calls.length, 0); assert.equal(env.state.asr, 2);
  assert.equal(body.messages.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'image_url') : []).length, 2);
  assert.match(quote.requestBody, /本地实际口播/); assert.ok(quote.preparedMedia);
  const repeated = await env.runner.quoteCost(task); assert.equal(repeated.requestBody, quote.requestBody); assert.equal(env.state.asr, 2);
  const result = await env.runner.execute(task); assert.equal(env.state.calls[0], quote.requestBody); assert.equal(env.state.asr, 2);
  assert.equal(result.metadata.audioTranscribed, true); assert.equal(result.metadata.transcripts[0].provider, 'whisper-local'); assert.equal(result.metadata.transcripts[0].model, 'fixture-whisper-local'); assert.equal(result.metadata.images, 1); assert.equal(result.metadata.videos, 1);
  assert.deepEqual(result.metadata.textUsage.usage, usage); assert.ok(settleTextPrice(task.providerCost, result.metadata.textUsage));
});

test('completed multimodal chat/director/image-plan recover after source files or assets disappear', async t => {
  const env = await fixture(t), image = await env.asset();
  for (const tool of ['chat', 'director', 'image-plan']) {
    const task = env.draft(image, tool);
    env.state.content = tool === 'director' ? { title: '商品展示', summary: '展示实际商品', audioAssetIds: [], scenes: [{ start: 0, end: 4, title: '商品', description: '实际商品置于桌面', camera: '固定镜头', prompt: 'Show the referenced product on a table.', dialogue: '', assetIds: [image.id] }], notes: [] } : tool === 'image-plan' ? { productName: '实际商品', productDescription: '蓝色参考商品', sellingPoints: ['待确认实际卖点'], audience: '普通用户', visualStyle: '自然光', identityConstraints: '保留包装', modules: IMAGE_SET_MODULES.map(name => ({ name, prompt: '保持商品，在自然光下展示' })) } : '实际商品展示建议';
    await env.quote(task); const first = await env.runner.execute(task); const saved = structuredClone(task.checkpoint.results.text);
    const original = env.raw.assets.get(image.id); env.raw.assets.delete(image.id);
    const file = await readFile(join(env.dataDir, 'assets', image.id)); await unlink(join(env.dataDir, 'assets', image.id));
    const before = env.state.calls.length, asr = env.state.asr;
    const restored = await env.runner.resume(task); assert.equal(restored.text, first.text); assert.equal(restored.metadata.recovered, true);
    assert.equal(env.state.calls.length, before); assert.equal(env.state.asr, asr); assert.deepEqual(task.checkpoint.results.text, saved);
    env.raw.assets.set(image.id, original); await writeFile(join(env.dataDir, 'assets', image.id), file);
  }
});

test('concurrent identical owned quotes sample and transcribe only once', async t => {
  const env = await fixture(t), video = await env.asset('video');
  const quotes = await Promise.all([env.runner.quoteCost(env.draft(video)), env.runner.quoteCost(env.draft(video))]);
  assert.equal(env.state.asr, 1); assert.equal(env.state.calls.length, 0);
  assert.equal(quotes[0].requestBody, quotes[1].requestBody); assert.deepEqual(quotes[0].preparedMedia, quotes[1].preparedMedia);
  assert.equal([...env.store.records.values()].filter(record => record.type === 'text-input-snapshot').length, 1);
});

test('unconfigured or paid ASR is never called, and explicit visualOnly preserves its limitation', async t => {
  const env = await fixture(t), video = await env.asset('video');
  for (const info of [{ provider: 'qwen-local', configured: false }, { provider: 'minimax', configured: true }]) {
    env.state.info = info;
    await assert.rejects(env.runner.quoteCost(env.draft(video)), { code: 'CREATIVE_ANALYSIS_UNAVAILABLE', status: 503 });
  }
  assert.equal(env.state.asr, 0); assert.equal(env.state.calls.length, 0);
  const task = env.draft(video, 'chat', { settings: { duration: 4, audio: false, visualOnly: true } });
  const quote = await env.quote(task); assert.match(quote.requestBody, /明确选择仅分析画面/); assert.doesNotMatch(quote.requestBody, /本地实际口播/);
  const result = await env.runner.execute(task); assert.equal(result.metadata.audioTranscribed, false); assert.equal(env.state.asr, 0);
});

test('changed files, ASR configuration and revoked owned roles cannot submit a frozen quote', async t => {
  const env = await fixture(t), image = await env.asset(), original = await readFile(join(env.dataDir, 'assets', image.id));
  const changedFile = env.draft(image); await env.quote(changedFile); await writeFile(join(env.dataDir, 'assets', image.id), Buffer.from('changed input'));
  await assert.rejects(env.runner.execute(changedFile), { code: 'TEXT_INPUT_SNAPSHOT_INVALID' });
  assert.equal(changedFile.checkpoint?.pending?.text, undefined); await writeFile(join(env.dataDir, 'assets', image.id), original);
  const changedAsr = env.draft(image); await env.quote(changedAsr); env.config.speechKey = 'different-fixture-asr-config';
  await assert.rejects(env.runner.execute(changedAsr), { code: 'TEXT_INPUT_SNAPSHOT_INVALID' }); delete env.config.speechKey;
  const role = { id: crypto.randomUUID(), type: 'role', archived: false, data: { authorized: true, imageIds: [image.id] } }; env.store.records.set(role.id, role);
  const revoked = env.draft(image, 'chat', { roleIds: [role.id] }); await env.quote(revoked); role.data.authorized = false;
  await assert.rejects(env.runner.execute(revoked), { code: 'ROLE_AUTHORIZATION_REQUIRED' });
  assert.throws(() => withOwner('other-owner', () => env.draft(image)), { code: 'INVALID_INPUT' });
  image.archived = true; assert.throws(() => env.draft(image), { code: 'INVALID_INPUT' });
  assert.equal(env.state.calls.length, 0);
});

test('loss at the final durable boundary clears pending because no model request was sent', async t => {
  const env = await fixture(t), image = await env.asset(), task = env.draft(image); await env.quote(task);
  let removed = false;
  env.store.persist = async () => { if (!removed && task.checkpoint?.pending?.text) { removed = true; await unlink(join(env.dataDir, 'assets', image.id)); } };
  await assert.rejects(env.runner.execute(task), { code: 'TEXT_INPUT_SNAPSHOT_INVALID' });
  assert.equal(env.state.calls.length, 0); assert.equal(task.checkpoint?.pending?.text, undefined);
  assert.equal(task.metadata?.textUsage, undefined); assert.equal(task.checkpoint?.textUsage, undefined);
});

test('multimodal invalid content preserves actual usage; missing evidence remains review and is never resent', async t => {
  const env = await fixture(t), image = await env.asset();
  for (const kind of ['invalid-json', 'missing-usage', 'network']) {
    const task = env.draft(image, kind === 'invalid-json' ? 'director' : 'chat'); await env.quote(task);
    env.state.content = kind === 'invalid-json' ? '{broken director JSON' : '实际素材建议';
    env.state.error = kind === 'network';
    env.state.reply = kind === 'missing-usage' ? () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: '实际素材建议' } }] }) : undefined;
    try { await env.runner.execute(task); assert.equal(kind, 'missing-usage'); } catch (error) { assert.ok(['INVALID_RESPONSE', 'NETWORK_ERROR'].includes(error.code)); }
    const evidence = task.metadata.textUsage;
    if (kind === 'invalid-json') { assert.deepEqual(evidence.usage, usage); assert.ok(settleTextPrice(task.providerCost, evidence, { success: false })); }
    else { assert.deepEqual(evidence.usage, {}); assert.equal(settleTextPrice(task.providerCost, evidence), undefined); }
    const before = env.state.calls.length; await env.runner.resume(task).catch(() => {}); assert.equal(env.state.calls.length, before);
  }
});


test('malformed local ASR segments never create a priced input or model submission', async t => {
  const env = await fixture(t), audio = await env.asset('audio');
  env.state.asrResult = { segments: [{ start: 0, end: 1, text: 123, internal: 'must-not-persist' }] };
  await assert.rejects(env.runner.quoteCost(env.draft(audio)), { code: 'CREATIVE_ANALYSIS_INPUT' });
  assert.equal(env.state.calls.length, 0); assert.equal([...env.store.records.values()].filter(record => record.type === 'text-input-snapshot').length, 0);
});
