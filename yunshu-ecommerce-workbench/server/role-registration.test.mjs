import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { readStoreSnapshot } from './store.mjs';
import { withOwner } from './tenant-context.mjs';
import { resolveRegisteredRoleReferences } from './role-registration.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(180)]);
const key = 'role-bridge-private-token-000000001', card = 'TEST-ROLE-CREDITS-CARD';
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
async function eventually(check) { for (let i = 0; i < 200; i++) { const value = await check(); if (value) return value; await delay(10); } assert.fail('角色任务未在期限内达到目标状态'); }
function wav() { const bytes = Buffer.alloc(44 + 24000 * 2 * 4); bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVE', 8); bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(24000, 24); bytes.writeUInt32LE(48000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40); return bytes; }

async function fixture(t, { configured = true, billing = false, mode = 'ready', refs = false } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-role-registration-'));
  const state = { mode, ready: mode === 'ready', posts: [], gets: [], lookup: false, blockGet: false, invalidReference: false, refs, failImage: false, duration: 4 };
  const config = {
    roleRegistration: { baseUrl: 'https://roles.invalid/bridge', apiKey: configured ? key : '', provider: '测试角色服务', pollMs: 5, timeoutMs: 1000, maxWaitMs: 5000 },
    ...(refs ? { modelRoutes: { 'seedance-2.5': { protocol: 'ark-videos', profile: 'seedance-2.5', model: 'verified-role-fixture-model', baseUrl: 'https://native-role.invalid/api/v3', apiKey: 'private-native-role-key' } } } : {}),
    commerce: { billing: { enabled: billing, prices: [{ tool: 'role-registration', modelId: 'role-service', unit: 'task', credits: 7 }], webhookSecret: 'test-role-settlement-secret-000000000000' }, redeemCodes: [{ id: 'role-credit-fixture', codeHash: createHash('sha256').update(card).digest('hex'), credits: 50, days: 30 }] },
  };
  let app, base;
  const fetchImpl = async (address, options = {}) => {
    const url = new URL(String(address)); assert.equal(url.hostname, 'roles.invalid');
    assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${config.roleRegistration.apiKey}`);
    options.signal?.throwIfAborted();
    if (options.method === 'POST') {
      assert.equal(url.pathname, '/bridge/registrations');
      assert.ok(options.body instanceof FormData);
      const manifest = JSON.parse(options.body.get('request'));
      assert.equal(new Headers(options.headers).get('Idempotency-Key'), manifest.requestId);
      state.posts.push(manifest);
      for (const item of manifest.media) {
        const file = options.body.get(item.field); assert.ok(file instanceof Blob);
        const bytes = Buffer.from(await file.arrayBuffer()); assert.equal(createHash('sha256').update(bytes).digest('hex'), item.sha256);
      }
      if (state.mode === 'unknown') throw new Error(`connection lost after accepted ${key}`);
      if (state.mode === 'reject') return response({ requestId: manifest.requestId, accepted: false, status: 'rejected', error: key }, 422);
      if (state.mode === 'malformed') return response({ requestId: manifest.requestId, id: 'registration-1', status: 'ready', providerRoleId: key });
      return readyBody(manifest);
    }
    state.gets.push(url.pathname);
    const manifest = state.posts.at(-1);
    assert.ok(manifest);
    // A confirmed upstream ID must have reached SQLite before any polling GET.
    if (!url.pathname.includes('/by-request/')) assert.equal(readStoreSnapshot(dataDir).records.find(record => record.type === 'role-registration').data.upstreamId, 'registration-1');
    if (state.blockGet) await new Promise((resolve, reject) => { if (options.signal.aborted) reject(options.signal.reason); else options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }); });
    if (url.pathname.includes('/by-request/') && !state.lookup) return response({ requestId: manifest.requestId, status: 'not_found' }, 404);
    return readyBody(manifest);
  };
  function readyBody(manifest) {
    const item = manifest.media.find(item => item.kind === 'image') || manifest.media[0];
    return response({ requestId: manifest.requestId, id: 'registration-1', status: state.mode === 'failed' ? 'failed' : state.ready ? 'ready' : 'processing', ...(state.ready ? { providerRoleId: 'private-ready-role-1', ...(state.refs ? { generationReferences: [{ protocol: 'ark-videos', assetId: state.invalidReference ? crypto.randomUUID() : item.assetId, url: 'asset://private-active-asset-1' }] } : {}) } : {}) });
  }
  const mediaFiles = {
    async ready(signal) { signal?.throwIfAborted(); await mkdir(join(dataDir, 'outputs'), { recursive: true }); },
    async image(asset, signal) { signal?.throwIfAborted(); const bytes = await readFile(join(dataDir, 'assets', asset.id)); if (state.failImage || !bytes.equals(png)) throw new Error('not an image'); return { bytes, mime: 'image/png', name: asset.id + '.png' }; },
    async duration() { return state.duration; }, async converted(asset) { return readFile(join(dataDir, 'assets', asset.id)); },
  };
  const options = { dataDir, providerMode: 'mock', stepMs: 0, providerConfig: config, fetchImpl, mediaFiles, sessionConfig: { tokens: ['alice', 'bob'].map(ownerId => ({ ownerId, token: `test-role-${ownerId}-token-at-least-24` })), secret: 'test-role-session-secret-at-least-32-characters' } };
  async function boot() { app = await createApp(options); base = 'http://127.0.0.1:' + (await app.listen(0)).port; }
  await boot();
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { method = 'GET', body, status = 200, owner = 'alice' } = {}) => {
    const result = await fetch(base + '/api' + path, { method, headers: { Authorization: `Bearer test-role-${owner}-token-at-least-24`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await result.json(); assert.equal(result.status, status, `${method} ${path}: ${JSON.stringify(data)}`); return data;
  };
  async function upload(kind = 'person', owner = 'alice') {
    const form = new FormData(); form.append('kind', kind); form.append('file', new Blob([kind === 'audio' ? wav() : kind === 'reference' ? mp4 : png], { type: kind === 'audio' ? 'audio/wav' : kind === 'reference' ? 'video/mp4' : 'image/png' }), kind === 'audio' ? 'role.wav' : kind === 'reference' ? '角色录制.mp4' : '第一张角色.png');
    const result = await fetch(base + '/api/assets', { method: 'POST', headers: { Authorization: `Bearer test-role-${owner}-token-at-least-24` }, body: form }); assert.equal(result.status, 201); return result.json();
  }
  async function role({ owner = 'alice', ...data } = {}) {
    const image = await upload('person', owner);
    return call('/records/role', { method: 'POST', owner, status: 201, body: { data: { creationMethod: 'image', imageIds: [image.id, null, '', null, null, null], authorized: true, ...data } } });
  }
  const registration = id => call('/roles/' + id + '/registration');
  const wait = (id, status, waiting) => eventually(async () => { const result = await registration(id); return result.status === status && (waiting === undefined || result.waiting === waiting) ? result : undefined; });
  const start = async (id, body = {}) => call('/roles/' + id + '/registration', { method: 'POST', status: 202, body: { clientRequestId: crypto.randomUUID(), ...body } });
  return { state, config, dataDir, call, upload, role, registration, wait, start, get app() { return app; }, async fund() { await call('/account/redeem', { method: 'POST', body: { code: card } }); }, async balance() { return (await call('/account/summary')).balance; }, async restart() { await app.close(); await boot(); } };
}

test('角色注册 HTTP：未配置明确不可用，禁止浏览器伪造ready，名称可由首图推导', async t => {
  const env = await fixture(t, { configured: false });
  const config = await env.call('/role-registration/config'); assert.equal(config.configured, false); assert.equal(config.referencePricing.referenceOnly, true);
  const role = await env.role(); assert.equal(role.title, '第一张角色');
  await env.call('/roles/' + role.id + '/registration', { method: 'POST', body: { clientRequestId: crypto.randomUUID() }, status: 503 });
  for (const data of [{ registration: { status: 'ready' } }, { generationReferences: [] }, { providerRoleId: 'forged' }, { trained: true }]) await env.call('/records/role', { method: 'POST', body: { data }, status: 400 });
  assert.equal(env.state.posts.length, 0); assert.deepEqual(await env.call('/role-registrations'), []);
});

test('角色注册 HTTP：multipart预检→持久ID→ready，原生引用只留服务端，重启后绑定仍有效', async t => {
  const env = await fixture(t, { refs: true, mode: 'processing' });
  const audio = await env.upload('audio'), role = await env.role({ audioId: audio.id });
  const key = crypto.randomUUID(); const created = await env.start(role.id, { clientRequestId: key });
  await env.wait(role.id, 'processing'); env.state.ready = true;
  const ready = await env.wait(role.id, 'ready'); assert.equal(ready.id, created.id); assert.equal(ready.generationBinding, 'native-reference'); assert.deepEqual(ready.supportedProtocols, ['ark-videos']);
  assert.equal(env.state.posts.length, 1); assert.equal(env.state.posts[0].media.length, 2); assert.equal(env.state.posts[0].authorizationConfirmed, true);
  const duplicate = await env.start(role.id, { clientRequestId: key }); assert.equal(duplicate.id, ready.id);
  const publicRole = await env.call('/records/role/' + role.id);
  const history = await env.call('/creative/jobs');
  assert.doesNotMatch(JSON.stringify([ready, publicRole, history, await env.call('/role-registrations')]), /private-active-asset|private-ready-role|registration-1|role-bridge-private-token|roles\.invalid|fingerprint/);
  const refs = withOwner('alice', () => resolveRegisteredRoleReferences(env.app.store, role.id, 'ark-videos')); assert.equal(refs[0].url, 'asset://private-active-asset-1');
  await env.call('/records/role/' + role.id, { method: 'PATCH', body: { data: { ...publicRole.data, imageIds: [] } }, status: 409 });
  await env.call('/creative/jobs/' + ready.id + '/retry', { method: 'POST', body: {}, status: 409 });
  await env.restart(); assert.equal((await env.registration(role.id)).status, 'ready'); assert.equal(env.state.posts.length, 1);
  assert.equal(withOwner('alice', () => resolveRegisteredRoleReferences(env.app.store, role.id, 'ark-videos'))[0].assetId, role.data.imageIds[0]);
  assert.throws(() => withOwner('bob', () => resolveRegisteredRoleReferences(env.app.store, role.id, 'ark-videos')), error => error.status === 404);
});

test('角色注册 HTTP：并发幂等只提交一次，取消只停等待，恢复只GET，配置漂移不接新账户', async t => {
  const env = await fixture(t, { mode: 'processing' }), role = await env.role(), clientRequestId = crypto.randomUUID();
  env.state.blockGet = true;
  const [first, second] = await Promise.all([env.start(role.id, { clientRequestId }), env.start(role.id, { clientRequestId })]); assert.equal(first.id, second.id);
  await eventually(() => env.state.gets.length > 0);
  await env.call('/roles/' + role.id + '/registration/cancel', { method: 'POST', body: {} });
  const stopped = await env.wait(role.id, 'processing', false); assert.equal(stopped.canResume, true);
  await env.restart(); env.state.blockGet = false; const gets = env.state.gets.length;
  env.config.roleRegistration.apiKey = 'changed-role-bridge-token-000000000'; await env.restart();
  await env.call('/roles/' + role.id + '/registration/resume', { method: 'POST', body: {}, status: 409 }); assert.equal(env.state.gets.length, gets);
  env.config.roleRegistration.apiKey = key; await env.restart(); env.state.ready = true;
  await env.call('/roles/' + role.id + '/registration/resume', { method: 'POST', body: {}, status: 202 }); await env.wait(role.id, 'ready'); assert.equal(env.state.posts.length, 1);
});

test('角色注册 HTTP：丢失创建响应跨重启不重发，固定requestId查单恢复真正ready', async t => {
  const env = await fixture(t, { mode: 'unknown', refs: true }), role = await env.role(), clientRequestId = crypto.randomUUID();
  const created = await env.start(role.id, { clientRequestId }); await env.wait(role.id, 'submission_unknown', false);
  await env.restart(); assert.equal(env.state.posts.length, 1); assert.equal(env.state.gets.length, 0);
  assert.equal((await env.start(role.id, { clientRequestId })).id, created.id); await env.call('/roles/' + role.id + '/registration', { method: 'POST', body: { clientRequestId: crypto.randomUUID() }, status: 409 });
  await env.call('/roles/' + role.id + '/registration/resume', { method: 'POST', body: {}, status: 202 }); await env.wait(role.id, 'submission_unknown', false);
  env.state.lookup = true; env.state.ready = true;
  await env.call('/roles/' + role.id + '/registration/resume', { method: 'POST', body: {}, status: 202 }); const ready = await env.wait(role.id, 'ready');
  assert.equal(ready.generationBinding, 'native-reference'); assert.equal(env.state.posts.length, 1); assert.ok(env.state.gets.every(path => path.includes('/by-request/')));
});

test('角色注册 HTTP：所有素材预检才POST，明确拒绝退预占，已提交失败待核账，成功仅扣配置费率', async t => {
  const env = await fixture(t, { billing: true }); await env.fund();
  const invalid = await env.role(); env.state.failImage = true;
  const quote = await env.call('/roles/' + invalid.id + '/registration/quote', { method: 'POST', body: { credits: 0 } }); assert.equal(quote.credits, 7);
  await env.start(invalid.id, { quoteFingerprint: quote.fingerprint, credits: 0 }); await env.wait(invalid.id, 'failed', false);
  assert.equal(await env.balance(), 50); assert.equal(env.state.posts.length, 0);
  env.state.failImage = false; env.state.mode = 'reject';
  const rejected = await env.role(); await env.start(rejected.id); await env.wait(rejected.id, 'failed', false); assert.equal(await env.balance(), 50);
  env.state.mode = 'failed'; env.state.ready = false;
  const failed = await env.role(); const failedTask = await env.start(failed.id); await env.wait(failed.id, 'failed', false);
  assert.equal(await env.balance(), 43); assert.equal((await env.call('/account/credit-reservations')).find(item => item.taskId === failedTask.id).status, 'review');
  env.state.mode = 'ready'; env.state.ready = true;
  const succeeded = await env.role(); const succeededTask = await env.start(succeeded.id); await env.wait(succeeded.id, 'ready', false); assert.equal(await env.balance(), 36);
  assert.equal((await env.call('/account/credit-reservations')).find(item => item.taskId === succeededTask.id).status, 'settled'); assert.equal(env.state.posts.length, 3);
});

test('角色注册 HTTP：owner、授权、素材隔离与服务端原生ref校验，拒绝伪关联', async t => {
  const env = await fixture(t, { refs: true }), role = await env.role();
  await env.call('/roles/' + role.id + '/registration', { method: 'POST', owner: 'bob', body: { clientRequestId: crypto.randomUUID() }, status: 404 });
  await env.call('/records/role', { method: 'POST', owner: 'bob', body: { data: { authorized: true, imageIds: role.data.imageIds } }, status: 400 });
  const unauthorized = await env.role({ authorized: 'true' }); await env.call('/roles/' + unauthorized.id + '/registration', { method: 'POST', body: { clientRequestId: crypto.randomUUID() }, status: 400 });
  env.state.invalidReference = true; await env.start(role.id); await env.wait(role.id, 'submission_unknown', false);
  assert.equal((await env.registration(role.id)).generationBinding, 'images-only');
  await env.call('/roles/' + role.id + '/registration', { owner: 'bob', status: 404 }); assert.deepEqual(await env.call('/role-registrations', { owner: 'bob' }), []);
  await env.call('/records/role-registration', { status: 400 }); assert.equal(env.state.posts.length, 1);
});

test('角色注册 HTTP：预占保存失败无孤儿注册/任务/扣款；POST边界落盘失败也不发送', async t => {
  const env = await fixture(t, { billing: true }); await env.fund(); const role = await env.role();
  const persist = env.app.store.persist.bind(env.app.store); let once = false;
  env.app.store.persist = () => { if (!once) { once = true; return Promise.reject(new Error('controlled reserve persistence failure')); } return persist(); };
  await env.call('/roles/' + role.id + '/registration', { method: 'POST', body: { clientRequestId: crypto.randomUUID() }, status: 500 });
  assert.equal(await env.balance(), 50); assert.deepEqual(await env.call('/role-registrations'), []); assert.equal(env.state.posts.length, 0);
  assert.deepEqual(await env.call('/creative/jobs'), []);
  let boundaryFailed = false;
  env.app.store.persist = () => { if (!boundaryFailed && [...env.app.store.maps.creativeJobs.values()].some(task => task.billingSubmission === 'unknown')) { boundaryFailed = true; return Promise.reject(new Error('controlled unknown boundary persistence failure')); } return persist(); };
  await env.start(role.id); await env.wait(role.id, 'failed', false); assert.equal(boundaryFailed, true); assert.equal(env.state.posts.length, 0); assert.equal(await env.balance(), 50);
});

test('角色注册 HTTP：启动恢复原ID只GET，旧未预占queued和旧配置都不能首次提交', async t => {
  const env = await fixture(t, { billing: true, mode: 'processing' }); await env.fund(); const role = await env.role(); env.state.blockGet = true;
  await env.start(role.id); await eventually(() => env.state.gets.length > 0); await env.restart();
  await eventually(() => env.state.gets.length > 1); assert.equal(env.state.posts.length, 1); assert.equal(await env.balance(), 43);
  env.state.blockGet = false; env.state.ready = true;
  await env.call('/roles/' + role.id + '/registration/cancel', { method: 'POST', body: {} }); await env.wait(role.id, 'processing', false);
  await env.call('/roles/' + role.id + '/registration/resume', { method: 'POST', body: {}, status: 202 }); await env.wait(role.id, 'ready'); assert.equal(await env.balance(), 43);
  // Seed a durable never-claimed intent. Enabling billing on such legacy work
  // must reject it rather than silently creating its first hold at restart.
  const local = await env.role(); const original = readStoreSnapshot(env.dataDir).records.find(record => record.type === 'role-registration');
  await withOwner('alice', async () => {
    const id = crypto.randomUUID(), record = { ...structuredClone(original), id, data: { ...structuredClone(original.data), roleId: local.id, clientRequestId: crypto.randomUUID(), channelRequestId: crypto.randomUUID(), input: { ...local.data, imageIds: local.data.imageIds.map(id => id || null), audioId: null, sourceVideoId: null }, status: 'registering', waiting: true, postStarted: false } };
    delete record.data.upstreamId; delete record.data.providerRoleId; delete record.data.generationReferences;
    env.app.store.records.set(id, record); env.app.store.creativeJobs.set(id, { id, tool: 'role-registration', settings: { modelId: 'role-service' }, status: 'queued', mode: 'live', billingSubmission: 'none', outputs: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), metadata: { roleId: local.id } }); await env.app.store.persist();
  });
  await env.restart(); const failed = await env.wait(local.id, 'failed', false); assert.match(failed.error, /预占/); assert.equal(env.state.posts.length, 1); assert.equal(await env.balance(), 43);
});

test('角色注册 HTTP：预占持久化期间取消无死锁，既不发送也不遗留预占', async t => {
  const env = await fixture(t, { billing: true }); await env.fund(); const role = await env.role();
  const persist = env.app.store.persist.bind(env.app.store); let release, entered;
  const gate = new Promise(resolve => { release = resolve; }), reached = new Promise(resolve => { entered = resolve; });
  let gated = false;
  env.app.store.persist = async () => {
    if (!gated && [...env.app.store.maps.records.values()].some(record => record.type === 'role-registration')) { gated = true; entered(); await gate; }
    return persist();
  };
  t.after(() => release());
  const started = env.start(role.id); await reached;
  const cancelled = await env.call('/roles/' + role.id + '/registration/cancel', { method: 'POST', body: {} }); assert.equal(cancelled.status, 'failed');
  release(); await started; await env.wait(role.id, 'failed', false); await eventually(async () => await env.balance() === 50);
  assert.equal(env.state.posts.length, 0); assert.equal((await env.call('/account/credit-reservations'))[0].status, 'refunded');
});

test('角色注册 HTTP：六槽顺序和实际视频/录音时长，后项失败时零创建POST', async t => {
  const env = await fixture(t), images = await Promise.all(Array.from({ length: 6 }, () => env.upload()));
  const role = await env.call('/records/role', { method: 'POST', status: 201, body: { data: { imageIds: images.map(image => image.id), authorized: true } } });
  await env.start(role.id); await env.wait(role.id, 'ready');
  assert.deepEqual(env.state.posts[0].media.map(item => [item.field, item.slot, item.assetId]), images.map((image, index) => [`image_${index}`, index, image.id]));
  const audio = await env.upload('audio'), invalid = await env.role({ audioId: audio.id }); env.state.duration = 31;
  await env.start(invalid.id); const failed = await env.wait(invalid.id, 'failed'); assert.match(failed.error, /1–30/); assert.equal(env.state.posts.length, 1);
  const video = await env.upload('reference'); env.state.duration = 4;
  const recorded = await env.call('/records/role', { method: 'POST', status: 201, body: { data: { creationMethod: 'camera', sourceVideoId: video.id, imageIds: [], authorized: true } } });
  await env.start(recorded.id); await env.wait(recorded.id, 'ready');
  assert.equal(env.state.posts[1].creationMethod, 'camera'); assert.equal(env.state.posts[1].media[0].field, 'source_video'); assert.equal(env.state.posts[1].media[0].duration, 4);
  const badImage = await env.upload(), badRole = await env.role({ imageIds: [images[0].id, badImage.id] });
  await writeFile(join(env.dataDir, 'assets', badImage.id), Buffer.from('not a real image'));
  await env.start(badRole.id); await env.wait(badRole.id, 'failed'); assert.equal(env.state.posts.length, 2);
});

test('角色注册 HTTP：未知提交保留预占，坏ready凭据不透传，配置费率缺失与报价改变均在POST前拒绝', async t => {
  const env = await fixture(t, { billing: true, mode: 'malformed' }); await env.fund(); const role = await env.role();
  await env.start(role.id); const unknown = await env.wait(role.id, 'submission_unknown', false);
  assert.doesNotMatch(JSON.stringify(unknown), /private-token/); assert.equal(await env.balance(), 43);
  assert.equal((await env.call('/account/credit-reservations'))[0].status, 'review');
  const fresh = await env.role(); await env.call('/roles/' + fresh.id + '/registration', { method: 'POST', body: { clientRequestId: crypto.randomUUID(), quoteFingerprint: 'stale-quote' }, status: 409 }); assert.equal(env.state.posts.length, 1);
  env.config.commerce.billing.prices = []; await env.restart();
  await env.call('/roles/' + fresh.id + '/registration/quote', { method: 'POST', body: {}, status: 503 });
  await env.call('/roles/' + fresh.id + '/registration', { method: 'POST', body: { clientRequestId: crypto.randomUUID() }, status: 503 }); assert.equal(env.state.posts.length, 1);
});

test('角色注册 HTTP：ready原生引用固定注册时的模型账户，换Key或桥接不能绑定到新账号', async t => {
  const env = await fixture(t, { refs: true }), role = await env.role(); await env.start(role.id); await env.wait(role.id, 'ready');
  const original = env.config.modelRoutes['seedance-2.5'].apiKey;
  env.config.modelRoutes['seedance-2.5'].apiKey = 'changed-native-role-account'; await env.restart();
  const stale = await env.registration(role.id); assert.equal(stale.generationBinding, 'images-only'); assert.match(stale.error, /配置已改变/);
  assert.throws(() => withOwner('alice', () => resolveRegisteredRoleReferences(env.app.store, role.id, 'ark-videos', { modelId: 'seedance-2.5' })), error => error.code === 'ROLE_REGISTRATION_MODEL_CHANGED');
  const summary = await env.call('/records/role/' + role.id); assert.equal(summary.data.registration.generationBinding, 'images-only');
  env.config.modelRoutes['seedance-2.5'].apiKey = original; await env.restart();
  assert.equal(withOwner('alice', () => resolveRegisteredRoleReferences(env.app.store, role.id, 'ark-videos', { modelId: 'seedance-2.5' })).length, 1);
  env.config.roleRegistration.apiKey = 'changed-private-role-bridge'; await env.restart();
  assert.throws(() => withOwner('alice', () => resolveRegisteredRoleReferences(env.app.store, role.id, 'ark-videos', { modelId: 'seedance-2.5' })), error => error.code === 'ROLE_REGISTRATION_PROVIDER_CHANGED'); assert.equal(env.state.posts.length, 1);
});

test('角色注册 HTTP：processing后换原生账号，再收到ready也不能把旧角色重新绑定到新配置', async t => {
  const env = await fixture(t, { refs: true, mode: 'processing' }), role = await env.role(); env.state.blockGet = true;
  await env.start(role.id); await eventually(() => env.state.gets.length > 0);
  await env.call('/roles/' + role.id + '/registration/cancel', { method: 'POST', body: {} }); await env.wait(role.id, 'processing', false);
  env.config.modelRoutes['seedance-2.5'].apiKey = 'new-account-during-processing'; await env.restart(); env.state.blockGet = false; env.state.ready = true;
  await env.call('/roles/' + role.id + '/registration/resume', { method: 'POST', body: {}, status: 202 }); const ready = await env.wait(role.id, 'ready');
  assert.equal(ready.generationBinding, 'images-only'); assert.throws(() => withOwner('alice', () => resolveRegisteredRoleReferences(env.app.store, role.id, 'ark-videos', { modelId: 'seedance-2.5' })), error => error.code === 'ROLE_REGISTRATION_MODEL_CHANGED'); assert.equal(env.state.posts.length, 1);
});
