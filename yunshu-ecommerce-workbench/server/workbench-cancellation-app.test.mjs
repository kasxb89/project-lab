import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createHash } from 'node:crypto';
import { lstat, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from './app.mjs';
import { ownedTestScratch } from './testing/owned-task-scratch.mjs';
import { currentOwner, withContext } from './tenant-context.mjs';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
test('PostgreSQL real HTTP queued role cancellation completes below one second, preserves other owners and active tasks, and persists its terminal event', { skip: !process.env.WORKBENCH_CONTROL_APP_TEST_DATABASE_URL || !process.env.CODEX_TASK_SCRATCH }, async t => {
  const scratch = await ownedTestScratch('workbench-cancel-app-');
  const admin = new pg.Client({ connectionString: process.env.WORKBENCH_CONTROL_APP_TEST_DATABASE_URL });
  const hold = deferred(); let app, created = false, completed = 0, activeCount = 0;
  t.after(async () => {
    // Close admission first so releasing synthetic workers cannot start either
    // queued fixture. Only this test's promises and synthetic schema are touched.
    const closed = app?.queue.close(); hold.resolve(); await closed; await app?.close();
    if (created) await admin.query('DROP SCHEMA workbench_cancel_app_bridge CASCADE'); await admin.end();
    await scratch.dispose(['instance.lock', 'media-generation-leases.json'], ['assets', 'manifests']);
  });
  await admin.connect(); const info = (await admin.query('SELECT current_database() AS name,(SELECT oid FROM pg_database WHERE datname=current_database()) AS oid')).rows[0];
  assert(info.name.startsWith('codex_')); assert.equal(info.name, process.env.WORKBENCH_CONTROL_APP_TEST_DATABASE_NAME); assert.equal(Number(info.oid), Number(process.env.WORKBENCH_CONTROL_APP_TEST_DATABASE_OID));
  await admin.query('CREATE SCHEMA workbench_cancel_app_bridge'); created = true;
  const db = new URL(process.env.WORKBENCH_CONTROL_APP_TEST_DATABASE_URL); db.searchParams.set('options', '-c search_path=workbench_cancel_app_bridge');
  const hash = value => createHash('sha256').update(value).digest('hex');
  const wallet = { enabled: true, baseUrl: 'http://127.0.0.1:4181/api/yunshu-video/wallet', key: 'synthetic-cancel-wallet-control-key-32' }, roleKey = 'synthetic-cancel-role-reference-key-32';
  const channels = [{ modelId: 'happywan', channelId: 3, kind: 'video', protocol: 'happywan-videos', baseUrl: 'https://video.fixture.invalid/api/v1', model: 'happywan', apiKey: 'synthetic-model-key-not-real' }];
  const runtime = { schema: 1, source: 'ecommerce-api', revision: hash(JSON.stringify(channels)), models: ['happywan'], channels, concurrency: { schema: 1, revision: hash('workbench-concurrency:1:2:2:1'), tasks: 2, generation: 2, localMedia: 1 } };
  const unknownLease = { id: '30000000-0000-4000-8000-000000000001', kind: 'video', identity: hash('synthetic-unknown-original-provider'), ownerId: 'synthetic-prior-owner' };
  await writeFile(join(scratch.path, 'media-generation-leases.json'), JSON.stringify({ version: 1, leases: [unknownLease] }), { flag: 'wx', mode: 0o600 });
  app = await createApp({ dataDir: scratch.path, databaseUrl: db.href, providerConfig: { workbenchControlEnabled: true, roleRegistration: { mode: 'hosted-reference', serviceKey: roleKey }, commerce: { wallet, billing: { enabled: true } } }, mediaFiles: { ready: async () => assert.fail('A cancelled queued role must never prepare media'), image: async () => assert.fail('A cancelled queued role must never decode images') }, fetchImpl: async address => { assert.equal(new URL(address).pathname, '/api/yunshu-video/wallet/runtime-config', 'No provider or wallet request is allowed'); return Response.json(runtime); }, ossArtifactBridge: null });
  const { port } = await app.listen(0), base = 'http://127.0.0.1:' + port;
  const started = deferred();
  for (const id of ['active-one', 'active-two']) withContext({ ownerId: 'synthetic-active-owner' }, () => app.queue.enqueue(id, async () => { assert.equal(currentOwner(), 'synthetic-active-owner'); if (++activeCount === 2) started.resolve(); await hold.promise; completed++; }));
  await started.promise;
  const fixtures = [
    { ownerId: 'owner-role-alice', roleId: '10000000-0000-4000-8000-000000000001', imageId: '20000000-0000-4000-8000-000000000001' },
    { ownerId: 'owner-role-bob', roleId: '10000000-0000-4000-8000-000000000002', imageId: '20000000-0000-4000-8000-000000000002' },
  ];
  for (const item of fixtures) {
    const date = new Date().toISOString(); app.store.maps.assets.set(item.imageId, { id: item.imageId, ownerId: item.ownerId, kind: 'image', mime: 'image/png', name: 'synthetic.png', createdAt: date });
    app.store.maps.records.set(item.roleId, { id: item.roleId, ownerId: item.ownerId, type: 'role', title: 'Synthetic owned role', createdAt: date, updatedAt: date, data: { imageIds: [item.imageId], authorized: true, creationMethod: 'image' } });
  }
  await app.store.persist();
  const post = (path, key, body, signal) => fetch(base + path, { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  const registrations = [];
  for (const item of fixtures) {
    const response = await post('/api/internal/role-references', roleKey, { ownerId: item.ownerId, roleId: item.roleId, clientRequestId: 'synthetic-request-' + item.ownerId }); assert.equal(response.status, 202); registrations.push(await response.json());
  }
  const [alice, bob] = registrations, adminHeaders = { Authorization: 'Bearer ' + wallet.key };
  assert.deepEqual(app.queue.info(), { concurrency: 2, active: 2, queued: 2 });
  assert.equal((await post(`/api/internal/workbench/tasks/${alice.id}/cancel`, wallet.key, { ownerId: fixtures[1].ownerId })).status, 400);
  const began = performance.now(), response = await post(`/api/internal/workbench/tasks/${alice.id}/cancel`, wallet.key, {}, AbortSignal.timeout(900));
  assert.equal(response.status, 200); const result = await response.json(), elapsed = performance.now() - began; assert.ok(elapsed < 1000); t.diagnostic(`Queued cancellation HTTP response: ${elapsed.toFixed(1)} ms`);
  assert.equal(result.task.status, 'cancelled'); assert.equal(result.task.ownerId, fixtures[0].ownerId);
  assert.deepEqual(app.queue.info(), { concurrency: 2, active: 2, queued: 1 }); assert.equal(completed, 0); assert.equal(app.queue.active.has('active-one'), true); assert.equal(app.queue.active.has('active-two'), true);
  const record = app.store.maps.records.get(alice.id), task = app.store.maps.creativeJobs.get(alice.id), role = app.store.maps.records.get(fixtures[0].roleId);
  assert.equal(record.data.status, 'failed'); assert.equal(record.data.waiting, false); assert.match(record.data.error, /取消/); assert.equal(role.data.registration.status, 'failed'); assert.equal(role.data.registration.waiting, false);
  assert.equal(task.status, 'cancelled'); assert.equal(task.events.at(-1).message, task.stage); assert.match(task.stage, /取消/);
  assert.equal(app.store.maps.creativeJobs.get(bob.id).status, 'queued'); assert.equal(app.store.maps.records.get(bob.id).data.waiting, true);
  const persisted = (await admin.query('SELECT payload FROM workbench_cancel_app_bridge.resources WHERE kind=$1 AND id=$2', ['creativeJobs', alice.id])).rows[0].payload;
  const durable = typeof persisted === 'string' ? JSON.parse(persisted) : persisted; assert.equal(durable.status, 'cancelled'); assert.equal(durable.events.at(-1).message, durable.stage);
  const live = await fetch(base + '/api/internal/workbench/concurrency', { headers: adminHeaders }).then(r => r.json()); assert.equal(live.queue.active, 2); assert.equal(live.queue.queued, 1); assert.equal(live.generation.unresolved, 1);
  assert.deepEqual(JSON.parse(await readFile(join(scratch.path, 'media-generation-leases.json'), 'utf8')).leases, [unknownLease], 'cancellation must preserve uncertain upstream leases');
  const again = await post(`/api/internal/workbench/tasks/${alice.id}/cancel`, wallet.key, {}); assert.equal(again.status, 200); assert.equal(task.events.length, 1, 'repeated cancellation is idempotent');
  assert.equal(await lstat(join(scratch.path, 'workspace.sqlite')).catch(() => null), null);
});
