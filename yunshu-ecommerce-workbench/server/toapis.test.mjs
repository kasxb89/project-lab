import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { ToApisImageClient, ToApisError, isExplicitToApisSubmissionRejection, isConfirmedToApisTaskFailure } from './providers/toapis.mjs';

const API_KEY = 'test-key-do-not-log';
const respond = (payload, status = 200, headers = {}) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const client = fetchImpl => new ToApisImageClient({ apiKey: API_KEY, fetchImpl, pollMs: 1, timeoutMs: 500 });
const completed = id => ({ id, status: 'completed', progress: 100, result: { type: 'image', data: [{ url: 'https://files.toapis.com/generated/image.png' }] } });

test('ToAPIs 上传 multipart 图片并读取公开 URL，文件名安全处理', async () => {
  const calls = [];
  const api = client(async (url, request) => {
    calls.push({ url, request });
    assert.equal(url, 'https://toapis.cn/v1/uploads/images'); assert.equal(request.method, 'POST');
    assert.equal(request.headers.Authorization, `Bearer ${API_KEY}`); assert.equal(request.headers['Content-Type'], undefined);
    assert.equal(request.redirect, 'error');
    const file = request.body.get('file'); assert.equal(file.name, 'picture.png'); assert.equal(file.type, 'image/png');
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), new Uint8Array([137, 80, 78, 71]));
    return respond({ success: true, data: { url: 'https://files.toapis.com/uploads/picture.png' } });
  });
  const url = await api.upload({ bytes: Buffer.from([137, 80, 78, 71]), mime: 'image/png', name: '../picture.png' });
  assert.equal(url, 'https://files.toapis.com/uploads/picture.png'); assert.equal(calls.length, 1);
  assert.equal(JSON.stringify(api).includes(API_KEY), false);
});

test('ToAPIs 异步多图编辑：准确参数、顺序、轮询进度和结果解析', async () => {
  const calls = []; const progress = []; let queries = 0;
  const api = client(async (url, request) => {
    calls.push({ url, request });
    if (request.method === 'POST') {
      const body = JSON.parse(request.body);
      assert.deepEqual(body, { model: 'gpt-image-2', prompt: '替换画面中的商品，保持人物和镜头', n: 1, size: '9:16', resolution: '2k', response_format: 'url', reference_images: ['https://files.toapis.com/uploads/frame.png', 'https://files.toapis.com/uploads/product.png'] });
      assert.equal('metadata' in body, false);
      return respond({ id: 'task_img_one', status: 'queued', progress: 0 });
    }
    assert.equal(url, 'https://toapis.cn/v1/images/generations/task_img_one');
    assert.equal(request.method, 'GET');
    return respond(++queries === 1 ? { id: 'task_img_one', status: 'in_progress', progress: 40 } : completed('task_img_one'));
  });
  const result = await api.generate({ prompt: '替换画面中的商品，保持人物和镜头', referenceUrls: ['https://files.toapis.com/uploads/frame.png', 'https://files.toapis.com/uploads/product.png'], ratio: '9:16', resolution: '2K', onProgress: (value, message) => progress.push([value, message]) });
  assert.deepEqual(result, { taskId: 'task_img_one', imageUrl: 'https://files.toapis.com/generated/image.png' });
  assert.deepEqual(progress.map(item => item[0]), [0, 0, 40, 100]); assert.match(progress[0][1], /上游生图任务已提交（task_img_one）/); assert.equal(calls.filter(call => call.request.method === 'POST').length, 1);
});

test('ToAPIs 文生图不携带参考字段，并兼容文档顶层 url 结果', async () => {
  const api = client(async (_url, request) => {
    const body = JSON.parse(request.body); assert.equal('reference_images' in body, false);
    assert.equal(body.resolution, '2k'); assert.equal(body.size, '1:1');
    return respond({ id: 'task_text', status: 'completed', url: 'https://files.toapis.com/generated/top-level.png' });
  });
  assert.equal((await api.generate({ prompt: '商品展示图' })).imageUrl, 'https://files.toapis.com/generated/top-level.png');
});

test('ToAPIs 创建状态缺失或未知时保存 ID 后立即只读查询，不重新提交', async () => {
  for (const status of [undefined, 'pending', 'submitted', null]) {
    let posts = 0; let queries = 0; let saved = false; const events = [];
    const api = new ToApisImageClient({ apiKey: API_KEY, pollMs: 1000, timeoutMs: 100, fetchImpl: async (_url, request) => {
      if (request.method === 'POST') { posts++; return respond({ id: 'task_create_variant', ...(status === undefined ? {} : { status }), progress: 'unreliable' }); }
      assert.equal(saved, true, 'checkpoint must be saved before querying');
      assert.equal(request.method, 'GET'); queries++; return respond(completed('task_create_variant'));
    } });
    const result = await api.generate({ prompt: '图片', onSubmitted: async taskId => {
      assert.equal(taskId, 'task_create_variant'); await delay(1); saved = true; events.push('submitted');
    }, onProgress: () => { assert.equal(saved, true); events.push('progress'); } });
    assert.equal(result.taskId, 'task_create_variant'); assert.equal(posts, 1); assert.equal(queries, 1); assert.equal(events[0], 'submitted');
  }
});

test('ToAPIs waitForTask 恢复现有任务只发 GET，复用查询退避和进度', async () => {
  const calls = []; const progress = [];
  const api = client(async (url, request) => {
    calls.push({ url, method: request.method });
    assert.equal(request.method, 'GET'); assert.equal(url, 'https://toapis.cn/v1/images/generations/task_recover');
    if (calls.length === 1) return respond({}, 429, { 'Retry-After': '0.001' });
    if (calls.length === 2) return respond({ id: 'task_recover', status: 'in_progress', progress: 50 });
    return respond(completed('task_recover'));
  });
  assert.deepEqual(await api.waitForTask({ taskId: 'task_recover', onProgress: (value, message) => progress.push([value, message]) }), { taskId: 'task_recover', imageUrl: 'https://files.toapis.com/generated/image.png' });
  assert.equal(calls.length, 3); assert.match(progress[0][1], /继续查询已提交.*task_recover/); assert.deepEqual(progress.map(item => item[0]), [0, 0, 50, 100]);
});

test('ToAPIs 查询未知状态保持严格拒绝，恢复输入和取消不会提交任务', async () => {
  for (const status of [undefined, 'surprise']) {
    let calls = 0;
    await assert.rejects(client(async (_url, request) => { calls++; assert.equal(request.method, 'GET'); return respond({ id: 'task_unknown_get', status, url: 'https://files.toapis.com/image.png' }); }).waitForTask({ taskId: 'task_unknown_get' }), error => error.code === 'INVALID_RESPONSE' && error.taskId === 'task_unknown_get');
    assert.equal(calls, 1);
  }
  let calls = 0; const api = client(async () => { calls++; return respond(completed('task_recover')); });
  for (const taskId of ['', '../escape', 'task?secret', API_KEY]) await assert.rejects(api.waitForTask({ taskId }), error => error.code === 'INVALID_INPUT' && !String(error).includes(API_KEY));
  await assert.rejects(api.waitForTask({ taskId: 'task_recover', onProgress: 'bad' }), error => error.code === 'INVALID_INPUT');
  await assert.rejects(api.generate({ prompt: '图片', onSubmitted: 'bad' }), error => error.code === 'INVALID_INPUT');
  const controller = new AbortController(); controller.abort();
  await assert.rejects(api.waitForTask({ taskId: 'task_recover', signal: controller.signal }), error => error.code === 'CANCELLED' && error.taskId === 'task_recover');
  assert.equal(calls, 0);
});

test('ToAPIs onSubmitted 在创建状态解析前等待，明确 failed 不发查询', async () => {
  let posts = 0; let checkpoint = false;
  const api = client(async (_url, request) => { assert.equal(request.method, 'POST'); posts++; return respond({ id: 'task_explicit_failed', status: 'failed', error: { message: API_KEY } }); });
  await assert.rejects(api.generate({ prompt: '图片', onSubmitted: async taskId => { assert.equal(taskId, 'task_explicit_failed'); await delay(1); checkpoint = true; } }), error => error.code === 'TASK_FAILED' && error.taskId === 'task_explicit_failed' && checkpoint);
  assert.equal(posts, 1);
});

test('ToAPIs 收费创建失败/网络错误不自动重试，错误不泄露密钥或上游内容', async () => {
  for (const status of [400, 401, 429, 503]) {
    let calls = 0; const api = client(async () => { calls++; return respond({ error: { message: `Bearer ${API_KEY} private prompt input`, secret: API_KEY } }, status); });
    await assert.rejects(api.generate({ prompt: '商品广告图' }), error => {
      assert.ok(error instanceof ToApisError); assert.equal(error.status, status); assert.equal(error.code, 'UPSTREAM_HTTP_ERROR');
      assert.equal(String(error).includes(API_KEY), false); assert.equal(JSON.stringify(error).includes('private prompt input'), false); return true;
    });
    assert.equal(calls, 1);
  }
  let requests = 0;
  const api = client(async () => { requests++; throw new Error(`Network error: https://example.com?api_key=${API_KEY}`); });
  await assert.rejects(api.generate({ prompt: '展示图' }), error => error.code === 'NETWORK_ERROR' && !String(error).includes(API_KEY));
  assert.equal(requests, 1);
});

test('ToAPIs only a typed explicit creation 4xx proves no task was submitted', async () => {
  for (const status of [400, 401, 403, 404, 405, 413, 415, 422, 429, 408, 409, 500, 503]) {
    const api = client(async () => respond({}, status));
    await assert.rejects(api.generate({ prompt: '合成测试' }), error => {
      assert.equal(isExplicitToApisSubmissionRejection(error), [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(status));
      return true;
    });
  }
  await assert.rejects(client(async () => respond({}, 404)).waitForTask({ taskId: 'existing-task' }), error => {
    assert.equal(isExplicitToApisSubmissionRejection(error), false, 'a read-only query error cannot erase a previous paid POST');
    return true;
  });
  assert.equal(isExplicitToApisSubmissionRejection({ code: 'UPSTREAM_HTTP_ERROR', status: 400 }), false);
  assert.equal(isExplicitToApisSubmissionRejection(new ToApisError('synthetic', { code: 'NETWORK_ERROR', status: 400 })), false);
});

test('ToAPIs failed task refunds require a task-bound confirmed refunded billing receipt with both amounts zero', async () => {
  const refunded = { status: 'refunded', credits: '0', cost_usd: '0.000' };
  const cases = [refunded, undefined, { status: 'pending' }, { ...refunded, status: 'settled' }, { ...refunded, credits: '1' }, { ...refunded, cost_usd: '0.01' }, { ...refunded, credits: 0 }, { ...refunded, cost_usd: undefined }];
  for (const billing of cases) {
    const api = client(async () => respond({ id: 'task_final_failed', status: 'failed', ...(billing ? { billing } : {}) }));
    await assert.rejects(api.waitForTask({ taskId: 'task_final_failed' }), error => {
      assert.equal(error.code, 'TASK_FAILED');
      assert.equal(error.taskId, 'task_final_failed');
      assert.equal(isConfirmedToApisTaskFailure(error), billing === refunded);
      assert.equal(isExplicitToApisSubmissionRejection(error), false);
      return true;
    });
  }
  assert.equal(isConfirmedToApisTaskFailure({ code: 'TASK_FAILED', taskId: 'task_final_failed', noCharge: true }), false);
  assert.equal(isConfirmedToApisTaskFailure(new ToApisError('synthetic', { code: 'TASK_FAILED', noCharge: true })), false);
});

test('ToAPIs 只读查询可对 429/503 退避，始终只创建一次任务', async () => {
  let posts = 0; let queries = 0;
  const api = client(async (_url, request) => {
    if (request.method === 'POST') { posts++; return respond({ id: 'task_retry_query', status: 'queued', progress: 0 }); }
    queries++;
    if (queries === 1) return respond({ error: { message: API_KEY } }, 429, { 'Retry-After': '0.003' });
    if (queries === 2) return respond({ error: { message: API_KEY } }, 503);
    return respond(completed('task_retry_query'));
  });
  assert.equal((await api.generate({ prompt: '图片' })).taskId, 'task_retry_query');
  assert.equal(posts, 1); assert.equal(queries, 3);
});

test('ToAPIs 取消/超时停止轮询，携带已知任务 ID，不误称远端取消成功', async () => {
  let requests = 0; const controller = new AbortController();
  const api = client(async () => { requests++; return respond({ id: 'task_cancel', status: 'queued', progress: 0 }); });
  await assert.rejects(api.generate({ prompt: '图片', signal: controller.signal, onProgress: () => controller.abort() }), error => {
    assert.equal(error.name, 'AbortError'); assert.equal(error.code, 'CANCELLED'); assert.equal(error.taskId, 'task_cancel'); assert.match(error.message, /可能仍在执行/); return true;
  });
  assert.equal(requests, 1);
  const timed = new ToApisImageClient({ apiKey: API_KEY, pollMs: 100, timeoutMs: 8, fetchImpl: async () => respond({ id: 'task_timeout', status: 'queued', progress: 0 }) });
  await assert.rejects(timed.generate({ prompt: '图片' }), error => error.code === 'TIMEOUT' && error.taskId === 'task_timeout');
  const before = new AbortController(); before.abort(); let called = false;
  await assert.rejects(client(async () => { called = true; return respond({}); }).generate({ prompt: '图片', signal: before.signal }), error => error.code === 'CANCELLED');
  assert.equal(called, false);
});

test('ToAPIs 慢请求即使假 fetch 未实现 AbortSignal 也受总超时控制', async () => {
  const api = new ToApisImageClient({ apiKey: API_KEY, pollMs: 1, timeoutMs: 8, fetchImpl: async () => { await delay(35); return respond({ id: 'late_task', status: 'queued' }); } });
  await assert.rejects(api.generate({ prompt: '图片' }), error => error.code === 'TIMEOUT');
});

test('ToAPIs 失败任务、不合法响应、结果缺失都清晰失败且不重新提交', async () => {
  const payloads = [
    { id: 'task_failed', status: 'failed', error: { code: 'generation_failed', message: `Authorization Bearer ${API_KEY}` } },
    { id: 'task_bad', status: 'completed', result: { data: [] } },
    { status: 'queued' },
  ];
  for (const payload of payloads) {
    let calls = 0;
    await assert.rejects(client(async () => { calls++; return respond(payload); }).generate({ prompt: '图片' }), error => {
      assert.equal(String(error).includes(API_KEY), false); assert.ok(['TASK_FAILED', 'INVALID_RESPONSE'].includes(error.code)); return true;
    });
    assert.equal(calls, 1);
  }
  await assert.rejects(client(async () => new Response('not JSON')).generate({ prompt: '图片' }), error => error.code === 'INVALID_RESPONSE');
  await assert.rejects(client(async () => new Response(JSON.stringify({ content: 'x'.repeat(140 * 1024) }))).generate({ prompt: '图片' }), error => error.code === 'INVALID_RESPONSE');
  let calls = 0;
  await assert.rejects(client(async () => ++calls === 1 ? respond({ id: 'task_original', status: 'queued' }) : respond(completed('other_task'))).generate({ prompt: '图片' }), error => error.code === 'INVALID_RESPONSE');
  assert.equal(calls, 2);
});

test('ToAPIs 上传与输入约束在网络请求前检查', async () => {
  let calls = 0; const api = client(async () => { calls++; return respond({}); });
  for (const input of [
    { prompt: '' }, { prompt: 'x'.repeat(32001) }, { prompt: '图片', referenceUrls: Array(15).fill('https://example.com/a.png') },
    { prompt: '图片', referenceUrls: ['data:image/png;base64,AA=='] }, { prompt: '图片', referenceUrls: ['http://127.0.0.1:4174/api/assets/a/file'] },
    { prompt: '图片', referenceUrls: ['http://192.168.0.2/private.png'] },
    { prompt: '图片', resolution: '1080p' }, { prompt: '图片', ratio: '2:2' },
  ]) await assert.rejects(api.generate(input), error => error.code === 'INVALID_INPUT');
  for (const input of [
    { bytes: 'base64', mime: 'image/png' }, { bytes: Buffer.alloc(0), mime: 'image/png' },
    { bytes: Buffer.alloc(10 * 1024 * 1024 + 1), mime: 'image/png' }, { bytes: Buffer.from([1]), mime: 'image/svg+xml' },
  ]) await assert.rejects(api.upload(input), error => error.code === 'INVALID_INPUT');
  assert.equal(calls, 0);
  await assert.rejects(new ToApisImageClient({ fetchImpl: async () => { calls++; return respond({}); } }).generate({ prompt: '图片' }), error => error.code === 'NOT_CONFIGURED');
  assert.equal(calls, 0);
});

test('ToAPIs 上传失败响应不泄露 message，缺少公开 URL 时不继续', async () => {
  for (const payload of [{ success: false, message: API_KEY }, { success: true, data: {} }, { success: true, data: { url: 'file:///private/file' } }, { success: true, data: { url: `https://files.toapis.com/uploads/image.png?key=${API_KEY}` } }]) {
    let calls = 0;
    await assert.rejects(client(async () => { calls++; return respond(payload); }).upload({ bytes: Buffer.from([1]), mime: 'image/png' }), error => {
      assert.ok(['UPLOAD_FAILED', 'INVALID_RESPONSE'].includes(error.code)); assert.equal(String(error).includes(API_KEY), false); return true;
    });
    assert.equal(calls, 1);
  }
});
