import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createApp } from './app.mjs';
import { MediaFiles, findFfmpeg } from './providers/media-files.mjs';
import { withOwner } from './tenant-context.mjs';
import { canvasTaskInput } from '../shared/canvas-workflow.mjs';

const run = promisify(execFile), png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64)]);
const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const gate = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const ids = ['seedance-2.5', 'seedance-2.0', 'seedance-2.0-fast', 'seedance-2.0-mini', 'wan-3.0'];
const input = (native, extra = {}) => ({ tool: 'video', prompt: '受控高级视频任务', assetIds: [], settings: { modelId: 'seedance-2.5', ratio: '16:9', resolution: '720p', duration: 8, audio: false, native }, ...extra });

async function fixture(t, knobs = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-native-advanced-')), state = { posts: [], gets: [], uploads: [], normalizations: [], preserves: 0, actualDuration: knobs.actualDuration ?? 5.54, sourceDuration: knobs.sourceDuration, failPoll: knobs.failPoll, unknown: knobs.unknown, failDownload: knobs.failDownload, entered: gate(), release: knobs.hold ? gate() : undefined };
  const modelRoutes = Object.fromEntries(ids.map(id => [id, { protocol: id === 'wan-3.0' ? 'dashscope-videos' : 'ark-videos', ...(id === 'wan-3.0' ? {} : { profile: id }), model: id === 'wan-3.0' ? 'wan3.0-video' : 'verified-' + id, baseUrl: `https://${id}.invalid/api/${id === 'wan-3.0' ? 'v1' : 'v3'}`, apiKey: 'fixture-native-' + id }]));
  const card = 'NATIVE-ADVANCED-100';
  const config = { modelRoutes, pollMs: 1, timeoutMs: 1000, ...(knobs.bridge ? { modelReferenceUpload: { baseUrl: 'https://reference-upload.invalid/upload', apiKey: 'fixture-reference-upload-key' } } : {}),
    ...(knobs.agent ? { textBaseUrl:'https://api.deepseek.com/v1',textKey:'fixture-planner-key',textModel:'deepseek-flash',analysisBaseUrl:'https://api.deepseek.com/v1',analysisKey:'fixture-planner-key',analysisModel:'deepseek-flash' } : {}),
    ...(knobs.roles ? { roleRegistration: { baseUrl: 'https://role-bridge.invalid', apiKey: 'fixture-role-bridge-key', model: 'fixture-role-model', pollMs: 1 } } : {}),
    ...(knobs.billing ? { commerce: { billing: { enabled: true, prices: [{ tool: 'video', modelId: '*', unit: 'second', credits: 1 }] }, redeemCodes: [{ id: 'native-advanced', codeHash: createHash('sha256').update(card).digest('hex'), credits: 100, days: 30 }] } } : {}) };
  let realBytes;
  if (knobs.realMedia) {
    const ffmpeg = await findFfmpeg();
    const path = join(dataDir, 'actual-5.54.mp4');
    await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=50:d=5.54', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', path]); realBytes = await readFile(path);
  }
  const fetchImpl = async (address, options = {}) => {
    const url = new URL(String(address));
    if(url.hostname==='api.deepseek.com'){assert(knobs.agent);assert.equal(url.pathname,'/v1/chat/completions');assert.equal(new Headers(options.headers).get('Authorization'),'Bearer fixture-planner-key');state.plannerRequest=JSON.parse(options.body);return json({model:'deepseek-flash',usage:{prompt_tokens:100,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:100,completion_tokens:100,total_tokens:200},choices:[{finish_reason:'stop',message:{content:JSON.stringify(state.agentPlan)}}]});}
    if (url.hostname === 'results.invalid') return new Response(url.pathname.endsWith('.png') ? png : realBytes || mp4);
    if (url.hostname === 'role-bridge.invalid') {
      assert.equal(options.method, 'POST'); assert.equal(url.pathname, '/registrations'); assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer fixture-role-bridge-key');
      const request = JSON.parse(options.body.get('request'));
      return json({ requestId: request.requestId, id: 'controlled_registration', providerRoleId: 'opaque_role_never_in_prompt', status: 'ready', ...(knobs.roleOpaque ? {} : { generationReferences: [{ protocol: 'ark-videos', modelId: 'seedance-2.5', assetId: request.media[0].assetId, url: 'asset://active_registered_person' }] }) });
    }
    if (url.hostname === 'reference-upload.invalid') { state.uploads.push(Buffer.from(await options.body.get('file').arrayBuffer())); return json({ url: 'https://uploaded.invalid/reference.mp4' }); }
    const modelId = url.hostname.replace('.invalid', ''); assert(ids.includes(modelId), '禁止真实模型调用');
    assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer ' + modelRoutes[modelId].apiKey);
    if (options.method === 'POST') {
      const body = JSON.parse(options.body), id = 'advanced_' + (state.posts.length + 1); state.posts.push({ modelId, id, body }); state.entered.resolve();
      if (state.unknown) { state.unknown = false; throw new Error('controlled unknown POST result'); }
      await state.release?.promise;
      return json(modelId === 'wan-3.0' ? { output: { task_id: id } } : { id });
    }
    const id = url.pathname.split('/').at(-1), post = state.posts.find(item => item.id === id); assert(post); state.gets.push(id);
    if (state.failPoll) { state.failPoll = false; throw new Error('controlled interrupted polling'); }
    return json(modelId === 'wan-3.0' ? { output: { task_id: id, task_status: 'SUCCEEDED', video_url: `https://results.invalid/${id}.mp4` }, usage: { output_video_duration: state.actualDuration } } : { id, status: 'succeeded', draft: Boolean(post.body.draft), created_at: Math.floor(Date.now() / 1000), duration: Math.floor(state.actualDuration), output_format: 'mp4', content: { video_url: `https://results.invalid/${id}.mp4`, ...(post.body.return_last_frame ? { last_frame_url: 'https://results.invalid/last.png' } : {}) } });
  };
  const save = async (bytes, suffix) => { const name = `${crypto.randomUUID()}.${suffix}`; await mkdir(join(dataDir, 'outputs'), { recursive: true }); await writeFile(join(dataDir, 'outputs', name), bytes); return { name, bytes, url: '/api/outputs/' + name }; };
  const media = knobs.realMedia ? new MediaFiles({ dataDir, fetchImpl }) : {
    async ready() { await mkdir(join(dataDir, 'outputs'), { recursive: true }); },
    async image(asset) { return { bytes: await readFile(join(dataDir, 'assets', asset.id)), name: asset.id + '.png', mime: 'image/png' }; },
    async duration(asset) { return state.sourceDuration ?? asset.duration ?? 5; },
    async converted(asset) { return readFile(join(dataDir, 'assets', asset.id)); },
    async nativeReference(asset, { kind }) { return { bytes: await readFile(join(dataDir, 'assets', asset.id)), name: asset.id + '.mp4', mime: kind === 'audio' ? 'audio/wav' : 'video/mp4', duration: state.sourceDuration ?? asset.duration }; },
    async download(url) { if (state.failDownload) throw new Error('controlled download failure'); return save(url.endsWith('.png') ? png : mp4, url.endsWith('.png') ? 'png' : 'mp4'); },
    async normalizeClip(output, settings) { state.normalizations.push(settings.duration); state.currentDuration = settings.duration; return output; },
    async preserveNativeOutput(output) { state.preserves++; state.currentDuration = state.actualDuration; return output; },
    async probeOutput() { return { duration: state.currentDuration ?? state.actualDuration, audio: false }; },
  };
  let app, base;
  const start = async () => { app = await createApp({ dataDir, providerMode: 'live', providerConfig: config, mediaFiles: media, fetchImpl, sessionConfig: { tokens: [{ ownerId: 'alice', token: 'fixture-alice-native-token-24' }, { ownerId: 'bob', token: 'fixture-bob-native-token-24' }], secret: 'fixture-native-session-secret-at-least-32' } }); base = `http://127.0.0.1:${(await app.listen(0)).port}`; };
  await start(); t.after(async () => { state.release?.resolve(); await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { method = 'GET', body, owner = 'alice', status = 200 } = {}) => { const response = await fetch(base + '/api' + path, { method, headers: { Authorization: `Bearer fixture-${owner}-native-token-24`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); const value = await response.json(); assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(value)}`); return value; };
  return { state, config, dataDir, media, call, get app() { return app; }, async fund() { await call('/account/redeem', { method: 'POST', body: { code: card } }); }, async balance() { return (await call('/account/summary')).balance; },
    async uploadImage() { const form = new FormData(); form.set('file', new Blob([png], { type: 'image/png' }), 'person.png'); form.set('kind', 'person'); const response = await fetch(base + '/api/assets', { method: 'POST', headers: { Authorization: 'Bearer fixture-alice-native-token-24' }, body: form }); const value = await response.json(); assert.equal(response.status, 201, JSON.stringify(value)); return value; },
    async upload(duration = 5, owner = 'alice') { const form = new FormData(); form.set('file', new Blob([mp4], { type: 'video/mp4' }), 'source.mp4'); form.set('kind', 'reference'); form.set('metadata', JSON.stringify({ duration })); const response = await fetch(base + '/api/assets', { method: 'POST', headers: { Authorization: `Bearer fixture-${owner}-native-token-24` }, body: form }); const value = await response.json(); assert.equal(response.status, 201, JSON.stringify(value)); return value; },
    async wait(id) { for (let n = 0; n < 300; n++) { const value = await call('/creative/jobs/' + id); if (!['running', 'queued'].includes(value.status)) return value; await delay(10); } assert.fail('高级原生任务超时'); },
    async restart() { await app.close(); app = undefined; await start(); },
  };
}

test('原生高级HTTP：冻结的普通视频方向进入单次请求并保留静音与原生参数',async t=>{
  const env=await fixture(t,{actualDuration:8});
  for(const id of ['seedance-2.5','wan-3.0']){
    const native={durationMode:'fixed'},request=input(native,{skill:'ecommerce-function-demo',settings:{...input(native).settings,modelId:id,native}});
    const created=await env.call('/creative/jobs',{method:'POST',body:request,status:202}),done=await env.wait(created.id);assert.equal(done.status,'succeeded',done.error);
    const body=env.state.posts.at(-1).body,prompt=id==='wan-3.0'?body.input.prompt:body.content.find(part=>part.type==='text').text;
    assert.match(prompt,/受控高级视频任务/);assert.match(prompt,/创作方向：电商带货 \/ 功能演示/);assert.match(prompt,/本次成片静音/);assert.equal(id==='wan-3.0'?body.parameters.duration:body.duration,8);assert.equal(id==='wan-3.0'?body.parameters.audio:body.generate_audio,false);
  }
});

test('原生高级HTTP：仅公开确证能力，未知/跨模型开关和分段混用在收费前拒绝', async t => {
  const env = await fixture(t), videos = (await env.call('/models')).videos;
  assert.deepEqual(videos.find(item => item.id === 'wan-3.0').capabilities.advanced.taskTypes, ['reference', 'edit']);
  assert.equal(videos.find(item => item.id === 'seedance-2.5').capabilities.advanced.draft, true);
  assert.deepEqual(videos.find(item => item.id === 'seedance-2.5').capabilities.advanced.outputFormats, ['mp4']);
  for (const value of [input({ seed: 1 }), input({ cameraFixed: true }), input({ draftTaskId: 'arbitrary-upstream-id' }), input({ draft: true }), input({ durationMode: 'fixed' }, { settings: { ...input({}).settings, duration: 60, native: { durationMode: 'fixed' } } }), input({ taskType: 'edit' }, { settings: { ...input({}).settings, modelId: 'wan-3.0', native: { taskType: 'edit' } } })]) await env.call('/creative/jobs', { method: 'POST', body: value, status: 400 });
  assert.equal(env.state.posts.length, 0);
});

test('原生高级HTTP：各profile auto单次-1，上限报价不变，实际长度不按-1或上限裁剪', async t => {
  const env = await fixture(t);
  for (const id of ids) {
    const created = await env.call('/creative/jobs', { method: 'POST', body: input({ durationMode: 'auto' }, { settings: { ...input({}).settings, modelId: id, native: { durationMode: 'auto', ...(id === 'wan-3.0' ? { seed: 42, promptExtend: true } : {}) } } }), status: 202 });
    const done = await env.wait(created.id); assert.equal(done.status, 'succeeded', done.error); assert.equal(done.settings.duration, id.startsWith('seedance-2.0') ? 15 : 30); assert.equal(done.outputs[0].duration, 5.54); assert.equal(done.nativeBillingRequired, true); assert.deepEqual(done.metadata.nativeBilling, { rule: 'ceil_actual', actualDuration: 5.54, reservedDuration: done.settings.duration });
    const body = env.state.posts.at(-1).body; assert.equal(id === 'wan-3.0' ? body.parameters.duration : body.duration, -1);
  }
  assert.equal(env.state.posts.length, 5); assert.deepEqual(env.state.normalizations, []); assert.equal(env.state.preserves, 5);
});

test('原生高级HTTP+真实FFmpeg：30秒预占，5.54秒实际成片按6秒结算并退差', async t => {
  const env = await fixture(t, { billing: true, realMedia: true, hold: true }); await env.fund();
  const body = input({ durationMode: 'auto' }), quote = await env.call('/creative/quote', { method: 'POST', body }); assert.equal(quote.credits, 30);
  const created = await env.call('/creative/jobs', { method: 'POST', body: { ...body, quoteFingerprint: quote.fingerprint, metadata: { nativeBilling: { actualDuration: 0 } }, nativeBillingRequired: false }, status: 202 });
  await env.state.entered.promise; assert.equal(await env.balance(), 70); env.state.release.resolve();
  const done = await env.wait(created.id); assert.equal(done.status, 'succeeded', done.error); assert.equal(done.settings.duration, 30); assert.equal(done.outputs[0].duration, 5.54); assert.equal(done.metadata.nativeBilling.actualDuration, 5.54);
  assert.equal(await env.balance(), 94); const reservations = await env.call('/account/credit-reservations'); assert.equal(reservations.length, 1); assert.equal(reservations[0].actualCredits, 6); assert.equal(reservations[0].status, 'settled');
});

test('原生高级HTTP：edit读取20秒真实源并保留完整输出，伪来源时长/31秒均零生成POST', async t => {
  const env = await fixture(t, { bridge: true, sourceDuration: 20, actualDuration: 20.1 }), source = await env.upload(5);
  const body = input({ taskType: 'edit' }, { assetIds: [source.id], settings: { ...input({}).settings, ratio: 'adaptive', native: { taskType: 'edit' } } });
  const created = await env.call('/creative/jobs', { method: 'POST', body, status: 202 }); const done = await env.wait(created.id); assert.equal(done.status, 'succeeded', done.error); assert.equal(done.outputs[0].duration, 20.1); assert.equal(env.state.posts[0].body.duration, -1); assert.equal(env.state.posts[0].body.omni_reference_task_type, 'edit'); assert.equal(done.metadata.native.sourceVideoDurations[0].duration, 20); assert.equal(env.state.normalizations.length, 0);
  for (const duration of [3, 31]) { const invalid = await fixture(t, { bridge: true, sourceDuration: duration }), item = await invalid.upload(5); const task = await invalid.call('/creative/jobs', { method: 'POST', body: { ...body, assetIds: [item.id] }, status: 202 }); assert.equal((await invalid.wait(task.id)).status, 'failed'); assert.equal(invalid.state.posts.length, 0); }
});

const wanEditInput = assetId => ({ tool: 'video', prompt: '把视频1的杯子改为蓝色，保留其他画面和镜头运动', assetIds: [assetId], settings: { modelId: 'wan-3.0', ratio: 'adaptive', resolution: '720p', audio: false, native: { taskType: 'edit' } } });

test('Wan3编辑HTTP：显式edit走原生编辑意图，保留真实成片时长并校验源片一致', async t => {
  const env = await fixture(t, { bridge: true, sourceDuration: 6, actualDuration: 6.1 }), source = await env.upload(5);
  const created = await env.call('/creative/jobs', { method: 'POST', body: wanEditInput(source.id), status: 202 });
  const done = await env.wait(created.id); assert.equal(done.status, 'succeeded', done.error);
  assert.equal(done.settings.native.durationMode, 'auto'); assert.equal(done.settings.duration, 30); assert.equal(done.outputs[0].duration, 6.1);
  assert.equal(done.metadata.native.sourceVideoDurations[0].duration, 6); assert.equal(env.state.normalizations.length, 0); assert.equal(env.state.preserves, 1);
  const body = env.state.posts[0].body;
  assert.match(body.input.prompt, /^编辑视频：/); assert.deepEqual(body.input.media, [{ type: 'reference_video', url: 'https://uploaded.invalid/reference.mp4' }]);
  assert.equal(body.parameters.duration, -1); assert.equal(body.parameters.ratio, 'adaptive'); assert.equal(body.omni_reference_task_type, undefined);
  assert.deepEqual(env.state.gets, [env.state.posts[0].id]);
  const mismatch = await fixture(t, { bridge: true, sourceDuration: 6, actualDuration: 8 }), item = await mismatch.upload(5);
  const rejected = await mismatch.call('/creative/jobs', { method: 'POST', body: wanEditInput(item.id), status: 202 });
  const failed = await mismatch.wait(rejected.id); assert.equal(failed.status, 'failed'); assert.match(failed.error, /真实时长与源视频不一致/); assert.equal(failed.outputs.length, 0); assert.equal(mismatch.state.posts.length, 1);
});

test('Wan3编辑HTTP：未配置上传或实际源片超限不生成，未知提交不重发，已知ID仅GET恢复', async t => {
  for (const knobs of [{ sourceDuration: 6 }, { bridge: true, sourceDuration: .5 }, { bridge: true, sourceDuration: 16 }]) {
    const env = await fixture(t, knobs), source = await env.upload(5), task = await env.call('/creative/jobs', { method: 'POST', body: wanEditInput(source.id), status: 202 });
    assert.equal((await env.wait(task.id)).status, 'failed'); assert.equal(env.state.posts.length, 0);
  }
  const unknown = await fixture(t, { bridge: true, sourceDuration: 6, unknown: true }), source = await unknown.upload(5);
  const task = await unknown.call('/creative/jobs', { method: 'POST', body: wanEditInput(source.id), status: 202 });
  assert.equal((await unknown.wait(task.id)).recovery.code, 'AMBIGUOUS_UPSTREAM_SUBMISSION');
  for (const action of ['retry', 'resume']) await unknown.call(`/creative/jobs/${task.id}/${action}`, { method: 'POST', body: {}, status: 409 });
  assert.equal(unknown.state.posts.length, 1);
  const interrupted = await fixture(t, { bridge: true, sourceDuration: 6, actualDuration: 6.1, failPoll: true }), original = await interrupted.upload(5);
  const accepted = await interrupted.call('/creative/jobs', { method: 'POST', body: wanEditInput(original.id), status: 202 });
  assert.equal((await interrupted.wait(accepted.id)).status, 'failed'); await interrupted.restart();
  await interrupted.call(`/creative/jobs/${accepted.id}/resume`, { method: 'POST', body: {}, status: 202 });
  assert.equal((await interrupted.wait(accepted.id)).status, 'succeeded'); assert.equal(interrupted.state.posts.length, 1); assert.equal(interrupted.state.gets.length, 2);
});

test('原生高级HTTP：Draft升级仅本地同owner真实成功源，继承参数且独立POST；任意/过期源拒绝', async t => {
  const env = await fixture(t), draftInput = input({ draft: true }, { settings: { ...input({}).settings, duration: 5, resolution: '480p', native: { draft: true } } });
  const draft = await env.call('/creative/jobs', { method: 'POST', body: draftInput, status: 202 }); assert.equal((await env.wait(draft.id)).metadata.native.draft, true);
  const body = input({ draftSourceTaskId: draft.id }, { prompt: '此文字不得上传', settings: { ...input({}).settings, resolution: '1080p', ratio: '9:16', audio: true, native: { draftSourceTaskId: draft.id } } });
  await env.call('/creative/jobs', { method: 'POST', body, owner: 'bob', status: 400 });
  const created = await env.call('/creative/jobs', { method: 'POST', body, status: 202 }); const done = await env.wait(created.id); assert.equal(done.status, 'succeeded', done.error); assert.equal(done.prompt, draftInput.prompt); assert.equal(done.settings.audio, false); assert.equal(done.outputs[0].duration, 5.54);
  assert.deepEqual(env.state.posts[1].body, { model: 'verified-seedance-2.5', content: [{ type: 'draft_task', draft_task: { id: 'advanced_1' } }], resolution: '1080p', watermark: false });
  await withOwner('alice', async () => { env.app.store.creativeJobs.get(draft.id).metadata.native.createdAt = Math.floor(Date.now() / 1000) - 8 * 86400; await env.app.store.persist(); });
  await env.call('/creative/jobs', { method: 'POST', body, status: 400 }); assert.equal(env.state.posts.length, 2);
});

test('原生高级HTTP：unknown不重POST；已有ID重启只GET恢复，实际计费不重复预占', async t => {
  const unknown = await fixture(t, { unknown: true }); const first = await unknown.call('/creative/jobs', { method: 'POST', body: input({ durationMode: 'auto' }), status: 202 }); assert.equal((await unknown.wait(first.id)).recovery.code, 'AMBIGUOUS_UPSTREAM_SUBMISSION');
  for (const action of ['retry', 'resume']) await unknown.call(`/creative/jobs/${first.id}/${action}`, { method: 'POST', body: {}, status: 409 }); assert.equal(unknown.state.posts.length, 1);
  const env = await fixture(t, { failPoll: true, billing: true }); await env.fund(); const accepted = await env.call('/creative/jobs', { method: 'POST', body: input({ durationMode: 'auto' }), status: 202 }); assert.equal((await env.wait(accepted.id)).status, 'failed'); assert.equal(await env.balance(), 70); await env.restart();
  const quote = await env.call(`/creative/jobs/${accepted.id}/quote`, { method: 'POST', body: { action: 'resume' } }); assert.equal(quote.credits, 0);
  await env.call(`/creative/jobs/${accepted.id}/resume`, { method: 'POST', body: { quoteFingerprint: quote.fingerprint }, status: 202 }); const done = await env.wait(accepted.id); assert.equal(done.status, 'succeeded', done.error); assert.equal(env.state.posts.length, 1); assert.equal(env.state.gets.length, 2); assert.equal(await env.balance(), 94);
});

test('原生高级HTTP：返回尾帧保存真实图片，公开native metadata不含供应商URL', async t => {
  const env = await fixture(t), task = await env.call('/creative/jobs', { method: 'POST', body: input({ durationMode: 'auto', returnLastFrame: true }), status: 202 });
  const done = await env.wait(task.id); assert.equal(done.status, 'succeeded', done.error); assert.equal(done.outputs.length, 2); assert.equal(done.outputs[1].outputRole, 'last-frame'); assert.equal(done.outputs[1].mime, 'image/png'); assert.doesNotMatch(JSON.stringify(done.metadata), /results\.invalid|fixture-native-/);
});

test('原生参考真实FFmpeg：20秒视频/音频不沿用H3 15秒截断', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-native-reference-')); t.after(() => rm(directory, { recursive: true, force: true })); await mkdir(join(directory, 'assets'));
  const ffmpeg = await findFfmpeg(), media = new MediaFiles({ dataDir: directory }); await media.ready();
  const videoId = crypto.randomUUID(), audioId = crypto.randomUUID();
  await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=24:d=20', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an', '-f', 'mp4', join(directory, 'assets', videoId)]);
  await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=20', '-c:a', 'pcm_s16le', '-f', 'wav', join(directory, 'assets', audioId)]);
  for (const [id, kind] of [[videoId, 'video'], [audioId, 'audio']]) {
    const file = await media.nativeReference({ id }, { kind, minDuration: 2, maxDuration: 30 }); assert.equal(file.duration, 20); assert(file.bytes.length > 0); if (kind === 'audio') assert.equal(file.mime, 'audio/mp3');
    const actualId = crypto.randomUUID(); await writeFile(join(directory, 'assets', actualId), file.bytes); assert(Math.abs(await media.duration({ id: actualId }) - 20) < 0.1);
  }
  const clip = await media.nativeReference({ id: videoId }, { kind: 'video', minDuration: 2, maxDuration: 30, start: 0.5, end: 19.5 }); const clipId = crypto.randomUUID(); await writeFile(join(directory, 'assets', clipId), clip.bytes); assert(Math.abs(await media.duration({ id: clipId }) - 19) < 0.05); assert.equal(clip.sourceStart, 0.5); assert.equal(clip.sourceEnd, 19.5);
  await assert.rejects(media.nativeReference({ id: videoId }, { kind: 'video', maxDuration: 15 }), /真实时长/);
});

test('原生角色HTTP：同owner真实注册引用进入asset URI，opaque-only只用图片，跨owner拒绝', async t => {
  for (const opaque of [false, true]) {
    const env = await fixture(t, { roles: true, roleOpaque: opaque }), image = await env.uploadImage();
    const role = await env.call('/records/role', { method: 'POST', body: { title: '受控角色', data: { authorized: true, imageIds: [image.id, null, null, null, null, null], creationMethod: 'image' } }, status: 201 });
    await env.call(`/roles/${role.id}/registration`, { method: 'POST', body: { clientRequestId: crypto.randomUUID() }, status: 202 });
    let registration; for (let n = 0; n < 100; n++) { registration = await env.call(`/roles/${role.id}/registration`); if (registration.status === 'ready') break; await delay(5); }
    assert.equal(registration.status, 'ready', registration.error); assert.equal(registration.generationBinding, opaque ? 'images-only' : 'native-reference'); assert.doesNotMatch(JSON.stringify(registration), /asset:\/\/|opaque_role/);
    const body = input({ durationMode: 'auto' }, { assetIds:[image.id],roleIds: [role.id] });
    await env.call('/creative/jobs', { method: 'POST', body, owner: 'bob', status: 400 });
    const created = await env.call('/creative/jobs', { method: 'POST', body, status: 202 }); const done = await env.wait(created.id); assert.equal(done.status, 'succeeded', done.error); assert.deepEqual(done.roleIds, [role.id]); assert.deepEqual(done.assetIds, [image.id]);
    const reference = env.state.posts[0].body.content.find(item => item.type === 'image_url'); assert.equal(reference.image_url.url.startsWith('data:image/'), opaque); if (!opaque) assert.equal(reference.image_url.url, 'asset://active_registered_person');
    assert.doesNotMatch(env.state.posts[0].body.content.find(item => item.type === 'text').text, /opaque_role|active_registered_person/); assert.doesNotMatch(JSON.stringify(done.metadata), /asset:\/\/|opaque_role/);
    const ordinary = await env.call('/creative/jobs', { method: 'POST', body: input(undefined, { assetIds:[image.id],roleIds: [role.id] }), status: 202 }); assert.equal((await env.wait(ordinary.id)).status, 'succeeded');
    const ordinaryReference = env.state.posts[1].body.content.find(item => item.type === 'image_url'); assert.equal(ordinaryReference.image_url.url.startsWith('data:image/'), opaque); if (!opaque) assert.equal(ordinaryReference.image_url.url, 'asset://active_registered_person');
  }
});

test('Canvas/Agent角色HTTP：显式角色经持久计划和节点请求进入真实原生asset引用，不把审计源视频注入', async t => {
  const env=await fixture(t,{roles:true,agent:true}),image=await env.uploadImage(),source=await env.upload(5);
  const role=await env.call('/records/role',{method:'POST',body:{title:'跨入口受控角色',data:{imageIds:[image.id],sourceVideoId:source.id,creationMethod:'video',authorized:true}},status:201});
  await env.call('/roles/'+role.id+'/registration',{method:'POST',body:{clientRequestId:crypto.randomUUID()},status:202});
  for(let n=0;n<200;n++){const registration=await env.call('/roles/'+role.id+'/registration');if(registration.status==='ready')break;await delay(5);if(n===199)assert.fail('角色注册超时');}
  const node={id:crypto.randomUUID(),type:'video',title:'角色视频节点',prompt:'让人物自然微笑',assetIds:[image.id],roleIds:[role.id],roleAssetIds:{[role.id]:[image.id]},dependencies:[],settings:{modelId:'seedance-2.5',ratio:'16:9',resolution:'720p',duration:4,audio:false}};
  const saved=await env.call('/records/canvas',{method:'POST',body:{title:'角色节点持久验收',data:{nodes:[node]}},status:201});
  const restored=await env.call('/records/canvas/'+saved.id),request=canvasTaskInput(restored.data.nodes[0],restored.data.nodes,[image,source],(await env.call('/models')).videos.find(model=>model.id==='seedance-2.5'));
  const canvasTask=await env.call('/creative/jobs',{method:'POST',body:request,status:202});assert.equal((await env.wait(canvasTask.id)).status,'succeeded');
  assert.equal(env.state.posts[0].body.content[1].image_url.url,'asset://active_registered_person');assert.equal(env.state.uploads.length,0);assert.deepEqual(canvasTask.assetIds,[image.id]);
  env.state.agentPlan={summary:'使用用户选定角色生成视频',steps:[{id:'video',title:'角色视频',tool:'video',prompt:'保持所选人物身份',assetIds:[image.id],roleIds:[role.id],dependsOn:[],settings:node.settings}]};
  const session=await env.call('/agent/sessions',{method:'POST',body:{prompt:'用选定角色拍一个短视频',assetIds:[image.id],roleIds:[role.id],approvalMode:'auto'},status:201});
  let done;for(let n=0;n<300;n++){done=await env.call('/agent/sessions/'+session.id);if(['succeeded','failed'].includes(done.runs[0].status))break;await delay(10);}
  assert.equal(done.runs[0].status,'succeeded',done.runs[0].error);assert.deepEqual(done.runs[0].steps[0].roleIds,[role.id]);assert.equal(env.state.posts.length,2);assert.equal(env.state.posts[1].body.content[1].image_url.url,'asset://active_registered_person');assert.equal(env.state.uploads.length,0);
  assert(JSON.stringify(env.state.plannerRequest).includes(role.title));assert(JSON.stringify(env.state.plannerRequest).includes(role.id));assert.equal(done.runs[0].roleBindings,undefined);assert(!JSON.stringify(done).includes('asset://active_registered_person'));
  await env.restart();const history=await env.call('/agent/sessions/'+session.id),canvas=await env.call('/records/canvas/'+saved.id);assert.deepEqual(history.runs[0].roleIds,[role.id]);assert.deepEqual(history.runs[0].steps[0].roleIds,[role.id]);assert.deepEqual(canvas.data.nodes[0].roleIds,[role.id]);assert.equal(env.state.posts.length,2,'重启只读取持久历史，不重发原生请求');
});
