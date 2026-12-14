import test from 'node:test';
import assert from 'node:assert/strict';
import { ArkVideoClient, arkVideoCapabilities } from './ark-video.mjs';
import { DashScopeVideoClient, dashscopeVideoCapabilities } from './dashscope-video.mjs';

const key = 'native-fixture-key-not-for-real-calls';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const text = { type: 'text', text: '保留商品外观，参考视频动作与音频节奏' };
const image = url => ({ type: 'image_url', image_url: { url: url || 'data:image/png;base64,YWJj' }, role: 'reference_image' });
const video = (duration = 4, url = 'https://reference.example.test/motion.mp4') => ({ type: 'video_url', video_url: { url }, role: 'reference_video', duration });
const audio = (duration = 3, url = 'https://reference.example.test/voice.mp3') => ({ type: 'audio_url', audio_url: { url }, role: 'reference_audio', duration });

function client(kind, { fetchImpl, profile = 'seedance-2.0', ...extra } = {}) {
  const options = { baseUrl: `https://${kind}.example.test/api/${kind === 'ark' ? 'v3' : 'v1'}`, apiKey: key, model: kind === 'ark' ? 'explicit-verified-model-id' : 'wan3.0-video', pollMs: 1, timeoutMs: 1000, fetchImpl: fetchImpl || (() => assert.fail('无效输入不能发上游请求')), ...extra };
  return kind === 'ark' ? new ArkVideoClient({ ...options, profile }) : new DashScopeVideoClient(options);
}

test('Ark 原生 JSON 多模态：一次创建、先持久任务ID、再仅GET轮询 content.video_url', async () => {
  const calls = [], progress = []; let submitted;
  const ark = client('ark', { fetchImpl: async (address, options) => {
    const url = new URL(address); calls.push({ path: url.pathname, method: options.method, body: options.body && JSON.parse(options.body) });
    assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${key}`); assert.equal(options.redirect, 'error');
    if (options.method === 'POST') return json({ id: 'cgt_controlled' });
    assert.equal(submitted, 'cgt_controlled', '查询前必须交付提交ID供持久化');
    return json({ id: submitted, status: calls.length === 2 ? 'queued' : calls.length === 3 ? 'running' : 'succeeded', content: { video_url: 'https://result.example.test/video.mp4' } });
  } });
  const result = await ark.generate({ content: [text, image(), image('asset://asset_controlled'), video(), audio(3, 'data:audio/wav;base64,YWJj')], ratio: '4:3', resolution: '1080p', duration: 15, audio: false, onSubmitted(id) { submitted = id; }, onProgress(value, label) { progress.push({ value, label }); } });
  assert.deepEqual(result, { taskId: submitted, videoUrl: 'https://result.example.test/video.mp4', videoModel: ark.model, videoProvider: 'ark' });
  assert.deepEqual(calls.map(call => call.method), ['POST', 'GET', 'GET', 'GET']); assert(calls.every(call => call.path.startsWith('/api/v3/contents/generations/tasks')));
  assert.equal(calls[0].body.model, 'explicit-verified-model-id'); assert.equal(calls[0].body.generate_audio, false); assert.equal(calls[0].body.resolution, '1080p');
  assert.equal(calls[0].body.content.length, 5); assert(calls[0].body.content.every(item => item.duration === undefined)); assert.equal(progress.length, 2);
  assert(!JSON.stringify(result).includes(key)); assert(!JSON.stringify(ark).includes(key));
});

test('Ark profile 区分2.5/2.0/Fast/Mini，不推断上游model；2.5支持30秒和纯音频', async () => {
  assert.equal(arkVideoCapabilities('seedance-2.5').maxImages, 30); assert.equal(arkVideoCapabilities('seedance-2.0').maxImages, 9);
  assert.equal(arkVideoCapabilities('seedance-2.0-fast').resolutions.includes('1080p'), false);
  assert.equal(arkVideoCapabilities('seedance-2.0-mini').resolutions.includes('1080p'), false);
  const current = client('ark', { profile: 'seedance-2.5' });
  const checked = current.validateGeneration({ content: [audio(20, 'asset://asset_voice')], duration: 30, resolution: '1080p' });
  assert.equal(checked.omni_reference_task_type, 'reference'); assert.equal(checked.generate_audio, true); assert.equal(checked.duration, 30);
  assert.throws(() => client('ark').validateGeneration({ content: [audio()] }), error => error.code === 'INVALID_INPUT');
  assert.throws(() => client('ark', { profile: 'seedance-2.0-fast' }).validateGeneration({ content: [text], resolution: '1080p' }), error => error.code === 'INVALID_INPUT');
  assert.throws(() => client('ark').validateGeneration({ content: [text], duration: 16 }), error => error.code === 'INVALID_INPUT');
  assert.throws(() => client('ark', { model: '' }), error => error.code === 'INVALID_INPUT');
  assert.throws(() => client('ark', { profile: 'seedance-invented' }), error => error.code === 'INVALID_INPUT');
});

test('Wan3 原生 input.media + uppercase分辨率 + async/OSS resolve header，不发送OpenAI表单', async () => {
  const calls = []; let submitted;
  const wan = client('dashscope', { fetchImpl: async (address, options) => {
    const url = new URL(address); calls.push({ path: url.pathname, options });
    assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${key}`);
    if (options.method === 'POST') { assert.equal(new Headers(options.headers).get('X-DashScope-Async'), 'enable'); assert.equal(new Headers(options.headers).get('X-DashScope-OssResourceResolve'), 'enable'); return json({ output: { task_id: 'wan_controlled', task_status: 'PENDING' } }); }
    assert.equal(submitted, 'wan_controlled'); return json({ output: { task_id: submitted, task_status: 'SUCCEEDED', video_url: 'https://result.example.test/wan.mp4' } });
  } });
  const result = await wan.generate({ content: [text, image(), video(7, 'oss://dashscope-instant/session/motion.mp4'), audio(6)], ratio: '21:9', resolution: '480p', duration: 20, audio: false, onSubmitted(id) { submitted = id; } });
  assert.deepEqual(calls.map(call => call.path), ['/api/v1/services/aigc/video-generation/video-synthesis', '/api/v1/tasks/wan_controlled']);
  const body = JSON.parse(calls[0].options.body); assert.equal(body.model, 'wan3.0-video'); assert.deepEqual(body.input.media.map(item => item.type), ['reference_image', 'reference_video', 'reference_audio']);
  assert.deepEqual(body.parameters, { ratio: '21:9', resolution: '480P', duration: 20, audio: false, prompt_extend: false, watermark: false });
  assert.equal(result.videoProvider, 'dashscope'); assert(!JSON.stringify(result).includes(key)); assert(!JSON.stringify(wan).includes(key));
  assert.equal(dashscopeVideoCapabilities().maxVideos, 5);
});

for (const kind of ['ark', 'dashscope']) test(`${kind}：数量、角色组合、真实时长和本地伪URL均在创建任务前拒绝`, async () => {
  const native = client(kind), caps = native.capabilities;
  const invalid = [
    { content: [text, ...Array.from({ length: caps.maxImages + 1 }, () => image())] },
    { content: [text, { ...image(), role: 'shell' }] },
    { content: [text, { ...image(), role: 'first_frame' }, image()] },
    { content: [text, { ...image(), role: 'last_frame' }] },
    { content: [text, { ...video(), duration: undefined }] },
    { content: [text, video(16)] },
    { content: [text, video(1, '/api/assets/local/file')] },
    { content: [text, video(4, 'data:video/mp4;base64,YWJj')] },
    { content: [text, video(4, 'mm_file://preflight')] },
    { content: [text, image('https://127.0.0.1/private')] },
    { content: [text, video(8), video(8)] },
  ];
  if (kind === 'dashscope') { invalid.push({ content: [text, audio(4, 'data:audio/wav;base64,YWJj')] }); invalid.push({ content: [text, video(10)], duration: 25 }); }
  for (const input of invalid) await assert.rejects(native.generate(input), error => ['INVALID_INPUT', 'REFERENCE_METADATA_REQUIRED'].includes(error.code));
});

test('首帧/首尾帧原样保留，2.5首帧要求adaptive；Wan不混入reference素材', () => {
  const frames = [text, { ...image(), role: 'first_frame' }, { ...image(), role: 'last_frame' }];
  const ark = client('ark', { profile: 'seedance-2.5' }); assert.throws(() => ark.validateGeneration({ content: frames, ratio: '16:9' }), error => error.code === 'INVALID_INPUT');
  assert.deepEqual(ark.validateGeneration({ content: frames, ratio: 'adaptive' }).content.slice(1).map(item => item.role), ['first_frame', 'last_frame']);
  assert.deepEqual(client('dashscope').validateGeneration({ content: frames }).input.media.map(item => item.type), ['first_frame', 'last_frame']);
});

for (const kind of ['ark', 'dashscope']) test(`${kind}：提交连接断开/无效ID不重试；已有ID后恢复仅查询`, async () => {
  for (const failure of ['network', 'json', 'id', 'status']) {
    let posts = 0;
    const native = client(kind, { fetchImpl: async () => { posts++; if (failure === 'network') throw new Error(key); if (failure === 'json') return new Response(key); if (failure === 'status') return json({ error: key }, 429); return kind === 'ark' ? json({ id: key }) : json({ output: { task_id: key } }); } });
    await assert.rejects(native.generate({ content: [text] }), error => { assert(!error.message.includes(key)); return true; }); assert.equal(posts, 1);
  }
  const calls = [];
  const native = client(kind, { fetchImpl: async (_, options) => { calls.push(options.method); return kind === 'ark' ? json({ id: 'existing_task', status: 'succeeded', content: { video_url: 'https://result.example.test/existing.mp4' } }) : json({ output: { task_id: 'existing_task', task_status: 'SUCCEEDED', video_url: 'https://result.example.test/existing.mp4' } }); } });
  assert.equal((await native.waitForTask({ taskId: 'existing_task' })).taskId, 'existing_task'); assert.deepEqual(calls, ['GET']);
});

for (const kind of ['ark', 'dashscope']) test(`${kind}：失败/过期/未知状态与恶意成片地址不泄漏上游正文且保留任务ID`, async () => {
  const states = kind === 'ark' ? ['failed', 'cancelled', 'expired', 'future_status'] : ['FAILED', 'CANCELED', 'UNKNOWN', 'FUTURE_STATUS'];
  for (const state of states) {
    const native = client(kind, { fetchImpl: async () => json(kind === 'ark' ? { id: 'known_task', status: state, error: { message: key } } : { output: { task_id: 'known_task', task_status: state, message: key } }) });
    await assert.rejects(native.waitForTask({ taskId: 'known_task' }), error => { assert.equal(error.taskId, 'known_task'); assert(!error.message.includes(key)); return ['MODEL_TASK_FAILED', 'INVALID_RESPONSE'].includes(error.code); });
  }
  for (const resultUrl of ['http://127.0.0.1/private', 'https://result.example.test/' + key, undefined]) {
    const native = client(kind, { fetchImpl: async () => json(kind === 'ark' ? { id: 'known_task', status: 'succeeded', content: { video_url: resultUrl } } : { output: { task_id: 'known_task', task_status: 'SUCCEEDED', video_url: resultUrl } }) });
    await assert.rejects(native.waitForTask({ taskId: 'known_task' }), error => error.code === 'INVALID_RESPONSE' && !error.message.includes(key));
  }
});

for (const kind of ['ark', 'dashscope']) test(`${kind}：本地取消与轮询超时不重新POST，任务ID可用于恢复`, async () => {
  const preCancelled = new AbortController(); preCancelled.abort(); let count = 0;
  const native = client(kind, { fetchImpl: async () => { count++; return kind === 'ark' ? json({ id: 'waiting_task', status: 'running' }) : json({ output: { task_id: 'waiting_task', task_status: 'RUNNING' } }); }, timeoutMs: 10, pollMs: 1 });
  await assert.rejects(native.generate({ content: [text], signal: preCancelled.signal }), error => error.name === 'AbortError'); assert.equal(count, 0);
  await assert.rejects(native.waitForTask({ taskId: 'waiting_task' }), error => error.code === 'MODEL_TIMEOUT' && error.taskId === 'waiting_task'); assert(count > 0);
});

test('Ark 2.5 原生edit/extend/auto精确字段，编辑须真实4–30秒和adaptive/-1，超界零POST', async () => {
  const ark = client('ark', { profile: 'seedance-2.5' });
  const body = ark.validateGeneration({ content: [text, video(20)], ratio: 'adaptive', duration: -1, taskType: 'edit', watermark: true, outputFormat: 'mov', priority: 9, executionExpiresAfter: 3600, returnLastFrame: true, webSearch: true });
  assert.equal(body.omni_reference_task_type, 'edit'); assert.equal(body.duration, -1); assert.equal(body.output_format, 'mov'); assert.deepEqual(body.tools, [{ type: 'web_search' }]); assert.equal(body.content[1].duration, undefined);
  assert.equal(ark.validateGeneration({ content: [text, video()], ratio: 'adaptive', duration: 30, taskType: 'extend' }).omni_reference_task_type, 'extend');
  for (const input of [{ content: [text], taskType: 'edit', ratio: 'adaptive', duration: -1 }, { content: [text, video(3)], taskType: 'edit', ratio: 'adaptive', duration: -1 }, { content: [text, video(4)], taskType: 'edit', ratio: '16:9', duration: -1 }, { content: [text, video(4)], taskType: 'edit', ratio: 'adaptive', duration: 5 }, { content: [text], seed: 0 }, { content: [text], cameraFixed: true }, { content: [text], frames: 121 }, { content: [text], callbackUrl: 'https://callback.example.test/' }]) await assert.rejects(ark.generate(input), error => error.code === 'INVALID_INPUT');
  for (const profile of ['seedance-2.0', 'seedance-2.0-fast', 'seedance-2.0-mini']) assert.equal(client('ark', { profile }).validateGeneration({ content: [text], duration: -1 }).duration, -1);
});

test('Ark Draft两步独立任务：480p预览，1080p升级仅draft_task，不重传自动继承参数', async () => {
  const calls = []; let committed = false;
  const ark = client('ark', { profile: 'seedance-2.5', fetchImpl: async (_url, options) => {
    calls.push(options.method); if (options.method === 'POST') { assert.deepEqual(JSON.parse(options.body), { model: 'explicit-verified-model-id', content: [{ type: 'draft_task', draft_task: { id: 'draft_verified' } }], resolution: '1080p', watermark: true }); return json({ id: 'promoted_verified' }); }
    assert.equal(committed, true); return json({ id: 'promoted_verified', status: 'succeeded', draft: false, duration: 5, created_at: 1792512000, output_format: 'mp4', content: { video_url: 'https://result.example.test/promoted.mp4', last_frame_url: 'https://result.example.test/last.jpg' } });
  } });
  assert.equal(ark.validateGeneration({ content: [text], draft: true, resolution: '480p' }).draft, true);
  const result = await ark.generate({ draftTaskId: 'draft_verified', resolution: '1080p', watermark: true, async onSubmitted(id) { assert.equal(id, 'promoted_verified'); committed = true; } });
  assert.deepEqual(calls, ['POST', 'GET']); assert.equal(result.nativeMetadata.draft, false); assert.equal(result.nativeMetadata.duration, 5); assert.equal(result.nativeMetadata.lastFrameUrl, 'https://result.example.test/last.jpg');
  for (const input of [{ content: [text], draft: true, resolution: '720p' }, { draftTaskId: 'draft_verified', resolution: '720p' }, { draftTaskId: 'draft_verified', resolution: '1080p', duration: 5 }, { draftTaskId: 'draft_verified', resolution: '1080p', audio: true }, { draftTaskId: 'draft_verified', resolution: '1080p', content: [text] }]) assert.throws(() => ark.validateGeneration(input), error => error.code === 'INVALID_INPUT');
});

test('Wan自动时长/seed/prompt_extend有官方字段；无参考视频的edit与未知字段在提交前拒绝', async () => {
  const wan = client('dashscope');
  const body = wan.validateGeneration({ content: [text, video(15)], duration: -1, seed: 2147483647, promptExtend: true, watermark: true });
  assert.deepEqual(body.parameters, { ratio: '16:9', resolution: '720P', duration: -1, audio: true, prompt_extend: true, watermark: true, seed: 2147483647 });
  for (const extra of [{ seed: -2 }, { seed: 2147483648 }, { seed: 1.5 }, { seed: '1' }, { draft: true }, { taskType: 'edit' }, { outputFormat: 'mov' }, { negativePrompt: 'bad' }, { cameraFixed: false }]) await assert.rejects(wan.generate({ content: [text], ...extra }), error => error.code === 'INVALID_INPUT');
  assert.equal(dashscopeVideoCapabilities().advanced.draft, false); assert.deepEqual(dashscopeVideoCapabilities().advanced.taskTypes, ['reference', 'edit']);
});

test('Wan3两个官方模型显式edit映射为编辑意图与adaptive/-1，不伪造上游task_type字段', async () => {
  for (const model of ['wan3.0-video', 'wan3.0-video-prime']) {
    const calls = []; let submitted;
    const wan = client('dashscope', { model, fetchImpl: async (_url, options) => {
      calls.push(options); if (options.method === 'POST') return json({ output: { task_id: 'wan_edit' } });
      assert.equal(submitted, 'wan_edit'); return json({ output: { task_id: 'wan_edit', task_status: 'SUCCEEDED', video_url: 'https://result.example.test/edited.mp4' }, usage: { input_video_duration: 6, output_video_duration: 6 } });
    } });
    const result = await wan.generate({ content: [{ type: 'text', text: '把视频1的杯子改成图1的样式，保留其余镜头' }, video(6), image()], ratio: 'adaptive', duration: -1, resolution: '1080p', taskType: 'edit', onSubmitted(id) { submitted = id; } });
    const body = JSON.parse(calls[0].body);
    assert.equal(body.model, model); assert.match(body.input.prompt, /^编辑视频：/);
    assert.deepEqual(body.input.media.map(item => item.type), ['reference_video', 'reference_image']);
    assert.deepEqual(body.parameters, { ratio: 'adaptive', resolution: '1080P', duration: -1, audio: true, prompt_extend: false, watermark: false });
    assert(!('taskType' in body)); assert(!('task_type' in body)); assert(!('omni_reference_task_type' in body));
    assert.deepEqual(calls.map(item => item.method), ['POST', 'GET']); assert.equal(result.nativeMetadata.duration, 6);
  }
});

test('Wan3编辑的参考视频、模式、真实时长与输出设置先校验，错误时零POST', async () => {
  const wan = client('dashscope'), valid = { content: [text, video(6)], ratio: 'adaptive', duration: -1, taskType: 'edit' };
  for (const patch of [{ content: [text] }, { content: [video()] }, { content: [text, image()] }, { content: [text, video(.5)] }, { content: [text, video(16)] }, { content: [text, video(8), video(8)] }, { ratio: '16:9' }, { duration: 6 }, { resolution: '2K' }, { taskType: 'extend' }, { content: [{ type: 'text', text: '改'.repeat(20000) }, video()] }]) {
    await assert.rejects(wan.generate({ ...valid, ...patch }), error => error.code === 'INVALID_INPUT');
  }
});

test('原生结果仅返回已验证数值/尾帧，无效metadata保持原ID且不重新提交', async () => {
  for (const nativeMetadata of [{ duration: '5' }, { created_at: -1 }, { draft: 'true' }, { content: { video_url: 'https://result.example.test/video.mp4', last_frame_url: 'https://result.example.test/' + key } }]) {
    let posts = 0;
    const ark = client('ark', { profile: 'seedance-2.5', fetchImpl: async (_url, options) => { if (options.method === 'POST') { posts++; return json({ id: 'saved_id' }); } return json({ id: 'saved_id', status: 'succeeded', content: { video_url: 'https://result.example.test/video.mp4' }, ...nativeMetadata }); } });
    await assert.rejects(ark.generate({ content: [text] }), error => error.code === 'INVALID_RESPONSE' && error.taskId === 'saved_id' && !error.message.includes(key)); assert.equal(posts, 1);
  }
});
