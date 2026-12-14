import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { YcapiClient, YcapiError, isExplicitYcapiSubmissionRejection, ycapiPriceTimingEvidence } from './ycapi.mjs';

const KEY = 'fixture-private-key-not-live';
const LANE = 'gt-image-2@AZC:default';
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
const final = (overrides = {}) => ({ task_id: 'task_fixture', status: 'completed', is_final: true, result_url: 'https://cdn.example.test/result.png', ...overrides });
function client(fetchImpl, options = {}) { return new YcapiClient({ apiKey: KEY, fetchImpl, pollMs: 1, maxWaitMs: 1000, ...options }); }
const quote = overrides => ({ effective_total_rmb: 0.22, required_freeze_rmb: 0.30, billing_mode: 'fixed_amount', estimated_total_usd: 999, price_basis: { billing_unit: 'per_call' }, channels: [{ lane: LANE, is_delivery_head: true, supports_n: true }], ...overrides });
const generate = { model: 'gt-image-2', kind: 'image', params: { prompt: 'A white mug', mode: 'text-to-image', count: 2 }, laneId: LANE, clientRequestId: 'logical-job-fixture' };

test('estimate uses explicit account CNY, full head lane, exact media params and pin', async () => {
  let request;
  const c = client(async (url, init) => { request = { url, ...init, body: JSON.parse(init.body) }; return json(quote({ price_basis: { billing_unit: 'per_second', output_duration_sec: 6, reference_video_sec: 8.4, reference_video_sec_source: 'client' } })); });
  const params = { prompt: 'test', videos: ['https://assets.example.test/in.mp4'], video_total_duration_sec: 8.4, duration: 6 };
  const result = await c.estimate({ model: 'gt-image-2', params, pinnedLaneId: LANE });
  assert.equal(request.url, 'https://ycapi.token6688.com/v1/pricing-estimate');
  assert.deepEqual(request.body, { model: 'gt-image-2', params, include_all_channels: true, pinned_lane_id: LANE });
  assert.equal(result.effectiveTotalRmb, 0.22); assert.equal(result.requiredFreezeRmb, 0.30);
  assert.equal(result.laneId, LANE); assert.equal(result.supportsN, true); assert.equal(result.mediaDurationVerified, true);
  assert.deepEqual(result.requestedParams, params); assert.deepEqual(result.effectiveParams, params);
});

test('estimate surfaces adjusted parameters rather than silently replacing them', async () => {
  const c = client(async () => json(quote({ billing_mode: 'token_metered', param_adjustments: [{ name: 'duration', requested: 4, applied: 6 }] })));
  const result = await c.estimate({ model: 'gt-image-2', params: { duration: 4 } });
  assert.equal(result.requiresConfirmation, true); assert.equal(result.effectiveParams, null); assert.equal(result.billingMode, 'token_metered');
  assert.deepEqual(result.paramAdjustments, [{ name: 'duration', requested: 4, applied: 6 }]);
});

test('MJ Blend quotes real distinct attachments and invokes the native attachment envelope', async () => {
  for (const referenceCount of [2, 3, 4]) {
    const calls = [];
    const c = client(async (url, init) => {
      const body = init.body ? JSON.parse(init.body) : undefined; calls.push({ url, body });
      if (url.endsWith('/v1/pricing-estimate')) return json(quote({ price_basis: { reference_images: referenceCount } }));
      return json(calls.length === 2 ? { task_id: 'task_fixture', status: 'pending' } : final());
    });
    const images = Array.from({ length: referenceCount }, (_, i) => `https://assets.example.test/ref-${i}.png`);
    const params = { mode: 'multi-reference', count: 1, aspect_ratio: '1:1', images: [images[0], ...images, ` ${images[0]} `] };
    const original = structuredClone(params);
    const result = await c.estimate({ model: 'mj_imagine', params });
    assert.deepEqual(calls[0].body.params, { mode: 'multi-reference', n: 1, aspect_ratio: '1:1', attachments: images, image_count: referenceCount });
    assert.deepEqual(result.requestedParams, original); assert.deepEqual(result.effectiveParams, original);
    assert.equal(result.priceBasis.reference_images, referenceCount);
    await c.generate({ ...generate, model: 'mj_imagine', params });
    assert.deepEqual(calls[1].body, { model_id: 'mj_imagine', modality: 'image', operation: 'generate', params: { mode: 'multi-reference', n: 1, aspect_ratio: '1:1' }, attachments: images, lane_id: LANE, client_request_id: generate.clientRequestId });
    assert.deepEqual(params, original, 'approved canonical media and count must not mutate');
    assert.equal(calls.length, 3, 'one quote, one submission and one query; no extra billable POST');
  }
});

test('MJ Blend rejects duplicate-only, invalid and oversized reference sets before network access', async () => {
  const c = client(() => assert.fail('invalid references must never be submitted'));
  const image = 'https://assets.example.test/one.png';
  for (const images of [undefined, [], [image], [image, ` ${image} `], [image, ' '], [image, 'http://127.0.0.1/private.png'], Array.from({ length: 5 }, (_, i) => `https://assets.example.test/${i}.png`)]) {
    const params = { mode: 'multi-reference', count: 1, ...(images ? { images } : {}) };
    await assert.rejects(c.estimate({ model: 'mj_imagine', params }), { code: 'INVALID_INPUT' });
    await assert.rejects(c.generate({ ...generate, model: 'mj_imagine', params }), { code: 'INVALID_INPUT' });
  }
  await assert.rejects(c.estimate({ model: 'mj_imagine', params: { mode: 'multi-reference', images: [image, 'https://assets.example.test/two.png'], image_count: 99 } }), { code: 'INVALID_INPUT' });
});

test('MJ text-to-image padding references keep the documented images contract', async () => {
  const calls = [], params = { mode: 'text-to-image', prompt: 'A mug', images: ['https://assets.example.test/one.png'], count: 1 };
  const c = client(async (url, init) => { calls.push(JSON.parse(init.body || '{}')); return json(url.endsWith('/v1/pricing-estimate') ? quote() : calls.length === 2 ? { task_id: 'task_fixture', status: 'pending' } : final()); });
  await c.estimate({ model: 'mj_imagine', params }); await c.generate({ ...generate, model: 'mj_imagine', params });
  assert.deepEqual(calls[0].params, params); assert.deepEqual(calls[1].params, params);
  assert.equal(calls[1].attachments, undefined);
});

test('MJ owned character/style reference URLs retain identical quote and text-generation parameters', async () => {
  const calls = [], params = { mode: 'text-to-image', version: '6.1', prompt: 'A mug', count: 1, images: ['https://assets.example.test/padding.png'], cref: 'https://assets.example.test/character.png', sref: 'https://assets.example.test/style.png' };
  const c = client(async (url, init) => { calls.push(JSON.parse(init.body || '{}')); return json(url.endsWith('/v1/pricing-estimate') ? quote() : calls.length === 2 ? { task_id: 'task_fixture', status: 'pending' } : final()); });
  const estimate = await c.estimate({ model: 'mj_imagine', params });
  await c.generate({ ...generate, model: 'mj_imagine', params });
  assert.deepEqual(calls[0].params, params); assert.deepEqual(calls[1].params, params);
  assert.deepEqual(estimate.requestedParams, params);
  assert.equal(calls[1].operation, 'generate'); assert.equal(calls[1].attachments, undefined);
  assert.equal(calls[0].params.image_count, undefined, 'reference counts never change requested output count or markup');
});

test('estimate refuses grouped lane, altered pin, missing CNY and legacy USD-only amounts', async () => {
  for (const [response, code] of [
    [quote({ channels: [{ lane: 'default', is_delivery_head: true }] }), 'YCAPI_LANE_REQUIRED'],
    [quote({ channels: [{ lane: 'gt-image-2@OTHER:expensive', is_delivery_head: true }] }), 'YCAPI_LANE_MISMATCH'],
    [quote({ effective_total_rmb: undefined }), 'YCAPI_PRICE_UNVERIFIED'],
    [quote({ required_freeze_rmb: undefined }), 'YCAPI_PRICE_UNVERIFIED'],
  ]) await assert.rejects(client(async () => json(response)).estimate({ model: 'gt-image-2', params: {}, pinnedLaneId: LANE }), { code });
});

test('reference video duration must be supplied and must not be assumed', async () => {
  const c = client(async () => json(quote({ price_basis: { reference_video_sec_source: 'assumed', reference_video_sec: 5 } })));
  assert.equal((await c.estimate({ model: 'gt-image-2', params: { videos: ['https://assets.example.test/in.mp4'] } })).mediaDurationVerified, false);
  assert.equal((await c.estimate({ model: 'gt-image-2', params: { videos: ['https://assets.example.test/in.mp4'], video_total_duration_sec: 8 } })).mediaDurationVerified, false);
});

test('audio and video-url quotes require actual timed-input metadata instead of automatically claiming verified timing', async () => {
  const c = client(async () => json(quote({ price_basis: { output_duration_sec: 5 } })));
  for (const [model, params] of [
    ['kling-avatar', { audios: ['https://assets.example.test/speech.wav'] }],
    ['aliyun-video-superres', { url: 'https://assets.example.test/source.mp4' }],
  ]) assert.equal((await c.estimate({ model, params })).mediaDurationVerified, false);
  assert.equal((await c.estimate({ model: 'kling-avatar', params: { audios: ['https://assets.example.test/speech.wav'], audio_total_duration_sec: 5 } })).mediaDurationVerified, true);
  assert.equal((await c.estimate({ model: 'aliyun-video-superres', params: { url: 'https://assets.example.test/source.mp4', video_total_duration_sec: 5.17 } })).mediaDurationVerified, true);
});

test('timed source echoes and assumed audio timing cannot be used for a different actual source', () => {
  const params = { audios: ['https://assets.example.test/speech.wav'], audio_total_duration_sec: 10 };
  for (const priceBasis of [{ reference_audio_sec_source: 'assumed' }, { reference_audio_sec: 5 }, { reference_audio_sec: 'invalid' }]) assert.equal(ycapiPriceTimingEvidence({ model: 'kling-avatar', params, priceBasis }).mediaDurationVerified, false);
  const result = ycapiPriceTimingEvidence({ model: 'kling-avatar', params, priceBasis: { reference_audio_sec: '10', output_duration_sec: 10 } });
  assert.equal(result.mediaDurationVerified, true); assert.equal(result.outputDurationVerified, true);
});

test('source-derived output billing keeps supplier rounding but rejects an unrelated default five seconds', () => {
  for (const [model, field] of [['kling-avatar', 'audio_total_duration_sec'], ['kling-lip-sync', 'video_total_duration_sec'], ['aliyun-video-superres', 'video_total_duration_sec']]) {
    assert.equal(ycapiPriceTimingEvidence({ model, params: { [field]: 10 }, priceBasis: { output_duration_sec: 5 } }).outputDurationVerified, false);
    for (const seconds of [5, 5.17, 6]) {
      const result = ycapiPriceTimingEvidence({ model, params: { [field]: 5.17 }, priceBasis: { output_duration_sec: seconds } });
      assert.equal(result.outputDurationVerified, true); assert.equal(result.sourceDurationSeconds, 5.17); assert.equal(result.outputBillingSeconds, seconds); assert.equal(result.outputSecondsMeaning, 'supplier-billing-seconds');
    }
    assert.equal(ycapiPriceTimingEvidence({ model, params: { [field]: 5.17 }, priceBasis: { output_duration_sec: 7 } }).outputDurationVerified, false);
    assert.equal(ycapiPriceTimingEvidence({ model, params: { [field]: 5.17 }, priceBasis: { output_duration_sec: 6, output_duration_sec_source: 'assumed' } }).outputDurationVerified, false);
  }
  const ordinary = ycapiPriceTimingEvidence({ model: 'minimax-h3', params: { audios: ['https://assets.example.test/speech.wav'], audio_total_duration_sec: 10, duration: 6 }, priceBasis: { output_duration_sec: 6 } });
  assert.equal(ordinary.mediaDurationVerified, true); assert.equal(ordinary.outputDurationVerified, true);
});

test('image true async envelope pins lane, preserves original ID and ordered multiple outputs', async () => {
  const calls = []; const submitted = []; const receipts = [];
  const c = client(async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    return calls.length === 1 ? json({ task_id: 'task_fixture', status: 'pending' }, 200, { 'x-idempotent-replay': 'true' }) : json(final({ result: { images: [{ url: 'https://cdn.example.test/two.png', width: 1024, height: 1024, metadata: { seed: 9 } }, { url: 'https://cdn.example.test/one.png', mime_type: 'image/png' }] }, result_url: 'https://cdn.example.test/two.png', billing: { actual_cost_rmb: '0.21', actual_cost_credits: 0.21 }, actual_metadata: { resolution: '1K' } }));
  });
  const result = await c.generate({ ...generate, onSubmitted: (...args) => submitted.push(args), onReceipt: receipt => receipts.push(receipt) });
  assert.equal(calls.length, 2); assert.equal(calls[0].url, 'https://ycapi.token6688.com/api/v1/model-runtime/invoke');
  assert.deepEqual(calls[0].body, { model_id: generate.model, modality: 'image', operation: 'generate', params: generate.params, lane_id: LANE, client_request_id: generate.clientRequestId });
  assert.equal(calls[1].method, 'GET'); assert.match(calls[1].url, /\/api\/v1\/model-runtime\/tasks\/task_fixture$/);
  assert.equal(submitted[0][0], 'task_fixture'); assert.equal(submitted[0][1].idempotentReplay, true);
  assert.deepEqual(result.outputs.map(output => output.url), ['https://cdn.example.test/two.png', 'https://cdn.example.test/one.png']);
  assert.equal(result.outputs[0].width, 1024); assert.deepEqual(result.outputs[0].metadata, { seed: 9 });
  assert.equal(result.billing.actualCostRmb, 0.21); assert.equal(result.billing.cnyVerified, true); assert.equal(receipts.length, 2);
  assert.deepEqual(result.metadata.actual_metadata, { resolution: '1K' });
});

test('image edit and video flat entry use distinct API contracts', async () => {
  for (const kind of ['image', 'video']) {
    const calls = [];
    const c = client(async (url, init) => { calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined }); return calls.length === 1 ? json({ id: 'task_fixture', status: 'pending' }) : json(final({ result_url: undefined, output_url: `https://cdn.example.test/result.${kind === 'video' ? 'mp4' : 'png'}` })); });
    const params = { prompt: 'animate', mode: kind === 'image' ? 'image-to-image' : 'image-to-video', images: ['https://cdn.example.test/reference.png'], duration: 6 };
    await c.generate({ ...generate, kind, params });
    if (kind === 'image') assert.equal(calls[0].body.operation, 'edit');
    else { assert.match(calls[0].url, /\/v1\/videos\/generations$/); assert.deepEqual(calls[0].body, { ...params, model: generate.model, lane_id: LANE, client_request_id: generate.clientRequestId }); assert.match(calls[1].url, /\/v1\/tasks\/task_fixture$/); }
  }
});

test('completed status with is_final false does not end task; unknown progress remains null', async () => {
  let i = 0; const progresses = [];
  const c = client(async () => json(++i === 1 ? final({ is_final: false, progress_available: false, progress: 0, cdn_pending: true }) : final()));
  await c.waitForTask({ taskId: 'task_fixture', kind: 'image', onProgress: (...args) => progresses.push(args) });
  assert.equal(i, 2); assert.equal(progresses[0][0], null); assert.equal(progresses[0][1], '结果处理中'); assert.equal(progresses[1][0], 100);
});

test('terminal flag is required and HTTP 200 alone never indicates generation success', async () => {
  let i = 0;
  const c = client(async () => json(++i === 1 ? final({ is_final: undefined }) : final()));
  await c.waitForTask({ taskId: 'task_fixture', kind: 'image' }); assert.equal(i, 2);
});

test('failed and cancelled tasks preserve original-unit billing in receipt and error', async () => {
  for (const status of ['failed', 'cancelled', 'canceled']) {
    const receipts = [];
    const c = client(async () => json(final({ status, success: false, billing: { actual_cost_micro_usd: 1200, actual_cost_credits: 0.034, refunded: true }, error: { message: `secret ${KEY}` } })));
    await assert.rejects(c.waitForTask({ taskId: 'task_fixture', kind: 'video', onReceipt: receipt => receipts.push(receipt) }), error => {
      assert.equal(error.code, status === 'failed' ? 'YCAPI_TASK_FAILED' : 'YCAPI_TASK_CANCELLED');
      assert.equal(error.taskId, 'task_fixture'); assert.equal(error.submissionState, 'accepted');
      assert.equal(error.billing.actual_cost_micro_usd, 1200); assert.equal(error.billing.actual_cost_credits, 0.034);
      assert.equal(error.billing.cnyVerified, false); assert.equal(error.billing.actualCostRmb, undefined);
      assert.equal(JSON.stringify(error).includes(KEY), false); return true;
    });
    assert.equal(receipts.length, 1); assert.equal(receipts[0].billing.refunded, true);
  }
});

test('billing is retained when later task snapshots omit it', async () => {
  let i = 0;
  const c = client(async () => json(++i === 1 ? { task_id: 'task_fixture', status: 'pending', billing: { frozen_rmb: 0.4, actual_cost_rmb: 0.2 } } : final()));
  const result = await c.generate(generate); assert.equal(result.billing.frozen_rmb, 0.4); assert.equal(result.billing.actualCostRmb, 0.2); assert.equal(result.billing.cnyVerified, true);
});

test('ambiguous POST failures are never retried and retain idempotent request ID', async () => {
  for (const response of [() => { throw new Error(`${KEY} request-body-secret`); }, () => json({ error: KEY }, 502), () => new Response('not json'), () => json({ no_task: true }), () => json({ error: { message: KEY } })]) {
    let calls = 0;
    const c = client(async () => { calls++; return response(); });
    await assert.rejects(c.generate(generate), error => {
      assert.equal(error.code, 'YCAPI_SUBMISSION_UNKNOWN'); assert.equal(error.submissionState, 'unknown'); assert.equal(error.clientRequestId, generate.clientRequestId);
      assert.equal(error.message.includes(KEY), false); assert.equal(JSON.stringify(error).includes(KEY), false); return true;
    }); assert.equal(calls, 1);
  }
});

test('explicit rejection is distinguished from ambiguous submissions', async () => {
  const c = client(async () => json({ error: { message: KEY } }, 400));
  await assert.rejects(c.generate(generate), { code: 'YCAPI_REQUEST_FAILED', status: 400, submissionState: 'rejected' });
});

test('only proven pre-task rejection can release a billable admission lease', async () => {
  for (const status of [400, 401, 402, 403, 422, 429]) {
    try { await client(async () => json({ error: 'rejected' }, status)).generate(generate); assert.fail('must reject'); }
    catch (error) { assert.equal(isExplicitYcapiSubmissionRejection(error), true); }
  }
  for (const status of [408, 500, 502, 503]) {
    try { await client(async () => json({ error: 'unknown' }, status)).generate(generate); assert.fail('must fail safely'); }
    catch (error) { assert.equal(isExplicitYcapiSubmissionRejection(error), false); }
  }
  for (const error of [new Error('network'), { submissionState: 'rejected', code: 'YCAPI_REQUEST_FAILED', status: 400 }, new YcapiError('known task', 'YCAPI_REQUEST_FAILED', { submissionState: 'rejected', status: 400, taskId: 'existing' }), new YcapiError('unverified', 'YCAPI_REQUEST_FAILED', { submissionState: 'rejected', status: 502 })]) assert.equal(isExplicitYcapiSubmissionRejection(error), false);
  const controller = new AbortController(); controller.abort();
  try { await client(async () => assert.fail('must not send')).generate({ ...generate, signal: controller.signal }); assert.fail('must cancel'); }
  catch (error) { assert.equal(isExplicitYcapiSubmissionRejection(error), true); }
});

test('onSubmitted persistence errors retain accepted upstream task without polling/reposting', async () => {
  let calls = 0;
  const c = client(async () => { calls++; return json({ task_id: 'task_fixture', status: 'pending' }); });
  await assert.rejects(c.generate({ ...generate, onSubmitted: () => { throw new Error(KEY); } }), { code: 'YCAPI_RECEIPT_CALLBACK_FAILED', taskId: 'task_fixture', submissionState: 'accepted' });
  assert.equal(calls, 1);
});

test('wait timeout and user abort preserve accepted task and never resubmit', async () => {
  const calls = [];
  const c = client(async (url, init) => { calls.push(init.method); return json({ task_id: 'task_fixture', status: 'processing', is_final: false, billing: { actual_cost_credits: 0.01 } }); }, { maxWaitMs: 8, pollMs: 2 });
  await assert.rejects(c.waitForTask({ taskId: 'task_fixture', kind: 'video' }), { code: 'YCAPI_WAIT_TIMEOUT', taskId: 'task_fixture', submissionState: 'accepted' });
  assert(calls.length > 0); assert(calls.every(method => method === 'GET'));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(c.waitForTask({ taskId: 'task_fixture', kind: 'image', signal: controller.signal }), { code: 'YCAPI_WAIT_ABORTED', taskId: 'task_fixture', submissionState: 'accepted' });
});

test('query errors are safe and keep task ID for GET-only resume', async () => {
  let calls = 0;
  const c = client(async (_url, init) => { calls++; assert.equal(init.method, 'GET'); return json({ error: KEY }, 503); });
  await assert.rejects(c.waitForTask({ taskId: 'task_fixture', kind: 'image' }), error => { assert.equal(error.taskId, 'task_fixture'); assert.equal(error.submissionState, 'accepted'); assert.equal(error.status, 503); assert(!JSON.stringify(error).includes(KEY)); return true; });
  assert.equal(calls, 1);
});

test('waiting deadline interrupts a hanging GET without marking original job failed', async () => {
  const c = client((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error(KEY)), { once: true });
  }), { maxWaitMs: 8, timeoutMs: 5000 });
  // Keep the test event loop alive: AbortSignal.timeout deliberately unrefs its timer.
  const hold = setInterval(() => {}, 1000);
  try { await assert.rejects(c.waitForTask({ taskId: 'task_fixture', kind: 'video' }), { code: 'YCAPI_WAIT_TIMEOUT', taskId: 'task_fixture', submissionState: 'accepted' }); }
  finally { clearInterval(hold); }
});

test('generation requires complete pinned lane, nonempty request ID, safe params and model', async () => {
  const c = client(async () => { assert.fail('invalid inputs must not call upstream'); });
  for (const override of [{ laneId: 'default' }, { clientRequestId: '' }, { clientRequestId: 'x'.repeat(129) }, { model: '../bad?key' }, { params: { lane_id: 'expensive' } }, { params: { client_request_id: 'override' } }]) await assert.rejects(c.generate({ ...generate, ...override }), YcapiError);
});

test('upload uses official multipart endpoint and checks public HTTPS URL', async () => {
  let called = false;
  const c = client(async (url, init) => {
    called = true; assert.equal(url, 'https://ycapi.token6688.com/v1/files'); assert.equal(init.method, 'POST');
    assert(init.body instanceof FormData); assert.deepEqual([...init.body.keys()], ['file']);
    const file = init.body.get('file'); assert.equal(file.type, 'image/png'); assert.equal(file.name, 'mug.png'); assert.equal(file.size, 4);
    assert.equal(init.headers['Content-Type'], undefined); return json({ url: 'https://cdn.example.test/input.png' });
  });
  assert.deepEqual(await c.upload({ file: { bytes: new Uint8Array([1, 2, 3, 4]), mime: 'image/png', name: '/tmp/mug.png' }, kind: 'image' }), { url: 'https://cdn.example.test/input.png', bytes: 4, mime: 'image/png', name: 'mug.png' }); assert(called);
});

test('upload rejects oversize, wrong-kind and missing/private/credential-bearing URL', async () => {
  const c = client(async () => { assert.fail('invalid file must not call upstream'); });
  const file = { bytes: new Uint8Array(1), mime: 'image/png', name: 'file.png' };
  await assert.rejects(c.upload({ kind: 'video', file }), { code: 'INVALID_INPUT' });
  await assert.rejects(c.upload({ kind: 'image', file: { ...file, bytes: new Uint8Array(50 * 1024 * 1024 + 1) } }), { code: 'INVALID_INPUT' });
  for (const url of [undefined, 'http://cdn.example.test/a.png', 'https://127.0.0.1/a.png', 'https://user:pass@cdn.example.test/a.png', `https://cdn.example.test/${KEY}.png`]) await assert.rejects(client(async () => json({ url })).upload({ kind: 'image', file }), { code: 'YCAPI_UPLOAD_UNAVAILABLE' });
});

test('output errors never return unusable or private URLs as real artifacts', async () => {
  for (const url of ['https://192.168.1.2/file.mp4', `https://cdn.example.test/?key=${KEY}`, 'not a url']) await assert.rejects(client(async () => json(final({ result_url: url }))).waitForTask({ taskId: 'task_fixture', kind: 'video' }), { code: 'YCAPI_OUTPUT_UNAVAILABLE', taskId: 'task_fixture' });
});

test('loopback HTTP integration exercises real authenticated POST followed by GET', async t => {
  const requests = [];
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${KEY}`); let text = ''; for await (const chunk of req) text += chunk;
    requests.push({ path: req.url, method: req.method, body: text ? JSON.parse(text) : null });
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(req.method === 'POST' ? { task_id: 'task_fixture', status: 'pending' } : final()));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => server.close(resolve)));
  const c = new YcapiClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: KEY, pollMs: 1 });
  const result = await c.generate(generate); assert.equal(result.outputs.length, 1);
  assert.deepEqual(requests.map(request => [request.method, request.path]), [['POST', '/api/v1/model-runtime/invoke'], ['GET', '/api/v1/model-runtime/tasks/task_fixture']]);
});
