import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { deepseekChatOptions, serializeCompatibleChatRequest, DEEPSEEK_REQUEST_LIMIT_BYTES } from './providers/deepseek-options.mjs';
import { createCreativeTools } from './creative-tools.mjs';
import { VisionAnalysisClient } from './providers/analysis.mjs';

const baseUrl = 'https://api.deepseek.com', model = 'deepseek-flash', key = 'synthetic-deepseek-key-never-a-real-secret';
const id = index => `50000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6HhoAAAAASUVORK5CYII=', 'base64');
const response = (content, finish_reason = 'stop') => new Response(JSON.stringify({ choices: [{ finish_reason, message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content), reasoning_content: 'synthetic-reasoning-not-public-output' } }] }), { headers: { 'Content-Type': 'application/json' } });

test('DeepSeek options require official HTTPS origin and exact current Flash model; JSON is supported', () => {
  assert.deepEqual(deepseekChatOptions({ baseUrl, model }), { thinking: { type: 'disabled' } });
  assert.deepEqual(deepseekChatOptions({ baseUrl: baseUrl + '/v1', model, json: true }), { thinking: { type: 'disabled' }, response_format: { type: 'json_object' } });
  for (const address of ['https://gateway.invalid/v1', 'https://api.deepseek.com.evil.invalid', 'http://api.deepseek.com', 'https://api.deepseek.com:8443', 'https://user:secret@api.deepseek.com', 'https://api.deepseek.com?key=anything']) assert.deepEqual(deepseekChatOptions({ baseUrl: address, model, json: true }), {});
  for (const other of ['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp', 'deepseek-v4-pro', 'vendor/deepseek-flash', 'kimi-k2.6']) assert.deepEqual(deepseekChatOptions({ baseUrl, model: other, json: true }), {});
});

test('DeepSeek preflight measures actual UTF8 JSON bytes, including inline image overhead', () => {
  const body = { model, messages: [{ role: 'user', content: '' }] };
  const overhead = Buffer.byteLength(JSON.stringify(body));
  body.messages[0].content = '中'.repeat(Math.floor((DEEPSEEK_REQUEST_LIMIT_BYTES - overhead) / 3));
  const encoded = serializeCompatibleChatRequest(body, { baseUrl });
  assert.ok(Buffer.byteLength(encoded) <= DEEPSEEK_REQUEST_LIMIT_BYTES);
  body.messages[0].content += '中';
  assert.throws(() => serializeCompatibleChatRequest(body, { baseUrl }), { code: 'DEEPSEEK_REQUEST_TOO_LARGE', status: 400 });
  assert.doesNotThrow(() => serializeCompatibleChatRequest(body, { baseUrl: 'https://compat.invalid' }));
});

async function creative(t, fetchImpl, overrides = {}, prepared) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-deepseek-creative-')); t.after(() => rm(dataDir, { recursive: true, force: true }));
  const asset = { id: id(1), kind: 'product', name: 'synthetic.png', mime: 'image/png' };
  const store = { assets: new Map([[asset.id, asset]]), records: new Map(), async persist() {} };
  const config = { textBaseUrl: baseUrl, textKey: key, textModel: model, analysisBaseUrl: baseUrl, analysisKey: key, analysisModel: model, analysisMaxOutputTokens: 4096, ...overrides };
  const runner = createCreativeTools({ store, dataDir, config, provider: { info: () => ({ mode: 'live' }) }, fetchImpl,
    prepareMessages: async () => prepared || ({ content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + png.toString('base64'), detail: 'low' } }], metadata: { images: 1, videos: 0, audioTranscribed: false } }),
  });
  const task = (tool = 'chat') => ({ ...runner.validate({ tool, prompt: '根据真实商品写简短建议。', assetIds: tool === 'director' ? [asset.id] : [], settings: { duration: 4, ratio: '1:1', audio: false } }), id: crypto.randomUUID(), mode: 'live', outputs: [], events: [] });
  return { runner, task, asset };
}

test('creative plain chat and image director use official Flash once, preserve JSON and real user-image parts', async t => {
  let posts = 0, assetId;
  const env = await creative(t, async (url, options) => {
    assert.equal(url, baseUrl + '/chat/completions'); assert.equal(options.headers.Authorization, `Bearer ${key}`);
    assert.equal(options.method, 'POST'); assert.equal(options.redirect, 'error');
    const body = JSON.parse(options.body); posts++;
    assert.equal(body.model, model); assert.equal(body.max_tokens, 4096); assert.equal(body.stream, true); assert.deepEqual(body.stream_options, { include_usage: true }); assert.deepEqual(body.thinking, { type: 'disabled' });
    if (posts === 1) { assert.equal(body.response_format, undefined); return response('商品结构与颜色以图片为准。'); }
    assert.deepEqual(body.response_format, { type: 'json_object' });
    const images = body.messages.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'image_url').map(part => ({ role: message.role, ...part })) : []);
    assert.equal(images.length, 1); assert.equal(images[0].role, 'user');
    assert.deepEqual(Buffer.from(images[0].image_url.url.split(',')[1], 'base64'), png);
    return response({ title: '真实商品展示', summary: '用一镜展示参考商品', audioAssetIds: [], scenes: [{ start: 0, end: 4, title: '商品展示', description: '商品摆在桌面，保持真实包装', camera: '固定近景', prompt: 'Show the referenced product on a table in soft daylight.', dialogue: '', assetIds: [assetId] }], notes: [] });
  });
  assetId = env.asset.id;
  const chat = await env.runner.execute(env.task()); assert.equal(chat.text, '商品结构与颜色以图片为准。');
  const director = await env.runner.execute(env.task('director')); assert.equal(director.metadata.director.scenes[0].end, 4);
  assert.equal(posts, 2); assert.doesNotMatch(JSON.stringify([chat, director]), /synthetic-reasoning-not-public-output/);
});

test('Kimi behavior is retained and unrelated gateways do not receive DeepSeek thinking options', async t => {
  for (const [textModel, address, expected] of [['kimi-k2.5', 'https://compat.invalid/v1', true], ['kimi-k2.6', 'https://compat.invalid/v1', true], [model, 'https://compat.invalid/v1', false], ['other-model', baseUrl, false]]) {
    let posts = 0;
    const env = await creative(t, async (_url, options) => { posts++; assert.deepEqual(JSON.parse(options.body).thinking, expected ? { type: 'disabled' } : undefined); return response('可用正文'); }, { textModel, textBaseUrl: address });
    assert.equal((await env.runner.execute(env.task())).text, '可用正文'); assert.equal(posts, 1);
  }
});

test('DeepSeek unknown submission is not repeated, and completed prompt recovery reuses saved text', async t => {
  let posts = 0;
  const failed = await creative(t, async () => { posts++; throw new Error('synthetic lost response'); });
  const unknown = failed.task('prompt'); await assert.rejects(failed.runner.execute(unknown), { code: 'NETWORK_ERROR' });
  assert.equal(failed.runner.recoveryInfo(unknown).code, 'AMBIGUOUS_UPSTREAM_SUBMISSION');
  await assert.rejects(failed.runner.resume(unknown), { code: 'AMBIGUOUS_UPSTREAM_SUBMISSION' }); assert.equal(posts, 1);
  const success = await creative(t, async () => { posts++; return response('固定商品主体，自然光，镜头保持稳定。'); });
  const saved = success.task('prompt'), first = await success.runner.execute(saved), restored = await success.runner.resume(saved);
  assert.equal(restored.text, first.text); assert.equal(restored.metadata.recovered, true); assert.equal(posts, 2);
});

async function analysisFixture(t, large = false) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-deepseek-analysis-')); t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets'));
  const frames = Array.from({ length: large ? 4 : 1 }, (_, index) => ({ id: id(index + 2), kind: 'frame', timestamp: (index + 0.5) / (large ? 2 : 1), mime: 'image/png', name: 'synthetic-frame.png' }));
  // Valid PNG signature/content plus fixture padding exercises the existing
  // 40-MiB local byte budget without contacting an image or model service.
  const bytes = large ? Buffer.concat([png, Buffer.alloc(9 * 1024 * 1024 - png.length)]) : png;
  for (const frame of frames) await writeFile(join(dataDir, 'assets', frame.id), bytes);
  const source = { id: id(99), kind: 'reference', mime: 'video/mp4', name: 'synthetic.mp4', duration: 2 };
  const project = { referenceId: source.id, frameIds: frames.map(frame => frame.id), assetIds: [], settings: { duration: 4 }, options: {}, instruction: '保留真实主体' };
  return { dataDir, project, assets: [source, ...frames], frames };
}

test('workbench visual analysis accepts official Flash JSON with inline images; oversized encoded input sends zero POSTs', async t => {
  const env = await analysisFixture(t); let posts = 0;
  const adapter = new VisionAnalysisClient({ dataDir: env.dataDir, baseUrl, apiKey: key, model, maxOutputTokens: 4096, fetchImpl: async (url, options) => {
    assert.equal(url, baseUrl + '/chat/completions'); posts++;
    const body = JSON.parse(options.body); assert.deepEqual(body.thinking, { type: 'disabled' }); assert.deepEqual(body.response_format, { type: 'json_object' }); assert.equal(body.max_tokens, 4096);
    assert.ok(body.messages.some(message => message.role === 'user' && message.content.some(part => part.type === 'image_url' && part.image_url.url.startsWith('data:image/png;base64,'))));
    return response({ summary: '真实参考画面', notes: [], scenes: [{ sourceStart: 0, sourceEnd: 2, start: 0, end: 4, frameId: env.frames[0].id, title: '主体', description: '图中主体保持稳定', camera: '固定视角', replacementPrompt: '保留图中结构与颜色' }] });
  } });
  const result = await adapter.analyze(env); assert.equal(result.scenes.length, 1); assert.equal(posts, 1);
  const large = await analysisFixture(t, true);
  const oversized = new VisionAnalysisClient({ dataDir: large.dataDir, baseUrl, apiKey: key, model, fetchImpl: async () => { posts++; throw new Error('oversized request must not reach the network'); } });
  await assert.rejects(oversized.analyze(large), { code: 'DEEPSEEK_REQUEST_TOO_LARGE', status: 400 }); assert.equal(posts, 1);
});
