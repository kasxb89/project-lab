import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { withOwner } from './tenant-context.mjs';

const tokenA = 'speech-workspace-alice-token-000000';
const tokenB = 'speech-workspace-bob-token-00000000';
const workerToken = 'speech-internal-worker-token-tests';
const sessionConfig = { tokens: [{ ownerId: 'alice', token: tokenA }, { ownerId: 'bob', token: tokenB }], secret: 'test-session-secret-never-use-in-deployment'.repeat(2) };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const video = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(240)]);
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const gate = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
const active = value => ['queued', 'running'].includes(value.status);

// Actual PCM WAV; FFmpeg probes and converts this throughout the business tests.
function wav(seconds = 1) {
  const samples = Math.round(seconds * 24000); const output = Buffer.alloc(44 + samples * 2);
  output.write('RIFF'); output.writeUInt32LE(output.length - 8, 4); output.write('WAVE', 8); output.write('fmt ', 12); output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20); output.writeUInt16LE(1, 22); output.writeUInt32LE(24000, 24); output.writeUInt32LE(48000, 28); output.writeUInt16LE(2, 32); output.writeUInt16LE(16, 34);
  output.write('data', 36); output.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) output.writeInt16LE(Math.round(Math.sin(index * 2 * Math.PI * 220 / 24000) * 4000), 44 + index * 2);
  return output;
}
async function until(check, message = '业务测试条件未在期限内完成') {
  for (let attempt = 0; attempt < 300; attempt++) { const value = await check(); if (value) return value; await delay(10); }
  assert.fail(message);
}
async function held(wait, signal) {
  signal?.throwIfAborted();
  if (!signal) return wait.promise;
  let aborted;
  try { await Promise.race([wait.promise, new Promise((_, reject) => { aborted = () => reject(signal.reason); signal.addEventListener('abort', aborted, { once: true }); })]); }
  finally { signal.removeEventListener('abort', aborted); }
}

function fakeWorker(knobs = {}) {
  const state = { voices: new Map(), creates: [], generations: [], deletes: [], holdGeneration: undefined, holdCreate: undefined, duration: 1, ...knobs };
  const fetchImpl = async (url, options) => {
    const path = new URL(url).pathname;
    assert.equal(options.headers.Authorization, `Bearer ${workerToken}`);
    if (path === '/health') return json({ status: 'ok', provider: 'qwen-local', backend: 'test', tts: { installed: true, loaded: true }, asr: { installed: true, loaded: true }, activeOrQueued: 0 });
    if (path === '/v1/voices' && options.method === 'POST') {
      const body = JSON.parse(options.body); state.creates.push(body);
      if (state.holdCreate) await held(state.holdCreate, options.signal);
      const id = crypto.randomUUID(); const created = { id, name: body.name, provider: 'qwen-local', model: 'Qwen-test-contract', language: 'chinese', status: 'ready', referenceDuration: 4 };
      state.voices.set(id, created); return json(created);
    }
    const route = /^\/v1\/voices\/(.+)$/.exec(path);
    if (route && options.method === 'DELETE') { state.deletes.push(route[1]); state.voices.delete(route[1]); return json({ id: route[1], deleted: true }); }
    if (path === '/v1/speech') {
      const body = JSON.parse(options.body); state.generations.push(body);
      if (state.holdGeneration) await held(state.holdGeneration, options.signal);
      const bytes = state.invalidBytes ? Buffer.from('invalid WAV') : wav(state.duration);
      return json({ id: crypto.randomUUID(), voiceId: body.voiceId, provider: 'qwen-local', model: 'Qwen-test-contract', mime: 'audio/wav', sampleRate: 24000, duration: state.duration, audio: { data: bytes.toString('base64'), mime: 'audio/wav' } });
    }
    throw new Error(`Unexpected model request ${path}`);
  };
  return { state, fetchImpl };
}

async function setup(t, knobs = {}, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'reframe-speech-api-'));
  const upstream = fakeWorker(knobs);
  let closed = false;
  const app = await createApp({ dataDir, stepMs: 1, sessionConfig, taskConcurrency: 1, providerConfig: { speechProvider: 'local-http', speechKey: workerToken }, fetchImpl: upstream.fetchImpl, ...options });
  const { port } = await app.listen(0); const base = `http://127.0.0.1:${port}`;
  const close = async () => { if (!closed) { closed = true; await app.close(); } };
  t.after(async () => { for (const value of [upstream.state.holdCreate, upstream.state.holdGeneration]) value?.release(); await close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { method = 'GET', body, status = 200, token = tokenA } = {}) => {
    const response = await fetch(`${base}/api${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const payload = await response.json(); assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(payload)}`); return payload;
  };
  const upload = async (kind, { bytes = kind === 'audio' ? wav(4) : kind === 'reference' ? video : png, mime = kind === 'audio' ? 'audio/wav' : kind === 'reference' ? 'video/mp4' : 'image/png', token = tokenA, metadata = {} } = {}) => {
    const form = new FormData(); form.append('kind', kind); form.append('file', new Blob([bytes], { type: mime }), `${kind}.${kind === 'audio' ? 'wav' : kind === 'reference' ? 'mp4' : 'png'}`); form.append('metadata', JSON.stringify(metadata));
    const response = await fetch(`${base}/api/assets`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form }); const payload = await response.json(); assert.equal(response.status, 201, JSON.stringify(payload)); return payload;
  };
  const role = async ({ authorized = true, token = tokenA, audio } = {}) => {
    audio ||= await upload('audio', { token });
    return call('/records/role', { method: 'POST', token, status: 201, body: { title: '测试角色', data: { imageIds: [], audioId: audio.id, authorized } } });
  };
  const clone = record => call(`/roles/${record.id}/voice`, { method: 'POST', status: 201, body: { referenceText: '这是一段清晰的参考录音。', authorizationConfirmed: true } });
  const waitTask = (task, token = tokenA) => until(async () => { const current = await call(`/creative/jobs/${task.id}`, { token }); return active(current) ? undefined : current; });
  const analyzed = async record => {
    const reference = await upload('reference', { metadata: { duration: 6 } });
    const frames = [await upload('frame'), await upload('frame')];
    let project = await call('/projects', { method: 'POST', status: 201, body: { referenceId: reference.id, frameIds: frames.map(item => item.id), settings: { duration: 6, audio: true }, speech: { enabled: true, roleId: record.id, replaceAudio: true } } });
    // This voice-only fixture supplies a manual storyboard; no unconfigured
    // provider is allowed to fabricate a successful video analysis.
    await withOwner('alice', async () => {
      app.store.projects.get(project.id).analysis = { mode: 'manual', summary: '用户提供的口播分镜', notes: [], targetDuration: 6, scenes: frames.map((frame, index) => ({ id: crypto.randomUUID(), title: `口播镜头${index + 1}`, frameId: frame.id, start: index * 3, end: (index + 1) * 3, description: '人工确认的画面', camera: '固定镜头', dialogue: '', replacementPrompt: '使用确认素材' })) };
      await app.store.persist();
    });
    project = await call(`/projects/${project.id}`); project.analysis.scenes.forEach((scene, index) => { scene.dialogue = `这是镜头${index + 1}的口播。`; });
    return call(`/projects/${project.id}`, { method: 'PATCH', body: { analysis: project.analysis } });
  };
  return { app, dataDir, base, state: upstream.state, call, upload, role, clone, waitTask, analyzed, close };
}

test('业务声音：授权角色建立音色、复用创建请求、生成真实可播放配音素材', async t => {
  const env = await setup(t); const record = await env.role({ authorized: false });
  await env.call(`/roles/${record.id}/voice`, { method: 'POST', status: 400, body: { referenceText: '录音文字', authorizationConfirmed: true } });
  assert.equal(env.state.creates.length, 0);
  const allowed = await env.call(`/records/role/${record.id}`, { method: 'PATCH', body: { data: { ...record.data, authorized: true } } });
  await env.call(`/roles/${record.id}/voice`, { method: 'POST', status: 400, body: { referenceText: '录音文字', authorizationConfirmed: false } });
  const cloned = await env.clone(allowed); assert.equal(cloned.data.voice.provider, 'qwen-local'); assert.equal(env.state.creates.length, 1);
  const reused = await env.call(`/roles/${record.id}/voice`, { method: 'POST', body: { referenceText: '这是一段清晰的参考录音。', authorizationConfirmed: true } });
  assert.equal(reused.data.voice.id, cloned.data.voice.id); assert.equal(env.state.creates.length, 1);
  await env.call(`/roles/${record.id}/voice`, { method: 'POST', status: 409, body: { referenceText: '换一个逐字稿', authorizationConfirmed: true } });
  const task = await env.call(`/roles/${record.id}/speech`, { method: 'POST', status: 202, body: { text: '欢迎购买我们的商品。' } });
  const done = await env.waitTask(task); assert.equal(done.status, 'succeeded'); assert.equal(done.outputs.length, 1); assert.equal(done.outputs[0].ownerId, 'alice'); assert.ok(Math.abs(done.outputs[0].duration - 1) < 0.01);
  const file = await fetch(env.base + done.outputs[0].url, { headers: { Authorization: `Bearer ${tokenA}` } }); assert.equal(file.status, 200); const bytes = Buffer.from(await file.arrayBuffer()); assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
  const hidden = await fetch(env.base + done.outputs[0].url, { headers: { Authorization: `Bearer ${tokenB}` } }); assert.equal(hidden.status, 404);
});

test('业务声音：角色授权须为布尔 true，非布尔或缺失值在请求模型前拒绝', async t => {
  const env = await setup(t); const record = await env.role({ authorized: false });
  const invalid = ['true', 'false', 1, {}, [], null, undefined];
  for (const authorized of invalid) {
    const updated = await env.call(`/records/role/${record.id}`, { method: 'PATCH', body: { data: { ...record.data, authorized } } });
    await env.call(`/roles/${record.id}/voice`, { method: 'POST', status: 400, body: { referenceText: '这是一段清晰的参考录音。', authorizationConfirmed: true } });
    assert.equal(env.state.creates.length, 0); assert.equal(updated.data.voice, undefined);
  }
  const allowed = await env.call(`/records/role/${record.id}`, { method: 'PATCH', body: { data: { ...record.data, authorized: true } } });
  const cloned = await env.clone(allowed); assert.equal(env.state.creates.length, 1);
  const project = await env.analyzed(cloned);
  for (const authorized of invalid) {
    await env.call(`/records/role/${record.id}`, { method: 'PATCH', body: { data: { ...cloned.data, authorized } } });
    await env.call(`/roles/${record.id}/speech`, { method: 'POST', status: 400, body: { text: '未确认授权不能生成配音' } });
    await env.call(`/projects/${project.id}/speech`, { method: 'POST', status: 400, body: {} });
    assert.equal(env.state.generations.length, 0); assert.equal(env.state.creates.length, 1);
  }
  assert.equal((await env.call('/creative/jobs')).length, 0);
  await env.call(`/records/role/${record.id}`, { method: 'PATCH', body: { data: { ...cloned.data, authorized: true } } });
  const task = await env.call(`/roles/${record.id}/speech`, { method: 'POST', status: 202, body: { text: '明确确认授权后才生成配音' } });
  assert.equal((await env.waitTask(task)).status, 'succeeded'); assert.equal(env.state.generations.length, 1);
});

test('项目声音：逐镜生成、缓存复用、对白修改仅重生成失效镜头、删除音色清缓存', async t => {
  const env = await setup(t); const record = await env.clone(await env.role()); const project = await env.analyzed(record);
  const task = await env.call(`/projects/${project.id}/speech`, { method: 'POST', body: {}, status: 202 }); const first = await env.waitTask(task); assert.equal(first.status, 'succeeded'); assert.equal(env.state.generations.length, 2);
  let saved = await env.call(`/projects/${project.id}`); assert.equal(Object.keys(saved.voiceovers).length, 2); const original = structuredClone(saved.voiceovers);
  const repeat = await env.waitTask(await env.call(`/projects/${project.id}/speech`, { method: 'POST', body: {}, status: 202 })); assert.equal(repeat.status, 'succeeded'); assert.equal(env.state.generations.length, 2); assert.deepEqual((await env.call(`/projects/${project.id}`)).voiceovers, original);
  saved.analysis.scenes[0].dialogue = '这是修改后的口播。'; saved = await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { analysis: saved.analysis } }); assert.equal(Object.keys(saved.voiceovers).length, 1);
  assert.equal((await env.waitTask(await env.call(`/projects/${project.id}/speech`, { method: 'POST', body: {}, status: 202 }))).status, 'succeeded'); assert.equal(env.state.generations.length, 3);
  saved = await env.call(`/projects/${project.id}`); assert.notEqual(saved.voiceovers[saved.analysis.scenes[0].id].assetId, original[saved.analysis.scenes[0].id].assetId); assert.deepEqual(saved.voiceovers[saved.analysis.scenes[1].id], original[saved.analysis.scenes[1].id]);
  const deleted = await env.call(`/roles/${record.id}/voice`, { method: 'DELETE' }); assert.equal(deleted.data.voice, undefined); assert.deepEqual(env.state.deletes, [record.data.voice.id]);
  saved = await env.call(`/projects/${project.id}`); assert.equal(saved.voiceovers, undefined); assert.equal(saved.result, undefined);
  await env.call(`/roles/${record.id}/speech`, { method: 'POST', status: 400, body: { text: '还不能生成' } });
});

test('业务声音：正在生成时去重、禁止删除、取消后重试和队列关闭不死锁', async t => {
  const env = await setup(t, { holdGeneration: gate() }); const record = await env.clone(await env.role());
  const task = await env.call(`/roles/${record.id}/speech`, { method: 'POST', status: 202, body: { text: '正在生成的口播' } }); await until(() => env.state.generations.length === 1);
  const duplicate = await env.call(`/roles/${record.id}/speech`, { method: 'POST', status: 202, body: { text: '正在生成的口播' } }); assert.equal(duplicate.id, task.id);
  await env.call(`/roles/${record.id}/voice`, { method: 'DELETE', status: 409 });
  assert.equal((await env.call(`/creative/jobs/${task.id}/cancel`, { method: 'POST' })).status, 'cancelled'); await until(() => env.app.queue.info().active === 0);
  const retry = await env.call(`/creative/jobs/${task.id}/retry`, { method: 'POST', status: 202 }); await until(() => env.state.generations.length === 2); assert.notEqual(retry.id, task.id);
  const queued = await env.call(`/roles/${record.id}/speech`, { method: 'POST', status: 202, body: { text: '等待执行的另一段口播' } }); assert.equal(queued.status, 'queued');
  await Promise.race([env.close(), delay(2000).then(() => assert.fail('关闭服务时声音队列发生死锁'))]); assert.equal(env.state.generations.length, 2);
});

test('业务声音：创建音色并发锁避免重复克隆请求', async t => {
  const env = await setup(t, { holdCreate: gate() }); const record = await env.role();
  const first = env.clone(record); await until(() => env.state.creates.length === 1);
  await env.call(`/roles/${record.id}/voice`, { method: 'POST', status: 409, body: { referenceText: '这是一段清晰的参考录音。', authorizationConfirmed: true } });
  env.state.holdCreate.release(); assert.ok((await first).data.voice.id); assert.equal(env.state.creates.length, 1);
});

test('业务声音：跨工作区不能读取、操作、借用角色音色或伪造voice字段', async t => {
  const env = await setup(t); const record = await env.clone(await env.role());
  await env.call(`/records/role/${record.id}`, { token: tokenB, status: 404 });
  await env.call(`/roles/${record.id}/speech`, { token: tokenB, method: 'POST', status: 404, body: { text: '借用别人的声音' } });
  await env.call(`/roles/${record.id}/voice`, { token: tokenB, method: 'DELETE', status: 404 });
  await env.call('/records/role', { token: tokenB, method: 'POST', status: 400, body: { title: '伪造音色', data: { authorized: true, voice: record.data.voice } } });
  const own = await env.role({ token: tokenB }); await env.call(`/records/role/${own.id}`, { token: tokenB, method: 'PATCH', status: 400, body: { data: { ...own.data, voice: record.data.voice } } });
  await env.call('/projects', { token: tokenB, method: 'POST', status: 400, body: { speech: { enabled: true, roleId: record.id, replaceAudio: true } } });
  assert.equal(env.state.generations.length, 0); assert.equal(env.state.deletes.length, 0);
});

test('业务声音：真实录音时长、空白及过长口播预检，错误音频不能保存', async t => {
  const env = await setup(t, { invalidBytes: true }); const short = await env.role({ audio: await env.upload('audio', { bytes: wav(2), metadata: { duration: 10 } }) });
  await env.call(`/roles/${short.id}/voice`, { method: 'POST', status: 400, body: { referenceText: '假时长不能绕过验证', authorizationConfirmed: true } }); assert.equal(env.state.creates.length, 0);
  const record = await env.clone(await env.role());
  await env.call(`/roles/${record.id}/speech`, { method: 'POST', status: 400, body: { text: ' ' } }); await env.call(`/roles/${record.id}/speech`, { method: 'POST', status: 400, body: { text: '字'.repeat(1001) } });
  const failed = await env.waitTask(await env.call(`/roles/${record.id}/speech`, { method: 'POST', status: 202, body: { text: '返回坏音频' } })); assert.equal(failed.status, 'failed'); assert.equal(failed.outputs.length, 0);
});

test('业务声音：过长参考逐字稿和无效语言在请求模型前返回400', async t => {
  const env = await setup(t); const record = await env.role();
  await env.call(`/roles/${record.id}/voice`, { method: 'POST', status: 400, body: { referenceText: '字'.repeat(2001), authorizationConfirmed: true } });
  assert.equal(env.state.creates.length, 0);
  const cloned = await env.clone(record);
  await env.call(`/roles/${cloned.id}/speech`, { method: 'POST', status: 400, body: { text: '无效语言不能提交到模型', language: 'Panda' } });
  assert.equal(env.state.generations.length, 0);
});

test('项目声音：语言改变使全部旧配音失效，同语言再次生成复用缓存', async t => {
  const env = await setup(t); const record = await env.clone(await env.role()); const project = await env.analyzed(record);
  assert.equal((await env.waitTask(await env.call(`/projects/${project.id}/speech`, { method: 'POST', status: 202, body: { language: 'Chinese' } }))).status, 'succeeded');
  assert.equal(env.state.generations.length, 2);
  assert.equal((await env.waitTask(await env.call(`/projects/${project.id}/speech`, { method: 'POST', status: 202, body: { language: 'English' } }))).status, 'succeeded');
  assert.equal(env.state.generations.length, 4);
  const english = await env.call(`/projects/${project.id}`); assert.ok(Object.values(english.voiceovers).every(value => value.language === 'English'));
  assert.equal((await env.waitTask(await env.call(`/projects/${project.id}/speech`, { method: 'POST', status: 202, body: { language: 'English' } }))).status, 'succeeded');
  assert.equal(env.state.generations.length, 4);
  assert.equal((await env.waitTask(await env.call(`/projects/${project.id}/speech`, { method: 'POST', status: 202, body: { language: 'Chinese' } }))).status, 'succeeded');
  assert.equal(env.state.generations.length, 6);
});

test('项目声音：适度超时长配音真实调速，严重超长明确失败并保留已生成镜头', async t => {
  const env = await setup(t, { duration: 3.3 }); const record = await env.clone(await env.role()); const project = await env.analyzed(record);
  const first = await env.waitTask(await env.call(`/projects/${project.id}/speech`, { method: 'POST', status: 202, body: {} })); assert.equal(first.status, 'succeeded'); first.outputs.forEach(output => assert.ok(output.duration <= 3.03));
  const saved = await env.call(`/projects/${project.id}`); saved.analysis.scenes[0].dialogue = '口播改成长句'; await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { analysis: saved.analysis } }); env.state.duration = 5;
  const failed = await env.waitTask(await env.call(`/projects/${project.id}/speech`, { method: 'POST', status: 202, body: {} })); assert.equal(failed.status, 'failed'); assert.match(failed.error, /缩短口播|延长镜头/); assert.equal(failed.outputs.length, 0);
  assert.equal(Object.keys((await env.call(`/projects/${project.id}`)).voiceovers).length, 1);
});
