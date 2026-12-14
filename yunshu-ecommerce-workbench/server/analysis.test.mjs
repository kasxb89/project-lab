import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { VisionAnalysisClient, frameTimestamp } from './providers/analysis.mjs';

const secret = 'sk-vision-test-secret-123';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6HhoAAAAASUVORK5CYII=', 'base64');
const ids = {
  reference: '10000000-0000-4000-8000-000000000001',
  first: '10000000-0000-4000-8000-000000000002',
  second: '10000000-0000-4000-8000-000000000003',
  product: '10000000-0000-4000-8000-000000000004',
  other: '10000000-0000-4000-8000-000000000005',
  audio: '10000000-0000-4000-8000-000000000006',
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const storyboard = () => ({ summary: '商品在桌面展示，随后人物拿起商品。', notes: ['动作根据两个采样画面推断，需人工确认。'], scenes: [
  { sourceStart: 0, sourceEnd: 3, start: 0, end: 6, frameId: ids.first, title: '商品展示', description: '窗边桌面放着瓶装商品，瓶身右侧有柔和的高光。', camera: '中近景，运动待人工确认。', replacementPrompt: '将桌上的瓶装商品替换为所提供商品图中的绿色瓶子，保持同样大小、视角、位置和自然光。', dialogue: '模型编造的对白必须丢弃', shotSize: '中近景', action: '商品静置；动作仅根据静态帧判断。', expression: '未见人物', props: '桌面与瓶子', sound: '编造的原片音乐必须丢弃', marketingRole: '产品展示' },
  { sourceStart: 3, sourceEnd: 6, start: 6, end: 12, frameId: ids.second, title: '使用示范', description: '人物将瓶子拿到镜头前，手位于画面右下侧。', camera: '近景，镜头方向待人工确认。', replacementPrompt: '将人物手中的瓶子替换为所提供绿色瓶子，保持握持位置、人物身份与原片自然光，瓶身朝向镜头。' },
] });
const completion = (body = storyboard(), finish_reason = 'stop') => ({ choices: [{ finish_reason, message: { role: 'assistant', content: JSON.stringify(body) } }] });
const client = (dataDir, fetchImpl, options = {}) => new VisionAnalysisClient({ baseUrl: 'https://vision.example/v1/', apiKey: secret, model: 'configured-vision-model', dataDir, fetchImpl, timeoutMs: 1000, ...options });

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'vision-analysis-test-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets'));
  for (const id of [ids.first, ids.second, ids.product, ids.other]) await writeFile(join(dataDir, 'assets', id), png);
  const assets = [
    { id: ids.reference, kind: 'reference', name: 'source.mp4', mime: 'video/mp4', duration: 6 },
    { id: ids.first, kind: 'frame', name: 'frame-01-0.50s.png', mime: 'image/png', size: png.length, url: 'https://untrusted.example/must-not-fetch' },
    { id: ids.second, kind: 'frame', name: 'custom-second.png', timestamp: 3.5, mime: 'image/png', size: png.length },
    { id: ids.product, kind: 'product', name: '绿色瓶子.png', mime: 'image/png', size: png.length },
    { id: ids.other, kind: 'frame', name: 'frame-03-1.50s.png', mime: 'image/png' },
    { id: ids.audio, kind: 'audio', name: 'voice.mp3', mime: 'audio/mpeg' },
  ];
  const project = { referenceId: ids.reference, frameIds: [ids.first, ids.second], assetIds: [ids.product, ids.audio], settings: { duration: 12, ratio: '9:16' }, options: { preserveCamera: true, removeText: true }, instruction: '替换成我上传的绿色瓶子，保留原片构图。' };
  return { dataDir, assets, project };
}

test('视觉分析：配置独立模型，缺配置拒绝且不回退模拟，不允许生图模型', async () => {
  let requests = 0;
  const empty = new VisionAnalysisClient({ fetchImpl: async () => { requests++; } });
  assert.equal(empty.configured, false);
  assert.deepEqual(empty.info().missing, ['ANALYSIS_BASE_URL', 'ANALYSIS_API_KEY', 'ANALYSIS_MODEL']);
  await assert.rejects(empty.analyze(), error => error.code === 'NOT_CONFIGURED' && /不会回退/.test(error.message));
  const missingModel = client('/unused', async () => { requests++; }, { model: undefined });
  assert.equal(missingModel.configured, false);
  await assert.rejects(missingModel.analyze(), { code: 'NOT_CONFIGURED' });
  for (const model of ['gpt-image-2', 'vendor/gpt-image-2', 'image-2', 'dall-e-3']) assert.throws(() => client('/unused', async () => {}, { model }), /生图模型/);
  for (const baseUrl of ['not-a-url', 'http://remote.example/v1', 'https://user:secret@example.com/v1', 'https://example.com/v1?key=secret']) assert.throws(() => client('/unused', async () => {}, { baseUrl }), /Base URL/);
  assert.equal(client('/unused', async () => {}, { baseUrl: 'http://127.0.0.1:3000/v1' }).configured, true);
  assert.doesNotMatch(JSON.stringify(client('/unused', async () => {}).info()), /sk-vision|Authorization/);
  assert.equal(requests, 0);
});

test('视觉分析时间戳：优先明确秒数，兼容旧文件名，拒绝猜测或字符串转换', () => {
  assert.equal(frameTimestamp({ name: 'frame-01-0.50s.png' }), 0.5);
  assert.equal(frameTimestamp({ name: 'frame-002-3.125s.webp' }), 3.125);
  assert.equal(frameTimestamp({ timestamp: 0, name: 'frame-01-0.50s.png' }), 0);
  assert.equal(frameTimestamp({ timestamp: 2.345, name: 'anything.png' }), 2.345);
  for (const asset of [{ name: 'anything.png' }, { name: 'prefix-frame-01-1.00s.png' }, { name: 'frame-01--1s.png' }, { timestamp: '0.5', name: 'frame-01-0.50s.png' }, { timestamp: -1 }, { timestamp: NaN }, { timestamp: Infinity }]) assert.throws(() => frameTimestamp(asset), { code: 'INVALID_INPUT' });
});

test('视觉分析：实际本地图片、JSON协议、时间戳、目标素材和源/目标两条时间轴', async t => {
  const input = await fixture(t); const calls = []; const progress = [];
  const adapter = client(input.dataDir, async (url, options) => { calls.push({ url, options }); return json(completion()); });
  const result = await adapter.analyze({ ...input, onProgress: async (value, stage) => progress.push([value, stage]) });
  assert.equal(calls.length, 1); assert.equal(calls[0].url, 'https://vision.example/v1/chat/completions');
  assert.equal(calls[0].options.method, 'POST'); assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${secret}`);
  const request = JSON.parse(calls[0].options.body);
  assert.equal(request.model, 'configured-vision-model'); assert.equal(request.stream, false);
  assert.deepEqual(request.response_format, { type: 'json_object' });
  const content = request.messages[1].content;
  const metadata = JSON.parse(content[0].text);
  assert.deepEqual(metadata.frames, [{ frameId: ids.first, timestamp: 0.5 }, { frameId: ids.second, timestamp: 3.5 }]);
  assert.deepEqual(metadata.materials, [{ assetId: ids.product, kind: 'product', name: '绿色瓶子.png' }]);
  assert.equal(metadata.sourceDuration, 6); assert.equal(metadata.targetDuration, 12);
  assert.equal(metadata.instruction, input.project.instruction);
  const images = content.filter(part => part.type === 'image_url');
  assert.equal(images.length, 3);
  for (const part of images) {
    assert.equal(part.image_url.url, `data:image/png;base64,${png.toString('base64')}`);
    assert.equal(part.image_url.detail, 'high');
  }
  assert.doesNotMatch(calls[0].options.body, /untrusted.example|voice.mp3/);
  assert.equal(result.mode, 'live'); assert.equal(result.analysisModel, request.model);
  assert.equal(result.sourceDuration, 6); assert.equal(result.targetDuration, 12);
  assert.deepEqual(result.scenes.map(scene => [scene.sourceStart, scene.sourceEnd, scene.start, scene.end]), [[0, 3, 0, 6], [3, 6, 6, 12]]);
  assert.equal(result.scenes[0].shotSize, '中近景'); assert.equal(result.scenes[0].props, '桌面与瓶子');
  assert(result.scenes.every(scene => /^[a-f0-9-]{36}$/.test(scene.id)));
  assert.notEqual(result.scenes[0].id, result.scenes[1].id);
  assert.equal(result.audioTranscribed, false);
  assert(result.scenes.every(scene => scene.dialogue === '' && scene.dialogueStatus === 'pending' && /未解析原片音轨/.test(scene.sound)));
  assert(result.notes.some(note => /对白待人工确认/.test(note)));
  assert.deepEqual(progress.map(([value]) => value), [10, 35, 85, 100]);
});

test('视觉分析：时序按真实时间排序，明确时间戳覆盖旧文件名', async t => {
  const input = await fixture(t);
  input.project.frameIds.reverse(); input.assets.find(asset => asset.id === ids.first).timestamp = 0.75;
  let metadata;
  await client(input.dataDir, async (_, options) => { metadata = JSON.parse(JSON.parse(options.body).messages[1].content[0].text); return json(completion()); }).analyze(input);
  assert.deepEqual(metadata.frames, [{ frameId: ids.first, timestamp: 0.75 }, { frameId: ids.second, timestamp: 3.5 }]);
});

test('视觉分析：提供转写时对白直接复制分段原文，不采用模型创造内容', async t => {
  const input = await fixture(t);
  const transcript = [{ start: 0.5, end: 2, text: '原文第一句。' }, { start: 3.1, end: 5.5, text: '原文第二句。' }];
  let metadata;
  const result = await client(input.dataDir, async (_, options) => { metadata = JSON.parse(JSON.parse(options.body).messages[1].content[0].text); return json(completion()); }).analyze({ ...input, transcript });
  assert.deepEqual(metadata.transcript, transcript); assert.equal(result.audioTranscribed, true);
  assert.deepEqual(result.scenes.map(scene => scene.dialogue), ['原文第一句。', '原文第二句。']);
  assert(result.scenes.every(scene => scene.dialogueStatus === 'transcribed'));
  assert(result.notes.some(note => /转写准确性/.test(note)));
});

test('兼容视觉分析：本地转写先完成再提交图片，对白来自原片识别，保留实际用量', async t => {
  const input = await fixture(t); const order = []; let request;
  const transcript = [{ start: 0.5, end: 2, text: '这是原片第一句' }, { start: 3.1, end: 5.5, text: '这是原片第二句' }];
  const adapter = client(input.dataDir, async (_, options) => {
    order.push('vision'); request = JSON.parse(options.body);
    return json({ ...completion(), usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500, credentials: secret } });
  }, { model: 'kimi-k2.6', maxOutputTokens: 4096, transcriptClient: { info: () => ({ configured: true }), transcribe: async context => { order.push('audio'); assert.equal(context.project, input.project); return { status: 'transcribed', segments: transcript }; } } });
  const result = await adapter.analyze(input);
  assert.deepEqual(order, ['audio', 'vision']); assert.deepEqual(request.thinking, { type: 'disabled' });
  assert.equal(request.max_tokens, 4096); assert.equal(request.temperature, undefined);
  assert.deepEqual(result.scenes.map(scene => scene.dialogue), transcript.map(segment => segment.text));
  assert.deepEqual(result.usage, { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 });
  assert.equal(result.audioAnalyzed, true); assert.equal(result.analysisMethod, 'sampled-frames');
});

test('兼容视觉分析：无音轨正常留空；转写失败或无效时间段不提交收费视觉请求', async t => {
  const input = await fixture(t); let calls = 0;
  const fetchImpl = async () => { calls++; return json(completion()); };
  const silent = await client(input.dataDir, fetchImpl, { transcriptClient: { transcribe: async () => ({ status: 'silent', segments: [] }) } }).analyze(input);
  assert(silent.scenes.every(scene => scene.dialogueStatus === 'silent' && !scene.dialogue));
  assert.equal(silent.audioAnalyzed, true); assert.equal(calls, 1);
  for (const transcribe of [
    async () => { throw new Error('转写不可用'); },
    async () => ({ status: 'transcribed', segments: [] }),
    async () => ({ status: 'transcribed', segments: [{ start: 0, end: 7, text: '越界' }] }),
    async () => ({ status: 'silent', segments: [{ start: 0, end: 1, text: '不是无声' }] }),
  ]) await assert.rejects(client(input.dataDir, fetchImpl, { transcriptClient: { transcribe } }).analyze(input));
  assert.equal(calls, 1);
});

test('兼容视觉分析：已确认转写覆盖本地转写；非Kimi模型不带专用参数', async t => {
  const input = await fixture(t); let calls = 0; let request;
  const result = await client(input.dataDir, async (_, options) => { request = JSON.parse(options.body); return json(completion()); }, { transcriptClient: { transcribe: async () => { calls++; throw new Error(); } } }).analyze({ ...input, transcript: [{ start: 0, end: 2, text: '已确认对白' }] });
  assert.equal(calls, 0); assert.equal(request.thinking, undefined); assert.equal(result.scenes[0].dialogue, '已确认对白');
});

test('视觉分析：缺帧、源时长、非法时间戳、重复和不安全ID均在请求前拒绝', async t => {
  const input = await fixture(t); let requests = 0;
  const adapter = client(input.dataDir, async () => { requests++; return json(completion()); });
  const changes = [
    copy => { copy.project.frameIds = []; },
    copy => { delete copy.assets.find(asset => asset.id === ids.reference).duration; },
    copy => { copy.assets.find(asset => asset.id === ids.first).timestamp = 7; },
    copy => { copy.assets.find(asset => asset.id === ids.first).timestamp = 3.5; },
    copy => { copy.assets.find(asset => asset.id === ids.first).name = 'unknown.png'; },
    copy => { copy.project.frameIds = [ids.first, ids.first]; },
    copy => { copy.project.frameIds = [ids.product]; },
    copy => { copy.assets.find(asset => asset.id === ids.first).id = '../../escape'; copy.project.frameIds[0] = '../../escape'; },
    copy => { copy.project.assetIds = [ids.product, ids.product]; },
    copy => { copy.project.settings.duration = 0; },
    copy => { copy.assets.push({ ...copy.assets[0] }); },
  ];
  for (const change of changes) {
    const copy = structuredClone(input); change(copy);
    await assert.rejects(adapter.analyze(copy), { code: 'INVALID_INPUT' });
  }
  for (const transcript of [[], 'raw words', [{ start: -1, end: 2, text: 'words' }], [{ start: 1, end: 7, text: 'words' }], [{ start: 1, end: 3, text: 'words' }, { start: 2, end: 4, text: 'words' }]]) await assert.rejects(adapter.analyze({ ...input, transcript }), { code: 'INVALID_INPUT' });
  assert.equal(requests, 0);
});

test('视觉分析：必须读取真实图片字节，不使用URL、假MIME或目录和符号链接', async t => {
  const input = await fixture(t); let requests = 0;
  const adapter = client(input.dataDir, async () => { requests++; return json(completion()); });
  await writeFile(join(input.dataDir, 'assets', ids.first), 'not an image');
  await assert.rejects(adapter.analyze(input), /真实图片字节/);
  await writeFile(join(input.dataDir, 'assets', ids.first), png);
  const mismatch = structuredClone(input); mismatch.assets.find(asset => asset.id === ids.first).mime = 'image/jpeg';
  await assert.rejects(adapter.analyze(mismatch), /MIME 不一致/);
  await rm(join(input.dataDir, 'assets', ids.first));
  await symlink(join(input.dataDir, 'assets', ids.product), join(input.dataDir, 'assets', ids.first));
  await assert.rejects(adapter.analyze(input), /无法读取/);
  await rm(join(input.dataDir, 'assets', ids.first));
  await mkdir(join(input.dataDir, 'assets', ids.first));
  await assert.rejects(adapter.analyze(input), /普通文件/);
  await assert.rejects(client(undefined, async () => { requests++; }).analyze(input), /本地素材目录/);
  assert.equal(requests, 0);
});

test('视觉分析：严格校验源和目标连续覆盖、正时长以及本项目对应帧绑定', async t => {
  const input = await fixture(t);
  const changes = [
    body => { body.scenes[0].sourceStart = 0.1; },
    body => { body.scenes[1].sourceStart = 3.01; },
    body => { body.scenes[1].sourceStart = 2.99; },
    body => { body.scenes[1].sourceEnd = 5.9; },
    body => { body.scenes[1].sourceEnd = 6.1; },
    body => { body.scenes[0].start = 0.1; },
    body => { body.scenes[1].start = 6.01; },
    body => { body.scenes[1].start = 5.99; },
    body => { body.scenes[1].end = 11.9; },
    body => { body.scenes[1].end = 12.1; },
    body => { body.scenes[0].end = 0; },
    body => { body.scenes[0].start = '0'; },
    body => { body.scenes[0].frameId = ids.other; },
    body => { body.scenes[1].frameId = ids.first; },
    body => { [body.scenes[0].frameId, body.scenes[1].frameId] = [ids.second, ids.first]; },
    body => { body.scenes[0].description = ' '; },
    body => { body.scenes[0].replacementPrompt = ''; },
    body => { body.scenes[0].props = ['bottle']; },
    body => { body.scenes[0].dialogue = 123; },
    body => { body.scenes.push(structuredClone(body.scenes[1])); },
    body => { body.notes = 'not-an-array'; },
    body => { body.summary = ''; },
  ];
  for (const change of changes) {
    const body = storyboard(); change(body); let requests = 0;
    await assert.rejects(client(input.dataDir, async () => { requests++; return json(completion(body)); }).analyze(input), { code: 'INVALID_RESPONSE' });
    assert.equal(requests, 1);
  }
});

test('视觉分析：非尾镜采用半开区间，尾镜允许视频末端采样', async t => {
  const input = await fixture(t);
  input.assets.find(asset => asset.id === ids.first).timestamp = 3;
  await assert.rejects(client(input.dataDir, async () => json(completion())).analyze(input), /不在对应/);
  input.assets.find(asset => asset.id === ids.first).timestamp = 0.5;
  input.assets.find(asset => asset.id === ids.second).timestamp = 6;
  const result = await client(input.dataDir, async () => json(completion())).analyze(input);
  assert.equal(result.scenes[1].sourceEnd, 6);
});

test('视觉分析：只解析完整JSON对象，坏JSON、代码围栏、拒绝或截断不自动修复', async t => {
  const input = await fixture(t);
  const payloads = [
    { choices: [{ message: { content: '{invalid json' } }] },
    { choices: [{ message: { content: '```json\n{}\n```' } }] },
    { choices: [{ message: { content: '说明：' + JSON.stringify(storyboard()) } }] },
    { choices: [{ message: { content: JSON.stringify(storyboard()), refusal: 'refused' } }] },
    { choices: [{ message: { content: JSON.stringify(storyboard()), tool_calls: [] } }] },
    completion(storyboard(), 'length'), completion(storyboard(), 'content_filter'),
    { choices: [] }, { choices: [completion().choices[0], completion().choices[0]] },
    { choices: [{ message: { content: ['text'] } }] }, { error: { message: secret } },
    completion([]), completion(null), completion({ summary: 'summary', scenes: [] }),
  ];
  for (const payload of payloads) {
    let requests = 0;
    await assert.rejects(client(input.dataDir, async () => { requests++; return json(payload); }).analyze(input), { code: 'INVALID_RESPONSE' });
    assert.equal(requests, 1);
  }
  await assert.rejects(client(input.dataDir, async () => new Response('<html>not json</html>')).analyze(input), { code: 'INVALID_RESPONSE' });
});

test('视觉分析：限制上游响应字节，响应声明或实际内容过大均拒绝', async t => {
  const input = await fixture(t);
  for (const response of [
    new Response('{}', { headers: { 'Content-Length': String(3 * 1024 * 1024) } }),
    new Response('x'.repeat(2 * 1024 * 1024 + 1)),
  ]) await assert.rejects(client(input.dataDir, async () => response).analyze(input), { code: 'INVALID_RESPONSE' });
});

test('视觉分析：上游HTTP、网络异常与返回内容不能暴露密钥或原始响应', async t => {
  const input = await fixture(t); const privateMessage = `${secret} Bearer ${secret} data:image/png;base64,c2VjcmV0 https://private.example/path`;
  for (const fetchImpl of [
    async () => json({ error: { message: privateMessage } }, 401),
    async () => { throw new Error(privateMessage, { cause: secret }); },
    async () => json(completion({ ...storyboard(), summary: privateMessage })),
    async () => json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ ...storyboard(), summary: secret }).replace('sk-', 'sk\\u002d') } }] }),
  ]) {
    let requests = 0;
    await assert.rejects(client(input.dataDir, async (...args) => { requests++; return fetchImpl(...args); }).analyze(input), error => {
      assert.doesNotMatch(error.message, /sk-vision|c2VjcmV0|private.example/);
      assert.equal(error.cause, undefined); return true;
    });
    assert.equal(requests, 1);
  }
});

test('视觉分析：已取消信号不读图不请求，请求中取消也不等待不响应abort的fetch', async t => {
  const input = await fixture(t); const pre = new AbortController(); pre.abort(new Error(secret));
  let requests = 0;
  await assert.rejects(client(input.dataDir, async () => { requests++; }).analyze({ ...input, signal: pre.signal }), error => error.name === 'AbortError' && error.code === 'CANCELLED' && !error.message.includes(secret));
  assert.equal(requests, 0);
  const controller = new AbortController(); let upstreamSignal;
  const adapter = client(input.dataDir, async (_, options) => {
    requests++; upstreamSignal = options.signal; controller.abort(new Error(secret)); return new Promise(() => {});
  });
  await assert.rejects(adapter.analyze({ ...input, signal: controller.signal }), { name: 'AbortError', code: 'CANCELLED' });
  assert.equal(upstreamSignal.aborted, true); assert.equal(requests, 1);
});

test('视觉分析：流式响应读取取消、超时都能停止本地等待且仅提交一次', async t => {
  const input = await fixture(t);
  // The timeout covers local image reads too. Advance it only after POST and
  // reader.read(), rather than racing the filesystem under a busy test runner.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const timedOut of [false, true]) {
    const controller = new AbortController(); let requests = 0, reads = 0, cancellations = 0, upstreamSignal, entered;
    const reading = new Promise(resolve => { entered = resolve; });
    const stream = new ReadableStream({
      pull() { reads++; entered(); return new Promise(() => {}); },
      cancel() { cancellations++; },
    }, { highWaterMark: 0 }); // Disable eager pulls before a consumer reads.
    const adapter = client(input.dataDir, async (_, options) => { requests++; upstreamSignal = options.signal; return new Response(stream); }, { timeoutMs: 20 });
    const rejected = assert.rejects(adapter.analyze({ ...input, signal: controller.signal }), error => timedOut
      ? error.name === 'TimeoutError' && error.code === 'TIMEOUT' && /可能已提交/.test(error.message)
      : error.name === 'AbortError' && error.code === 'CANCELLED');
    await reading;
    assert.equal(requests, 1); assert.equal(reads, 1); assert.equal(cancellations, 0);
    if (timedOut) t.mock.timers.tick(20); else controller.abort();
    await rejected;
    assert.equal(upstreamSignal.aborted, true); assert.equal(cancellations, 1);
    assert.equal(requests, 1); assert.equal(reads, 1);
  }
});

test('视觉分析：进度必须保存后再发请求，回调失败或取消不暴露异常内容', async t => {
  const input = await fixture(t); let requests = 0;
  const adapter = client(input.dataDir, async () => { requests++; return json(completion()); });
  await assert.rejects(adapter.analyze({ ...input, onProgress: async () => { throw new Error(secret); } }), error => error.code === 'PROGRESS_FAILED' && !error.message.includes(secret));
  await assert.rejects(adapter.analyze({ ...input, onProgress: false }), { code: 'INVALID_INPUT' });
  const controller = new AbortController();
  await assert.rejects(adapter.analyze({ ...input, signal: controller.signal, onProgress: async value => { if (value === 35) controller.abort(); } }), { code: 'CANCELLED' });
  assert.equal(requests, 0);
});
