import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { PoryfImageClient, PoryfError } from './providers/poryf.mjs';

const API_KEY = 'test-poryf-key-never-log';
const IMAGE_URL = 'https://media.example.com/generated/poryf.png';
const respond = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
const client = fetchImpl => new PoryfImageClient({ apiKey: API_KEY, fetchImpl, timeoutMs: 500 });
const reference = (name, bytes = [137, 80, 78, 71]) => ({ bytes: Buffer.from(bytes), mime: 'image/png', name });

test('Poryf 同步文生图只发一次 JSON POST，像素尺寸/画质/URL 结果准确', async () => {
  let calls = 0; const progress = [];
  const api = client(async (url, request) => {
    calls++; assert.equal(url, 'https://token.poryf.com/v1/images/generations'); assert.equal(request.method, 'POST');
    assert.equal(request.headers.Authorization, `Bearer ${API_KEY}`); assert.equal(request.headers['Content-Type'], 'application/json');
    assert.equal(request.redirect, 'error');
    assert.deepEqual(JSON.parse(request.body), { model: 'gpt-image-2', prompt: '产品展示画面', n: 1, size: '1152x2048', quality: 'medium', output_format: 'png' });
    return respond({ data: [{ url: IMAGE_URL, b64_json: '' }], usage: { input_tokens: 40, output_tokens: 100 } });
  });
  const result = await api.generate({ prompt: '产品展示画面', ratio: '9:16', resolution: '2K', onProgress: (value, message) => progress.push([value, message]) });
  assert.deepEqual(result, { taskId: undefined, imageUrl: IMAGE_URL }); assert.equal(calls, 1);
  assert.deepEqual(progress.map(item => item[0]), [0, 100]); assert.match(progress[0][1], /同步/);
  assert.equal(typeof api.waitForTask, 'undefined'); assert.equal(typeof api.upload, 'undefined');
  assert.equal(JSON.stringify(api).includes(API_KEY), false);
  const defaults = new PoryfImageClient({ apiKey: API_KEY }); assert.equal(defaults.timeoutMs, 600_000);
});

test('Poryf 多参考图按顺序 multipart 编辑，无独立上传、无手工 boundary', async () => {
  let calls = 0;
  const api = client(async (url, request) => {
    calls++; assert.equal(url, 'https://token.poryf.com/v1/images/edits'); assert.equal(request.method, 'POST');
    assert.equal(request.headers['Content-Type'], undefined); assert.equal(request.headers.Authorization, `Bearer ${API_KEY}`);
    assert.ok(request.body instanceof FormData);
    const fields = Object.fromEntries([...request.body.entries()].filter(([key]) => key !== 'image'));
    assert.deepEqual(fields, { model: 'gpt-image-2', prompt: '参考原图，替换商品', n: '1', size: '2048x1152', quality: 'medium', output_format: 'png' });
    const files = request.body.getAll('image'); assert.equal(files.length, 3); assert.equal(request.body.has('image[]'), false);
    assert.deepEqual(files.map(file => file.name), ['frame.png', 'product.png', 'person.png']);
    assert.deepEqual([...new Uint8Array(await files[1].arrayBuffer())], [1, 2, 3]);
    assert.equal(files[2].type, 'image/webp');
    return respond({ data: [{ url: IMAGE_URL }] });
  });
  await api.generate({ prompt: '参考原图，替换商品', ratio: '16:9', referenceFiles: [reference('../frame.png'), reference('product.png', [1, 2, 3]), { bytes: new Uint8Array([4, 5]).buffer, mime: 'IMAGE/WEBP', name: 'C:\\media\\person.png' }] });
  assert.equal(calls, 1);
});

test('商详 4:5 三档尺寸和选择的高画质传给上游，非法画质在提交前拒绝', async () => {
  const requests = [];
  const api = client(async (_url, request) => {
    requests.push(JSON.parse(request.body)); return respond({ data: [{ url: IMAGE_URL }] });
  });
  for (const resolution of ['1k', '2k', '4k']) await api.generate({ prompt: '商品商详', ratio: '4:5', resolution, quality: 'high' });
  assert.deepEqual(requests.map(request => request.size), ['1024x1280', '1632x2040', '2560x3200']);
  assert.ok(requests.every(request => request.quality === 'high'));
  await assert.rejects(api.generate({ prompt: '商品商详', quality: 'ultra' }), error => error.code === 'INVALID_INPUT');
  assert.equal(requests.length, 3);
});

test('Poryf 输入约束在收费提交前失败，不读取 Base64 文件或错误类型', async () => {
  let calls = 0; const api = client(async () => { calls++; return respond({}); });
  for (const args of [
    {}, { prompt: '' }, { prompt: 'x'.repeat(32001) }, { prompt: '图片', ratio: '2:2' },
    { prompt: '图片', ratio: '__proto__' }, { prompt: '图片', resolution: '1080p' }, { prompt: '图片', resolution: '__proto__' },
    { prompt: '图片', referenceFiles: Array(15).fill(reference('a.png')) }, { prompt: '图片', referenceFiles: 'not array' },
    { prompt: '图片', referenceFiles: [{ bytes: 'aGVsbG8=', mime: 'image/png' }] },
    { prompt: '图片', referenceFiles: [reference('empty.png', [])] },
    { prompt: '图片', referenceFiles: [{ bytes: Buffer.alloc(10 * 1024 * 1024 + 1), mime: 'image/png' }] },
    { prompt: '图片', referenceFiles: [{ bytes: Buffer.from([1]), mime: 'image/svg+xml' }] },
    { prompt: '图片', onProgress: 'not function' },
  ]) await assert.rejects(api.generate(args), error => error.code === 'INVALID_INPUT');
  await assert.rejects(new PoryfImageClient({ fetchImpl: async () => { calls++; return respond({}); } }).generate({ prompt: '图片' }), error => error.code === 'NOT_CONFIGURED');
  assert.equal(calls, 0);
  for (const args of [{ baseUrl: 'http://token.poryf.com/v1' }, { baseUrl: 'https://user:secret@example.com/v1' }, { baseUrl: 'https://example.com/v1?token=secret' }, { model: 'image/model' }, { timeoutMs: 0 }, { fetchImpl: null }]) assert.throws(() => new PoryfImageClient(args), error => error.code === 'INVALID_INPUT');
});

test('Poryf HTTP 与网络错误不重提，不泄露密钥、提示词和上游错误正文', async () => {
  for (const status of [400, 401, 403, 404, 413, 429, 500, 503]) {
    let calls = 0;
    await assert.rejects(client(async () => { calls++; return respond({ error: { message: `Bearer ${API_KEY} private-input-prompt` } }, status); }).generate({ prompt: '商品图' }), error => {
      assert.ok(error instanceof PoryfError); assert.equal(error.code, 'UPSTREAM_HTTP_ERROR'); assert.equal(error.status, status);
      assert.equal(String(error).includes(API_KEY), false); assert.equal(JSON.stringify(error).includes('private-input-prompt'), false); assert.equal(error.cause, undefined); return true;
    });
    assert.equal(calls, 1);
  }
  let calls = 0;
  await assert.rejects(client(async () => { calls++; throw new Error(`https://bad.example/?key=${API_KEY}`); }).generate({ prompt: '图片' }), error => error.code === 'NETWORK_ERROR' && !String(error).includes(API_KEY));
  assert.equal(calls, 1);
  await assert.rejects(client(async () => respond({ error: { message: API_KEY }, data: [{ url: IMAGE_URL }] })).generate({ prompt: '图片' }), error => error.code === 'GENERATION_FAILED' && !String(error).includes(API_KEY));
});

test('Poryf 超时与取消能中断不支持 AbortSignal 的 fetch，不自动重试', async () => {
  let calls = 0;
  const api = new PoryfImageClient({ apiKey: API_KEY, timeoutMs: 8, fetchImpl: async () => { calls++; await delay(40); return respond({ data: [{ url: IMAGE_URL }] }); } });
  await assert.rejects(api.generate({ prompt: '图片' }), error => error.code === 'TIMEOUT' && error.name === 'TimeoutError' && /可能继续/.test(error.message));
  assert.equal(calls, 1);
  const controller = new AbortController(); let cancelCalls = 0;
  const cancel = new PoryfImageClient({ apiKey: API_KEY, fetchImpl: async () => { cancelCalls++; controller.abort(); await delay(20); return respond({ data: [{ url: IMAGE_URL }] }); } });
  await assert.rejects(cancel.generate({ prompt: '图片', signal: controller.signal }), error => error.code === 'CANCELLED' && error.name === 'AbortError');
  assert.equal(cancelCalls, 1);
  const before = new AbortController(); before.abort(); let preCalls = 0;
  await assert.rejects(client(async () => { preCalls++; return respond({}); }).generate({ prompt: '图片', signal: before.signal }), error => error.code === 'CANCELLED');
  assert.equal(preCalls, 0);
});

test('Poryf 响应读取也受总超时约束，进度回调等待后再提交', async () => {
  let calls = 0; let ready = false;
  const api = client(async () => { calls++; assert.equal(ready, true); return respond({ data: [{ url: IMAGE_URL }] }); });
  await api.generate({ prompt: '图片', onProgress: async progress => { if (progress === 0) { await delay(2); ready = true; } } });
  assert.equal(calls, 1);
  let handle;
  const body = new ReadableStream({ start(controller) { handle = setTimeout(() => { controller.enqueue(new TextEncoder().encode(JSON.stringify({ data: [{ url: IMAGE_URL }] }))); controller.close(); }, 35); }, cancel() { clearTimeout(handle); } });
  const slow = new PoryfImageClient({ apiKey: API_KEY, timeoutMs: 8, fetchImpl: async () => new Response(body) });
  await assert.rejects(slow.generate({ prompt: '图片' }), error => error.code === 'TIMEOUT');
});

test('Poryf URL 优先兼容空 b64，只有 Base64 时校验编码与真实图片头', async () => {
  for (const b64_json of ['', ' ', 'aGVsbG8=']) {
    assert.equal((await client(async () => respond({ data: [{ url: IMAGE_URL, b64_json }] })).generate({ prompt: '图片' })).imageUrl, IMAGE_URL);
  }
  for (const url of [undefined, '', ' ', 'file:///private/generated.png']) {
    let calls = 0;
    await assert.rejects(client(async () => { calls++; return respond({ data: [{ url, b64_json: 'secret-base64-image' }] }); }).generate({ prompt: '图片' }), error => error.code === 'INVALID_RESPONSE' && !String(error).includes('secret-base64-image'));
    assert.equal(calls, 1);
  }
});

test('Poryf 接受超过旧1MB限制的编码图片，一次请求后交给本地保存', async () => {
  const bytes=Buffer.alloc(1024*1024+256,7); Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes);
  let calls=0;
  const result=await client(async()=>{calls++;return respond({data:[{b64_json:bytes.toString('base64')}],usage:{output_tokens:1200}});}).generate({prompt:'真实图片协议'});
  assert.equal(calls,1);assert.deepEqual(result.imageBytes,bytes);assert.equal(result.imageUrl,undefined);
  for(const b64_json of ['aGVsbG8=',bytes.toString('base64')+'!',Buffer.alloc(20*1024*1024+1).toString('base64')]){
    await assert.rejects(client(async()=>respond({data:[{b64_json}]})).generate({prompt:'图片'}),error=>error.code==='INVALID_RESPONSE');
  }
});

test('Poryf 不接受危险 URL、不合法 JSON、缺失和过大的结果', async () => {
  for (const payload of [{}, { data: [] }, { data: [{ url: '' }] }, { data: [{ url: 'http://127.0.0.1/private.png' }] }, { data: [{ url: 'https://user:password@example.com/image.png' }] }, { data: [{ url: `${IMAGE_URL}?token=${API_KEY}` }] }]) {
    let calls = 0;
    await assert.rejects(client(async () => { calls++; return respond(payload); }).generate({ prompt: '图片' }), error => error.code === 'INVALID_RESPONSE' && !String(error).includes(API_KEY));
    assert.equal(calls, 1);
  }
  await assert.rejects(client(async () => new Response('not JSON')).generate({ prompt: '图片' }), error => error.code === 'INVALID_RESPONSE');
  await assert.rejects(client(async () => respond([])).generate({ prompt: '图片' }), error => error.code === 'INVALID_RESPONSE');
  await assert.rejects(client(async () => respond({ content: 'x'.repeat(1024 * 1024 + 1) })).generate({ prompt: '图片' }), error => error.code === 'INVALID_RESPONSE');
});
