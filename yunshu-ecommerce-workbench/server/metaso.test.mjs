import test from 'node:test';
import assert from 'node:assert/strict';
import { MetasoVideoClient, MetasoSubmissionRejectedError, isExplicitMetasoSubmissionRejection } from './providers/metaso.mjs';

const secret = 'mk-test-secret-123';
const text = [{ type: 'text', text: '生成商品展示视频。' }];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const client = (fetchImpl, options = {}) => new MetasoVideoClient({ apiKey: secret, fetchImpl, pollMs: 0, timeoutMs: 1000, ...options });

test('秘塔上传：multipart、purpose、文件引用和 download_url 回退', async () => {
  const calls = [];
  const adapter = client(async (url, options) => {
    calls.push({ url, options });
    return json(calls.length === 1 ? { base_resp: { status_code: 0 }, file: { file_id: 42 } } : { file: { download_url: 'https://cdn.example/reference.mp4' } });
  });
  assert.equal(await adapter.upload({ bytes: Buffer.from('video'), mime: 'video/mp4', name: 'reference.mp4' }), 'mm_file://42');
  assert.equal(await adapter.upload({ bytes: Buffer.from('audio'), mime: 'audio/mpeg', name: 'voice.mp3' }), 'https://cdn.example/reference.mp4');
  assert.equal(calls[0].url, 'https://metaso.cn/api/minimax/v1/files/upload');
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${secret}`);
  assert.equal(calls[0].options.headers['Content-Type'], undefined);
  assert.equal(calls[0].options.body.get('purpose'), 'video_generation_input');
  assert.equal(calls[0].options.body.get('file').name, 'reference.mp4');
  assert.equal(calls[0].options.body.get('file').type, 'video/mp4');
  assert.equal(await calls[0].options.body.get('file').text(), 'video');
});

test('秘塔生成：创建一次、按查询任务状态轮询、默认关闭额外收费选项', async () => {
  const calls = []; const progress = [];
  const adapter = client(async (url, options) => {
    calls.push({ url, options });
    if (options.method === 'POST') return json({ task_id: 'task_1' });
    return json(calls.length < 3 ? { task: { status: 'Processing' } } : { task: { status: 'Success', content: { url: 'https://cdn.example/result.mp4' } } });
  });
  const result = await adapter.generate({ content: [...text, { type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' }, role: 'reference_image' }], resolution: '768P', duration: 30, ratio: '9:16', onProgress: async (value, message) => progress.push([value, message]) });
  assert.equal(result.taskId, 'task_1'); assert.equal(result.videoUrl, 'https://cdn.example/result.mp4');
  const payload = JSON.parse(calls[0].options.body);
  assert.equal(payload.model, 'MiniMax-H3'); assert.equal(payload.context_ir_enabled, false); assert.equal(payload.fast_mode, false);
  assert.equal(payload.duration, 30); assert.equal(payload.ratio, '9:16'); assert.equal(payload.content[1].image_url.url, 'data:image/png;base64,eA==');
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 1);
  assert.equal(calls[1].url, 'https://metaso.cn/api/minimax/v2/query/video_generation/task_1');
  assert.equal(progress.at(-1)[0], 100);
});

test('秘塔参数：480p/768P/1080p最长30秒，2K最长15秒；非法内容不请求', async () => {
  let count = 0;
  const adapter = client(async () => { count++; return json({ task_id: 'unexpected' }); });
  assert.doesNotThrow(()=>adapter.validateGeneration({content:text,resolution:'1080p',duration:30}));
  assert.doesNotThrow(()=>adapter.validateGeneration({content:text,resolution:'2K',duration:15}));
  for (const options of [{ resolution: '2K', duration: 16 }, { resolution: '1080p', duration: 31 }, { resolution: '768P', duration: 31 }, { resolution: '480p', duration: 3 }, { resolution: '720p', duration: 5 }, { resolution: '768P', duration: 5, ratio: '2:3' }]) {
    await assert.rejects(adapter.generate({ content: text, ...options }));
  }
  await assert.rejects(adapter.generate({ content: [{ type: 'video_url', video_url: { url: '/api/assets/local' } }] }), /公网/);
  await assert.rejects(adapter.generate({ content: [...text, { type: 'audio_url', audio_url: { url: 'mm_file://1' } }] }), /同时提供/);
  await assert.rejects(adapter.generate({ content: [...text, ...Array.from({ length: 10 }, () => ({ type: 'image_url', image_url: { url: 'mm_file://1' } }))] }), /9 张/);
  assert.equal(count, 0);
});

test('秘塔上游失败与响应异常：脱敏且不自动重建收费任务', async () => {
  let creates = 0;
  const adapter = client(async (_, options) => {
    if (options.method === 'POST') { creates++; return json({ task_id: 'task-2' }); }
    return json({ task: { status: 'failed', error: { message: `Bearer ${secret} ${secret} data:video/mp4;base64,c2VjcmV0 https://secret.example/path` } } });
  });
  await assert.rejects(adapter.generate({ content: text }), error => {
    assert.match(error.message, /上游视频任务失败/);
    assert.doesNotMatch(error.message, /mk-test|c2VjcmV0|secret.example/);
    return true;
  });
  assert.equal(creates, 1);
  await assert.rejects(client(async () => json({ error: secret }, 401)).generate({ content: text }), error => error.message.includes('HTTP 401') && !error.message.includes(secret));
  await assert.rejects(client(async () => { throw new Error(secret); }).generate({ content: text }), error => !error.message.includes(secret));
  await assert.rejects(client(async () => json({ base_resp: { status_code: 1004, status_msg: secret } })).upload({ bytes: Buffer.from('x') }), error => !error.message.includes(secret));
});

test('秘塔取消：只取消本地轮询，不调用取消端点或重新提交', async () => {
  const controller = new AbortController(); const methods = [];
  const adapter = client(async (url, options) => {
    methods.push([url, options.method]);
    if (options.method === 'POST') return json({ task_id: 'task-cancel' });
    return json({ task: { status: 'processing' } });
  }, { pollMs: 100 });
  await assert.rejects(adapter.generate({ content: text, signal: controller.signal, onProgress: async value => { if (value >= 15) controller.abort(); } }), error => error.name === 'AbortError' && /本地/.test(error.message));
  assert.equal(methods.length, 2); assert.equal(methods[0][1], 'POST'); assert.equal(methods[1][1], 'GET');
  assert(methods.every(([url]) => !url.includes('/cancel')));
  const preAborted = new AbortController(); preAborted.abort();
  let requested = false;
  await assert.rejects(client(async () => { requested = true; }).generate({ content: text, signal: preAborted.signal }), { name: 'AbortError' });
  assert.equal(requested, false);
});

test('秘塔超时：即使 fetch 不响应 abort 也有本地期限，创建仅一次', async () => {
  let creates = 0;
  const adapter = client(async (_, options) => {
    if (options.method === 'POST') { creates++; return json({ task_id: 'task-timeout' }); }
    return new Promise(() => {});
  }, { timeoutMs: 20 });
  await assert.rejects(adapter.generate({ content: text }), error => error.name === 'TimeoutError' && /继续执行和计费/.test(error.message));
  assert.equal(creates, 1);
});

test('秘塔返回异常：缺任务 ID、完成无 URL、上传无引用、错误结果协议', async () => {
  await assert.rejects(client(async () => json({})).generate({ content: text }), /任务 ID/);
  for (const task of [{ status: 'success' }, { status: 'done', content: { url: 'javascript:alert(1)' } }, { status: 'failed', content: { url: 'https://cdn.example/stale.mp4' } }]) {
    const adapter = client(async (_, options) => json(options.method === 'POST' ? { task_id: 'task' } : { task }));
    await assert.rejects(adapter.generate({ content: text }));
  }
  await assert.rejects(client(async () => json({ file: {} })).upload({ bytes: Buffer.from('x') }), /有效的文件引用/);
});

test('秘塔仅成功状态返回成片：running 的预览 URL 必须继续轮询', async () => {
  let polls = 0; let creates = 0;
  const adapter = client(async (_, options) => {
    if (options.method === 'POST') { creates++; return json({ task_id: 'task-preview' }); }
    polls++;
    return json({ task: polls === 1
      ? { status: 'running', content: { url: 'https://cdn.example/preview.mp4' } }
      : { status: 'succeeded', content: { url: 'https://cdn.example/final.mp4' } } });
  });
  const result = await adapter.generate({ content: text });
  assert.equal(result.videoUrl, 'https://cdn.example/final.mp4');
  assert.equal(polls, 2); assert.equal(creates, 1);
  for (const status of ['unrecognized', '']) {
    const unknown = client(async (_, options) => json(options.method === 'POST' ? { task_id: 'task-unknown' } : { task: { status, content: { url: 'https://cdn.example/untrusted.mp4' } } }));
    await assert.rejects(unknown.generate({ content: text }), /未知状态/);
  }
});

test('秘塔图片参考必须有非空文字提示词，无文字不得提交收费请求', async () => {
  let creates = 0;
  const adapter = client(async () => { creates++; return json({ task_id: 'unexpected' }); });
  const reference = { type: 'image_url', image_url: { url: 'mm_file://42' }, role: 'reference_image' };
  await assert.rejects(adapter.generate({ content: [reference] }), /非空文字提示词/);
  await assert.rejects(adapter.generate({ content: [{ type: 'text', text: '   ' }, reference] }), /提示词不能为空/);
  assert.equal(creates, 0);
});

test('秘塔恢复：原任务查询成功或失败均只 GET，不再创建收费任务', async () => {
  const calls = []; const progress = [];
  const adapter = client(async (url, options) => {
    calls.push({ url, method: options.method });
    assert.equal(options.method, 'GET');
    return json({ task: calls.length === 1
      ? { status: 'processing' }
      : { status: 'success', content: { url: 'https://cdn.example/recovered.mp4' } } });
  });
  const result = await adapter.waitForTask({ taskId: 'task-existing_3', onProgress: async value => progress.push(value) });
  assert.equal(result.taskId, 'task-existing_3');
  assert.equal(result.videoUrl, 'https://cdn.example/recovered.mp4');
  assert.equal(calls.length, 2);
  assert(calls.every(call => call.url.endsWith('/v2/query/video_generation/task-existing_3')));
  assert.equal(progress.at(-1), 100);

  const failedCalls = [];
  const failed = client(async (url, options) => {
    failedCalls.push({ url, method: options.method });
    return json({ task: { status: 'failed', error: { message: secret } } });
  });
  await assert.rejects(failed.waitForTask({ taskId: 'task-existing-failed' }), error => /上游视频任务失败/.test(error.message) && !error.message.includes(secret));
  assert.equal(failedCalls.length, 1); assert.equal(failedCalls[0].method, 'GET');
});

test('秘塔恢复：严格安全 ID 与预取消在请求前拒绝', async () => {
  let requests = 0;
  const adapter = client(async () => { requests++; return json({}); });
  for (const taskId of [undefined, null, 123, '', ' ', 'task/1', '../task', 'task?query', 'task#fragment', 'task\\name', '任务', 'x'.repeat(201)]) {
    await assert.rejects(adapter.waitForTask({ taskId }), /任务 ID/);
  }
  const controller = new AbortController(); controller.abort();
  await assert.rejects(adapter.waitForTask({ taskId: 'task-valid', signal: controller.signal }), { name: 'AbortError' });
  assert.equal(requests, 0);
});

test('秘塔确认 ID 后先持久化：进度和查询之前回调，保存失败不重新创建', async () => {
  const events = [];
  const adapter = client(async (_, options) => {
    events.push(options.method);
    if (options.method === 'POST') return json({ task_id: 'task-checkpoint' });
    return json({ task: { status: 'success', content: { url: 'https://cdn.example/checkpoint.mp4' } } });
  });
  await adapter.generate({ content: text, onSubmitted: async taskId => events.push(`saved:${taskId}`), onProgress: async value => events.push(`progress:${value}`) });
  assert.deepEqual(events, ['progress:0', 'POST', 'saved:task-checkpoint', 'progress:10', 'GET', 'progress:100']);

  events.length = 0;
  let savedId;
  await assert.rejects(adapter.generate({ content: text, onSubmitted: async taskId => { savedId = taskId; throw new Error('checkpoint 保存失败'); } }), /checkpoint 保存失败/);
  assert.equal(savedId, 'task-checkpoint');
  assert.deepEqual(events, ['POST']);
  const recovered = await adapter.waitForTask({ taskId: savedId });
  assert.equal(recovered.videoUrl, 'https://cdn.example/checkpoint.mp4');
  assert.deepEqual(events, ['POST', 'GET']);

  events.length = 0;
  await assert.rejects(adapter.generate({ content: text, onSubmitted: false }), /保存回调/);
  assert.deepEqual(events, []);
});

test('秘塔明确拒绝：只提交一次；已知结构化4xx错误标明未创建并提供安全字段类别', async () => {
  for (const [status, payload, expected] of [
    [400, { error: { type: 'invalid_request_error', message: `Invalid resolution: ${secret} https://private.example/path data:video/mp4;base64,c2VjcmV0`, param: 'resolution' } }, /视频分辨率/],
    [422, { detail: [{ loc: ['body', 'duration'], msg: 'Input should be a valid integer' }] }, /视频时长/],
    [403, { base_resp: { status_code: 1004, status_msg: 'Authentication failed' } }, /密钥及模型权限/],
    [402, { code: 'insufficient_quota', message: 'Insufficient balance' }, /余额与额度/],
    [429, { error: { code: 'rate_limit_exceeded', message: 'Too many requests' } }, /限流/],
  ]) {
    let calls = 0; let saved = false;
    await assert.rejects(client(async () => { calls++; return json(payload, status); }).generate({ content: text, onSubmitted: async () => { saved = true; } }), error => {
      assert(error instanceof MetasoSubmissionRejectedError); assert(isExplicitMetasoSubmissionRejection(error));
      assert.equal(error.code, 'UPSTREAM_REQUEST_REJECTED'); assert.equal(error.submissionState, 'rejected'); assert.equal(error.httpStatus, status);
      assert.match(error.message, /未创建视频任务/); assert.match(error.message, expected);
      assert.doesNotMatch(JSON.stringify(error) + error.message, /mk-test|private\.example|c2VjcmV0|invalid_request_error/);
      assert.equal(error.taskId, undefined); return true;
    });
    assert.equal(calls, 1); assert.equal(saved, false);
  }
});

test('秘塔400不能一概安全重试：混合成功/任务、未知正文、5xx/超时/冲突仍保持未确认', async () => {
  const error = { error: { message: 'Invalid resolution' } };
  const cases = [
    [400, { ...error, task_id: 'accepted-task' }], [400, { ...error, data: { taskId: 'accepted-task' } }],
    [400, { ...error, data: { id: 'accepted-task' } }], [400, { ...error, task: {} }],
    [400, { ...error, success: true }], [400, { ...error, status: 'queued' }], [400, { ...error, status: 'accepted' }],
    [400, { ...error, created: '2026-10-12T00:00:00Z' }], [400, { ...error, code: 200 }],
    [400, { ...error, base_resp: { status_code: 0 } }], [400, { ...error, result: { url: 'https://cdn.example/task.mp4' } }],
    [400, { ...error, data: { video_url: 'https://cdn.example/task.mp4' } }],
    [400, { error: { message: 'Gateway timeout after submission' } }],
    [400, { error: { message: 'Duplicate task already created' } }],
    [400, {}], [400, { message: 'Unexpected response' }], [400, []],
    [408, error], [409, error], [500, error], [502, error],
  ];
  for (const [status, payload] of cases) {
    let requests = 0;
    await assert.rejects(client(async () => { requests++; return json(payload, status); }).generate({ content: text }), thrown => {
      assert.equal(isExplicitMetasoSubmissionRejection(thrown), false); assert.equal(thrown.submissionState, undefined);
      assert.match(thrown.message, new RegExp(`HTTP ${status}`)); return true;
    });
    assert.equal(requests, 1);
  }
  for (const response of [new Response('invalid input', { status: 400 }), json({ error: 'x'.repeat(65536) }, 400)]) {
    await assert.rejects(client(async () => response).generate({ content: text }), thrown => !isExplicitMetasoSubmissionRejection(thrown));
  }
});

test('秘塔查询和上传的4xx错误不能清除已提交任务；200错误也不冒充明确创建拒绝', async () => {
  const payload = { error: { message: 'Invalid parameter' } };
  let calls = 0;
  const adapter = client(async () => { calls++; return json(payload, 400); });
  await assert.rejects(adapter.waitForTask({ taskId: 'known-task' }), error => !isExplicitMetasoSubmissionRejection(error));
  await assert.rejects(adapter.upload({ bytes: Buffer.from('video') }), error => !isExplicitMetasoSubmissionRejection(error));
  assert.equal(calls, 2);
  await assert.rejects(client(async () => json({ base_resp: { status_code: 1004, status_msg: 'Invalid parameter' } })).generate({ content: text }), error => !isExplicitMetasoSubmissionRejection(error));
  assert.equal(isExplicitMetasoSubmissionRejection({ code: 'UPSTREAM_REQUEST_REJECTED', submissionState: 'rejected', httpStatus: 400 }), false);
});

test('秘塔参考角色：视频和音频角色必填，非法角色在任何上游请求前拒绝', async () => {
  let requests = 0;
  const adapter = client(async () => { requests++; return json({ task_id: 'unexpected' }); });
  const image = { type: 'image_url', image_url: { url: 'mm_file://image' }, role: 'reference_image' };
  for (const role of [undefined, null, '', 'reference_image', 'first_frame']) {
    const video = { type: 'video_url', video_url: { url: 'mm_file://video' }, ...(role !== undefined ? { role } : {}) };
    await assert.rejects(adapter.generate({ content: [...text, video] }), /reference_video/);
    const audio = { type: 'audio_url', audio_url: { url: 'mm_file://audio' }, ...(role !== undefined ? { role } : {}) };
    await assert.rejects(adapter.generate({ content: [...text, image, audio] }), /reference_audio/);
  }
  await assert.rejects(adapter.generate({ content: [...text, { ...image, role: 'reference_video' }] }), /图片角色/);
  assert.equal(requests, 0);
});

test('秘塔首尾帧：仅首尾帧可配对，与额外图片/视频/音频参考混用或重复帧均不提交', async () => {
  const calls = [];
  const adapter = client(async (url, input) => {
    calls.push({ url, input });
    return json(input.method === 'POST' ? { task_id: 'valid-role-task' } : { task: { status: 'success', content: { url: 'https://cdn.example/final.mp4' } } });
  });
  const image = role => ({ type: 'image_url', image_url: { url: 'mm_file://image' }, ...(role !== undefined ? { role } : {}) });
  for (const content of [
    [image(undefined)], [image('reference_image')], [image('first_frame')], [image('first_frame'), image('last_frame')],
    [image('reference_image'), { type: 'video_url', video_url: { url: 'mm_file://video' }, role: 'reference_video' }, { type: 'audio_url', audio_url: { url: 'mm_file://audio' }, role: 'reference_audio' }],
  ]) await adapter.generate({ content: [...text, ...content] });
  assert.equal(calls.filter(item => item.input.method === 'POST').length, 5);
  const count = calls.length;
  for (const extra of [image(undefined), image('reference_image'), { type: 'video_url', video_url: { url: 'mm_file://video' }, role: 'reference_video' }, { type: 'audio_url', audio_url: { url: 'mm_file://audio' }, role: 'reference_audio' }]) {
    await assert.rejects(adapter.generate({ content: [...text, image('first_frame'), extra] }), /不能.*混用/);
  }
  await assert.rejects(adapter.generate({ content: [...text, image('first_frame'), image('first_frame')] }), /各只能/);
  assert.equal(calls.length, count);
});
