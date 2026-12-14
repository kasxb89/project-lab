import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';

// Model calls and media processing are controlled doubles. Only the public
// business API may change roles/projects/voices after an explicit manual
// storyboard fixture is seeded; no unconfigured analysis may invent one.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(180)]);
const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
function wav() {
  const bytes = Buffer.alloc(44 + 4 * 24000 * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVE', 8);
  bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(24000, 24); bytes.writeUInt32LE(48000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let offset = 44; offset < bytes.length; offset += 2) bytes.writeInt16LE(Math.round(4000 * Math.sin((offset - 44) / 2 * 2 * Math.PI * 220 / 24000)), offset);
  return bytes;
}
async function eventually(check) {
  for (let index = 0; index < 300; index++) { const value = await check(); if (value) return value; await delay(10); }
  assert.fail('角色授权业务任务未在测试期限内完成');
}
async function setup(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'reframe-role-job-authorization-'));
  const state = { modelPosts: [], speechPosts: [], uploads: 0 };
  const releases = [];
  const fetchImpl = async (address, options = {}) => {
    const url = new URL(String(address)); const method = options.method || 'GET';
    options.signal?.throwIfAborted();
    assert.ok(['127.0.0.1', 'image.invalid', 'video.invalid'].includes(url.hostname), '假上游之外的网络请求禁止发送');
    if (url.hostname === '127.0.0.1' && url.pathname === '/v1/voices' && method === 'POST') {
      const body = JSON.parse(options.body);
      return json({ id: crypto.randomUUID(), name: body.name, provider: 'qwen-local', model: 'test-voice-model', language: 'chinese', status: 'ready', referenceDuration: 4 });
    }
    if (url.hostname === '127.0.0.1' && url.pathname === '/v1/speech' && method === 'POST') {
      state.speechPosts.push(JSON.parse(options.body));
      assert.fail('这些用例不应生成配音');
    }
    if (url.hostname === 'image.invalid' && url.pathname === '/v1/uploads/images' && method === 'POST') {
      state.uploads++; return json({ success: true, data: { url: `https://uploads.invalid/fixture-${state.uploads}.png` } });
    }
    if (url.hostname === 'image.invalid' && url.pathname === '/v1/images/generations' && method === 'POST') {
      state.modelPosts.push(JSON.parse(options.body)); return json({ id: `image-${state.modelPosts.length}`, status: 'queued' });
    }
    if (url.hostname === 'image.invalid' && /^\/v1\/images\/generations\/image-\d+$/.test(url.pathname) && method === 'GET') {
      return json({ status: 'completed', result: { data: [{ url: 'https://results.invalid/fixture.png' }] } });
    }
    assert.fail(`未预期的模型调用 ${method} ${url.pathname}`);
  };
  const mediaFiles = {
    async ready(signal) { signal?.throwIfAborted(); await mkdir(join(dataDir, 'outputs'), { recursive: true }); },
    async duration() { return 4; },
    async converted(asset) { return readFile(join(dataDir, 'assets', asset.id)); },
    async image(asset, signal) { signal?.throwIfAborted(); return { name: asset.id + '.png', bytes: await readFile(join(dataDir, 'assets', asset.id)), mime: 'image/png' }; },
    async download(address, kind, signal) {
      signal?.throwIfAborted(); assert.equal(address, 'https://results.invalid/fixture.png'); assert.equal(kind, 'image');
      const name = crypto.randomUUID() + '.png'; await writeFile(join(dataDir, 'outputs', name), png);
      return { name, bytes: png, mime: 'image/png', url: '/api/outputs/' + name };
    },
  };
  const app = await createApp({ dataDir, taskConcurrency: 1, providerMode: 'live', mediaFiles, fetchImpl,
    providerConfig: { imageProvider: 'toapis', imageKey: 'fake-image-key', imageBaseUrl: 'https://image.invalid/v1', videoKey: 'fake-video-key', videoBaseUrl: 'https://video.invalid/api/minimax', analysisKey: 'controlled-unused-analysis-key', analysisBaseUrl: 'https://analysis.invalid/v1', analysisModel: 'deepseek-flash', pollMs: 1, timeoutMs: 1500, speechProvider: 'local-http', speechKey: 'fake-worker-authentication-token' } });
  const { port } = await app.listen(0); const base = `http://127.0.0.1:${port}`;
  t.after(async () => { releases.forEach(release => release()); await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { method = 'GET', body, status = 200 } = {}) => {
    const response = await fetch(base + '/api' + path, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const payload = await response.json(); assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(payload)}`); return payload;
  };
  const upload = async kind => {
    const bytes = kind === 'audio' ? wav() : kind === 'reference' ? mp4 : png;
    const mime = kind === 'audio' ? 'audio/wav' : kind === 'reference' ? 'video/mp4' : 'image/png';
    const form = new FormData(); form.append('kind', kind); form.append('file', new Blob([bytes], { type: mime }), kind + (kind === 'audio' ? '.wav' : kind === 'reference' ? '.mp4' : '.png'));
    form.append('metadata', JSON.stringify(['audio', 'reference'].includes(kind) ? { duration: 4 } : {}));
    const response = await fetch(base + '/api/assets', { method: 'POST', body: form }); assert.equal(response.status, 201); return response.json();
  };
  const wait = id => eventually(async () => { const job = await call('/jobs/' + id); return ['queued', 'running'].includes(job.status) ? undefined : job; });
  const reference = await upload('reference'); const audio = await upload('audio'); const frame = await upload('frame');
  let role = await call('/records/role', { method: 'POST', status: 201, body: { title: '授权回归测试角色', data: { authorized: true, imageIds: [], audioId: audio.id } } });
  role = await call('/roles/' + role.id + '/voice', { method: 'POST', status: 201, body: { referenceText: '这是授权回归的参考录音。', authorizationConfirmed: true } });
  const project = await call('/projects', { method: 'POST', status: 201, body: {
    referenceId: reference.id, frameIds: [frame.id], roleIds: [], settings: { duration: 4, resolution: '480p', audio: true },
    // Keep roleIds empty to specifically exercise the enabled speech role guard.
    speech: { enabled: true, roleId: role.id, replaceAudio: true },
  } });
  app.store.projects.get(project.id).analysis = { mode: 'manual', summary: '用户提供的授权测试分镜', notes: [], targetDuration: 4, scenes: [{ id: crypto.randomUUID(), title: '用户镜头', frameId: frame.id, start: 0, end: 4, description: '人工确认画面', camera: '固定镜头', dialogue: '', replacementPrompt: '使用授权角色' }] };
  await app.store.persist();
  const generate = () => call('/projects/' + project.id + '/generate', { method: 'POST', status: 202, body: { phase: 'images' } });
  const revoke = () => call('/records/role/' + role.id, { method: 'PATCH', body: { data: { ...role.data, authorized: false } } });
  const archive = () => call('/records/role/' + role.id, { method: 'DELETE' });
  const holdQueue = async () => {
    let release; let entered;
    const waiting = new Promise(done => { release = done; }); const began = new Promise(done => { entered = done; });
    releases.push(release);
    const done = app.queue.enqueue('authorization-test-blocker-' + crypto.randomUUID(), async () => { entered(); await waiting; });
    await began;
    return async () => { release(); await done; };
  };
  return { app, state, call, role, project, wait, generate, revoke, archive, holdQueue };
}

test('项目只引用配音角色：授权撤销后开始生成、分析和角色配音均在模型 POST 前拒绝', async t => {
  const env = await setup(t);
  // Positive control: the configured live path really reaches the fake model.
  const baseline = await env.wait((await env.generate()).id);
  assert.equal(baseline.status, 'succeeded', baseline.error); assert.equal(env.state.modelPosts.length, 1);
  const countBefore = (await env.call('/jobs')).length;
  // Legacy or direct API records can contain truthy non-boolean values. None
  // represents the explicit boolean consent required by the current contract.
  for (const authorized of [false, 'false', 'true', 1, null]) {
    await env.call('/records/role/' + env.role.id, { method: 'PATCH', body: { data: { ...env.role.data, authorized } } });
    const rejected = await env.call('/projects/' + env.project.id + '/generate', { method: 'POST', status: 400, body: { phase: 'images' } });
    assert.match(rejected.error, /配音角色.*授权/);
    assert.equal(env.state.modelPosts.length, 1);
  }
  for (const body of [{ phase: 'images' }, { phase: 'all' }, undefined]) {
    const rejected = await env.call('/projects/' + env.project.id + '/generate', { method: 'POST', body, status: 400 });
    assert.match(rejected.error, /配音角色.*授权/);
  }
  await env.call('/projects/' + env.project.id + '/analyze', { method: 'POST', status: 400 });
  await env.call('/roles/' + env.role.id + '/speech', { method: 'POST', status: 400, body: { text: '不能使用撤销授权的声音' } });
  assert.equal((await env.call('/jobs')).length, countBefore);
  assert.equal(env.state.modelPosts.length, 1); assert.equal(env.state.speechPosts.length, 0);
});

test('角色归档后既有项目仍能查看，但不能开始模型生成或使用角色音色', async t => {
  const env = await setup(t); const archived = await env.archive(); assert.equal(archived.archived, true);
  const project = await env.call('/projects/' + env.project.id); assert.equal(project.speech.roleId, env.role.id);
  await env.call('/projects/' + env.project.id + '/generate', { method: 'POST', status: 400, body: { phase: 'images' } });
  await env.call('/roles/' + env.role.id + '/speech', { method: 'POST', status: 404, body: { text: '不能使用归档角色的声音' } });
  assert.equal(env.state.modelPosts.length, 0); assert.equal(env.state.speechPosts.length, 0); assert.equal(env.state.uploads, 0);
});

for (const change of ['revoke', 'archive']) test(`任务已排队后${change === 'revoke' ? '撤销授权' : '归档角色'}：执行前失败，恢复权限后才可重试`, async t => {
  const env = await setup(t); const release = await env.holdQueue();
  const queued = await env.generate(); assert.equal(queued.status, 'queued');
  assert.equal((await env.call('/jobs/' + queued.id)).status, 'queued');
  await env[change](); assert.equal(env.state.modelPosts.length, 0);
  await release();
  const failed = await env.wait(queued.id);
  assert.equal(failed.status, 'failed'); assert.match(failed.error, /配音角色.*授权/);
  assert.equal(failed.progress, 0); assert.equal(failed.checkpoint, undefined); assert.equal(failed.result, undefined);
  assert.equal(env.state.modelPosts.length, 0); assert.equal(env.state.speechPosts.length, 0); assert.equal(env.state.uploads, 0);
  await env.call('/jobs/' + queued.id + '/retry', { method: 'POST', status: 400 });
  await env.call('/records/role/' + env.role.id, { method: 'PATCH', body: { archived: false, data: { ...env.role.data, authorized: true } } });
  const retry = await env.call('/jobs/' + queued.id + '/retry', { method: 'POST', status: 202 });
  assert.equal((await env.wait(retry.id)).status, 'succeeded'); assert.equal(env.state.modelPosts.length, 1);
});
