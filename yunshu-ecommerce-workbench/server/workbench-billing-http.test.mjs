import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { sceneFingerprint } from './scene-state.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findFfmpeg } from './providers/media-files.mjs';

// All media and upstream traffic are controlled fixtures. No real model, OTP,
// payment or network service can be called by these HTTP orchestration tests.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(180, 1)]);
const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
async function until(check) { for (let i = 0; i < 300; i++) { const result = await check(); if (result) return result; await delay(5); } assert.fail('Controlled HTTP task did not reach the expected state'); }

async function fixture(t, knobs = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-workbench-billing-'));
  let app, base, mode = 'live';
  const state = { calls: [], images: 0, videos: 0, analysis: 0, queries: 0, paidStates: [], blockerRelease: undefined };
  const commerce = { billing: { enabled: knobs.billingEnabled !== false, prices: knobs.prices || [
    { tool: 'workbench-generation', unit: 'image', credits: 1 },
    { tool: 'workbench-generation', unit: 'second', credits: 1 },
  ] }, redeemCodes: [{ id: 'controlled-credit', codeHash: createHash('sha256').update('TESTCREDIT').digest('hex'), credits: knobs.credits || 100, days: 1 }] };
  let config = { imageKey: 'controlled-image-key', videoKey: 'controlled-video-key', imageBaseUrl: 'https://image.invalid/v1', videoBaseUrl: 'https://video.invalid/api/minimax', pollMs: 1, timeoutMs: 1500, commerce, ...knobs.config };
  const recordPaidState = () => {
    const task = [...app.store.jobs.values()].find(item => item.status === 'running');
    state.paidStates.push(task?.billingSubmission);
    assert.equal(task?.billingSubmission, 'unknown', 'Submission must be durably unknown before the paid POST is sent');
    const stored = app.store.database.prepare('SELECT payload FROM resources WHERE kind=? AND id=?').get('jobs', task.id);
    assert.equal(JSON.parse(stored.payload).billingSubmission, 'unknown');
  };
  const fetchImpl = async (address, request = {}) => {
    const url = new URL(String(address)), method = request.method || 'GET'; request.signal?.throwIfAborted();
    assert(['image.invalid', 'video.invalid', 'api.deepseek.com'].includes(url.hostname), 'Uncontrolled remote request is forbidden');
    state.calls.push({ path: url.pathname, method });
    if (url.pathname.endsWith('/uploads/images') || url.pathname.endsWith('/files/upload')) {
      if (knobs.failUpload) throw new Error('Controlled upload preflight failure');
      return json(url.hostname === 'image.invalid' ? { success: true, data: { url: 'https://uploads.invalid/input.png' } } : { base_resp: { status_code: 0 }, file: { file_id: crypto.randomUUID() } });
    }
    if (url.pathname.endsWith('/chat/completions')) {
      recordPaidState(); state.analysis++;
      const body = JSON.parse(request.body), input = JSON.parse(body.messages[1].content[0].text);
      return json({ model: 'deepseek-flash', usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100 }, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ summary: 'Controlled actual reference', scenes: [{ sourceStart: 0, sourceEnd: input.sourceDuration, start: 0, end: input.targetDuration, frameId: input.frames[0].frameId, title: 'Controlled scene', description: 'Actual controlled frame', camera: 'Static', replacementPrompt: 'Keep the controlled product.' }], notes: [] }) } }] });
    }
    if (url.pathname.endsWith('/images/generations') && method === 'POST') {
      recordPaidState(); state.images++;
      if (knobs.failSubmission) throw new Error('Controlled connection loss after accepting image');
      return json({ id: `image-${state.images}`, status: 'queued' });
    }
    if (/\/images\/generations\/image-\d+$/.test(url.pathname) && method === 'GET') {
      state.queries++;
      if (knobs.holdImagePoll) { state.queryStarted = true; await new Promise((resolve, reject) => request.signal.addEventListener('abort', () => reject(new DOMException('Controlled abort', 'AbortError')), { once: true })); }
      if (knobs.failImagePollOnce) { knobs.failImagePollOnce = false; throw new Error('Controlled query interruption'); }
      return json({ id: url.pathname.split('/').at(-1), status: 'completed', result: { data: [{ url: 'https://results.invalid/image.png' }] } });
    }
    if (url.pathname.endsWith('/v2/video_generation') && method === 'POST') {
      recordPaidState(); state.videos++; return json({ base_resp: { status_code: 0 }, task_id: `video-${state.videos}` });
    }
    if (/\/query\/video_generation\/video-\d+$/.test(url.pathname)) return json({ task: { status: 'completed', content: { url: 'https://results.invalid/video.mp4' } } });
    assert.fail(`Unimplemented controlled request: ${method} ${url.pathname}`);
  };
  const output = async kind => { await mkdir(join(dataDir, 'outputs'), { recursive: true }); const name = `${crypto.randomUUID()}.${kind === 'image' ? 'png' : 'mp4'}`, bytes = kind === 'image' ? png : mp4; await writeFile(join(dataDir, 'outputs', name), bytes); return { name, bytes, mime: kind === 'image' ? 'image/png' : 'video/mp4', url: `/api/outputs/${name}` }; };
  const cached = async url => ({ name: url.split('/').at(-1), bytes: await readFile(join(dataDir, 'outputs', url.split('/').at(-1))), mime: url.endsWith('.png') ? 'image/png' : 'video/mp4', url });
  const mediaFiles = {
    async ready(signal) { signal?.throwIfAborted(); if (knobs.holdReady) { state.readyStarted = true; await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Controlled abort', 'AbortError')), { once: true })); } if (knobs.failReady) throw new Error('Controlled FFmpeg preflight failure'); await mkdir(join(dataDir, 'outputs'), { recursive: true }); },
    async duration() { return 4; },
    async image(asset) { return { name: `${asset.id}.png`, bytes: png, mime: 'image/png' }; },
    async video(asset) { return { name: `${asset.id}.mp4`, bytes: mp4, mime: 'video/mp4', duration: 4 }; },
    async referenceClip(asset, range) { return { name: `${asset.id}.mp4`, bytes: mp4, mime: 'video/mp4', duration: range.end - range.start }; },
    async download(address, kind) { assert.equal(new URL(address).hostname, 'results.invalid'); return output(kind); },
    readImageOutput: cached, readVideoOutput: cached,
    async normalizeClip() { return output('video'); }, async composeClips() { return output('video'); }, async finalize(value) { return value; },
  };
  const start = async () => { app = await createApp({ dataDir, providerMode: mode, stepMs: 0, taskConcurrency: 1, providerConfig: config, fetchImpl, mediaFiles }); const address = await app.listen(0); base = `http://127.0.0.1:${address.port}`; };
  await start();
  t.after(async () => { state.blockerRelease?.(); await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { method = 'GET', body, status = 200 } = {}) => { const response = await fetch(base + '/api' + path, { method, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); const value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return value; };
  if (!knobs.skipFunding) await call('/account/redeem', { method: 'POST', body: { code: 'TESTCREDIT' } });
  let referenceBytes = mp4;
  if (config.asrEnabled) {
    const target = join(dataDir, 'controlled-silent-reference.mp4');
    await promisify(execFile)(await findFfmpeg(), ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=8:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', '-f', 'mp4', target]);
    referenceBytes = await readFile(target);
  }
  const asset = async (kind, timestamp) => { const id = crypto.randomUUID(), value = { id, kind, name: kind + (kind === 'reference' ? '.mp4' : '.png'), mime: kind === 'reference' ? 'video/mp4' : 'image/png', url: `/api/assets/${id}/file`, createdAt: new Date().toISOString(), ...(kind === 'reference' ? { duration: 4 } : {}), ...(timestamp === undefined ? {} : { timestamp }) }; await writeFile(join(dataDir, 'assets', id), kind === 'reference' ? referenceBytes : png); app.store.assets.set(id, value); return value; };
  const reference = await asset('reference'), frameA = await asset('frame', 0), frameB = await asset('frame', 2);
  const project = await call('/projects', { method: 'POST', status: 201, body: { referenceId: reference.id, frameIds: [frameA.id, frameB.id], settings: { duration: 4, audio: false, resolution: '480p', ratio: '1:1' } } });
  const stored = app.store.projects.get(project.id);
  stored.analysis = { mode: 'live', summary: 'Controlled verified scenes', scenes: [frameA, frameB].map((frame, index) => ({ id: crypto.randomUUID(), start: index * 2, end: index * 2 + 2, frameId: frame.id, title: 'Controlled scene', description: 'Controlled scene', camera: 'Static', dialogue: '', replacementPrompt: 'Controlled replacement' })) };
  stored.status = 'review'; await app.store.persist();
  return {
    state, knobs, call, dataDir, projectId: project.id, get app() { return app; },
    wait: id => until(async () => { const job = await call('/jobs/' + id); return ['queued', 'running'].includes(job.status) ? undefined : job; }),
    async restart(overrides = {}, nextMode = mode) { const closing = app.close(); state.blockerRelease?.(); state.blockerRelease = undefined; await closing; mode = nextMode; config = { ...config, ...overrides }; await start(); },
    async block() { const blocking = app.queue.enqueue('controlled-local-blocker', () => new Promise(resolve => { state.blockerRelease = resolve; })); await until(() => state.blockerRelease); return () => { state.blockerRelease(); state.blockerRelease = undefined; return blocking; }; },
    async cache(count = 2, outputMode = 'live') { const current = app.store.projects.get(project.id); current.sceneOutputs = {}; for (const scene of current.analysis.scenes.slice(0, count)) { current.sceneOutputs[scene.id] = { sceneId: scene.id, mode: outputMode, fingerprint: sceneFingerprint(current, scene), imageUrl: (await output('image')).url, videoUrl: (await output('video')).url }; } await app.store.persist(); return current; },
    async generate(phase = 'all', sceneId) { return call('/projects/' + project.id + '/generate', { method: 'POST', body: { phase, ...(sceneId ? { sceneId } : {}) }, status: 202 }); },
  };
}

test('workbench billing HTTP: legacy event-only recovery reserves exactly the confirmed remaining plan',async t=>{
  const env=await fixture(t,{billingEnabled:false,failImagePollOnce:true});
  const started=await env.call('/projects/'+env.projectId+'/generate',{method:'POST',body:{},status:202});
  const failed=await env.wait(started.id);assert.equal(failed.status,'failed');assert.equal(env.state.images,1);
  const job=env.app.store.jobs.get(failed.id),entry=Object.entries(job.checkpoint.imageTasks)[0];assert(entry);
  job.events.push({time:new Date().toISOString(),progress:12,message:`分镜图片 1/2 · 上游生图任务已提交（${entry[1]}）`});
  delete job.checkpoint;delete job.tool;delete job.settings;delete job.imageCount;delete job.model;delete job.billing;
  await env.app.store.persist();
  await env.restart({commerce:{billing:{enabled:true,prices:[{tool:'workbench-generation',unit:'image',credits:1},{tool:'workbench-generation',unit:'second',credits:1}]}}});
  const quote=await env.call('/jobs/'+failed.id+'/quote',{method:'POST',body:{action:'resume'}});
  assert.equal(quote.credits,5);assert.equal(quote.requiresNewSubmissions,true);
  const release=await env.block();
  const resumed=await env.call('/jobs/'+failed.id+'/resume',{method:'POST',body:{quoteFingerprint:quote.fingerprint,confirmationFingerprint:quote.confirmationFingerprint,allowNewSubmissions:true},status:202});
  assert.equal(resumed.billing.reservedCredits,5);assert.equal(env.state.images,1);
  await env.call('/jobs/'+resumed.id+'/cancel',{method:'POST'});await release();
});

test('workbench billing HTTP: a real H3 adapter reserves a 240-second composed target without submitting queued work', async t => {
  const env = await fixture(t, { credits: 300 }), release = await env.block();
  const project = env.app.store.projects.get(env.projectId), scene = project.analysis.scenes[0];
  project.settings.duration = 240;
  project.analysis.scenes = Array.from({ length: 16 }, (_, index) => ({ ...scene, id: crypto.randomUUID(), start: index * 15, end: (index + 1) * 15 }));
  await env.app.store.persist();
  const job = await env.generate('all');
  assert.equal(job.model.protocol, 'metaso-h3'); assert.equal(job.settings.duration, 240);
  assert.equal(job.billing.reservedCredits, 256); assert.equal(env.state.calls.length, 0);
  const cancelled = await env.call('/jobs/' + job.id + '/cancel', { method: 'POST' }); assert.equal(cancelled.status, 'cancelled');
  await release();
  assert.equal((await env.call('/account/summary')).balance, 300); assert.equal(env.state.calls.length, 0);
});

test('workbench billing HTTP: queued analysis configuration drift fails without model calls and refunds the reservation', async t => {
  const analysis = { analysisKey: 'controlled-analysis-key', analysisBaseUrl: 'https://api.deepseek.com/v1', analysisModel: 'deepseek-flash' };
  for (const [name, changed, mode] of [
    ['mode', {}, 'mock'], ['key removed', { analysisKey: undefined }], ['key', { analysisKey: 'changed-analysis-key' }],
    ['model', { analysisModel: 'changed-vision' }], ['endpoint', { analysisBaseUrl: 'https://analysis.invalid/changed/v1' }],
    ['ASR enabled', { asrEnabled: true }],
  ]) await t.test(name, async child => {
    const env = await fixture(child, { config: analysis }); await env.block();
    const job = await env.call('/projects/' + env.projectId + '/analyze', { method: 'POST', status: 202 }); assert.equal(job.mode, 'live');
    assert.ok(job.billing.reservedCredits > 0); assert.equal(job.billing.pricing.kind, 'text'); await env.restart(changed, mode);
    const done = await env.wait(job.id); assert.equal(done.status, 'failed'); assert.match(done.error, /配置已改变/); assert.equal(env.state.calls.length, 0);
    const summary = await env.call('/account/summary'); assert.equal(summary.balance, 100); assert.equal(summary.reviewCredits, 0);
  });
});

test('workbench billing HTTP: ASR endpoint/key changes invalidate an existing queued analysis', async t => {
  for (const change of [{ speechBaseUrl: 'http://127.0.0.1:4199' }, { speechKey: 'changed-controlled-asr-key' }]) await t.test(Object.keys(change)[0], async child => {
    const env = await fixture(child, { config: { analysisKey: 'controlled-analysis-key', analysisBaseUrl: 'https://api.deepseek.com/v1', analysisModel: 'deepseek-flash', asrEnabled: true, speechKey: 'controlled-asr-key', speechBaseUrl: 'http://127.0.0.1:4191' } });
    await env.block(); const job = await env.call('/projects/' + env.projectId + '/analyze', { method: 'POST', status: 202 }); await env.restart(change);
    const done = await env.wait(job.id); assert.equal(done.status, 'failed'); assert.match(done.error, /配置已改变/); assert.equal(env.state.calls.length, 0); assert.equal((await env.call('/account/summary')).balance, 100);
  });
});

test('workbench billing HTTP: rotating the actual local ASR credential invalidates a queued analysis without exposing either credential', async t => {
  const env = await fixture(t, { config: { analysisKey: 'controlled-analysis-key', analysisBaseUrl: 'https://api.deepseek.com/v1', analysisModel: 'deepseek-flash', asrEnabled: true } });
  const tokenDir = join(env.dataDir, 'voice'), tokenPath = join(tokenDir, 'service-token'); await mkdir(tokenDir, { recursive: true });
  await writeFile(tokenPath, 'controlled-local-asr-credential-before', { mode: 0o600 }); await env.block();
  const job = await env.call('/projects/' + env.projectId + '/analyze', { method: 'POST', status: 202 });
  await writeFile(tokenPath, 'controlled-local-asr-credential-after', { mode: 0o600 }); await env.restart();
  const done = await env.wait(job.id); assert.equal(done.status, 'failed'); assert.match(done.error, /配置已改变/); assert.equal(env.state.calls.length, 0);
  assert.doesNotMatch(JSON.stringify(done), /controlled-local-asr-credential/); assert.equal((await env.call('/account/summary')).balance, 100);
});

test('workbench billing HTTP: local preflight and upload failures refund without claiming a paid submission', async t => {
  for (const failure of ['failReady', 'failUpload', 'invalidImageTier']) await t.test(failure, async child => {
    const env = await fixture(child, failure === 'invalidImageTier' ? { config: { storyboardImageResolution: 'invalid-test-tier' } } : { [failure]: true });
    if (failure === 'invalidImageTier') await env.cache(1);
    const done = await env.wait((await env.generate('images')).id); await until(async () => (await env.call('/account/summary')).balance === 100);
    assert.equal(done.status, 'failed'); assert.equal(env.state.images, 0); assert.equal(env.state.paidStates.length, 0);
    const latest = await env.call('/jobs/' + done.id); assert.equal(latest.billing.status, 'refunded'); assert.notEqual(latest.billingSubmission, 'unknown'); assert.equal((await env.call('/account/summary')).reviewCredits, 0);
  });
});

test('workbench billing HTTP: a paid POST is marked durably before sending, and ambiguous acceptance retains the reservation', async t => {
  const env = await fixture(t, { failSubmission: true }); const done = await env.wait((await env.generate('images')).id);
  const summary = await env.call('/account/summary'); assert.equal(done.status, 'failed'); assert.equal(env.state.images, 1); assert.deepEqual(env.state.paidStates, ['unknown']); assert.equal(summary.balance, 98); assert.equal(summary.reviewCredits, 2);
});

test('workbench billing HTTP: failure to persist the submission boundary never sends the POST and refunds', async t => {
  const env = await fixture(t), persist = env.app.store.persist.bind(env.app.store); let rejected = false;
  env.app.store.persist = () => {
    if (!rejected && [...env.app.store.jobs.values()].some(job => job.billingSubmission === 'unknown')) { rejected = true; return Promise.reject(new Error('Controlled boundary persistence failure')); }
    return persist();
  };
  const done = await env.wait((await env.generate('images')).id); assert.equal(done.status, 'failed'); assert(rejected); assert.equal(env.state.images, 0);
  await until(async () => (await env.call('/account/summary')).balance === 100); assert.equal((await env.call('/account/summary')).reviewCredits, 0);
});

test('workbench billing HTTP: clean shutdown refunds an unsubmitted running worker and retains submitted work for review', async t => {
  for (const submitted of [false, true]) await t.test(submitted ? 'accepted upstream task' : 'local preflight', async child => {
    const env = await fixture(child, submitted ? { holdImagePoll: true } : { holdReady: true });
    const job = await env.generate('images'); await until(() => submitted ? env.state.queryStarted : env.state.readyStarted); await env.restart();
    const done = await env.call('/jobs/' + job.id), summary = await env.call('/account/summary'); assert.equal(done.status, 'failed');
    assert.equal(env.state.images, submitted ? 1 : 0); assert.equal(summary.balance, submitted ? 98 : 100); assert.equal(summary.reviewCredits, submitted ? 2 : 0);
    assert.equal(done.billing.status, submitted ? 'review' : 'refunded');
  });
});

test('workbench billing HTTP: analysis also marks only its actual paid POST, never local validation', async t => {
  const env = await fixture(t, { config: { analysisKey: 'controlled-analysis-key', analysisBaseUrl: 'https://api.deepseek.com/v1', analysisModel: 'deepseek-flash' } });
  const done = await env.wait((await env.call('/projects/' + env.projectId + '/analyze', { method: 'POST', status: 202 })).id);
  assert.equal(done.status, 'succeeded'); assert.equal(env.state.analysis, 1); assert.deepEqual(env.state.paidStates, ['unknown']); assert.equal(done.billing.status, 'settled'); assert.ok([0.14, 0.28].includes(done.billing.actualCredits)); assert.equal((await env.call('/account/summary')).reviewCredits, 0);
});

test('workbench billing HTTP: cancellation during reservation validation remains cancelled and never starts analysis', async t => {
  const env = await fixture(t, { config: { analysisKey: 'controlled-analysis-key', analysisBaseUrl: 'https://api.deepseek.com/v1', analysisModel: 'deepseek-flash' } });
  const releaseBlock = await env.block(), job = await env.call('/projects/' + env.projectId + '/analyze', { method: 'POST', status: 202 });
  for (const item of env.app.store.maps.records.values()) if (item.type === 'commerce-ledger' && item.data.units > 0) item.data.expiresAt = new Date(Date.now() - 1).toISOString();
  const persist = env.app.store.persist.bind(env.app.store); let paused = false, releasePersist;
  env.app.store.persist = async () => { if (!paused && [...env.app.store.maps.records.values()].some(item => item.type === 'commerce-ledger' && item.data.entryType === 'expire')) { paused = true; await new Promise(resolve => { releasePersist = resolve; }); } return persist(); };
  t.after(() => releasePersist?.()); await releaseBlock(); await until(() => paused);
  const cancelling = env.call('/jobs/' + job.id + '/cancel', { method: 'POST' }); await until(() => env.app.store.jobs.get(job.id).status === 'cancelled'); releasePersist();
  const response = await cancelling; assert.equal(response.status, 'cancelled'); await delay(10);
  const done = await env.call('/jobs/' + job.id); assert.equal(done.status, 'cancelled'); assert.equal(env.state.calls.length, 0); assert(!done.events.some(item => item.message === '开始分析视频'));
});

test('workbench billing HTTP: fully reusable scenes cost zero; partial reuse charges only the missing image and video seconds', async t => {
  for (const [cached, expectedImages, expectedSeconds, credits] of [[2, 0, 0, 0], [1, 1, 2, 3]]) await t.test(String(cached), async child => {
    const env = await fixture(child); await env.cache(cached); const job = await env.generate('all');
    assert.equal(job.imageCount, expectedImages); assert.equal(job.settings.duration, expectedSeconds);
    const done = await env.wait(job.id); assert.equal(done.status, 'succeeded', done.error); await until(async () => (await env.call('/account/summary')).reservedCredits === 0);
    assert.equal(env.state.images, expectedImages); assert.equal(env.state.videos, expectedSeconds ? 1 : 0); assert.equal((await env.call('/account/summary')).balance, 100 - credits);
  });
});

test('workbench billing HTTP: missing or zero prices reject every new paid stage before any provider request', async t => {
  const tool = 'workbench-generation';
  for (const [label, prices, phase] of [
    ['zero task price', [{ tool, unit: 'task', credits: 0 }], 'all'],
    ['video stage with image price only', [{ tool, unit: 'image', credits: 1 }], 'videos'],
    ['mixed stages without video price', [{ tool, unit: 'image', credits: 1 }], 'all'],
    ['mixed stages without image price', [{ tool, unit: 'second', credits: 1 }], 'all'],
  ]) await t.test(label, async child => {
    const env = await fixture(child, { prices });
    const project = phase === 'videos' ? await env.cache(2) : undefined;
    const rejected = await env.call('/projects/' + env.projectId + '/generate', { method: 'POST', body: { phase, ...(project ? { sceneId: project.analysis.scenes[0].id } : {}) }, status: 503 });
    assert.equal(rejected.code, 'CREDIT_PRICE_NOT_CONFIGURED'); assert.deepEqual(env.state.calls, []);
    assert.equal((await env.call('/account/summary')).balance, 100); assert.deepEqual(await env.call('/account/credit-reservations'), []);
  });
});

test('workbench billing HTTP: a positive verified flat task price covers image and video stages once', async t => {
  const env = await fixture(t, { prices: [{ tool: 'workbench-generation', unit: 'task', credits: 7 }] });
  const job = await env.generate('all'), done = await env.wait(job.id);
  assert.equal(done.status, 'succeeded', done.error); assert.equal(env.state.images, 2); assert.equal(env.state.videos, 2);
  assert.equal((await env.call('/account/summary')).balance, 93); assert.equal(done.billing.actualCredits, 7);
});

test('workbench billing HTTP: an explicit scene redo remains billable; mock outputs are never treated as live reusable media', async t => {
  for (const [outputMode, phase, images, seconds] of [['live', 'images', 1, 0], ['live', 'videos', 0, 2], ['mock', 'images', 2, 0]]) await t.test(outputMode + ' ' + phase, async child => {
    const env = await fixture(child), project = await env.cache(2, outputMode);
    if (outputMode === 'mock') {
      const before = (await env.call('/jobs')).length;
      const rejected = await env.call('/projects/' + project.id + '/generate', { method: 'POST', body: { phase }, status: 409 });
      assert.equal(rejected.code, 'SIMULATED_RECORD_UNAVAILABLE'); assert.equal((await env.call('/jobs')).length, before); assert.equal(env.state.images, 0); assert.equal(env.state.videos, 0); return;
    }
    const job = await env.generate(phase, outputMode === 'live' ? project.analysis.scenes[0].id : undefined);
    assert.equal(job.imageCount, images); assert.equal(job.settings.duration, seconds);
    const done = await env.wait(job.id); assert.equal(done.status, 'succeeded', done.error); assert.equal(env.state.images, images); assert.equal(env.state.videos, seconds ? 1 : 0);
  });
});

test('workbench billing HTTP: historical query-only recovery cannot create a first reservation after billing is enabled', async t => {
  const env = await fixture(t, { billingEnabled: false, failImagePollOnce: true }); await env.cache(1);
  const failed = await env.wait((await env.generate('images')).id); assert.equal(failed.status, 'failed'); assert.equal(env.state.images, 1); assert.equal(failed.billing, undefined);
  const changed = { billing: { enabled: true, prices: [{ tool: 'workbench-generation', unit: 'image', credits: 1 }] }, redeemCodes: [] };
  await env.restart({ commerce: changed });
  await env.call('/jobs/' + failed.id + '/resume', { method: 'POST', status: 202 }); const done = await env.wait(failed.id);
  assert.equal(done.status, 'succeeded', done.error); assert.equal(done.billing, undefined); assert.equal(done.imageCount, 0); assert.equal(done.settings.duration, 0); assert.equal(env.state.images, 1); assert.equal((await env.call('/account/summary')).balance, 100);
});

test('workbench billing HTTP: a historical exempt partial task needs a funded reservation for new submissions and never charges the known task again', async t => {
  const env = await fixture(t, { billingEnabled: false, failImagePollOnce: true, skipFunding: true });
  const failed = await env.wait((await env.generate('images')).id); assert.equal(failed.status, 'failed'); assert.equal(env.state.images, 1);
  assert.equal(Object.keys(failed.checkpoint.staged.imageTasks).length, 1); assert.equal(failed.billing, undefined);
  const historical = env.app.store.jobs.get(failed.id);
  historical.billing = { taskId: historical.id, status: 'exempt', quotedCredits: 0, reservedCredits: 0, actualCredits: 0, reason: 'billing_disabled' }; await env.app.store.persist();
  await env.restart({ commerce: { billing: { enabled: true, prices: [{ tool: 'workbench-generation', unit: 'image', credits: 1 }] }, redeemCodes: [{ id: 'controlled-credit', codeHash: createHash('sha256').update('TESTCREDIT').digest('hex'), credits: 2, days: 1 }] } });
  const quote = await env.call('/jobs/' + failed.id + '/quote', { method: 'POST', body: { action: 'resume' } }); assert.equal(quote.credits, 1);
  const denied = await env.call('/jobs/' + failed.id + '/resume', { method: 'POST', status: 402 }); assert.equal(denied.code, 'INSUFFICIENT_CREDITS');
  assert.equal(env.state.images, 1); assert.deepEqual(await env.call('/account/credit-reservations'), []);
  await env.call('/account/redeem', { method: 'POST', body: { code: 'TESTCREDIT' } });
  const resumed = await env.call('/jobs/' + failed.id + '/resume', { method: 'POST', status: 202 });
  assert.equal(resumed.imageCount, 1); assert.equal(resumed.billing.reservedCredits, 1);
  const done = await env.wait(failed.id); assert.equal(done.status, 'succeeded', done.error); assert.equal(env.state.images, 2);
  assert.equal(env.state.calls.filter(item => item.path.endsWith('/images/generations/image-1') && item.method === 'GET').length, 2);
  await until(async () => (await env.call('/account/summary')).reservedCredits === 0);
  assert.equal((await env.call('/account/summary')).balance, 1);
});
