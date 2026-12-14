import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { Store, readStoreSnapshot } from './store.mjs';

// Contract tests use injected fetch only. These fixtures test file transport and
// persistence, not FFmpeg decoding or the quality of an actual model result.
const imageKey = 'test-key-image';
const videoKey = 'test-key-video';
const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const referenceBytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(120, 1)]);
const outputBytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(200, 2)]);
const wavBytes = Buffer.concat([Buffer.from('RIFF'), Buffer.from([36, 0, 0, 0]), Buffer.from('WAVEfmt '), Buffer.alloc(32)]);
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const active = job => ['queued', 'running'].includes(job.status);
function assertProviderIdentity(identity, imageProvider = 'toapis') {
  const { version, imageFingerprint, videoFingerprint, ...selection } = identity;
  assert.equal(version, 1); assert.match(imageFingerprint, /^[a-f0-9]{64}$/); assert.match(videoFingerprint, /^[a-f0-9]{64}$/);
  assert.deepEqual(selection, { imageProvider, imageModel: 'gpt-image-2', videoModel: 'MiniMax-H3' });
  assert.ok(!JSON.stringify(identity).includes(imageKey) && !JSON.stringify(identity).includes(videoKey));
}

function fakeUpstream(knobs = {}) {
  const state = {
    calls: [], imageUploads: [], imageSubmissions: [], videoUploads: [], videoSubmissions: [],
    downloads: [], imageTasks: new Map(), videoPolls: 0, imagePollBlocked: false,
    releaseImagePoll: undefined, holdImagePoll: Boolean(knobs.holdImagePoll), muted: 0, finalized: [], cachedImageReads: [], generatedImageUploadAttempts: 0,
  };
  const fakeFetch = async (address, request = {}) => {
    const url = new URL(String(address));
    assert.ok(['image.invalid', 'video.invalid'].includes(url.hostname), `Unexpected upstream URL: ${url.hostname}`);
    request.signal?.throwIfAborted();
    const method = request.method || 'GET';
    const authorization = new Headers(request.headers).get('Authorization');
    assert.equal(authorization, `Bearer ${url.hostname === 'image.invalid' ? imageKey : videoKey}`);
    state.calls.push({ hostname: url.hostname, path: url.pathname, method });
    if (url.hostname === 'image.invalid' && url.pathname === '/v1/uploads/images' && method === 'POST') {
      const file = request.body.get('file');
      assert.ok(file && file.type === 'image/png');
      const bytes = Buffer.from(await file.arrayBuffer());
      assert.deepEqual(bytes.subarray(0, 8), pngBytes.subarray(0, 8));
      const uploadedUrl = `https://uploads.invalid/images/${encodeURIComponent(file.name)}`;
      state.imageUploads.push({ name: file.name, bytes, url: uploadedUrl });
      return response({ success: true, data: { url: uploadedUrl } });
    }
    if (url.hostname === 'image.invalid' && url.pathname === '/v1/images/generations' && method === 'POST') {
      const body = JSON.parse(request.body);
      state.imageSubmissions.push(body);
      const id = `image-task-${state.imageSubmissions.length}`;
      state.imageTasks.set(id, { polls: 0 });
      if (knobs.failImageSubmission) throw new Error('Injected connection loss after upstream accepted image');
      return response({ id, status: knobs.imageCreateStatus || 'queued', progress: 0 });
    }
    if (url.hostname === 'image.invalid' && url.pathname === '/v1/images/edits' && method === 'POST') {
      const fields = Object.fromEntries([...request.body.entries()].filter(([key]) => key !== 'image'));
      const files = request.body.getAll('image');
      assert.ok(files.length > 0); assert.ok(files.every(file => file.type === 'image/png'));
      state.imageSubmissions.push({ ...fields, files: await Promise.all(files.map(async file => ({ name: file.name, bytes: Buffer.from(await file.arrayBuffer()) }))) });
      if (knobs.failImageSubmission) throw new Error('Injected connection loss after upstream accepted synchronous image');
      return response({ data: [{ url: `https://results.invalid/poryf-image-${state.imageSubmissions.length}.png` }] });
    }
    const imageTask = /^\/v1\/images\/generations\/(image-task-\d+)$/.exec(url.pathname);
    if (url.hostname === 'image.invalid' && imageTask && method === 'GET') {
      const id = imageTask[1]; const task = state.imageTasks.get(id);
      assert.ok(task, 'Polling must refer to an accepted image task');
      task.polls++;
      if (state.holdImagePoll) {
        state.imagePollBlocked = true;
        // Deliberately ignore AbortSignal to emulate a late upstream response.
        // The client must stop waiting and keep the local task cancelled.
        return new Promise(resolve => {
          state.releaseImagePoll = () => resolve(response({ id, status: 'completed', result: { data: [{ url: `https://results.invalid/${id}.png` }] } }));
        });
      }
      if (knobs.failImage) return response({ id, status: 'failed', error: { code: 'GENERATION_FAILED', message: `do not expose ${imageKey}` } });
      if (task.polls === 1) return response({ id, status: 'in_progress', progress: 50 });
      return response({ id, status: 'completed', result: { data: [{ url: `https://results.invalid/${id}.png` }] } });
    }
    if (url.hostname === 'video.invalid' && url.pathname === '/api/minimax/v1/files/upload' && method === 'POST') {
      assert.equal(request.body.get('purpose'), 'video_generation_input');
      const file = request.body.get('file'); assert.ok(file);
      const bytes = Buffer.from(await file.arrayBuffer());
      if (/^[a-f0-9-]{36}\.png$/.test(file.name)) {
        state.generatedImageUploadAttempts++;
        if (knobs.failGeneratedImageUpload === state.generatedImageUploadAttempts) throw new Error('Injected generated image upload failure');
      }
      const id = `file-${state.videoUploads.length + 1}`;
      state.videoUploads.push({ name: file.name, mime: file.type, bytes, reference: `mm_file://${id}` });
      return response({ base_resp: { status_code: 0 }, file: { file_id: id } });
    }
    if (url.hostname === 'video.invalid' && url.pathname === '/api/minimax/v2/video_generation' && method === 'POST') {
      state.videoSubmissions.push(JSON.parse(request.body)); state.videoPolls = 0;
      if (knobs.failVideoSubmission) throw new Error('Injected connection loss after upstream accepted video');
      if (knobs.rejectVideoOnce) { knobs.rejectVideoOnce = false; return response({ error: { message: `Invalid resolution ${videoKey}` } }, 400); }
      if (knobs.ambiguousVideo400) return response({ error: { message: 'Invalid resolution' }, task_id: 'possibly-accepted-video' }, 400);
      return response({ base_resp: { status_code: 0 }, task_id: 'video-task-1' });
    }
    if (url.hostname === 'video.invalid' && url.pathname === '/api/minimax/v2/query/video_generation/video-task-1' && method === 'GET') {
      state.videoPolls++;
      if (knobs.failVideo) return response({ task: { status: 'failed', error: { message: `upstream failed ${videoKey}` } } });
      if (state.videoPolls < 3) return response({ task: { status: state.videoPolls === 1 ? 'queued' : 'running' } });
      return response({ task: { status: 'completed', content: { url: 'https://results.invalid/final.mp4' } } });
    }
    assert.fail(`Unhandled injected request: ${method} ${url.pathname}`);
  };
  return { state, fakeFetch };
}

function fakeMedia(dataDir, state, knobs = {}) {
  const assetBytes = asset => readFile(join(dataDir, 'assets', asset.id));
  return {
    async ready(signal) { signal.throwIfAborted(); if (knobs.failReady) throw new Error('本地媒体工具不可用（测试）'); await mkdir(join(dataDir, 'outputs'), { recursive: true }); },
    async image(asset, signal) { signal.throwIfAborted(); return { bytes: await assetBytes(asset), mime: 'image/png', name: `${asset.id}.png` }; },
    async video(asset, signal) {
      signal.throwIfAborted();
      if (asset.duration < 2 || asset.duration > 15) throw new Error('参考视频实际时长需为 2–15 秒');
      return { bytes: await assetBytes(asset), mime: 'video/mp4', name: `${asset.id}.mp4`, duration: asset.duration };
    },
    async audio(asset, signal) { signal.throwIfAborted(); return { bytes: await assetBytes(asset), mime: 'audio/mpeg', name: `${asset.id}.mp3`, duration: asset.duration }; },
    async download(url, kind, signal) {
      signal.throwIfAborted();
      assert.equal(new URL(url).hostname, 'results.invalid');
      if (knobs.failDownload === kind) throw new Error('下载模型结果失败（测试）');
      if (kind === 'video') await knobs.beforeVideoDownload?.();
      const bytes = kind === 'video' ? outputBytes : Buffer.concat([pngBytes, Buffer.from(new URL(url).pathname)]);
      const name = `${crypto.randomUUID()}.${kind === 'video' ? 'mp4' : 'png'}`;
      await writeFile(join(dataDir, 'outputs', name), bytes);
      const output = { name, bytes, mime: kind === 'video' ? 'video/mp4' : 'image/png', url: `/api/outputs/${name}` };
      state.downloads.push({ remoteUrl: url, kind, ...output });
      return output;
    },
    async readImageOutput(url, signal) {
      signal.throwIfAborted(); assert.match(url, /^\/api\/outputs\/[a-f0-9-]{36}\.png$/);
      const name = url.split('/').at(-1); const bytes = await readFile(join(dataDir, 'outputs', name));
      state.cachedImageReads.push(url);
      return { name, bytes, mime: 'image/png', url };
    },
    async mute(output, signal) {
      signal.throwIfAborted(); state.muted++;
      const name = `${crypto.randomUUID()}.mp4`;
      await writeFile(join(dataDir, 'outputs', name), await readFile(join(dataDir, 'outputs', output.name)));
      return { name, url: `/api/outputs/${name}` };
    },
    async finalize(output, { duration, audio }, signal) {
      signal.throwIfAborted(); state.finalized.push({ duration, audio });
      if (!audio) return this.mute(output, signal);
      return output;
    },
  };
}

async function setup(t, knobs = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'reframe-live-test-'));
  const { state, fakeFetch } = fakeUpstream(knobs);
  const mediaFiles = fakeMedia(dataDir, state, knobs);
  const options = {
    dataDir, providerMode: 'live', providerConfig: {
      imageKey, videoKey, imageProvider: knobs.imageProvider || 'toapis', imageBaseUrl: 'https://image.invalid/v1', videoBaseUrl: 'https://video.invalid/api/minimax', pollMs: 1, timeoutMs: 1500,
    }, fetchImpl: fakeFetch, mediaFiles,
  };
  let app = await createApp(options); let address = await app.listen(0);
  let base = `http://127.0.0.1:${address.port}`;
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return {
    state, dataDir,
    async seedManualAnalysis(projectId, analysis) { app.store.projects.get(projectId).analysis = { ...structuredClone(analysis), mode: 'manual' }; await app.store.persist(); },
    get base() { return base; },
    async call(path, { method = 'GET', body, status = 200 } = {}) {
      const request = body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
      const result = await fetch(base + '/api' + path, request); const value = await result.json();
      assert.equal(result.status, status, `${method} ${path}: ${JSON.stringify(value)}`); return value;
    },
    async upload(kind, { bytes = kind === 'reference' ? referenceBytes : pngBytes, mime = kind === 'reference' ? 'video/mp4' : 'image/png', name = '素材', metadata = {} } = {}) {
      const form = new FormData(); form.append('file', new Blob([bytes], { type: mime }), name); form.append('kind', kind); form.append('metadata', JSON.stringify(metadata));
      const result = await fetch(base + '/api/assets', { method: 'POST', body: form });
      const value = await result.json(); assert.equal(result.status, 201, JSON.stringify(value)); return value;
    },
    async wait(job) {
      for (let attempt = 0; attempt < 300; attempt++) {
        const current = await this.call(`/jobs/${job.id}`); if (!active(current)) return current; await delay(5);
      }
      assert.fail('Injected task did not finish within the test deadline');
    },
    async restart(editStored, configUpdates = {}) {
      await app.close();
      if (editStored) {
        const audit = new Store(dataDir); await audit.init();
        editStored(audit.snapshot()); await audit.persist(); await audit.close();
      }
      Object.assign(options.providerConfig, configUpdates);
      app = await createApp(options); address = await app.listen(0); base = `http://127.0.0.1:${address.port}`;
    },
  };
}

async function preparedProject(env, { audio = true, duration = 8 } = {}) {
  const reference = await env.upload('reference', { name: '参考视频.mp4', metadata: { duration: 6, width: 540, height: 960 } });
  const product = await env.upload('product', { name: '自己的商品.png', bytes: Buffer.concat([pngBytes, Buffer.from('product')]) });
  const frames = [];
  for (let index = 0; index < 2; index++) frames.push(await env.upload('frame', { name: `关键帧${index + 1}.png`, bytes: Buffer.concat([pngBytes, Buffer.from(`frame-${index + 1}`)]) }));
  const voice = audio ? await env.upload('audio', { name: '参考声音.wav', bytes: wavBytes, mime: 'audio/wav', metadata: { duration: 3 } }) : undefined;
  const project = await env.call('/projects', { method: 'POST', status: 201, body: { title: '真实接口本地假上游测试', referenceId: reference.id, frameIds: frames.map(frame => frame.id), assetIds: [product.id, ...(voice ? [voice.id] : [])], settings: { resolution: '768P', duration, audio } } });
  // These transport tests provide an explicit manual storyboard. They never
  // obtain a fictitious analysis from an unconfigured live provider.
  const review = { analysis: { summary: '用户提供的受控人工分镜', notes: [], scenes: frames.map((frame, index) => ({ id: crypto.randomUUID(), title: `用户镜头${index + 1}`, frameId: frame.id, start: index * duration / 2, end: (index + 1) * duration / 2, description: '', camera: '', dialogue: '', replacementPrompt: '' })) } };
  review.analysis.scenes.forEach((scene, index) => {
    scene.description = `人工确认镜头 ${index + 1} 的商品与背景`; scene.camera = '缓慢推镜';
    scene.dialogue = index === 0 ? '这是修改后立即提交的口播。' : '第二镜头展示细节。';
    scene.replacementPrompt = `使用 @商品1 替换第 ${index + 1} 镜商品，保持原始构图`;
  });
  await env.seedManualAnalysis(project.id, review.analysis);
  const edited = await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { analysis: review.analysis, instruction: '用 @商品1 替换商品，保持镜头节奏。' } });
  assert.equal(edited.analysis.mode, 'manual');
  assert.equal(env.state.calls.length, 0, 'Manually provided storyboard must not call either upstream');
  return { project: edited, reference, product, frames, voice };
}

test('live 全链路：人工分镜、逐镜生图、多模态视频、本地输出与重启持久化', async t => {
  const env = await setup(t); const { project, reference, product, frames, voice } = await preparedProject(env);
  const info = await env.call('/providers');
  assert.equal(info.mode, 'live'); assert.equal(info.analysisMode, 'unavailable'); assert.equal(info.configured, true);
  assert.deepEqual(info.missing, []); assert.equal(info.imageModel, 'gpt-image-2'); assert.equal(info.videoModel, 'MiniMax-H3');
  const job = await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 });
  assert.equal(job.mode, 'live'); assert.equal(job.snapshot.analysis.scenes[0].dialogue, '这是修改后立即提交的口播。');
  assertProviderIdentity(job.providerIdentity);
  const completed = await env.wait(job);
  assert.equal(completed.status, 'succeeded'); assert.equal(completed.result.mode, 'live'); assert.equal(completed.progress, 100);
  assert.notEqual(completed.result.videoUrl, reference.url); assert.match(completed.result.videoUrl, /^\/api\/outputs\/[a-f0-9-]{36}\.mp4$/);
  assert.match(completed.result.label, /用户提供/);
  const uploadedImage = id => env.state.imageUploads.find(upload => upload.name === `${id}.png`);
  assert.equal(env.state.imageUploads.length, 3); assert.equal(env.state.imageSubmissions.length, 2);
  for (let index = 0; index < 2; index++) {
    const imageRequest = env.state.imageSubmissions[index];
    assert.equal(imageRequest.model, 'gpt-image-2'); assert.equal(imageRequest.n, 1); assert.equal(imageRequest.size, '9:16');
    assert.deepEqual(imageRequest.reference_images, [uploadedImage(frames[index].id).url, uploadedImage(product.id).url]);
    assert.match(imageRequest.prompt, /@商品1/); assert.ok(imageRequest.prompt.includes(project.analysis.scenes[index].replacementPrompt));
    assert.deepEqual(uploadedImage(frames[index].id).bytes, await readFile(join(env.dataDir, 'assets', frames[index].id)));
  }
  assert.equal(env.state.videoSubmissions.length, 1); assert.equal(env.state.videoPolls, 3);
  const request = env.state.videoSubmissions[0];
  assert.equal(request.model, 'MiniMax-H3'); assert.equal(request.resolution, '768P'); assert.equal(request.duration, 8);
  assert.deepEqual(env.state.finalized, [{ duration: job.snapshot.settings.duration, audio: job.snapshot.settings.audio }]);
  const originalVideo = env.state.videoUploads.find(upload => upload.name === `${reference.id}.mp4`);
  assert.equal(request.content.find(item => item.type === 'video_url').video_url.url, originalVideo.reference);
  const imageOutputs = env.state.downloads.filter(file => file.kind === 'image'); assert.equal(imageOutputs.length, 2);
  const newImageUploads = imageOutputs.map(file => env.state.videoUploads.find(upload => upload.name === file.name));
  assert.deepEqual(request.content.filter(item => item.type === 'image_url').map(item => item.image_url.url), newImageUploads.map(file => file.reference));
  newImageUploads.forEach((file, index) => assert.deepEqual(file.bytes, imageOutputs[index].bytes));
  assert.equal(request.content.filter(item => item.type === 'audio_url').length, 1);
  assert.equal(env.state.videoUploads.find(upload => upload.name === `${voice.id}.mp3`).reference, request.content.find(item => item.type === 'audio_url').audio_url.url);
  assert.match(request.content[0].text, /修改后立即提交/);
  const download = await fetch(env.base + completed.result.videoUrl + '?download=1');
  assert.equal(download.status, 200); assert.match(download.headers.get('content-disposition'), /attachment/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), outputBytes);
  const range = await fetch(env.base + completed.result.videoUrl, { headers: { Range: 'bytes=4-11' } });
  assert.equal(range.status, 206); assert.deepEqual(Buffer.from(await range.arrayBuffer()), outputBytes.subarray(4, 12));
  const manifestResponse = await fetch(env.base + completed.result.manifestUrl); const manifestText = await manifestResponse.text();
  assert.equal(manifestResponse.status, 200); assert.ok(!manifestText.includes(imageKey) && !manifestText.includes(videoKey));
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.mode, 'live'); assert.equal(manifest.analysisMode, 'manual'); assert.equal(manifest.storyboard.length, 2);
  assert.equal(manifest.project.analysis.scenes[0].dialogue, job.snapshot.analysis.scenes[0].dialogue);
  assert.deepEqual(manifest.materials.map(material => material.assetId), project.assetIds);
  assert.equal(manifest.outputUrl, completed.result.videoUrl);
  const storedText = JSON.stringify(readStoreSnapshot(env.dataDir));
  assert.ok(!storedText.includes(imageKey) && !storedText.includes(videoKey));
  await env.restart();
  const restored = await env.call(`/projects/${project.id}`); assert.equal(restored.result.videoUrl, completed.result.videoUrl);
  assert.equal((await env.call(`/jobs/${job.id}`)).mode, 'live');
  assert.deepEqual(Buffer.from(await (await fetch(env.base + restored.result.videoUrl)).arrayBuffer()), outputBytes);
  for (const frame of imageOutputs) assert.equal((await fetch(env.base + frame.url)).status, 200);
});

test('live 预收费校验：旧720p、超时长、高分辨率时长及非整数在提交前拒绝', async t => {
  const env = await setup(t); const { project } = await preparedProject(env);
  for (const settings of [{ resolution: '720p', duration: 8 }, { resolution: '768P', duration: 31 }, { resolution: '2K', duration: 16 }, { resolution: '768P', duration: 4.5 }]) {
    const analysis = structuredClone(project.analysis);
    analysis.scenes.forEach((scene, index) => { scene.start = settings.duration * index / 2; scene.end = settings.duration * (index + 1) / 2; });
    await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { settings, analysis } });
    const refused = await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 400 });
    assert.equal(refused.code, 'PROVIDER_LIMIT');
    assert.equal(env.state.calls.length, 0); assert.equal((await env.call('/jobs')).filter(job => job.kind === 'generation').length, 0);
  }
});

test('live 生图失败：不创建视频任务，不泄露上游错误中的密钥', async t => {
  const env = await setup(t, { failImage: true }); const { project } = await preparedProject(env);
  const completed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  assert.equal(completed.status, 'failed'); assert.equal(completed.result, undefined);
  assert.equal(env.state.imageSubmissions.length, 1); assert.equal(env.state.videoSubmissions.length, 0);
  assert.ok(!JSON.stringify(completed).includes(imageKey) && !JSON.stringify(completed).includes(videoKey));
  assert.equal((await env.call(`/projects/${project.id}`)).result, undefined);
});

test('live 取消与原快照重试：晚到生图响应不能生成成片或覆盖新编辑', async t => {
  const env = await setup(t, { holdImagePoll: true }); const { project } = await preparedProject(env);
  const job = await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 });
  for (let attempt = 0; attempt < 100 && !env.state.imagePollBlocked; attempt++) await delay(5);
  assert.equal(env.state.imagePollBlocked, true, 'Cancel at an accepted upstream task polling boundary');
  const cancelled = await env.call(`/jobs/${job.id}/cancel`, { method: 'POST' }); assert.equal(cancelled.status, 'cancelled');
  const refusedResume = await env.call(`/jobs/${job.id}/resume`, { method: 'POST', status: 409 }); assert.equal(refusedResume.code, 'JOB_NOT_RESUMABLE');
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { instruction: '取消之后的新草稿说明' } });
  env.state.holdImagePoll = false; env.state.releaseImagePoll(); await delay(30);
  const terminal = await env.call(`/jobs/${job.id}`); assert.equal(terminal.status, 'cancelled'); assert.equal(terminal.result, undefined);
  assert.equal(env.state.videoSubmissions.length, 0); assert.equal(env.state.downloads.length, 0);
  assert.equal((await env.call(`/projects/${project.id}`)).instruction, '取消之后的新草稿说明');
  const staleRetry = await env.call(`/jobs/${job.id}/retry`, { method: 'POST', status: 409 }); assert.equal(staleRetry.code, 'STALE_GENERATION_SNAPSHOT');
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { instruction: project.instruction } });
  const retry = await env.call(`/jobs/${job.id}/retry`, { method: 'POST', status: 202 });
  assert.notEqual(retry.id, job.id); assert.equal(retry.mode, 'live'); assert.equal(retry.snapshot.instruction, project.instruction);
  assert.equal((await env.wait(retry)).status, 'succeeded');
  assert.equal((await env.call(`/jobs/${job.id}`)).status, 'cancelled');
  assert.equal((await env.call(`/projects/${project.id}`)).instruction, project.instruction);
});

test('live 视频结果下载失败：不能标记成功或返回参考片充当成片', async t => {
  const env = await setup(t, { failDownload: 'video' }); const { project } = await preparedProject(env);
  const completed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  assert.equal(completed.status, 'failed'); assert.match(completed.error, /下载/); assert.equal(completed.result, undefined);
  assert.equal(env.state.videoSubmissions.length, 1); assert.equal((await env.call(`/projects/${project.id}`)).result, undefined);
});

test('live 无声输出：不上传声音参考，并执行本地去音轨输出步骤', async t => {
  const env = await setup(t); const { project } = await preparedProject(env, { audio: false });
  const completed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  assert.equal(completed.status, 'succeeded'); assert.equal(env.state.muted, 1);
  assert.deepEqual(env.state.finalized, [{ duration: project.settings.duration, audio: false }]);
  assert.equal(env.state.imageSubmissions.length, 2); assert.equal(env.state.videoSubmissions.length, 1);
  assert.equal(env.state.videoSubmissions[0].content.filter(item => item.type === 'audio_url').length, 0);
  assert.deepEqual(Buffer.from(await (await fetch(env.base + completed.result.videoUrl)).arrayBuffer()), outputBytes);
});

test('live 成片处理使用任务快照时长与声音设置，草稿修改不会重新提交模型', async t => {
  const knobs = {}; const env = await setup(t, knobs); const { project } = await preparedProject(env, { audio: true, duration: 8 });
  knobs.beforeVideoDownload = async () => env.call(`/projects/${project.id}`, { method: 'PATCH', body: { settings: { duration: 4, audio: false } } });
  const job = await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 });
  const completed = await env.wait(job);
  assert.equal(completed.status, 'succeeded');
  assert.deepEqual(env.state.finalized, [{ duration: job.snapshot.settings.duration, audio: job.snapshot.settings.audio }]);
  assert.deepEqual(env.state.finalized, [{ duration: 8, audio: true }]); assert.equal(env.state.muted, 0);
  assert.equal(env.state.imageSubmissions.length, 2); assert.equal(env.state.videoSubmissions.length, 1);
  const draft = await env.call(`/projects/${project.id}`);
  assert.equal(draft.settings.duration, 4); assert.equal(draft.settings.audio, false); assert.equal(draft.result, undefined);
});

test('live 恢复生图下载失败：重启后查询同一上游图片任务，保留原快照与事件', async t => {
  const knobs = { failDownload: 'image' }; const env = await setup(t, knobs); const { project } = await preparedProject(env);
  const failed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  assert.equal(failed.status, 'failed'); assert.equal(env.state.imageSubmissions.length, 1);
  const firstSceneId = failed.snapshot.analysis.scenes[0].id;
  assert.equal(failed.checkpoint.imageTasks[firstSceneId], 'image-task-1');
  assert.deepEqual(failed.checkpoint.imageOutputs, {});
  const oldEvents = structuredClone(failed.events);
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { instruction: '保留当前草稿，但恢复执行原说明' } });
  knobs.failDownload = undefined; await env.restart();
  const staleResume = await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 409 }); assert.equal(staleResume.code, 'STALE_GENERATION_SNAPSHOT');
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { instruction: project.instruction } });
  const resumed = await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 202 });
  assert.equal(resumed.id, failed.id); assert.deepEqual(resumed.snapshot, failed.snapshot);
  assert.deepEqual(resumed.events.slice(0, oldEvents.length), oldEvents);
  assert.match(resumed.resumeFeeNotice, /尚未提交.*计费/); assert.equal(resumed.error, undefined);
  const completed = await env.wait(resumed);
  assert.equal(completed.status, 'succeeded'); assert.equal(env.state.imageSubmissions.length, 2, 'Two scenes produce two image creates in total, including the original accepted task');
  assert.equal(env.state.imageTasks.get('image-task-1').polls, 3, 'Resume polls the original completed task again for its result URL');
  assert.equal(env.state.videoSubmissions.length, 1);
  assert.equal(completed.checkpoint.imageOutputs[firstSceneId].taskId, 'image-task-1');
  assert.match(completed.checkpoint.imageOutputs[firstSceneId].imageUrl, /^\/api\/outputs\//);
  assert.equal(completed.checkpoint.videoTaskId, 'video-task-1');
  assert.equal((await env.call(`/projects/${project.id}`)).instruction, project.instruction);
  const stored = JSON.stringify(readStoreSnapshot(env.dataDir));
  assert.ok(!JSON.stringify(completed.checkpoint).includes('https://')); assert.ok(!stored.includes(imageKey) && !stored.includes(videoKey));
});

test('live 恢复视频下载失败：复用全部已生成图片和原视频任务，不再次收费提交', async t => {
  const knobs = { failDownload: 'video' }; const env = await setup(t, knobs); const { project } = await preparedProject(env);
  const failed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  assert.equal(failed.status, 'failed'); assert.equal(failed.checkpoint.videoTaskId, 'video-task-1');
  assert.equal(env.state.imageSubmissions.length, 2); assert.equal(env.state.videoSubmissions.length, 1);
  knobs.failDownload = undefined;
  const completed = await env.wait(await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 202 }));
  assert.equal(completed.status, 'succeeded'); assert.equal(completed.id, failed.id);
  assert.equal(env.state.imageSubmissions.length, 2); assert.equal(env.state.videoSubmissions.length, 1);
  assert.deepEqual(env.state.finalized, [{ duration: failed.snapshot.settings.duration, audio: failed.snapshot.settings.audio }]);
  assert.equal(env.state.downloads.filter(output => output.kind === 'image').length, 2, 'Persisted local images are reused without another model download');
});

test('live 旧任务兼容恢复：仅从精确确认事件提取任务 ID；已有结构化记录优先', async t => {
  const knobs = { failDownload: 'image' }; const env = await setup(t, knobs); const { project } = await preparedProject(env);
  const failed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  await env.restart(stored => {
    const job = stored.jobs.find(item => item.id === failed.id); delete job.checkpoint;
    job.events.push({ time: new Date().toISOString(), message: '分镜图片 1/2 · 上游生图任务已提交（https://secret.invalid/task）', progress: 0 });
  });
  knobs.failDownload = undefined;
  const completed = await env.wait(await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 202 }));
  assert.equal(completed.status, 'succeeded'); assert.equal(env.state.imageSubmissions.length, 2);
  assert.equal(completed.checkpoint.imageTasks[failed.snapshot.analysis.scenes[0].id], 'image-task-1');

  const secondEnv = await setup(t, { failDownload: 'image' }); const second = await preparedProject(secondEnv);
  const secondFailed = await secondEnv.wait(await secondEnv.call(`/projects/${second.project.id}/generate`, { method: 'POST', status: 202 }));
  await secondEnv.restart(stored => { stored.jobs.find(item => item.id === secondFailed.id).checkpoint = {}; });
  const refused = await secondEnv.call(`/jobs/${secondFailed.id}/resume`, { method: 'POST', status: 409 });
  assert.equal(refused.code, 'NO_UPSTREAM_CHECKPOINT', 'Do not replace an existing structured checkpoint with historical text');
});

test('live 恢复拒绝：未提交上游、正在执行的任务或素材/输出设置改变时不得继续', async t => {
  const knobs = { failReady: true }; const env = await setup(t, knobs); const { project } = await preparedProject(env);
  const noUpstream = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  assert.equal(env.state.imageSubmissions.length, 0);
  assert.equal((await env.call(`/jobs/${noUpstream.id}/resume`, { method: 'POST', status: 409 })).code, 'NO_UPSTREAM_CHECKPOINT');

  knobs.failReady = false; knobs.failDownload = 'image';
  const failed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { settings: { ratio: '16:9' } } });
  assert.equal((await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 409 })).code, 'STALE_GENERATION_SNAPSHOT');
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { settings: { ratio: project.settings.ratio } } });
  knobs.failDownload = undefined; env.state.holdImagePoll = true;
  const newer = await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 });
  for (let attempt = 0; attempt < 100 && !env.state.imagePollBlocked; attempt++) await delay(5);
  assert.equal((await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 409 })).code, 'PROJECT_BUSY');
  await env.call(`/jobs/${newer.id}/cancel`, { method: 'POST' }); env.state.holdImagePoll = false; env.state.releaseImagePoll?.();
  assert.equal(env.state.videoSubmissions.length, 0);
});

test('live 模糊生图提交拒绝恢复：异步和同步接口都不重复发送收费请求', async t => {
  for (const imageProvider of ['toapis', 'poryf']) await t.test(imageProvider, async child => {
    const env = await setup(child, { imageProvider, failImageSubmission: true }); const { project } = await preparedProject(env);
    const failed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
    assert.equal(failed.status, 'failed'); assert.equal(env.state.imageSubmissions.length, 1);
    assert.deepEqual(failed.checkpoint.imageTasks, {}); assert.deepEqual(failed.checkpoint.imageOutputs, {});
    assert.deepEqual(failed.checkpoint.imagePending, [failed.snapshot.analysis.scenes[0].id]);
    const refused = await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 409 });
    assert.equal(refused.code, 'AMBIGUOUS_UPSTREAM_SUBMISSION');
    assert.equal(env.state.imageSubmissions.length, 1); assert.equal(env.state.videoSubmissions.length, 0);
    assert.ok(!JSON.stringify(failed.checkpoint).includes(imageKey));
  });
});

test('live 模糊视频提交拒绝恢复：已有图片不会掩盖未确认的视频收费请求', async t => {
  const env = await setup(t, { failVideoSubmission: true }); const { project } = await preparedProject(env);
  const failed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  assert.equal(failed.status, 'failed'); assert.equal(Object.keys(failed.checkpoint.imageOutputs).length, 2);
  assert.equal(failed.checkpoint.videoPending, true); assert.equal(failed.checkpoint.videoTaskId, undefined);
  assert.deepEqual(failed.checkpoint.imagePending, []);
  assert.equal((await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 409 })).code, 'AMBIGUOUS_UPSTREAM_SUBMISSION');
  assert.equal(env.state.imageSubmissions.length, 2); assert.equal(env.state.videoSubmissions.length, 1);
});

test('live 秘塔明确400拒绝：清除pending落盘，重启后手动恢复复用图片并仅创建一次视频', async t => {
  const env = await setup(t, { rejectVideoOnce: true }); const { project } = await preparedProject(env);
  const failed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  assert.equal(failed.status, 'failed'); assert.equal(failed.checkpoint.videoPending, false);
  assert.equal(failed.checkpoint.videoTaskId, undefined); assert.equal(Object.keys(failed.checkpoint.imageOutputs).length, 2);
  assert.match(failed.error, /明确拒绝/); assert.doesNotMatch(failed.error, /test-key-video/);
  assert.equal(env.state.videoSubmissions.length, 1);
  await env.restart();
  assert.equal((await env.call(`/jobs/${failed.id}`)).checkpoint.videoPending, false);
  const finished = await env.wait(await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 202 }));
  assert.equal(finished.status, 'succeeded'); assert.ok(finished.result.videoUrl);
  assert.equal(env.state.imageSubmissions.length, 2); assert.equal(env.state.videoSubmissions.length, 2);
});

test('live 秘塔混合400：任务证据与错误并存仍不允许恢复重提', async t => {
  const env = await setup(t, { ambiguousVideo400: true }); const { project } = await preparedProject(env);
  const failed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  assert.equal(failed.checkpoint.videoPending, true); assert.equal(failed.checkpoint.videoTaskId, undefined);
  assert.equal((await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 409 })).code, 'AMBIGUOUS_UPSTREAM_SUBMISSION');
  assert.equal(env.state.videoSubmissions.length, 1);
});

test('live 恢复服务商绑定：切换平台、模型、地址或密钥拒绝复用原任务，切回原配置可查询恢复', async t => {
  const knobs = { failDownload: 'video' }; const env = await setup(t, knobs); const { project } = await preparedProject(env);
  const failed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  assertProviderIdentity(failed.providerIdentity);
  const original = { imageProvider: 'toapis', imageModel: 'gpt-image-2', videoModel: 'MiniMax-H3', imageBaseUrl: 'https://image.invalid/v1', videoBaseUrl: 'https://video.invalid/api/minimax', imageKey, videoKey };
  const callsBefore = env.state.calls.length;
  for (const changed of [
    { imageProvider: 'poryf' }, { imageModel: 'gpt-image-2-other' }, { videoModel: 'MiniMax-H3-other' },
    { imageBaseUrl: 'https://other-image.invalid/v1' }, { videoBaseUrl: 'https://other-video.invalid/api/minimax' },
    { imageBaseUrl: 'https://image.invalid/other-api' }, { videoBaseUrl: 'https://video.invalid/other-api' },
    { imageKey: 'rotated-image-key' }, { videoKey: 'rotated-video-key' },
  ]) {
    await env.restart(undefined, { ...original, ...changed });
    assert.equal((await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 409 })).code, 'PROVIDER_IDENTITY_CHANGED');
    assert.equal(env.state.calls.length, callsBefore, 'A rejected recovery must not query any upstream with the new credentials');
    assert.equal(env.state.imageSubmissions.length, 2); assert.equal(env.state.videoSubmissions.length, 1);
  }
  knobs.failDownload = undefined;
  await env.restart(undefined, { ...original, imageBaseUrl: original.imageBaseUrl + '/', videoBaseUrl: original.videoBaseUrl + '/', imageKey: ` ${imageKey} `, videoKey: ` ${videoKey} ` });
  const completed = await env.wait(await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 202 }));
  assert.equal(completed.status, 'succeeded'); assert.equal(env.state.imageSubmissions.length, 2); assert.equal(env.state.videoSubmissions.length, 1);
});

test('live 旧任务缺少接口身份指纹时拒绝恢复，不把当前凭据冒认为原凭据', async t => {
  const env = await setup(t, { failDownload: 'image' }); const { project } = await preparedProject(env);
  const failed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  const callsBefore = env.state.calls.length;
  for (const identity of [undefined, { imageProvider: 'toapis', imageModel: 'gpt-image-2', videoModel: 'MiniMax-H3' }]) {
    await env.restart(stored => { stored.jobs.find(item => item.id === failed.id).providerIdentity = identity; });
    assert.equal((await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 409 })).code, 'PROVIDER_IDENTITY_UNVERIFIED');
    assert.equal(env.state.calls.length, callsBefore); assert.equal((await env.call(`/jobs/${failed.id}`)).status, 'failed');
  }
});

test('live 重启恢复排队中的原任务也校验接口身份，避免绕过恢复入口', async t => {
  const env = await setup(t, { failDownload: 'image' }); const { project } = await preparedProject(env);
  const failed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  const callsBefore = env.state.calls.length;
  await env.restart(stored => { stored.jobs.find(item => item.id === failed.id).status = 'queued'; }, { imageKey: 'changed-key-on-restart' });
  const result = await env.wait(failed);
  assert.equal(result.status, 'failed'); assert.match(result.error, /接口地址或凭据已改变/); assert.equal(env.state.calls.length, callsBefore);
});

test('live Poryf 同步图片本地缓存恢复：无虚构任务 ID，不再生图而只继续未提交视频', async t => {
  const knobs = { imageProvider: 'poryf', failGeneratedImageUpload: 2 }; const env = await setup(t, knobs);
  const { project, frames, product } = await preparedProject(env, { audio: false });
  const failed = await env.wait(await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 }));
  assert.equal(failed.status, 'failed'); assert.equal(env.state.imageSubmissions.length, 2); assert.equal(env.state.videoSubmissions.length, 0);
  assertProviderIdentity(failed.providerIdentity, 'poryf');
  assert.deepEqual(failed.checkpoint.imageTasks, {}); assert.deepEqual(failed.checkpoint.imagePending, []); assert.equal(failed.checkpoint.videoPending, false);
  assert.equal(Object.keys(failed.checkpoint.imageOutputs).length, 2);
  for (const image of Object.values(failed.checkpoint.imageOutputs)) {
    assert.equal(image.taskId, undefined); assert.match(image.imageUrl, /^\/api\/outputs\/[a-f0-9-]{36}\.png$/);
  }
  env.state.imageSubmissions.forEach((request, index) => {
    assert.equal(request.model, 'gpt-image-2'); assert.equal(request.n, '1'); assert.equal(request.size, '1152x2048');
    assert.equal(request.quality, 'medium'); assert.equal(request.output_format, 'png');
    assert.deepEqual(request.files.map(file => file.name), [`${frames[index].id}.png`, `${product.id}.png`]);
  });
  assert.equal(env.state.imageUploads.length, 0); assert.equal(env.state.imageTasks.size, 0);
  knobs.failGeneratedImageUpload = undefined; await env.restart();
  const completed = await env.wait(await env.call(`/jobs/${failed.id}/resume`, { method: 'POST', status: 202 }));
  assert.equal(completed.status, 'succeeded'); assert.equal(completed.id, failed.id);
  assert.equal(env.state.imageSubmissions.length, 2); assert.equal(env.state.videoSubmissions.length, 1); assert.equal(env.state.cachedImageReads.length, 2);
  assert.equal(env.state.downloads.filter(file => file.kind === 'image').length, 2);
  assert.equal(env.state.calls.filter(call => call.hostname === 'image.invalid' && call.method === 'GET').length, 0);
  const manifest = await (await fetch(env.base + completed.result.manifestUrl)).json();
  assert.equal(manifest.providers.image, 'Poryf'); assert.ok(manifest.storyboard.every(scene => scene.taskId === undefined));
});
