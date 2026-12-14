import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { productionProviderMode, assertProviderMode } from './provider-mode.mjs';
import { createProvider } from './providers/index.mjs';
import { createApp } from './app.mjs';
import { isSimulatedRecord, isSimulatedAsset, isSimulatedOutput } from './simulated-provenance.mjs';
import { createIdentity } from './identity.mjs';

test('executable configuration is live only, even in a Node test worker', () => {
  for (const value of [undefined, '', 'live']) assert.equal(productionProviderMode(value), 'live');
  for (const value of ['mock', 'simulation', 'LIVE', true, 'test-private-value']) assert.throws(() => productionProviderMode(value), error => error.code === 'PROVIDER_MODE_FORBIDDEN' && !error.message.includes('test-private-value'));
});

test('explicit mock fixture needs child-v8, non-production and real isolated OS temp path', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-provider-gate-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  assert.equal(assertProviderMode('mock', { dataDir: directory }), 'mock');
  assert.equal(assertProviderMode('mock', { dataDir: join(directory, 'not-created-yet') }), 'mock');
  for (const dataDir of [undefined, tmpdir(), resolve('.data')]) assert.throws(() => assertProviderMode('mock', { dataDir }), { code: 'PROVIDER_MODE_FORBIDDEN' });
  const link = join(directory, 'workspace-link'); await symlink(resolve('.'), link);
  assert.throws(() => assertProviderMode('mock', { dataDir: link }), { code: 'PROVIDER_MODE_FORBIDDEN' });
  const context = process.env.NODE_TEST_CONTEXT, environment = process.env.NODE_ENV;
  try {
    for (const value of [undefined, '', 'production', 'spoofed-test-worker']) {
      if (value === undefined) delete process.env.NODE_TEST_CONTEXT; else process.env.NODE_TEST_CONTEXT = value;
      assert.throws(() => assertProviderMode('mock', { dataDir: directory }), { code: 'PROVIDER_MODE_FORBIDDEN' });
    }
    process.env.NODE_TEST_CONTEXT = context; process.env.NODE_ENV = 'production';
    assert.throws(() => assertProviderMode('mock', { dataDir: directory }), { code: 'PROVIDER_MODE_FORBIDDEN' });
  } finally {
    if (context === undefined) delete process.env.NODE_TEST_CONTEXT; else process.env.NODE_TEST_CONTEXT = context;
    if (environment === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = environment;
  }
});

test('default provider is live and unavailable analysis fails before media or model work', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-provider-default-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let requests = 0;
  const provider = createProvider({ dataDir: directory, fetchImpl: () => { requests++; assert.fail('No external requests'); } });
  assert.equal(provider.info().mode, 'live'); assert.equal(provider.info().analysisMode, 'unavailable');
  assert.equal(provider.info().analysisConfigured, false);
  await assert.rejects(provider.analyze({ project: {}, assets: [] }), { code: 'ANALYSIS_NOT_CONFIGURED', status: 503 });
  assert.equal(requests, 0);
  const source = await readFile(new URL('./providers/live.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /MockProvider|stagedMock/);
});

test('production identity never configures, advertises, validates or consumes local test login', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-production-auth-gate-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = process.env.NODE_ENV, records = new Map(); let writes = 0, requests = 0;
  const store = { maps: { records }, async persist() { writes++; } };
  const config = { secret: 'controlled-production-identity-secret-at-least-32', wechat: { appId: 'wx0123456789abcdef', appSecret: '0123456789abcdef0123456789abcdef' }, localTestAccess: { id: crypto.randomUUID(), ownerId: 'local', codeHash: 'a'.repeat(64), expiresAtMs: Date.now() + 60000 } };
  const fetchImpl = () => { requests++; assert.fail('No identity network request'); };
  try {
    process.env.NODE_ENV = 'production';
    assert.throws(() => createIdentity({ store, config, fetchImpl }), /上线环境禁止配置本地测试登录/);
    const unopened = join(directory, 'never-open-store');
    await assert.rejects(createApp({ dataDir: unopened, identityConfig: config, fetchImpl, ossArtifactBridge: null }), /上线环境禁止配置本地测试登录/);
    await assert.rejects(stat(unopened), { code: 'ENOENT' });
    const realLoginOnly = createIdentity({ store, config: { secret: config.secret, wechat: config.wechat }, fetchImpl });
    assert.equal(realLoginOnly.status({ headers: {} }).wechat.configured, true);
    assert.equal(realLoginOnly.status({ headers: {} }).localTestAccess, undefined);
    process.env.NODE_ENV = 'development';
    const existingDevelopmentIdentity = createIdentity({ store, config, fetchImpl });
    process.env.NODE_ENV = 'production';
    assert.equal(existingDevelopmentIdentity.status({ headers: {} }).localTestAccess, undefined);
    const request = { headers: { host: '127.0.0.1:4174', origin: 'http://127.0.0.1:4174' }, socket: { remoteAddress: '127.0.0.1', localPort: 4174 } };
    await assert.rejects(existingDevelopmentIdentity.handle(request, { setHeader() {} }, '/api/auth/local-test/login', 'POST', { readJson: async () => ({ code: 'A'.repeat(43) }), json: () => assert.fail('No successful test login') }), { status: 404, code: 'LOCAL_TEST_ACCESS_DISABLED' });
    assert.equal(records.size, 0); assert.equal(writes, 0); assert.equal(requests, 0);
  } finally {
    if (environment === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = environment;
  }
});

test('provenance isolates explicit simulations while retaining originals and real local outputs', () => {
  const mockTask = { id: crypto.randomUUID(), mode: 'mock', result: { videoUrl: '/api/outputs/mock.mp4' } };
  const original = { id: crypto.randomUUID(), source: 'upload', mime: 'video/mp4', taskId: mockTask.id };
  const fake = { id: crypto.randomUUID(), source: 'generated', taskId: mockTask.id };
  const local = { id: crypto.randomUUID(), source: 'generated', processing: { method: 'ffmpeg-local', sourceAssetIds: [original.id] } };
  const derived = { id: crypto.randomUUID(), source: 'generated', processing: { sourceAssetIds: [fake.id] } };
  const store = { creativeJobs: new Map([[mockTask.id, mockTask]]), jobs: new Map(), projects: new Map(), assets: new Map([original, fake, local, derived].map(asset => [asset.id, asset])) };
  assert.equal(isSimulatedRecord({ mode: 'local' }), false); assert.equal(isSimulatedRecord({ mode: 'unknown' }), false);
  assert.equal(isSimulatedRecord({ mode: 'live', snapshot: { analysis: { mode: 'mock' } } }), true);
  assert.equal(isSimulatedRecord({ data: { runs: [{ mode: 'live', steps: [{ task: { mode: 'mock' } }] }] } }), true);
  assert.equal(isSimulatedRecord({ type: 'canvas', data: { mode: 'mock' } }), true);
  assert.equal(isSimulatedRecord({ mode: 'live', prompt: 'mode: mock', settings: { providerParams: { mode: 'mock' } } }), false);
  assert.equal(isSimulatedAsset(original, store), false); assert.equal(isSimulatedAsset(local, store), false);
  assert.equal(isSimulatedAsset(fake, store), true); assert.equal(isSimulatedAsset(derived, store), true);
  assert.equal(isSimulatedOutput('/api/outputs/mock.mp4', store), true);
});

test('production HTTP refuses missing analysis and isolates mock history without deleting it', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-production-http-'));
  let requests = 0;
  const app = await createApp({ dataDir, ossArtifactBridge: null, fetchImpl: () => { requests++; assert.fail('No provider calls in this test'); } });
  const base = 'http://127.0.0.1:' + (await app.listen(0)).port;
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  async function call(path, body) {
    const response = await fetch(base + '/api' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, value: await response.json() };
  }
  assert.equal((await call('/providers')).value.mode, 'live');
  const models = (await call('/models')).value;
  assert([...models.images, ...models.videos].every(model => model.executionMode !== 'mock'));
  const project = (await call('/projects', { title: 'Controlled unavailable-provider test' })).value;
  for (const [path, body] of [[`/projects/${project.id}/quote`, { kind: 'analysis' }], [`/projects/${project.id}/analyze`, {}]]) {
    const result = await call(path, body); assert.equal(result.status, 503); assert.equal(result.value.code, 'ANALYSIS_NOT_CONFIGURED');
  }
  assert.equal(app.store.jobs.size, 0);
  const date = new Date().toISOString(), taskId = crypto.randomUUID(), jobId = crypto.randomUUID(), sessionId = crypto.randomUUID(), assetId = crypto.randomUUID(), outputId = crypto.randomUUID();
  app.store.creativeJobs.set(taskId, { id: taskId, mode: 'mock', tool: 'video', status: 'failed', outputs: [], createdAt: date, updatedAt: date });
  app.store.jobs.set(jobId, { id: jobId, projectId: project.id, kind: 'generation', mode: 'mock', status: 'failed', result: { mode: 'mock', videoUrl: `/api/outputs/${outputId}.mp4` }, createdAt: date, updatedAt: date });
  app.store.records.set(sessionId, { id: sessionId, type: 'agent-session', title: 'Controlled mock history', archived: false, data: { runs: [{ id: crypto.randomUUID(), mode: 'mock', status: 'failed', steps: [] }] }, createdAt: date, updatedAt: date });
  app.store.assets.set(assetId, { id: assetId, source: 'generated', kind: 'reference', mime: 'video/mp4', taskId, name: 'Controlled historical output', createdAt: date });
  await app.store.persist();
  for (const path of [`/creative/jobs/${taskId}`, `/jobs/${jobId}`, `/agent/sessions/${sessionId}`, `/assets/${assetId}/file`, `/outputs/${outputId}.mp4`]) {
    const result = await call(path); assert.equal(result.status, 409, path); assert.equal(result.value.code, 'SIMULATED_RECORD_UNAVAILABLE');
  }
  for (const path of [`/creative/jobs/${taskId}/retry`, `/creative/jobs/${taskId}/resume`, `/jobs/${jobId}/retry`, `/jobs/${jobId}/resume`]) {
    const result = await call(path, {}); assert.equal(result.status, 409, path); assert.equal(result.value.code, 'SIMULATED_RECORD_UNAVAILABLE');
  }
  assert.deepEqual((await call('/creative/jobs')).value, []); assert.deepEqual((await call('/jobs')).value, []); assert.deepEqual((await call('/agent/sessions')).value, []); assert.deepEqual((await call('/assets')).value, []);
  assert.equal(app.store.creativeJobs.size, 1); assert.equal(app.store.jobs.size, 1); assert.equal(app.store.records.size, 1); assert.equal(app.store.assets.size, 1);
  const inspect = await call(`/assets/${assetId}/inspect-video`, {}); assert.equal(inspect.status, 409); assert.equal(inspect.value.code, 'SIMULATED_RECORD_UNAVAILABLE');
  const token = 'A'.repeat(43), shareId = crypto.randomUUID();
  app.store.records.set(shareId, { id: shareId, type: 'canvas-share', title: 'Controlled historical mock share', archived: false, createdAt: date, updatedAt: date, data: { token, visibility: 'approved', assets: [{ id: assetId, mime: 'video/mp4' }], snapshot: { title: 'Controlled share', data: { nodes: [] } } } });
  await app.store.persist();
  for (const path of [`/canvas-shares/${token}`, `/canvas-shares/${token}/assets/${assetId}/file`]) {
    const result = await call(path); assert.equal(result.status, 409); assert.equal(result.value.code, 'SIMULATED_RECORD_UNAVAILABLE');
  }
  assert.deepEqual((await call('/canvas-discover')).value, []);
  const canvas = (await call('/records/canvas', { title: 'Controlled canvas', data: { nodes: [], messages: [] } })).value;
  const beforeCanvas = structuredClone(app.store.records.get(canvas.id));
  for (const data of [{ mode: 'mock' }, { nodes: [{ id: crypto.randomUUID(), mode: 'mock' }] }, { chatSessions: [{ messages: [{ mode: 'mock', text: 'Controlled old test output' }] }] }]) {
    const post = await call('/records/canvas', { title: 'Rejected controlled canvas', data });
    assert.equal(post.status, 409); assert.equal(post.value.code, 'SIMULATED_RECORD_UNAVAILABLE');
    const response = await fetch(base + '/api/records/canvas/' + canvas.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data }) });
    assert.equal(response.status, 409); assert.equal((await response.json()).code, 'SIMULATED_RECORD_UNAVAILABLE');
    assert.deepEqual(app.store.records.get(canvas.id), beforeCanvas);
  }
  assert.equal(requests, 0);
});
