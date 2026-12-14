import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { GeminiVideoAnalysisClient } from './providers/gemini-analysis.mjs';

const secret = 'gemini-fake-secret-for-tests';
const base = 'https://gemini.example/v1beta';
const ids = { source: '10000000-0000-4000-8000-000000000001', first: '10000000-0000-4000-8000-000000000002', second: '10000000-0000-4000-8000-000000000003', product: '10000000-0000-4000-8000-000000000004' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6HhoAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431', 'hex');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const file = (state = 'ACTIVE') => ({ name: 'files/test-123', uri: `${base}/files/test-123`, mimeType: 'video/mp4', state });
const scene = (sourceStart, sourceEnd) => ({ sourceStart, sourceEnd, title: '真实商品镜头', description: '商品位于桌面，人物伸手拿起它。', camera: '缓慢推进', replacementPrompt: '将瓶子替换为上传商品，保留人物动作。', dialogue: '这是听到的原片对白。', dialogueStatus: 'recognized', sound: '轻音乐伴随人物口播。', action: '伸手拿起', shotSize: '近景' });
const storyboard = () => ({ summary: '商品展示与使用示范。', notes: ['对白需要试听核对。'], scenes: [scene(0, 3), scene(3, 6)] });
const generated = (payload = storyboard(), finishReason = 'STOP') => ({ candidates: [{ finishReason, content: { parts: [{ thought: true, text: '思考内容不作为分镜' }, { text: JSON.stringify(payload) }] } }], usageMetadata: { promptTokenCount: 600, candidatesTokenCount: 900, thoughtsTokenCount: 100, totalTokenCount: 1600 } });

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'gemini-analysis-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets'));
  await writeFile(join(dataDir, 'assets', ids.source), mp4);
  await writeFile(join(dataDir, 'assets', ids.product), png);
  const assets = [
    { id: ids.source, kind: 'reference', name: 'private-original.mp4', mime: 'video/mp4', duration: 6, url: 'https://do-not-fetch.example/source' },
    { id: ids.first, kind: 'frame', timestamp: 0.5, mime: 'image/png', name: 'first.png' },
    { id: ids.second, kind: 'frame', timestamp: 3.5, mime: 'image/png', name: 'second.png' },
    { id: ids.product, kind: 'product', name: '商品.png', mime: 'image/png' },
  ];
  const project = { referenceId: ids.source, frameIds: [ids.first, ids.second], assetIds: [ids.product], settings: { duration: 12 }, options: { preserveMotion: true }, instruction: '替换商品保持动作' };
  const calls = []; let uploadBytes;
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/upload/v1beta/files')) return new Response('{}', { headers: { 'x-goog-upload-url': 'https://gemini.example/upload/v1beta/files?upload_id=test' } });
    if (url.includes('upload_id=')) {
      const chunks = []; for await (const chunk of options.body) chunks.push(chunk); uploadBytes = Buffer.concat(chunks);
      return json({ file: file('PROCESSING') });
    }
    if (options.method === 'GET') return json(file());
    if (options.method === 'DELETE') return json({});
    return json(generated());
  };
  const mediaFiles = { ready: async () => {}, duration: async () => 6 };
  const adapter = options => new GeminiVideoAnalysisClient({ baseUrl: base, apiKey: secret, model: 'gemini-3.8-flash', dataDir, fetchImpl, mediaFiles, timeoutMs: 1000, pollMs: 1, cleanupTimeoutMs: 20, ...options });
  return { dataDir, assets, project, calls, fetchImpl, adapter, uploadBytes: () => uploadBytes };
}

test('Gemini 原片分析：独立配置、合法地址与模型，缺配置不回退 mock', async t => {
  const env = await fixture(t);
  const missing = env.adapter({ apiKey: undefined, model: undefined });
  assert.deepEqual(missing.info().missing, ['ANALYSIS_API_KEY', 'ANALYSIS_MODEL_ID']);
  await assert.rejects(missing.analyze(env), error => error.code === 'NOT_CONFIGURED' && /不会回退/.test(error.message));
  for (const baseUrl of ['http://remote.example/v1beta', 'https://gemini.example/v1', 'https://user:secret@gemini.example/v1beta', 'https://gemini.example/v1beta?key=x']) assert.throws(() => env.adapter({ baseUrl }), /地址/);
  for (const model of ['gpt-image-2', 'gemini-foo:generateContent', 123]) assert.throws(() => env.adapter({ model }), /模型/);
  assert.equal(env.adapter({ baseUrl: 'http://127.0.0.1:9999/v1beta' }).configured, true);
  assert.equal(env.adapter({ model: 'models/gemini-3.8-flash' }).model, 'gemini-3.8-flash');
  assert.doesNotMatch(JSON.stringify(env.adapter().info()), /secret|Authorization/);
  assert.equal(env.calls.length, 0);
});

test('Gemini 原片分析：上传真实字节、等处理、原片含音轨请求、映射连续分镜后删除', async t => {
  const env = await fixture(t); const progress = [];
  const result = await env.adapter().analyze({ ...env, onProgress: async (...event) => progress.push(event) });
  assert.deepEqual(env.uploadBytes(), mp4);
  assert.deepEqual(env.calls.map(call => call.options.method), ['POST', 'POST', 'GET', 'POST', 'DELETE']);
  assert(env.calls.every(call => call.options.redirect === 'error'));
  const begin = env.calls[0];
  assert.equal(begin.options.headers['x-goog-api-key'], secret);
  assert.equal(begin.options.headers['X-Goog-Upload-Header-Content-Length'], String(mp4.length));
  const upload = env.calls[1];
  assert.equal(upload.options.duplex, 'half'); assert.equal(upload.options.headers['X-Goog-Upload-Command'], 'upload, finalize');
  const generate = env.calls[3];
  assert.equal(generate.url, `${base}/models/gemini-3.8-flash:generateContent`);
  const body = JSON.parse(generate.options.body); const parts = body.contents[0].parts;
  assert.deepEqual(parts[0], { fileData: { fileUri: file().uri, mimeType: 'video/mp4' }, videoMetadata: { fps: 1 } });
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.equal(parts.filter(part => part.inlineData).length, 1);
  assert.doesNotMatch(generate.options.body, /private-original|do-not-fetch|gemini-fake-secret/);
  assert.equal(result.mode, 'live'); assert.equal(result.analysisMethod, 'native-video'); assert.equal(result.analysisProvider, 'gemini');
  assert.equal(result.audioAnalyzed, true); assert.equal(result.audioTranscribed, true);
  assert.deepEqual(result.scenes.map(item => [item.sourceStart, item.sourceEnd, item.start, item.end, item.frameId]), [[0, 3, 0, 6, ids.first], [3, 6, 6, 12, ids.second]]);
  assert(result.scenes.every(item => item.dialogue === '这是听到的原片对白。' && item.dialogueStatus === 'recognized' && item.sound === '轻音乐伴随人物口播。'));
  assert.equal(result.usage.totalTokenCount, 1600); assert.equal(env.calls.at(-1).url, `${base}/files/test-123`);
  assert.deepEqual(progress.map(([value]) => value), [5, 15, 30, 45, 85, 100]);
});

test('Gemini 原片分析：可以发现抽帧遗漏的镜头，不绑定其他镜头的图；可无采样帧', async t => {
  const env = await fixture(t);
  const fetchImpl = (url, options) => url.includes(':generateContent') ? json(generated({ ...storyboard(), scenes: [scene(0, 1), scene(1, 3), scene(3, 6)] })) : env.fetchImpl(url, options);
  const result = await env.adapter({ fetchImpl }).analyze(env);
  assert.equal(result.scenes[0].frameId, ids.first); assert.equal(result.scenes[1].frameId, undefined); assert.equal(result.scenes[2].frameId, ids.second);
  env.project.frameIds = [];
  const noFrames = await env.adapter({ fetchImpl }).analyze(env);
  assert(noFrames.scenes.every(item => !item.frameId));
});

test('Gemini 原片分析：无音声与听不清的对白留空，不伪造口播', async t => {
  const env = await fixture(t); const body = storyboard();
  body.scenes[0].dialogue = ''; body.scenes[0].dialogueStatus = 'silent'; body.scenes[0].sound = '无声音';
  body.scenes[1].dialogue = ''; body.scenes[1].dialogueStatus = 'uncertain';
  const result = await env.adapter({ fetchImpl: (url, options) => url.includes(':generateContent') ? json(generated(body)) : env.fetchImpl(url, options) }).analyze(env);
  assert.equal(result.audioTranscribed, false); assert(result.scenes.every(item => item.dialogue === ''));
  body.scenes[1].dialogue = '猜测的对白';
  await assert.rejects(env.adapter({ fetchImpl: (url, options) => url.includes(':generateContent') ? json(generated(body)) : env.fetchImpl(url, options) }).analyze(env), /不能冒充对白/);
});

test('Gemini 原片分析：视频 ID、MIME、字节、符号链接与实际时长在上传前校验', async t => {
  const env = await fixture(t);
  for (const changes of [
    copy => { copy.assets[0].id = '../../private'; copy.project.referenceId = '../../private'; },
    copy => { copy.assets[0].mime = 'video/webm'; },
    copy => { copy.assets[0].duration = 121; },
  ]) { const copy = structuredClone({ project: env.project, assets: env.assets }); changes(copy); await assert.rejects(env.adapter().analyze(copy), { code: 'INVALID_INPUT' }); }
  await assert.rejects(env.adapter({ mediaFiles: { ready: async () => {}, duration: async () => 20 } }).analyze(env), /实际时长/);
  await writeFile(join(env.dataDir, 'assets', ids.source), 'not a video file');
  await assert.rejects(env.adapter().analyze(env), /MIME/);
  await rm(join(env.dataDir, 'assets', ids.source));
  await symlink(join(env.dataDir, 'assets', ids.product), join(env.dataDir, 'assets', ids.source));
  await assert.rejects(env.adapter().analyze(env), /无法读取/);
  assert.equal(env.calls.length, 0);
});

test('Gemini 原片分析：拒绝跨站上传地址，防止把原片发送给无关地址', async t => {
  const env = await fixture(t); let calls = 0;
  for (const url of ['https://foreign.example/upload/v1beta/files', 'https://gemini.example/private', 'https://user:password@gemini.example/upload/x']) {
    await assert.rejects(env.adapter({ fetchImpl: async () => { calls++; return new Response('{}', { headers: { 'x-goog-upload-url': url } }); } }).analyze(env), /上传地址/);
  }
  assert.equal(calls, 3);
});

test('Gemini 原片分析：处理失败、恶意文件 URI 均清理已上传文件，不调用模型', async t => {
  const env = await fixture(t);
  for (const remote of [file('FAILED'), { ...file(), uri: 'https://foreign.example/private' }, { ...file(), uri: file().uri + '?key=secret' }]) {
    let generation = 0; let deletes = 0;
    const fetchImpl = async (url, options) => {
      if (options.method === 'DELETE') { deletes++; return json({}); }
      if (url.includes(':generateContent')) generation++;
      if (url.includes('upload_id=')) { for await (const _ of options.body) {} return json({ file: remote }); }
      return env.fetchImpl(url, options);
    };
    await assert.rejects(env.adapter({ fetchImpl }).analyze(env), error => ['INVALID_RESPONSE', 'FILE_PROCESSING_FAILED'].includes(error.code));
    assert.equal(generation, 0); assert.equal(deletes, 1);
  }
});

test('Gemini 原片分析：HTTP失败、截断、无效JSON不重试、不暴露上游正文', async t => {
  const env = await fixture(t);
  const variants = [json({ error: { message: secret } }, 401), json(generated(storyboard(), 'MAX_TOKENS')), json({ candidates: [] }), json(generated({ ...storyboard(), summary: secret })), new Response('not JSON'), json(generated({ ...storyboard(), scenes: [scene(0, 5)] }))];
  for (const response of variants) {
    let generation = 0; let deletes = 0;
    const fetchImpl = (url, options) => {
      if (url.includes(':generateContent')) { generation++; return response; }
      if (options.method === 'DELETE') deletes++;
      return env.fetchImpl(url, options);
    };
    await assert.rejects(env.adapter({ fetchImpl }).analyze(env), error => { assert(!error.message.includes(secret)); assert.equal(error.cause, undefined); return true; });
    assert.equal(generation, 1); assert.equal(deletes, 1);
  }
});

test('Gemini 原片分析：生成中取消仍用独立信号删除原片，不重复计费请求', async t => {
  const env = await fixture(t); const controller = new AbortController(); let generation = 0; let cleaned = false;
  const fetchImpl = (url, options) => {
    if (url.includes(':generateContent')) { generation++; controller.abort(new Error(secret)); return new Promise(() => {}); }
    if (options.method === 'DELETE') { assert.equal(options.signal.aborted, false); cleaned = true; }
    return env.fetchImpl(url, options);
  };
  await assert.rejects(env.adapter({ fetchImpl }).analyze({ ...env, signal: controller.signal }), error => error.code === 'CANCELLED' && error.name === 'AbortError' && !error.message.includes(secret));
  assert.equal(generation, 1); assert.equal(cleaned, true);
});

test('Gemini 原片分析：请求或处理超时停止等待，清理失败写明而不冒充删除成功', async t => {
  const env = await fixture(t);
  // Total timeout includes local filesystem preflight. Do not race that work
  // against 40 ms of wall time on a busy full-suite runner: first establish
  // the intended remote phase, then advance only the controlled timeout.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const processing of [false, true]) {
    let generation = 0, queries = 0, uploads = 0, deletes = 0, upstreamSignal, cleanupSignal, entered, uploaded;
    const waiting = new Promise(resolve => { entered = resolve; });
    const processingReady = new Promise(resolve => { uploaded = resolve; });
    const fetchImpl = async (url, options) => {
      if (url.includes(':generateContent')) {
        generation++; upstreamSignal = options.signal; entered();
        return new Promise(() => {});
      }
      if (processing && options.method === 'GET') {
        queries++; upstreamSignal = options.signal; entered(); return new Promise(() => {});
      }
      if (options.method === 'DELETE') {
        deletes++; cleanupSignal = options.signal; assert.equal(cleanupSignal.aborted, false);
      }
      const response = await env.fetchImpl(url, options);
      if (url.includes('upload_id=')) {
        uploads++; upstreamSignal = options.signal;
        return json({ file: file(processing ? 'PROCESSING' : 'ACTIVE') });
      }
      return response;
    };
    const rejected = assert.rejects(env.adapter({ fetchImpl, timeoutMs: 40, pollMs: 1 }).analyze({ ...env,
      onProgress(value) { if (processing && value === 30) uploaded(); },
    }), error => error.code === 'TIMEOUT' && error.name === 'TimeoutError');
    if (processing) {
      await processingReady;
      // Drain the progress callback's queued microtasks before advancing the
      // one-ms polling timer. This yields an event-loop turn, not a timed sleep.
      await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(1);
    }
    await waiting;
    assert.equal(uploads, 1); assert.equal(generation, processing ? 0 : 1); assert.equal(queries, processing ? 1 : 0); assert.equal(deletes, 0);
    t.mock.timers.tick(processing ? 39 : 40);
    await rejected;
    assert.equal(upstreamSignal.aborted, true); assert.equal(deletes, 1);
    assert.equal(cleanupSignal.aborted, false); assert.notEqual(cleanupSignal, upstreamSignal);
    assert.equal(generation, processing ? 0 : 1); assert.equal(queries, processing ? 1 : 0);
  }
  let deletes = 0, generation = 0, cleanupSignal, entered;
  const deleting = new Promise(resolve => { entered = resolve; });
  const noCleanup = async (url, options) => {
    if (options.method === 'DELETE') {
      deletes++; cleanupSignal = options.signal; entered(); return new Promise(() => {});
    }
    if (url.includes(':generateContent')) generation++;
    const response = await env.fetchImpl(url, options);
    return url.includes('upload_id=') ? json({ file: file() }) : response;
  };
  const analysis = env.adapter({ fetchImpl: noCleanup, cleanupTimeoutMs: 10 }).analyze(env);
  await deleting;
  assert.equal(deletes, 1); assert.equal(generation, 1); assert.equal(cleanupSignal.aborted, false);
  t.mock.timers.tick(10);
  const result = await analysis;
  assert.equal(cleanupSignal.aborted, true); assert.equal(deletes, 1); assert.equal(generation, 1);
  assert(result.notes.some(note => /删除未确认/.test(note)));
});
