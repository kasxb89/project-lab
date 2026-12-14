import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { IMAGE_SET_MODULES } from './creative-tools.mjs';
import { readStoreSnapshot } from './store.mjs';

const imageIds = ['lc-image-2.5-pro', 'lc-image-2.5-fast'];
const videoIds = ['seedance-2.5', 'seedance-2.0', 'seedance-2.0-fast', 'wan-3.0', 'seedance-2.0-mini'];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(100)]);
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const mappings = () => Object.fromEntries([...imageIds, ...videoIds].map(id => [id, {
  protocol: imageIds.includes(id) ? 'openai-images' : 'openai-videos',
  baseUrl: `https://${id}.invalid/v1`, apiKey: `fixture-secret-${id}`, model: `actual-${id}`,
}]));

async function fixture(t, { routes = mappings(), ambiguous = false, native = false } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-model-safety-'));
  const calls = [], config = { modelRoutes: routes, timeoutMs: 1000, pollMs: 1,
    ...(native ? { imageProvider: 'poryf', imageBaseUrl: 'https://native-image.invalid/v1', imageKey: 'native-image-secret', videoBaseUrl: 'https://native-video.invalid', videoKey: 'native-video-secret' } : {}),
  };
  const file = async (bytes, extension) => {
    const name = `${crypto.randomUUID()}.${extension}`; await mkdir(join(dataDir, 'outputs'), { recursive: true }); await writeFile(join(dataDir, 'outputs', name), bytes);
    return { name, bytes, mime: extension === 'png' ? 'image/png' : 'video/mp4', url: `/api/outputs/${name}` };
  };
  const media = {
    async ready() { await mkdir(join(dataDir, 'outputs'), { recursive: true }); },
    async image(asset) { return { bytes: await readFile(join(dataDir, 'assets', asset.id)), mime: 'image/png', name: asset.id + '.png' }; },
    async saveImageBytes(bytes) { return file(bytes, 'png'); },
    async readImageOutput(url) { const name = url.split('/').at(-1); return { name, bytes: await readFile(join(dataDir, 'outputs', name)), mime: 'image/png', url }; },
    async normalizeClip(output, settings) { return { ...output, duration: settings.duration }; },
    async composeClips(_, settings) { return { ...await file(mp4, 'mp4'), duration: settings.duration }; },
  };
  let app, base;
  const fetchImpl = async (address, options = {}) => {
    const url = new URL(String(address));
    const id = url.hostname.replace(/\.invalid$/, '');
    assert([...imageIds, ...videoIds].includes(id), '模型选择不能静默落到默认 H3/原生图片服务');
    const route = config.modelRoutes[id]; assert(route);
    assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${route.apiKey}`);
    assert.equal(options.redirect, 'error');
    const body = options.body instanceof FormData ? Object.fromEntries(options.body.entries()) : options.body ? JSON.parse(options.body) : undefined;
    const refs = options.body instanceof FormData ? options.body.getAll('image[]').length : 0;
    calls.push({ id, path: url.pathname, method: options.method || 'GET', body, refs });
    if (options.method === 'POST') {
      assert.equal(body.model, route.model);
      if (ambiguous) throw new Error(`accepted remotely; ${route.apiKey}; https://private.example.test/internal`);
      if (imageIds.includes(id)) { assert(['/v1/images/generations', '/v1/images/edits'].includes(url.pathname)); return json({ data: [{ b64_json: png.toString('base64') }] }); }
      assert.equal(url.pathname, '/v1/videos'); return json({ id: 'controlled_video', status: 'queued' });
    }
    if (url.pathname === '/v1/videos/controlled_video') return json({ id: 'controlled_video', status: 'completed' });
    if (url.pathname === '/v1/videos/controlled_video/content') return new Response(mp4);
    assert.fail('未实现的受控请求');
  };
  const start = async () => { app = await createApp({ dataDir, providerMode: 'live', providerConfig: config, fetchImpl, mediaFiles: media }); const { port } = await app.listen(0); base = `http://127.0.0.1:${port}`; };
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  await start();
  const request = (path, { method = 'GET', body } = {}) => fetch(base + '/api' + path, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const call = async (path, { status = 200, ...options } = {}) => { const response = await request(path, options), value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return value; };
  return {
    call, calls, request, dataDir, get app() { return app; },
    async upload() { const form = new FormData(); form.set('file', new Blob([png], { type: 'image/png' }), 'reference.png'); form.set('kind', 'product'); const response = await fetch(base + '/api/assets', { method: 'POST', body: form }); assert.equal(response.status, 201); return response.json(); },
    async wait(id) { for (let attempt = 0; attempt < 200; attempt++) { const task = await call('/creative/jobs/' + id); if (!['queued', 'running'].includes(task.status)) return task; await delay(5); } assert.fail('受控模型任务未结束'); },
    async restart(nextRoutes) { await app.close(); app = undefined; if (nextRoutes) config.modelRoutes = nextRoutes; await start(); },
  };
}

const input = id => ({ tool: imageIds.includes(id) ? 'image' : 'video', prompt: '受控商品广告', settings: { modelId: id, ratio: '16:9', resolution: imageIds.includes(id) ? '1k' : '720p', duration: 8 } });
const imagePlan = { productName: '已确认商品', productDescription: '用户提供实物', sellingPoints: ['卖点待确认'], audience: '消费者', visualStyle: '自然光', identityConstraints: '保留商品结构', modules: IMAGE_SET_MODULES.map(name => ({ name, prompt: '保留真实商品外观' })) };
const setInput = id => ({ tool: 'image-set', prompt: '保持商品身份', assetIds: [id], settings: { modelId: imageIds[0], ratio: '1:1', imageResolution: '1k' }, modules: IMAGE_SET_MODULES.map((name, index) => ({ name, count: index === 0 ? 2 : 0 })), imagePlan, planConfirmed: true });

test('模型一致性：原站七模型分别使用所配置网关和实际 model，绝不回退原生 H3/图片接口', async t => {
  const env = await fixture(t, { native: true });
  const jobs = await Promise.all([...imageIds, ...videoIds].map(id => env.call('/creative/jobs', { method: 'POST', body: input(id), status: 202 })));
  const results = await Promise.all(jobs.map(job => env.wait(job.id))); assert(results.every(task => task.status === 'succeeded'), results.map(task => task.error).join(';'));
  assert.deepEqual(env.calls.filter(call => call.method === 'POST').map(call => call.body.model).sort(), [...imageIds, ...videoIds].map(id => 'actual-' + id).sort());
  assert.deepEqual(results.map(task => task.model.id), [...imageIds, ...videoIds]);
  for (const call of env.calls.filter(call => videoIds.includes(call.id) && call.method === 'POST')) { assert.equal(call.body.seconds, '8'); assert.equal(call.body.size, '1280x720'); }
  const serialized = JSON.stringify({ models: await env.call('/models'), jobs: await env.call('/creative/jobs'), snapshot: readStoreSnapshot(env.dataDir) });
  assert.doesNotMatch(serialized, /fixture-secret-|native-image-secret|native-video-secret|\.invalid\/v1/);
});

test('模型一致性：有默认原生服务但七模型未映射时，全部返回503且没有任何付费请求', async t => {
  const env = await fixture(t, { routes: {}, native: true });
  for (const id of [...imageIds, ...videoIds]) assert.equal((await env.call('/creative/jobs', { method: 'POST', body: input(id), status: 503 })).code, 'MODEL_NOT_CONFIGURED');
  assert.equal(env.calls.length, 0); assert.deepEqual(await env.call('/creative/jobs'), []);
});

for (const id of [imageIds[0], videoIds[0]]) test(`模型一致性：${id} 提交后断网不自动重试，重启后 retry/resume 仍拒绝且不泄漏密钥`, async t => {
  const env = await fixture(t, { ambiguous: true });
  const job = await env.call('/creative/jobs', { method: 'POST', body: input(id), status: 202 }), failed = await env.wait(job.id);
  assert.equal(failed.status, 'failed'); assert.equal(failed.recovery.code, 'AMBIGUOUS_UPSTREAM_SUBMISSION'); assert.equal(env.calls.length, 1);
  assert.doesNotMatch(JSON.stringify(failed), /fixture-secret-|private\.example/);
  await env.restart();
  for (const action of ['retry', 'resume']) assert.equal((await env.call(`/creative/jobs/${job.id}/${action}`, { method: 'POST', body: {}, status: 409 })).code, 'AMBIGUOUS_UPSTREAM_SUBMISSION');
  assert.equal(env.calls.length, 1); assert.doesNotMatch(JSON.stringify(readStoreSnapshot(env.dataDir)), /fixture-secret-|private\.example/);
});

test('模型一致性：映射声明的参数与素材上限在收费前校验', async t => {
  const routes = mappings(); routes[videoIds[0]].capabilities = { ratios: ['16:9'], resolutions: ['720p'], durations: [8], maxImages: 0 };
  const env = await fixture(t, { routes }), asset = await env.upload();
  for (const override of [{ ratio: '9:16' }, { resolution: '1080p' }, { duration: 9 }]) assert.equal((await env.call('/creative/jobs', { method: 'POST', body: { ...input(videoIds[0]), settings: { ...input(videoIds[0]).settings, ...override } }, status: 400 })).code, 'MODEL_CAPABILITY_MISMATCH');
  assert.equal((await env.call('/creative/jobs', { method: 'POST', body: { ...input(videoIds[0]), assetIds: [asset.id] }, status: 400 })).code, 'MODEL_INPUT_UNSUPPORTED');
  assert.equal(env.calls.length, 0);
});

test('模型一致性：尚未执行的队列任务重启后不能静默改用同 ID 的新模型映射', async t => {
  const env = await fixture(t);
  // Hold the queue before its first claim, matching a persisted queued request
  // when a process stops or its workers are still occupied with earlier tasks.
  env.app.queue.pump = () => {};
  const task = await env.call('/creative/jobs', { method: 'POST', body: input(imageIds[0]), status: 202 });
  assert.equal(task.status, 'queued'); assert.equal(env.calls.length, 0);
  const changed = mappings(); changed[imageIds[0]].model = 'replacement-model'; changed[imageIds[0]].apiKey = 'replacement-account-key';
  await env.restart(changed); await env.wait(task.id);
  assert.equal(env.calls.length, 0, '旧队列请求在恢复时用新模型/新账号提交了收费请求，应拒绝并要求重新确认');
});

test('模型一致性：套图自动风格参考不得越过所选模型 maxImages', async t => {
  const routes = mappings(); routes[imageIds[0]].capabilities = { maxImages: 1 };
  const env = await fixture(t, { routes }), asset = await env.upload();
  const job = await env.call('/creative/jobs', { method: 'POST', body: setInput(asset.id), status: 202 }); await env.wait(job.id);
  assert(env.calls.filter(call => call.method === 'POST').every(call => call.refs <= 1), '首张成图追加为风格参考后，实际收费请求超过声明的 maxImages=1');
});

test('模型一致性：逐张编辑的源图与原始商品图合计不得越过 maxImages', async t => {
  const routes = mappings(); routes[imageIds[0]].capabilities = { maxImages: 1 };
  const env = await fixture(t, { routes }), product = await env.upload(), source = await env.upload();
  const response = await env.request('/creative/jobs', { method: 'POST', body: { ...setInput(product.id), moduleIndex: 0, itemIndex: 0, sourceImageId: source.id, editInstruction: '只修改背景' } });
  const value = await response.json();
  if (response.status === 202) await env.wait(value.id); else assert.equal(response.status, 400, JSON.stringify(value));
  assert.equal(env.calls.length, 0, '源图未计入能力检查，违规的两图编辑请求已经提交上游');
});
