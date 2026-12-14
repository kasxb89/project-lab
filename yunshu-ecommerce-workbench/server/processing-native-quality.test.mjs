import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeQualityModel, readyNativeQuality, nativeQualityRequest, nativeQualitySnapshot, isNativeQualityTask, NATIVE_QUALITY_MODEL_ID, NATIVE_QUALITY_LIMITS } from '../src/processing-native-quality.mjs';
import { createProcessingTaskReceipt, readProcessingTaskReceipt, readProcessingTaskPending } from '../src/processing-task-receipt.mjs';
import { editorTaskCategory } from '../src/processing-native-edit.mjs';
import { createYcapiCatalog } from './ycapi-catalog.mjs';
import { createCreativeTools } from './creative-tools.mjs';
import { buildYcapiParams } from '../shared/ycapi-parameters.mjs';
import { YcapiClient } from './providers/ycapi.mjs';
const config = { ycapi: { apiKey: 'offline-native-quality-synthetic-fixture' } }, catalog = createYcapiCatalog({ config }).list(), model = nativeQualityModel(catalog);
const video = { id: 'ca563f6a-eb56-437d-a86f-8400c49448e3', kind: 'reference', mime: 'video/mp4', name: 'source.mp4', size: 1000, width: 1280, height: 720, duration: 2.002, fps: 30000 / 1001 };
const request = (patch = {}) => nativeQualityRequest({ model, video, assets: [video], ...patch });
test('native quality uses the exact ready model and only its bitrate parameter, preserving empty prompt and local source ID', () => {
  assert.equal(model.id, NATIVE_QUALITY_MODEL_ID); assert.equal(readyNativeQuality(model), true);
  const built = request(); assert.deepEqual(built, { tool: 'video', skill: '视频超分', prompt: '', assetIds: [video.id], settings: { modelId: NATIVE_QUALITY_MODEL_ID, providerParams: { bitrate: 10 } } });
  for (const changed of [{ ...model, configured: false }, { ...model, configurationStatus: 'missing-credentials' }, { ...model, executionMode: 'mock' }, { ...model, id: 'ycapi-minimax-h3' }]) assert.throws(() => request({ model: changed }), /尚未配置/);
  const tools = createCreativeTools({ store: { assets: new Map([[video.id, video]]), records: new Map(), creativeJobs: new Map(), persist: async () => {} }, provider: { info: () => ({ mode: 'live' }) }, dataDir: '/offline-quality-test', config, fetchImpl: async () => assert.fail('Pure validation may not use network') });
  const accepted = tools.validate(built); assert.equal(accepted.prompt, ''); assert.equal(accepted.skill, '视频超分'); assert.deepEqual(accepted.settings.providerParams, { bitrate: 10 }); assert.equal(isNativeQualityTask(accepted), true);
});
test('native quality references only an existing unarchived current-workspace asset and respects actual 50MB upload and native geometry limits', () => {
  assert.throws(() => request({ assets: [] }), /资产库/);
  assert.throws(() => request({ video: { ...video, id: 'https://source.example/video.mp4' } }), /资产库/);
  for (const source of [{ ...video, archived: true }, { ...video, mime: 'image/png' }]) assert.throws(() => request({ assets: [source] }), /资产库/);
  assert.doesNotThrow(() => request({ video: { ...video, size: 1, width: 10 }, assets: [video] }), 'the owned asset record wins over a transient object');
  for (const patch of [{ size: NATIVE_QUALITY_LIMITS.maxBytes + 1 }, { width: 359, height: 720 }, { width: 2560, height: 1401 }, { duration: 300.001 }, { fps: 0 }, { duration: NaN }]) assert.throws(() => request({ assets: [{ ...video, ...patch }] }));
  assert.doesNotThrow(() => request({ assets: [{ ...video, size: NATIVE_QUALITY_LIMITS.maxBytes, width: 2560, height: 1400, duration: 300 }] }));
  assert.doesNotThrow(() => request({ assets: [{ ...video, width: 360, height: 360 }] }));
  const unknown = { ...video }; delete unknown.duration; delete unknown.fps;
  assert.deepEqual(request({ assets: [unknown] }).settings.providerParams, { bitrate: 10 }, 'unknown facts remain for server-side inspection; no synthetic timing is sent');
  for (const bitrate of [0, 21, 1.5, '10', NaN]) assert.throws(() => request({ bitrate }), /码率/);
  for (const bitrate of [1, 20]) assert.equal(request({ bitrate }).settings.providerParams.bitrate, bitrate);
});
test('mock-only quote and video invocation share native params and receive only the server-uploaded HTTPS source URL', async () => {
  const input = request({ bitrate: 12 }), params = buildYcapiParams({ model, settings: input.settings, prompt: input.prompt, assets: [video], referenceUrls: { [video.id]: 'https://uploads.example.invalid/source.mp4' } }), calls = [];
  assert.deepEqual(params, { bitrate: 12, url: 'https://uploads.example.invalid/source.mp4', video_total_duration_sec: video.duration });
  const client = new YcapiClient({ apiKey: 'synthetic-native-quality-test', pollMs: 1, fetchImpl: async (url, init) => {
    const path = new URL(url).pathname, body = init.body ? JSON.parse(init.body) : undefined; calls.push({ path, method: init.method, body });
    if (path === '/v1/pricing-estimate') return Response.json({ effective_total_rmb: .2, required_freeze_rmb: .2, billing_mode: 'fixed_amount', price_basis: { billing_unit: 'per_second', output_duration_sec: video.duration }, channels: [{ lane: 'aliyun-video-superres@TEST:default', is_delivery_head: true }] });
    if (path === '/v1/videos/generations') return Response.json({ task_id: 'native_quality_test', status: 'pending' });
    assert.equal(path, '/v1/tasks/native_quality_test'); return Response.json({ id: 'native_quality_test', status: 'completed', is_final: true, outputs: [{ url: 'https://outputs.example.invalid/superres.mp4', duration: video.duration, width: video.width * 2, height: video.height * 2 }] });
  } });
  const quote = await client.estimate({ model: model.upstreamModelId, params });
  const result = await client.generate({ model: model.upstreamModelId, kind: 'video', params, laneId: quote.laneId, clientRequestId: 'native-quality-test' }); assert.equal(result.outputs[0].width, 2560);
  const invocation = calls.find(call => call.path === '/v1/videos/generations').body, { model: upstream, lane_id, client_request_id, ...sent } = invocation;
  assert.equal(upstream, 'aliyun-video-superres'); assert.deepEqual(sent, calls[0].body.params); assert.deepEqual(sent, params);
  assert.equal(calls.filter(call => call.path === '/v1/videos/generations').length, 1);
  assert.throws(() => buildYcapiParams({ model, settings: { providerParams: { bitrate: 10, url: 'https://forged.example/video.mp4' } }, assets: [video] }), /素材|前端|参数|上传/);
});
test('only exact model, tool and skill classify as quality; arbitrary video tasks do not enter processing history', () => {
  const task = { ...request(), id: 'accepted-quality' }; assert.equal(isNativeQualityTask(task), true); assert.equal(editorTaskCategory(task), 'quality');
  for (const patch of [{ tool: 'quality' }, { skill: undefined }, { skill: '视频增强' }, { settings: { modelId: 'ycapi-minimax-h3' } }]) { assert.equal(isNativeQualityTask({ ...task, ...patch }), false); if (patch.tool !== 'quality') assert.equal(editorTaskCategory({ ...task, ...patch }), null); }
});
test('local approval snapshot changes with scope, bitrate, source metadata and selected clip without replacing server fingerprints', () => {
  const clip = { uid: 'clip-one', id: video.id, start: .1, end: 1.5, speed: 1, volume: .8 }, base = { scope: '/editor', video, bitrate: 10, clip }, snapshot = nativeQualitySnapshot(base);
  assert.equal(snapshot, nativeQualitySnapshot(structuredClone(base)));
  for (const changed of [{ ...base, scope: '/toolbox/video-quality-enhance' }, { ...base, bitrate: 11 }, { ...base, video: { ...video, size: 1001 } }, { ...base, video: { ...video, fps: 24 } }, { ...base, clip: { ...clip, speed: 2 } }]) assert.notEqual(nativeQualitySnapshot(changed), snapshot);
});
test('native quality receipts recover the same accepted task and optional selected-clip context, with no submission or quote on read', () => {
  const clip = { uid: 'clip-one', id: video.id, start: .1, end: 1.5, speed: 1, volume: .8 }, draft = { tool: 'editor', sourceId: video.id, clips: [clip], audioTracks: [], regions: [], settings: { audio: true }, inlineQualitySettings: { version: 'model', bitrate: 10 } }, context = { scope: '/editor', recordId: 'saved-draft', draft }, editorPending = { clipUid: clip.uid, sourceId: clip.id, snapshot: JSON.stringify(clip), scope: '/editor', replacement: 'prepared-clip' };
  const task = { ...request(), id: 'accepted-quality' }, raw = JSON.stringify(createProcessingTaskReceipt(task, { ...context, editorPending }));
  assert.equal(readProcessingTaskReceipt(raw, context), task.id); assert.deepEqual(readProcessingTaskPending(raw, context), { taskId: task.id, ...editorPending });
  for (const changed of [{ ...context, scope: '/quality' }, { ...context, recordId: 'next-draft' }, { ...context, draft: { ...draft, inlineQualitySettings: { version: 'model', bitrate: 11 } } }, { ...context, draft: { ...draft, clips: [{ ...clip, start: .2 }] } }]) { assert.equal(readProcessingTaskReceipt(raw, changed), ''); assert.equal(readProcessingTaskPending(raw, changed), null); }
  const tampered = JSON.parse(raw); tampered.editorPending.sourceId = 'another-source'; assert.equal(readProcessingTaskPending(JSON.stringify(tampered), context), null);
  const ordinary = JSON.stringify(createProcessingTaskReceipt({ ...task, settings: { modelId: 'ycapi-minimax-h3' } }, { ...context, editorPending })); assert.equal(readProcessingTaskPending(ordinary, context), null);
  const standalone = { ...context, scope: '/quality', draft: { ...draft, tool: 'quality', inlineQualitySettings: undefined } };
  const simple = JSON.stringify(createProcessingTaskReceipt(task, standalone)); assert.equal(readProcessingTaskReceipt(simple, standalone), task.id); assert.equal(readProcessingTaskPending(simple, standalone), null);
});
