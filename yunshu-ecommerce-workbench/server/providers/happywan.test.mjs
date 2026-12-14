import test from 'node:test';
import assert from 'node:assert/strict';
import { HappyWanVideoClient, happywanVideoCapabilities, isExplicitHappyWanSubmissionRejection } from './happywan.mjs';

const key = 'fixture-happywan-secret-never-used-live';
const text = { type: 'text', text: '白色咖啡杯在窗边缓慢旋转，镜头平稳推进' };
const image = (role = 'reference_image', url = 'data:image/png;base64,YWJj') => ({ type: 'image_url', image_url: { url }, role });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const successful = (extra = {}) => ({ output: { task_id: 'happywan_known_task', task_status: 'SUCCEEDED', video_url: 'https://result.example.test/video.mp4' }, usage: { input_video_duration: 0, output_video_duration: 5, SR: 720 }, ...extra });
const client = (extra = {}) => new HappyWanVideoClient({ baseUrl: 'https://maas.qianwenaiapi.com/api/v1', apiKey: key, model: 'happywan', pollMs: 1, timeoutMs: 1000, fetchImpl: () => assert.fail('无效参数不能发起收费请求'), ...extra });

for (const model of ['happywan', 'happywan-prime']) test(`${model}: native async submit, persisted ID, GET-only polling and actual zero input usage`, async () => {
  const calls = [], progress = []; let saved;
  const happywan = client({ model, baseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1', fetchImpl: async (address, options) => {
    calls.push({ address, options });
    assert.equal(options.headers.Authorization, `Bearer ${key}`); assert.equal(options.redirect, 'error');
    if (options.method === 'POST') {
      assert.equal(options.headers['X-DashScope-Async'], 'enable');
      return json({ output: { task_id: 'happywan_known_task', task_status: 'PENDING' } });
    }
    assert.equal(saved, 'happywan_known_task'); assert.equal(options.headers['X-DashScope-Async'], undefined);
    return calls.length === 2 ? json({ output: { task_id: saved, task_status: 'RUNNING' } }) : json(successful());
  } });
  const result = await happywan.generate({ content: [text], duration: 5, audio: false, onSubmitted(id) { saved = id; }, onProgress(value, label) { progress.push({ value, label }); } });
  assert.deepEqual(calls.map(call => new URL(call.address).pathname), ['/api/v1/services/aigc/video-generation/video-synthesis', '/api/v1/tasks/happywan_known_task', '/api/v1/tasks/happywan_known_task']);
  assert.deepEqual(calls.map(call => call.options.method), ['POST', 'GET', 'GET']);
  assert.deepEqual(JSON.parse(calls[0].options.body), { model, input: { prompt: text.text }, parameters: { reference_task_type: 'auto', ratio: '16:9', resolution: '720P', duration: 5, audio: false, watermark: false, output_format: 'mp4' } });
  assert.deepEqual(result, { taskId: saved, videoUrl: 'https://result.example.test/video.mp4', videoModel: model, videoProvider: 'happywan', nativeMetadata: { duration: 5, inputVideoDuration: 0, resolution: '720p', billableSeconds: 5 } });
  assert.equal(progress.length, 1); assert(!JSON.stringify(happywan).includes(key)); assert(!JSON.stringify(result).includes(key));
});

test('complete supported fixed duration/resolution ranges and image reference mode', () => {
  const caps = happywanVideoCapabilities(), happywan = client();
  assert.equal(caps.durations[0], 4); assert.equal(caps.durations.at(-1), 45); assert.equal(caps.maxDuration, 45);
  assert.equal(caps.maxVideos, 0); assert.equal(caps.maxAudio, 0); assert.equal(caps.advanced.automaticDuration, false);
  for (const resolution of ['480p', '720p', '1080p']) {
    const body = happywan.validateGeneration({ content: [text, image()], duration: 45, resolution, ratio: '21:9' });
    assert.equal(body.parameters.resolution, resolution.toUpperCase()); assert.equal(body.parameters.reference_task_type, 'reference');
    assert.deepEqual(body.input.media, [{ type: 'reference_image', url: image().image_url.url }]);
  }
  assert.equal(happywan.validateGeneration({ content: Array.from({ length: 50 }, () => image()) }).input.media.length, 50);
});

test('first, last-only and first/last-frame inputs retain native auto semantics', () => {
  for (const frames of [[image('first_frame')], [image('last_frame')], [image('first_frame'), image('last_frame')]]) {
    const body = client().validateGeneration({ content: frames });
    assert.equal(body.parameters.reference_task_type, 'auto'); assert.deepEqual(body.input.media.map(item => item.type), frames.map(item => item.role));
  }
});

for (const model of ['happywan', 'happywan-prime']) test(`${model}: character replacement uses native edit with original video and target image`, async () => {
  const calls = [];
  const happywan = client({model,fetchImpl:async (_url,options) => {
    calls.push(options);
    return options.method === 'POST' ? json({output:{task_id:'happywan_known_task',task_status:'PENDING'}}) : json(successful({usage:{input_video_duration:4.8,output_video_duration:4.6,SR:480}}));
  }});
  const video = {type:'video_url',role:'reference_video',video_url:{url:'oss://private-reference/original.mp4'},duration:4.8};
  const result = await happywan.generate({taskType:'edit',ratio:'adaptive',duration:-1,resolution:'480p',content:[text,video,image()]});
  const body = JSON.parse(calls[0].body);
  assert.equal(body.parameters.reference_task_type,'edit');assert.equal(body.parameters.ratio,'adaptive');assert.equal(body.parameters.duration,-1);
  assert.deepEqual(body.input.media.map(item=>item.type),['reference_video','reference_image']);
  assert.equal(calls[0].headers['X-DashScope-OssResourceResolve'],'enable');
  assert.equal(result.nativeMetadata.inputVideoDuration,4.8);assert.equal(result.nativeMetadata.duration,4.6);
  assert.equal(result.nativeMetadata.billableSeconds,4.6+4.8*(model==='happywan-prime'?.6:1));
  assert.equal(happywanVideoCapabilities().maxVideos,0);
  assert.equal(happywanVideoCapabilities().characterReplacement.maxVideos,1);
});

test('character edit rejects missing, extra, invalid-duration or first-frame inputs before transport', () => {
  const happywan=client(),video={type:'video_url',role:'reference_video',video_url:{url:'https://reference.example.test/original.mp4'},duration:5};
  const base={taskType:'edit',ratio:'adaptive',duration:-1,content:[text,video,image()]};
  for(const patch of [{ratio:'16:9'},{duration:5},{content:[text,video]},{content:[text,image()]},{content:[text,video,video,image()]},{content:[text,video,image(),image()]},{content:[text,{...video,duration:1.9},image()]},{content:[text,{...video,duration:45.01},image()]},{content:[text,video,image('first_frame')]}])assert.throws(()=>happywan.validateGeneration({...base,...patch}),{code:'INVALID_INPUT'});
});

test('invalid or unsupported generation settings are rejected before paid submit', async () => {
  const happywan = client();
  const invalid = [
    { duration: -1 }, { duration: 3 }, { duration: 46 }, { duration: 4.5 }, { resolution: '4k' }, { ratio: '2:1' }, { taskType: 'edit' }, { taskType: 'extend' }, { audio: 'true' }, { watermark: 1 }, { seed: 1 }, { promptExtend: false }, { outputFormat: 'mov' },
    { content: [] }, { content: [text, { ...text }] }, { content: [{ type: 'text', text: 'x'.repeat(25001) }] }, { content: [image('first_frame'), image()] }, { content: [image('last_frame'), image()] }, { content: [image('first_frame'), image('first_frame')] },
    { content: [image('unknown')] }, { content: Array.from({ length: 51 }, () => image()) }, { content: [{ type: 'video_url', role: 'reference_video', video_url: { url: 'https://reference.example.test/video.mp4' }, duration: 5 }] }, { content: [{ type: 'audio_url', role: 'reference_audio', audio_url: { url: 'https://reference.example.test/audio.wav' }, duration: 5 }] },
    { content: [image('reference_image', 'https://127.0.0.1/private')] }, { content: [image('reference_image', '/api/assets/local/file')] }, { content: [image('reference_image', 'data:video/mp4;base64,YWJj')] },
  ];
  for (const patch of invalid) await assert.rejects(happywan.generate({ content: [text], ...patch }), error => error.code === 'INVALID_INPUT');
});

test('explicit API bases normalize safely without allowing a different protocol or arbitrary prefix', () => {
  for (const baseUrl of ['https://maas.qianwenaiapi.com', 'https://maas.qianwenaiapi.com/api/v1/', 'https://maas.qianwenaiapi.com/compatible-mode/v1']) assert.equal(client({ baseUrl }).baseUrl, 'https://maas.qianwenaiapi.com/api/v1');
  for (const baseUrl of ['http://maas.qianwenaiapi.com/api/v1', 'https://user:secret@maas.qianwenaiapi.com/api/v1', 'https://maas.qianwenaiapi.com/api/v1?token=secret', 'https://maas.qianwenaiapi.com/unverified']) assert.throws(() => client({ baseUrl }), error => error.code === 'INVALID_INPUT');
  assert.throws(() => client({ model: 'wan3.0-video' }), error => error.code === 'INVALID_INPUT');
});

test('OSS image references set resource-resolution header only on submit', async () => {
  const happywan = client({ fetchImpl: async (_url, options) => {
    if (options.method === 'POST') { assert.equal(options.headers['X-DashScope-OssResourceResolve'], 'enable'); return json({ output: { task_id: 'happywan_known_task' } }); }
    assert.equal(options.headers['X-DashScope-OssResourceResolve'], undefined); return json(successful());
  } });
  await happywan.generate({ content: [image('first_frame', 'oss://controlled-bucket/cup.png')] });
});

test('submit ambiguity never repeats a paid POST or leaks an upstream error', async () => {
  for (const failure of ['network', 'json', 'id', 'http']) {
    let posts = 0;
    const happywan = client({ fetchImpl: async () => {
      posts++; if (failure === 'network') throw new Error(key);
      if (failure === 'json') return new Response(key);
      if (failure === 'http') return json({ message: key }, 429);
      return json({ output: { task_id: key } });
    } });
    await assert.rejects(happywan.generate({ content: [text] }), error => !error.message.includes(key)); assert.equal(posts, 1);
  }
});

test('explicit submit rejection records upstream status without becoming local authentication failure', async () => {
  for (const status of [400, 401, 403, 404, 405, 413, 415, 422, 429]) {
    let calls = 0;
    const happywan = client({ fetchImpl: async (_url, options) => { calls++; assert.equal(options.method, 'POST'); return json({ message: key }, status); } });
    await assert.rejects(happywan.generate({ content: [text] }), error => {
      assert.equal(error.upstreamStatus, status); assert.equal(error.status, undefined); assert.equal(error.taskId, undefined);
      assert.equal(isExplicitHappyWanSubmissionRejection(error), true); assert(!error.message.includes(key)); return true;
    });
    assert.equal(calls, 1);
  }
});

test('server failures, connections and malformed responses keep submit outcome unconfirmed', async () => {
  for (const outcome of [408, 409, 500, 502, 503, 504, 'network', 'malformed']) {
    let calls = 0;
    const happywan = client({ fetchImpl: async () => { calls++; if (outcome === 'network') throw new Error(key); if (outcome === 'malformed') return new Response(key); return json({ message: key }, outcome); } });
    await assert.rejects(happywan.generate({ content: [text] }), error => !isExplicitHappyWanSubmissionRejection(error) && !error.message.includes(key));
    assert.equal(calls, 1);
  }
});

test('resume HTTP rejection or unknown task never becomes a new submission rejection or retries', async () => {
  for (const outcome of [400, 401, 500, 'UNKNOWN']) {
    const methods = [];
    const happywan = client({ fetchImpl: async (_url, options) => { methods.push(options.method); return outcome === 'UNKNOWN' ? json({ output: { task_id: 'happywan_known_task', task_status: outcome } }) : json({ message: key }, outcome); } });
    await assert.rejects(happywan.waitForTask({ taskId: 'happywan_known_task' }), error => error.taskId === 'happywan_known_task' && !isExplicitHappyWanSubmissionRejection(error));
    assert.deepEqual(methods, ['GET']);
  }
});

test('task recovery queries only GET and preserves omitted usage as unknown', async () => {
  const methods = [];
  const happywan = client({ fetchImpl: async (_url, options) => { methods.push(options.method); return json(successful({ usage: { output_video_duration: 5 } })); } });
  const result = await happywan.waitForTask({ taskId: 'happywan_known_task' });
  assert.deepEqual(methods, ['GET']); assert.deepEqual(result.nativeMetadata, { duration: 5 });
  assert.equal(result.nativeMetadata.inputVideoDuration, undefined); assert.equal(result.nativeMetadata.billableSeconds, undefined);
});

test('terminal failures differ from cancelled/expired tasks with unconfirmed outcome', async () => {
  for (const [status, code] of [['FAILED', 'MODEL_TASK_FAILED'], ['CANCELED', 'MODEL_TASK_UNCONFIRMED'], ['UNKNOWN', 'MODEL_TASK_UNCONFIRMED'], ['FUTURE_STATE', 'INVALID_RESPONSE']]) {
    const happywan = client({ fetchImpl: async () => json({ output: { task_id: 'happywan_known_task', task_status: status, message: key } }) });
    await assert.rejects(happywan.waitForTask({ taskId: 'happywan_known_task' }), error => error.code === code && error.taskId === 'happywan_known_task' && !error.message.includes(key));
  }
});

test('malicious output addresses, task mismatch and invalid actual usage retain the task ID', async () => {
  const badResponses = [
    { output: { task_id: 'other_task', task_status: 'SUCCEEDED', video_url: 'https://result.example.test/video.mp4' } },
    { output: { task_id: 'happywan_known_task', task_status: 'SUCCEEDED', video_url: `https://result.example.test/${key}` } },
    { output: { task_id: 'happywan_known_task', task_status: 'SUCCEEDED', video_url: 'http://127.0.0.1/private' } },
    ...[{ output_video_duration: '5' }, { output_video_duration: 46 }, { input_video_duration: -1 }, { input_video_duration: 46 }, { output_video_duration: 0 }, { SR: 2160 }].map(usage => ({ usage })),
  ];
  for (const patch of badResponses) {
    const happywan = client({ fetchImpl: async () => json(successful(patch)) });
    await assert.rejects(happywan.waitForTask({ taskId: 'happywan_known_task' }), error => error.code === 'INVALID_RESPONSE' && error.taskId === 'happywan_known_task' && !error.message.includes(key));
  }
});

test('cancel-before-submit makes zero calls and polling timeout never resubmits', async () => {
  const controller = new AbortController(); controller.abort(); let calls = 0;
  const happywan = client({ timeoutMs: 15, fetchImpl: async (_url, options) => { calls++; assert.equal(options.method, 'GET'); return json({ output: { task_id: 'happywan_known_task', task_status: 'RUNNING' } }); } });
  await assert.rejects(happywan.generate({ content: [text], signal: controller.signal }), error => error.name === 'AbortError'); assert.equal(calls, 0);
  await assert.rejects(happywan.waitForTask({ taskId: 'happywan_known_task' }), error => error.code === 'MODEL_TIMEOUT' && error.taskId === 'happywan_known_task'); assert(calls > 0);
});
