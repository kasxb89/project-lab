import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { createModelCatalog, parseModelRoutes } from './provider-catalog.mjs';
import { OpenAIImageClient } from './providers/openai-image.mjs';
import { OpenAIVideoClient } from './providers/openai-video.mjs';
import { MediaFiles } from './providers/media-files.mjs';
import { readStoreSnapshot } from './store.mjs';
import { createCreativeTools, IMAGE_SET_MODULES } from './creative-tools.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(100)]);
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const key = 'test-only-model-mapping-key';
const routes = () => ({
  'lc-image-2.5-pro': { protocol: 'openai-images', baseUrl: 'https://mapped.invalid/v1', apiKey: key, model: 'actual-image-pro' },
  'lc-image-2.5-fast': { protocol: 'openai-images', baseUrl: 'https://mapped.invalid/v1', apiKey: key, model: 'actual-image-fast' },
  'seedance-2.5': { protocol: 'openai-videos', baseUrl: 'https://mapped.invalid/v1', apiKey: key, model: 'actual-video-25' },
  'wan-3.0': { protocol: 'openai-videos', baseUrl: 'https://mapped.invalid/v1', apiKey: key, model: 'actual-video-wan' },
});

test('模型目录保留原站名称、协议和配置状态，未映射模型不能假冒已连接', () => {
  const mock = createModelCatalog({ provider: { info: () => ({ mode: 'mock' }) } }).list();
  assert.deepEqual(mock.images.slice(0, 2).map(item => item.name), ['LC Image 2.5 Pro', 'LC Image 2.5 Fast']);
  assert.deepEqual(mock.videos.slice(0, 5).map(item => item.name), ['Seedance-2.5', 'Seedance-2.0', 'Seedance-2.0-Fast', 'Wan 3.0', 'Seedance-2.0-Mini']);
  assert.equal(mock.images[0].configurationStatus, 'mapping-required'); assert.equal(mock.images[0].executionMode, 'mock'); assert.equal(mock.images[0].configured, false);
  assert.ok(mock.videos[0].capabilities.durations.includes(25)); assert.ok(mock.videos[0].capabilities.resolutions.includes('480p'));
  const live = createModelCatalog({ provider: { info: () => ({ mode: 'live' }) }, config: { modelRoutes: routes() } });
  const model = live.get('seedance-2.5'); assert.equal(model.executionMode, 'live'); assert.equal(model.protocol, 'openai-videos');
  assert.deepEqual(model.capabilities.resolutions, ['720p']); assert.equal(model.capabilities.maxVideos, 0); assert.equal(model.capabilities.maxImages, 1);
  assert.equal(live.get('seedance-2.0').executionMode, 'unavailable');
  const serialized = JSON.stringify(live.list()); assert.ok(!serialized.includes(key)); assert.ok(!serialized.includes('mapped.invalid')); assert.ok(!serialized.includes('actual-video-25'));
  assert.throws(() => live.validate('lc-image-2.5-pro', 'video'), error => error.code === 'MODEL_KIND_MISMATCH');
  assert.throws(() => live.validate('seedance-2.0', 'video'), error => error.code === 'MODEL_NOT_CONFIGURED');
});

test('映射配置必须声明真实已实现协议，不能把私有LC协议或停用的OpenAI视频端点假装接通', () => {
  assert.throws(() => parseModelRoutes('broken'), /JSON/);
  assert.throws(() => parseModelRoutes({ 'lc-image-2.5-pro': { protocol: 'lc-private', baseUrl: 'https://mapped.invalid/v1', model: 'LC' } }), /openai-images/);
  assert.throws(() => parseModelRoutes({ 'seedance-2.5': { protocol: 'openai-videos', baseUrl: 'https://api.openai.com/v1', model: 'sora-2' } }), /停用/);
  assert.throws(() => parseModelRoutes({ 'seedance-2.5': { ...routes()['seedance-2.5'], capabilities: { maxVideos: 3 } } }), /协议能力/);
});

test('模型目录服务端指纹绑定映射与能力，规范化地址空白且涵盖原图片备用接口', () => {
  const fingerprint = modelRoutes => createModelCatalog({ provider: { info: () => ({ mode: 'live' }) }, config: { modelRoutes } }).fingerprint('wan-3.0');
  const original = fingerprint(routes()), normalized = routes(); normalized['wan-3.0'].baseUrl += '/'; normalized['wan-3.0'].apiKey = ` ${key} `;
  assert.equal(fingerprint(normalized), original); assert.match(original, /^[a-f0-9]{64}$/);
  for (const changed of [{ model: 'other-model' }, { apiKey: 'other-key' }, { baseUrl: 'https://other.invalid/v1' }, { capabilities: { ratios: ['16:9'] } }]) {
    const mapping = routes(); Object.assign(mapping['wan-3.0'], changed); assert.notEqual(fingerprint(mapping), original);
  }
  let secondary = 'old-fallback'; const provider = { info: () => ({ mode: 'live', imageProvider: 'poryf' }), image: { model: 'gpt-image-2', baseUrl: 'https://primary.invalid/v1', fingerprint: source => source === 'poryf' ? 'same-primary' : secondary } };
  const first = createModelCatalog({ provider, config: { imageKey: key } }).fingerprint('poryf-image'); secondary = 'new-fallback';
  assert.notEqual(createModelCatalog({ provider, config: { imageKey: key } }).fingerprint('poryf-image'), first);
});

test('原生目录绑定档案、私有素材映射与上传桥接，未配置预览不会冒称已连接', () => {
  const route = { protocol: 'ark-videos', profile: 'seedance-2.5', baseUrl: 'https://ark.invalid/api/v3', apiKey: key, model: 'operator-enabled-model' };
  const assetId = '40000000-0000-4000-8000-000000000001';
  const create = (overrides = {}, bridge = {}) => createModelCatalog({ provider: { info: () => ({ mode: 'live' }) }, config: { modelRoutes: { 'seedance-2.5': { ...route, ...overrides } }, modelReferenceUpload: bridge } });
  const fingerprint = create().fingerprint('seedance-2.5');
  for (const [overrides, bridge] of [[{ referenceUrls: { [assetId]: 'asset://operator_reference' } }, {}], [{}, { baseUrl: 'https://uploads.invalid/bridge', apiKey: 'upload-only-key' }]]) assert.notEqual(create(overrides, bridge).fingerprint('seedance-2.5'), fingerprint);
  assert.throws(() => create({ profile: 'seedance-2.0' }), /档案/);
  assert.throws(() => create({ referenceUrls: { [assetId]: '/api/assets/private' } }), /素材映射/);
  const native = create().get('seedance-2.5'); assert.equal(native.capabilities.maxImages, 30); assert.equal(native.capabilities.maxVideos, 10); assert.equal(native.capabilities.maxGenerationDuration, 30); assert(native.capabilities.durations.includes(60));
  const preview = createModelCatalog({ provider: { info: () => ({ mode: 'live' }) } }).get('seedance-2.5');
  assert.deepEqual(preview.capabilities, native.capabilities); assert.equal(preview.configured, false); assert.equal(preview.executionMode, 'unavailable'); assert.equal(preview.configurationStatus, 'mapping-required');
  assert.doesNotMatch(JSON.stringify(create({ referenceUrls: { [assetId]: 'asset://operator_reference' } }, { baseUrl: 'https://uploads.invalid/bridge', apiKey: 'upload-only-key' }).list()), /operator_reference|operator-enabled-model|upload-only-key|uploads\.invalid/);
});

test('编导与套图分析保留目标生成模型，但不会把模型选择误当成文字分析接口', async () => {
  const id = crypto.randomUUID(), store = { assets: new Map([[id, { id, kind: 'product', mime: 'image/png', name: '商品.png' }]]), async persist() {} };
  const calls=[],config={textBaseUrl:'https://fake-text.invalid/v1',textKey:'test-only-text-key',textModel:'fake-text-model',analysisBaseUrl:'https://fake-analysis.invalid/v1',analysisKey:'test-only-analysis-key',analysisModel:'fake-vision-model'};
  const runner = createCreativeTools({ store, provider: { info: () => ({ mode: 'live' }) }, dataDir: '/unused', config,
    prepareMessages:async()=>({content:[{type:'image_url',image_url:{url:'data:image/png;base64,'+png.toString('base64')}}],metadata:{images:1,videos:0,audioTranscribed:false}}),
    fetchImpl:async(address,options)=>{
      assert.equal(String(address),'https://fake-analysis.invalid/v1/chat/completions');assert.equal(new Headers(options.headers).get('Authorization'),'Bearer test-only-analysis-key');const body=JSON.parse(options.body);assert.equal(body.model,'fake-vision-model');calls.push(body);
      const response=calls.length===1?{title:'商品短片',summary:'展示商品',scenes:[{start:0,end:13,title:'开场',description:'展示商品全貌',dialogue:'',camera:'中景固定',prompt:'Show the referenced product.',assetIds:[id]},{start:13,end:25,title:'收尾',description:'商品细节',dialogue:'',camera:'近景固定',prompt:'Show product details.',assetIds:[id]}]}:{productName:'参考商品',productDescription:'保持参考外观',sellingPoints:['待确认'],audience:'待确认',visualStyle:'自然光',identityConstraints:'保持包装结构',modules:IMAGE_SET_MODULES.map(name=>({name,prompt:'展示参考商品'}))};
      return json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(response)}}]});
    },
  });
  const director = runner.validate({ tool: 'director', assetIds: [id], prompt: '编写广告分镜', settings: { modelId: 'seedance-2.5', resolution: '720p', duration: 25 } });
  assert.equal(director.model.id, 'seedance-2.5'); assert.equal(director.settings.resolution, '720p');
  const plan = runner.validate({ tool: 'image-plan', assetIds: [id], prompt: '', settings: { modelId: 'lc-image-2.5-pro', ratio: 'auto', resolution: '1K' } });
  assert.equal(plan.settings.modelId, 'lc-image-2.5-pro'); assert.equal(plan.settings.ratio, 'auto');
  await runner.execute(director);await runner.execute(plan);assert.equal(calls.length,2);assert(calls.every(body=>body.model!=='seedance-2.5'&&body.model!=='lc-image-2.5-pro'));
});

test('兼容图片按官方JSON/多图编辑表单发送所选上游模型，视频保存ID后仅查询与认证下载', async () => {
  const calls = [];
  const fetchImpl = async (address, options) => {
    const path = new URL(address).pathname; assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${key}`); calls.push({ path, options });
    if (path.includes('/images/')) return json({ data: [{ b64_json: png.toString('base64') }] });
    if (path.endsWith('/content')) return new Response(mp4);
    return json({ id: 'video_fixture', status: path === '/v1/videos' ? 'queued' : 'completed' });
  };
  const image = new OpenAIImageClient({ baseUrl: 'https://mapped.invalid/v1', apiKey: key, model: 'actual-image-id', fetchImpl });
  assert.deepEqual((await image.generate({ prompt: '白色商品', ratio: '1:1' })).imageBytes, png);
  assert.equal(JSON.parse(calls[0].options.body).model, 'actual-image-id');
  await image.generate({ prompt: '编辑商品', referenceFiles: [{ bytes: png, mime: 'image/png', name: 'source.png' }] });
  assert.equal(calls[1].path, '/v1/images/edits'); assert.equal(calls[1].options.body.getAll('image[]').length, 1); assert.equal(calls[1].options.body.get('model'), 'actual-image-id');
  const video = new OpenAIVideoClient({ baseUrl: 'https://mapped.invalid/v1', apiKey: key, model: 'actual-video-id', fetchImpl, pollMs: 1 });
  let submitted;
  const result = await video.generate({ prompt: '商品旋转', duration: 8, ratio: '16:9', onSubmitted(id) { submitted = id; } });
  assert.equal(submitted, 'video_fixture'); assert.deepEqual(result.videoBytes, mp4);
  assert.deepEqual(calls.slice(2).map(call => call.path), ['/v1/videos', '/v1/videos/video_fixture', '/v1/videos/video_fixture/content']);
  assert.equal(calls[2].options.body.get('model'), 'actual-video-id'); assert.equal(calls[2].options.body.get('seconds'), '8'); assert.equal(calls[2].options.body.get('size'), '1280x720');
  await assert.rejects(video.generate({ prompt: '不支持的视频', duration: 25 }), error => error.code === 'INVALID_INPUT');
  assert.equal(calls.length, 5, 'Invalid parameters must fail before any billed request');
  const media = new MediaFiles({ dataDir: '/unused' }); assert.deepEqual(media.clipDimensions({ ratio: '16:9', resolution: '720p' }), { width: 1280, height: 720 });
});

async function setup(t, { mode = 'live', modelRoutes = routes(), failContent = false } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-model-routing-'));
  const state = { posts: [], calls: [], normalizations: [], compositions: [], failContent };
  const config = { modelRoutes, pollMs: 1, timeoutMs: 1000 };
  const fetchImpl = async (address, options) => {
    const path = new URL(address).pathname; state.calls.push(path);
    assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${key}`);
    if (path === '/v1/images/generations') { const body = JSON.parse(options.body); state.posts.push(body); await delay(2); return json({ data: [{ b64_json: png.toString('base64') }] }); }
    if (path === '/v1/videos') { const body = Object.fromEntries(options.body.entries()); state.posts.push(body); return json({ id: `video_${state.posts.length}`, status: 'queued' }); }
    if (/\/videos\/video_\d+$/.test(path)) return json({ id: path.split('/').at(-1), status: 'completed' });
    if (path.endsWith('/content')) return state.failContent ? json({ error: { message: key } }, 503) : new Response(mp4);
    assert.fail(`Unexpected route ${path}`);
  };
  const file = async (bytes, extension) => { const name = `${crypto.randomUUID()}.${extension}`; await mkdir(join(dataDir, 'outputs'), { recursive: true }); await writeFile(join(dataDir, 'outputs', name), bytes); return { name, bytes, mime: extension === 'png' ? 'image/png' : 'video/mp4', url: `/api/outputs/${name}` }; };
  const media = {
    async ready() { await mkdir(join(dataDir, 'outputs'), { recursive: true }); },
    async saveImageBytes(bytes) { return file(bytes, 'png'); },
    async readImageOutput(url) { return { name: url.split('/').at(-1), url, bytes: png, mime: 'image/png' }; },
    async normalizeClip(output, settings) { state.normalizations.push(settings.duration); return { ...output, duration: settings.duration }; },
    async composeClips(clips, settings) { state.compositions.push(clips.map(clip => clip.duration)); return { ...await file(mp4, 'mp4'), duration: settings.duration }; },
  };
  let app, base;
  const start = async () => { app = await createApp({ dataDir, providerMode: mode, providerConfig: config, fetchImpl, mediaFiles: media, stepMs: 1 }); const { port } = await app.listen(0); base = `http://127.0.0.1:${port}`; };
  await start(); t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { method = 'GET', body, status = 200 } = {}) => { const result = await fetch(base + '/api' + path, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); const value = await result.json(); assert.equal(result.status, status, JSON.stringify(value)); return value; };
  return { state, dataDir, call, async restart(nextRoutes) { await app.close(); if (nextRoutes) config.modelRoutes = nextRoutes; await start(); }, async wait(id) { for (let i = 0; i < 200; i++) { const task = await call('/creative/jobs/' + id); if (!['queued', 'running'].includes(task.status)) return task; await delay(5); } assert.fail('Task did not settle'); } };
}

test('HTTP模型选择持久化到任务，mock明确模拟且不会发送到默认H3', async t => {
  const env = await setup(t, { mode: 'mock', modelRoutes: {} });
  const task = await env.call('/creative/jobs', { method: 'POST', status: 202, body: { tool: 'video', prompt: '商品广告', settings: { modelId: 'seedance-2.5', ratio: '16:9', resolution: '720p', duration: 25 } } });
  const done = await env.wait(task.id); assert.equal(done.status, 'succeeded'); assert.equal(done.mode, 'mock'); assert.match(done.text, /模拟模式/); assert.equal(done.metadata.model.id, 'seedance-2.5');
  assert.equal(env.state.posts.length, 0); await env.restart();
  const stored = await env.call('/creative/jobs/' + task.id); assert.equal(stored.settings.modelId, 'seedance-2.5'); assert.equal(stored.model.name, 'Seedance-2.5');
});

test('普通视频方向进入OpenAI兼容最终multipart并保留已选模型与时长',async t=>{
  const env=await setup(t),job=await env.call('/creative/jobs',{method:'POST',status:202,body:{tool:'video',prompt:'保留桌面的用户动作',skill:'short-drama-reversal',settings:{modelId:'seedance-2.5',ratio:'16:9',resolution:'720p',duration:8}}});
  const done=await env.wait(job.id);assert.equal(done.status,'succeeded',done.error);assert.equal(done.videoCreativeDirection?.id,'short-drama-reversal');
  const post=env.state.posts.at(-1);assert.match(post.prompt,/保留桌面的用户动作/);assert.match(post.prompt,/创作方向：剧情短片 \/ 反转短剧/);assert.match(post.prompt,/可回看的动作铺垫/);assert.equal(post.model,'actual-video-25');assert.equal(post.seconds,'8');assert.equal(post.size,'1280x720');
});

test('HTTP不同图片模型并发路由到独立adapter，25秒视频按选定模型分段并本地合成', async t => {
  const env = await setup(t);
  const catalog = await env.call('/models'); assert.equal(catalog.images[0].configured, true); assert.ok(!JSON.stringify(catalog).includes(key));
  const jobs = await Promise.all(['lc-image-2.5-pro', 'lc-image-2.5-fast'].map(modelId => env.call('/creative/jobs', { method: 'POST', status: 202, body: { tool: 'image', prompt: '商品图片', settings: { modelId } } })));
  const results = await Promise.all(jobs.map(job => env.wait(job.id))); assert.ok(results.every(result => result.status === 'succeeded'));
  assert.deepEqual(env.state.posts.map(post => post.model).sort(), ['actual-image-fast', 'actual-image-pro']);
  assert.deepEqual(results.map(result => result.metadata.model.id), ['lc-image-2.5-pro', 'lc-image-2.5-fast']);
  const video = await env.call('/creative/jobs', { method: 'POST', status: 202, body: { tool: 'video', prompt: '25秒广告', settings: { modelId: 'seedance-2.5', resolution: '720p', duration: 25, audio: false } } });
  const done = await env.wait(video.id); assert.equal(done.status, 'succeeded', done.error); assert.equal(done.outputs[0].duration, 25);
  assert.deepEqual(env.state.posts.slice(2).map(post => [post.model, post.seconds]), [['actual-video-25', '12'], ['actual-video-25', '12'], ['actual-video-25', '4']]);
  assert.deepEqual(env.state.normalizations, [12, 12, 1]); assert.deepEqual(env.state.compositions, [[12, 12, 1]]);
  assert.equal(done.settings.modelId, 'seedance-2.5'); assert.equal(done.metadata.videoModel, 'actual-video-25');
  const persisted = JSON.stringify(readStoreSnapshot(env.dataDir)); assert.ok(!persisted.includes(key)); assert.ok(!persisted.includes('mapped.invalid'));
});

test('未配置、错误类型和超出真实协议能力的模型提交在上游调用前拒绝', async t => {
  const env = await setup(t);
  const post = (modelId, tool = 'video', extra = {}) => env.call('/creative/jobs', { method: 'POST', status: modelId === 'seedance-2.0' ? 503 : 400, body: { tool, prompt: '广告', settings: { modelId, resolution: '720p', duration: 8, ...extra } } });
  assert.equal((await post('seedance-2.0')).code, 'MODEL_NOT_CONFIGURED');
  assert.equal((await post('unknown-model')).code, 'INVALID_MODEL');
  assert.equal((await post('lc-image-2.5-pro')).code, 'MODEL_KIND_MISMATCH');
  assert.equal((await post('seedance-2.5', 'video', { ratio: '1:1' })).code, 'MODEL_CAPABILITY_MISMATCH');
  assert.equal(env.state.calls.length, 0);
});

test('兼容视频恢复绑定所选模型与接口身份，改凭据拒绝查询、还原后只GET原任务', async t => {
  const env = await setup(t, { failContent: true });
  const job = await env.call('/creative/jobs', { method: 'POST', status: 202, body: { tool: 'video', prompt: '旋转广告', settings: { modelId: 'wan-3.0', resolution: '720p', duration: 8 } } });
  const failed = await env.wait(job.id); assert.equal(failed.status, 'failed'); assert.equal(failed.recovery.available, true); assert.equal(env.state.posts.length, 1);
  assert.ok(!failed.error.includes(key)); const callCount = env.state.calls.length;
  const changed = routes(); changed['wan-3.0'].apiKey = 'changed-test-key'; await env.restart(changed);
  const denied = await env.call(`/creative/jobs/${job.id}/resume`, { method: 'POST', body: {}, status: 409 }); assert.equal(denied.code, 'RECOVERY_PROVIDER_CHANGED'); assert.equal(env.state.calls.length, callCount);
  env.state.failContent = false; await env.restart(routes());
  await env.call(`/creative/jobs/${job.id}/resume`, { method: 'POST', body: {}, status: 202 });
  const done = await env.wait(job.id); assert.equal(done.status, 'succeeded', done.error); assert.equal(env.state.posts.length, 1); assert.equal(done.settings.modelId, 'wan-3.0');
});
