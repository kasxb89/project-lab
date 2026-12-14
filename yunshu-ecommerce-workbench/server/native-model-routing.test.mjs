import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { readStoreSnapshot } from './store.mjs';

const ids = ['seedance-2.5', 'seedance-2.0', 'seedance-2.0-fast', 'seedance-2.0-mini', 'wan-3.0'];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(100)]);
const wav = Buffer.alloc(48); wav.write('RIFF'); wav.writeUInt32LE(40, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(4, 40);
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const mappings = () => Object.fromEntries(ids.map(id => [id, { protocol: id === 'wan-3.0' ? 'dashscope-videos' : 'ark-videos', ...(id === 'wan-3.0' ? {} : { profile: id }), baseUrl: `https://${id}.invalid/api/${id === 'wan-3.0' ? 'v1' : 'v3'}`, apiKey: 'fixture-native-key-' + id, model: id === 'wan-3.0' ? 'wan3.0-video' : 'verified-' + id }]));
const input = (id, extra = {}) => ({ tool: 'video', prompt: '真实商品动作要求', assetIds: [], settings: { modelId: id, ratio: '16:9', resolution: '720p', duration: 8 }, ...extra });

async function fixture(t, { bridge = false, failDownload = false, modelRoutes, failSliceAt, failUploadAt, bridgeResult } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-native-model-http-'));
  const state = { calls: [], posts: [], uploads: [], slices: [], normalizations: [], compositions: [], downloads: [], failDownload };
  const config = { modelRoutes: modelRoutes || mappings(), pollMs: 1, timeoutMs: 1000, ...(bridge ? { modelReferenceUpload: { baseUrl: 'https://upload-bridge.invalid/upload', apiKey: 'fixture-bridge-secret' } } : {}) };
  const output = async (bytes, extension) => { const name = `${crypto.randomUUID()}.${extension}`; await mkdir(join(dataDir, 'outputs'), { recursive: true }); await writeFile(join(dataDir, 'outputs', name), bytes); return { name, bytes, url: `/api/outputs/${name}`, mime: extension === 'mp4' ? 'video/mp4' : 'image/png' }; };
  const media = {
    async ready() { await mkdir(join(dataDir, 'outputs'), { recursive: true }); },
    async image(asset) { return { bytes: await readFile(join(dataDir, 'assets', asset.id)), name: asset.id + '.png', mime: 'image/png' }; },
    async audio(asset) { return { bytes: await readFile(join(dataDir, 'assets', asset.id)), name: asset.id + '.wav', mime: 'audio/wav', duration: asset.duration }; },
    async video(asset) { return { bytes: await readFile(join(dataDir, 'assets', asset.id)), name: asset.id + '.mp4', mime: 'video/mp4', duration: asset.duration }; },
    async duration(asset) { return asset.duration; },
    async referenceClip(asset, range) { state.slices.push({ assetId: asset.id, ...range }); return { bytes: Buffer.concat([mp4, Buffer.from(`${range.start}-${range.end}`)]), name: asset.id + '.mp4', mime: 'video/mp4', duration: state.slices.length === failSliceAt ? 99 : Math.max(2, range.end - range.start), sourceStart: range.start, sourceEnd: range.end }; },
    async download(url, kind) { assert.equal(kind, 'video'); assert.equal(new URL(url).hostname, 'results.invalid'); state.downloads.push(url); if (state.failDownload) throw new Error('controlled local download failure'); return output(mp4, 'mp4'); },
    async normalizeClip(file, settings) { state.normalizations.push(settings.duration); return { ...file, duration: settings.duration }; },
    async composeClips(clips, settings) { state.compositions.push(clips.map(clip => clip.duration)); return { ...await output(mp4, 'mp4'), duration: settings.duration }; },
  };
  const fetchImpl = async (address, options = {}) => {
    const url = new URL(String(address));
    if (url.hostname === 'upload-bridge.invalid') {
      assert.equal(options.method, 'POST'); assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer fixture-bridge-secret'); assert(options.body instanceof FormData);
      const form = options.body, file = form.get('file'), bytes = Buffer.from(await file.arrayBuffer());
      assert.equal(form.get('sha256'), createHash('sha256').update(bytes).digest('hex')); assert(ids.includes(form.get('modelId')));
      const record = { assetId: form.get('assetId'), modelId: form.get('modelId'), kind: form.get('kind'), protocol: form.get('protocol'), size: bytes.length }; state.uploads.push(record);
      if (state.uploads.length === failUploadAt) return json({ error: 'fixture-bridge-secret controlled failure' }, 503);
      return json({ url: bridgeResult || 'https://references.invalid/upload-' + state.uploads.length + (record.kind === 'audio' ? '.wav' : '.mp4') });
    }
    const id = url.hostname.replace(/\.invalid$/, ''); assert(ids.includes(id), '只能调用所选原生模型的受控服务'); const route = config.modelRoutes[id];
    assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer ' + route.apiKey); assert.equal(options.redirect, 'error');
    state.calls.push({ id, method: options.method || 'GET', path: url.pathname });
    if (options.method === 'POST') {
      assert.equal(typeof options.body, 'string'); const body = JSON.parse(options.body); assert.equal(body.model, route.model);
      const taskId = 'native_' + (state.posts.length + 1); state.posts.push({ id, taskId, path: url.pathname, body });
      if (id === 'wan-3.0') { assert.equal(new Headers(options.headers).get('X-DashScope-Async'), 'enable'); return json({ output: { task_id: taskId, task_status: 'PENDING' } }); }
      return json({ id: taskId });
    }
    const taskId = url.pathname.split('/').at(-1); assert(state.posts.some(post => post.taskId === taskId));
    return id === 'wan-3.0' ? json({ output: { task_id: taskId, task_status: 'SUCCEEDED', video_url: 'https://results.invalid/' + taskId + '.mp4' } }) : json({ id: taskId, status: 'succeeded', content: { video_url: 'https://results.invalid/' + taskId + '.mp4' } });
  };
  let app, base;
  const start = async () => { app = await createApp({ dataDir, providerMode: 'live', providerConfig: config, fetchImpl, mediaFiles: media }); const { port } = await app.listen(0); base = `http://127.0.0.1:${port}`; };
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); }); await start();
  const request = (path, { method = 'GET', body } = {}) => fetch(base + '/api' + path, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const call = async (path, { status = 200, ...options } = {}) => { const response = await request(path, options), value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return value; };
  return { state, config, dataDir, call, request,
    async upload(kind = 'product', duration) { const type = kind === 'audio' ? 'audio/wav' : kind === 'reference' ? 'video/mp4' : 'image/png', bytes = kind === 'audio' ? wav : kind === 'reference' ? mp4 : png; const form = new FormData(); form.set('file', new Blob([bytes], { type }), 'input.' + type.split('/')[1]); form.set('kind', kind); form.set('metadata', JSON.stringify(duration ? { duration } : {})); const response = await fetch(base + '/api/assets', { method: 'POST', body: form }); const value = await response.json(); assert.equal(response.status, 201, JSON.stringify(value)); return value; },
    async wait(id) { for (let attempt = 0; attempt < 200; attempt++) { const task = await call('/creative/jobs/' + id); if (!['queued', 'running'].includes(task.status)) return task; await delay(5); } assert.fail('原生受控任务未结束'); },
    async restart(routes) { await app.close(); app = undefined; if (routes) config.modelRoutes = routes; await start(); },
  };
}

test('原生HTTP：四个Seedance与Wan分别使用原生路径和显式model，支持原生480p', async t => {
  const env = await fixture(t);
  for (const id of ids) {
    const task = await env.call('/creative/jobs', { method: 'POST', body: { ...input(id), settings: { ...input(id).settings, resolution: '480p' } }, status: 202 });
    const done = await env.wait(task.id); assert.equal(done.status, 'succeeded', done.error); assert.equal(done.settings.modelId, id);
  }
  assert.equal(env.state.posts.length, 5);
  for (const post of env.state.posts) {
    assert.equal(post.path, post.id === 'wan-3.0' ? '/api/v1/services/aigc/video-generation/video-synthesis' : '/api/v3/contents/generations/tasks');
    assert.equal(post.id === 'wan-3.0' ? post.body.parameters.resolution : post.body.resolution, post.id === 'wan-3.0' ? '480P' : '480p');
    assert.equal(post.body.seconds, undefined); assert.equal(post.body.size, undefined);
  }
});

test('普通视频方向在Ark与DashScope最终原生HTTP请求中生效，保留原参数与用户要求',async t=>{
  const env=await fixture(t);
  for(const id of ['seedance-2.5','wan-3.0']){
    const job=await env.call('/creative/jobs',{method:'POST',status:202,body:input(id,{skill:'advertising-brand-story'})});
    const done=await env.wait(job.id);assert.equal(done.status,'succeeded',done.error);assert.equal(done.videoCreativeDirection?.id,'advertising-brand-story');
    const post=env.state.posts.at(-1),prompt=id==='wan-3.0'?post.body.input.prompt:post.body.content.find(part=>part.type==='text').text;
    assert.match(prompt,/真实商品动作要求/);assert.match(prompt,/创作方向：品牌广告 \/ 品牌故事/);assert.match(prompt,/关键行动和结果讲述品牌/);assert.doesNotMatch(prompt,/只返回一个严格JSON/);
    assert.equal(id==='wan-3.0'?post.body.parameters.duration:post.body.duration,8);
    assert.equal(id==='wan-3.0'?post.body.parameters.resolution:post.body.resolution,id==='wan-3.0'?'720P':'720p');
    assert.equal(done.settings.ratio,'16:9');
  }
});

test('原生HTTP：1080p仅已支持的profile可收费提交，Fast/Mini拒绝且目录如实披露', async t => {
  const env = await fixture(t), models = (await env.call('/models')).videos;
  for (const id of ids) {
    const allowed = !['seedance-2.0-fast', 'seedance-2.0-mini'].includes(id);
    assert.equal(models.find(model => model.id === id).capabilities.resolutions.includes('1080p'), allowed);
    const value = await env.call('/creative/jobs', { method: 'POST', body: { ...input(id), settings: { ...input(id).settings, resolution: '1080p' } }, status: allowed ? 202 : 400 });
    if (allowed) assert.equal((await env.wait(value.id)).status, 'succeeded'); else assert.equal(value.code, 'MODEL_CAPABILITY_MISMATCH');
  }
  assert.equal(env.state.posts.length, 3);
});

test('原生HTTP：2.5目标60秒为两次30秒，2.0目标25秒分段均不超过15秒并合成', async t => {
  const env = await fixture(t);
  for (const [id, duration, maximum] of [['seedance-2.5', 60, 30], ['seedance-2.0', 25, 15]]) {
    const task = await env.call('/creative/jobs', { method: 'POST', body: { ...input(id), settings: { ...input(id).settings, duration } }, status: 202 });
    const done = await env.wait(task.id); assert.equal(done.status, 'succeeded', done.error); assert.equal(done.outputs.find(output => output.outputRole === 'final').duration, duration);
    const posts = env.state.posts.filter(post => post.id === id); assert.equal(posts.length, 2); assert(posts.every(post => post.body.duration >= 4 && post.body.duration <= maximum));
    if (id === 'seedance-2.5') assert.deepEqual(posts.map(post => post.body.duration), [30, 30]);
  }
  assert.deepEqual(env.state.compositions.map(clips => clips.reduce((sum, value) => sum + value, 0)), [60, 25]);
});

test('原生HTTP：导演稿25秒按13+12镜头边界执行，wire提示保留本镜内容而没有H3参考标记', async t => {
  const env = await fixture(t), product = await env.upload();
  const scene = (start, end, title) => ({ start, end, title, description: '保留真实商品', dialogue: title + '台词', camera: '稳定运镜', prompt: '仅执行本镜动作', assetIds: [product.id] });
  const directorPlan = { title: '两镜广告', summary: '完整产品展示', audioAssetIds: [], scenes: [scene(0, 13, 'ONLY_FIRST_SCENE'), scene(13, 25, 'ONLY_LAST_SCENE')] };
  const task = await env.call('/creative/jobs', { method: 'POST', body: input('seedance-2.0', { assetIds: [product.id], settings: { ...input('seedance-2.0').settings, duration: 25 }, directorPlan }), status: 202 });
  const done = await env.wait(task.id); assert.equal(done.status, 'succeeded', done.error); assert.deepEqual(env.state.posts.map(post => post.body.duration), [13, 12]);
  const prompts = env.state.posts.map(post => post.body.content.find(item => item.type === 'text').text);
  assert.match(prompts[0], /ONLY_FIRST_SCENE/); assert.doesNotMatch(prompts[0], /ONLY_LAST_SCENE/); assert.match(prompts[1], /ONLY_LAST_SCENE/); assert.doesNotMatch(prompts[1], /ONLY_FIRST_SCENE/);
  prompts.forEach(prompt => assert.doesNotMatch(prompt, /<(?:Picture|Video|Audio) \d+>/)); assert.deepEqual(env.state.compositions, [[13, 12]]);
});

test('原生HTTP：未配置目录仍使用官方profile预览，保持mapping-required并拒绝提交', async t => {
  const env = await fixture(t, { modelRoutes: {} }), videos = (await env.call('/models')).videos;
  for (const [id, images, maxDuration, has1080] of [['seedance-2.5', 30, 30, true], ['seedance-2.0', 9, 15, true], ['seedance-2.0-fast', 9, 15, false], ['seedance-2.0-mini', 9, 15, false], ['wan-3.0', 10, 30, true]]) {
    const model = videos.find(item => item.id === id); assert.equal(model.configurationStatus, 'mapping-required'); assert.equal(model.executionMode, 'unavailable');
    assert.equal(model.capabilities.maxImages, images); assert.equal(model.capabilities.maxGenerationDuration, maxDuration); assert.equal(model.capabilities.resolutions.includes('1080p'), has1080);
    assert.equal((await env.call('/creative/jobs', { method: 'POST', body: input(id), status: 503 })).code, 'MODEL_NOT_CONFIGURED');
  }
  assert.equal(env.state.posts.length, 0);
});

test('原生HTTP：2.5接受30图与40项合法组合，31图和41项在收费前拒绝', async t => {
  const env = await fixture(t, { bridge: true }), images = [], videos = [];
  for (let index = 0; index < 31; index++) images.push(await env.upload());
  for (let index = 0; index < 10; index++) videos.push(await env.upload('reference', 2));
  const create = assets => env.call('/creative/jobs', { method: 'POST', body: input('seedance-2.5', { assetIds: assets.map(asset => asset.id) }), status: 202 });
  const thirty = await create(images.slice(0, 30)); assert.equal((await env.wait(thirty.id)).status, 'succeeded');
  const forty = await create([...images.slice(0, 30), ...videos]); assert.equal((await env.wait(forty.id)).status, 'succeeded');
  const calls = env.state.posts.length;
  for (const selected of [images, [...images, ...videos]]) await env.call('/creative/jobs', { method: 'POST', body: input('seedance-2.5', { assetIds: selected.map(asset => asset.id) }), status: 400 });
  assert.equal(env.state.posts.length, calls); assert.equal(calls, 2);
  assert.equal(env.state.posts[1].body.content.filter(item => item.type === 'image_url').length, 30); assert.equal(env.state.posts[1].body.content.filter(item => item.type === 'video_url').length, 10);
});

test('原生HTTP：本地图与Ark音频使用data URL，服务端真实时长仅预检不进入content JSON', async t => {
  const env = await fixture(t), first = await env.upload(), second = await env.upload(), voice = await env.upload('audio', 5);
  const task = await env.call('/creative/jobs', { method: 'POST', body: input('seedance-2.0', { assetIds: [first.id, second.id, voice.id] }), status: 202 });
  const done = await env.wait(task.id); assert.equal(done.status, 'succeeded', done.error);
  const references = env.state.posts[0].body.content.filter(item => item.type !== 'text');
  assert.equal(references.filter(item => item.type === 'image_url').length, 2); assert(references.filter(item => item.type === 'image_url').every(item => item.image_url.url.startsWith('data:image/png;base64,')));
  assert.equal(references.find(item => item.type === 'audio_url').audio_url.url.startsWith('data:audio/wav;base64,'), true); assert(references.every(item => item.duration === undefined));
  assert.equal(env.state.uploads.length, 0);
});

test('原生HTTP：私有本地视频没有上传桥接或服务端映射时零生成POST', async t => {
  const env = await fixture(t), reference = await env.upload('reference', 6);
  for (const id of ['seedance-2.0', 'wan-3.0']) {
    const response = await env.request('/creative/jobs', { method: 'POST', body: input(id, { assetIds: [reference.id] }) }), value = await response.json();
    if (response.status === 202) assert.equal((await env.wait(value.id)).status, 'failed'); else assert([400, 503].includes(response.status), JSON.stringify(value));
  }
  assert.equal(env.state.posts.length, 0); assert.equal(env.state.uploads.length, 0);
});

test('原生HTTP：Wan 本地图/视频/音频混合参考走data与真实上传桥接，不丢声音素材', async t => {
  const env = await fixture(t, { bridge: true }), product = await env.upload(), reference = await env.upload('reference', 6), voice = await env.upload('audio', 3);
  const task = await env.call('/creative/jobs', { method: 'POST', body: input('wan-3.0', { assetIds: [product.id, reference.id, voice.id] }), status: 202 });
  const done = await env.wait(task.id); assert.equal(done.status, 'succeeded', done.error);
  assert.deepEqual(env.state.uploads.map(upload => upload.kind).sort(), ['audio', 'video']);
  const body = env.state.posts[0].body; assert.deepEqual(body.input.media.map(item => item.type), ['reference_image', 'reference_video', 'reference_audio']);
  assert(body.input.media[0].url.startsWith('data:image/png;base64,')); assert(body.input.media.slice(1).every(item => item.url.startsWith('https://references.invalid/')));
  assert.equal(body.parameters.audio, true); assert(body.input.media.every(item => item.duration === undefined));
});

test('原生HTTP：上传桥接接收实际bytes/hash，长clone先真实切片再上传；凭据与参考地址不出历史', async t => {
  const env = await fixture(t, { bridge: true }), reference = await env.upload('reference', 40), product = await env.upload();
  const task = await env.call('/creative/jobs', { method: 'POST', body: input('seedance-2.0', { tool: 'clone', assetIds: [reference.id, product.id], settings: { ...input('seedance-2.0').settings, duration: 25 } }), status: 202 });
  const done = await env.wait(task.id); assert.equal(done.status, 'succeeded', done.error); assert(env.state.slices.length >= 3); assert.equal(env.state.uploads.length, env.state.slices.length);
  assert(env.state.slices.every(range => range.end > range.start && range.end - range.start <= 15)); assert.equal(env.state.slices[0].start, 0); assert.equal(env.state.slices.at(-1).end, 40);
  assert(env.state.uploads.every(upload => upload.assetId === reference.id && upload.modelId === 'seedance-2.0' && upload.protocol === 'ark-videos' && upload.kind === 'video'));
  assert(env.state.posts.every(post => post.body.content.some(item => item.type === 'video_url' && item.video_url.url.startsWith('https://references.invalid/'))));
  const serialized = JSON.stringify({ history: await env.call('/creative/jobs'), catalog: await env.call('/models'), snapshot: readStoreSnapshot(env.dataDir) });
  assert.doesNotMatch(serialized, /fixture-native-key-|fixture-bridge-secret|upload-bridge\.invalid|references\.invalid/);
});

for (const failure of ['probe', 'upload']) test(`原生HTTP：后段${failure}失败时尚未发送任何生成POST`, async t => {
  const env = await fixture(t, { bridge: true, ...(failure === 'probe' ? { failSliceAt: 3 } : { failUploadAt: 3 }) }), reference = await env.upload('reference', 40);
  const task = await env.call('/creative/jobs', { method: 'POST', body: input('seedance-2.0', { tool: 'clone', assetIds: [reference.id], settings: { ...input('seedance-2.0').settings, duration: 25 } }), status: 202 });
  const failed = await env.wait(task.id); assert.equal(failed.status, 'failed'); assert.equal(env.state.posts.length, 0); assert.equal(env.state.slices.length, 3);
  assert.equal(env.state.uploads.length, failure === 'probe' ? 0 : 3); assert.doesNotMatch(JSON.stringify(failed), /fixture-bridge-secret/);
});

test('原生HTTP：桥接回传协议不匹配或伪本地地址，创建任务前明确失败', async t => {
  for (const address of ['mm_file://not-uploaded', '/api/assets/local/file', 'oss://dashscope-instant/wrong-provider/video.mp4']) {
    const env = await fixture(t, { bridge: true, bridgeResult: address }), reference = await env.upload('reference', 6);
    const task = await env.call('/creative/jobs', { method: 'POST', body: input('seedance-2.0', { assetIds: [reference.id] }), status: 202 });
    assert.equal((await env.wait(task.id)).status, 'failed'); assert.equal(env.state.posts.length, 0); assert.equal(env.state.uploads.length, 1);
  }
});

test('原生HTTP：已提交原ID恢复仅查询，修改同ID映射后先拒绝且不再提交', async t => {
  const env = await fixture(t, { failDownload: true });
  const task = await env.call('/creative/jobs', { method: 'POST', body: input('seedance-2.0'), status: 202 }), failed = await env.wait(task.id);
  assert.equal(failed.status, 'failed'); assert.equal(failed.recovery.available, true); assert.equal(env.state.posts.length, 1);
  const changed = mappings(); changed['seedance-2.0'].apiKey = 'other-native-fixture-key'; await env.restart(changed); const callCount = env.state.calls.length;
  assert.equal((await env.call(`/creative/jobs/${task.id}/resume`, { method: 'POST', body: {}, status: 409 })).code, 'RECOVERY_PROVIDER_CHANGED'); assert.equal(env.state.calls.length, callCount);
  await env.restart(mappings()); env.state.failDownload = false;
  await env.call(`/creative/jobs/${task.id}/resume`, { method: 'POST', body: {}, status: 202 }); const done = await env.wait(task.id);
  assert.equal(done.status, 'succeeded', done.error); assert.equal(env.state.posts.length, 1); assert(env.state.calls.filter(call => call.method === 'GET').length >= 2);
});
