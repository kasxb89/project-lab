import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, rm, chmod, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { ownedTestScratch } from './testing/owned-task-scratch.mjs';
import { createHostedRoleRegistration, resolveHostedRoleReferences } from './hosted-role-references.mjs';
import { OwnedMap, withOwner } from './tenant-context.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const serviceKey = 'synthetic-role-reference-service-key-for-tests';
async function ready(service, roleId) {
  for (let i = 0; i < 200; i++) { const status = await service.call('/api/roles/' + roleId + '/registration'); if (status.status === 'ready' || status.status === 'failed') return status; await new Promise(resolve => setTimeout(resolve, 2)); }
  assert.fail('reference registration did not complete');
}
async function fixture(t) {
  const scratch = await ownedTestScratch('hosted-role-reference-'), dataDir = scratch.path; await mkdir(join(dataDir, 'assets')); await mkdir(join(dataDir, 'outputs'));
  const maps = Object.fromEntries(['assets', 'records', 'creativeJobs', 'projects'].map(name => [name, new Map()]));
  const store = { maps, persist: async () => {} }; for (const [name, map] of Object.entries(maps)) store[name] = new OwnedMap(map);
  const imageId = crypto.randomUUID(), roleId = crypto.randomUUID();
  store.assets.set(imageId, { id: imageId, mime: 'image/png', name: 'synthetic.png' }); await writeFile(join(dataDir, 'assets', imageId), png);
  store.records.set(roleId, { id: roleId, type: 'role', title: '合成测试角色', data: { imageIds: [imageId], authorized: true, creationMethod: 'image' }, createdAt: new Date().toISOString() });
  const config = { roleRegistration: { mode: 'hosted-reference', serviceKey }, modelRoutes: { happywan: { protocol: 'happywan-videos', model: 'happywan', baseUrl: 'https://maas.qianwenaiapi.com/api/v1', apiKey: 'synthetic-model-only-key' } } };
  const media = { async ready() {}, async image(asset) { return { bytes: await readFile(join(dataDir, 'assets', asset.id)), mime: 'image/png' }; } };
  let service;
  function boot() { service = createHostedRoleRegistration({ store, dataDir, media, provider: { info: () => ({ mode: 'live' }) }, config, queue: { enqueue: async (_, work) => work() }, readJson: async request => request.body, json: (response, body, status = 200) => { response.body = body; response.status = status; } }); }
  boot();
  t.after(async () => { await service.close(); await scratch.dispose(['assets/' + imageId, ...[...store.maps.records.values()].filter(record => record.type === 'role-registration').flatMap(record => ['role-references/' + record.id + '/' + imageId, 'role-references/' + record.id + '/manifest.json'])], ['outputs']); });
  return { store, config, roleId, imageId, dataDir,
    async call(path, method = 'GET', body) { const response = {}; assert(await service.handle({ body }, response, path, method)); return response.body; },
    async internal(path, method = 'GET', body, headers = {}) { const response = {}; assert(await service.handleInternal({ body, method, socket: { remoteAddress: '127.0.0.1' }, headers: { authorization: 'Bearer ' + serviceKey, ...headers } }, response, new URL(path, 'https://test.invalid'))); return response.body; },
    async restart() { await service.close(); boot(); },
  };
}

test('hosted role registry persists immutable cloud reference images and generates HappyWan data references', async t => withOwner('alice', async () => {
  const env = await fixture(t), clientRequestId = crypto.randomUUID();
  const config = await env.call('/api/role-registration/config'); assert.equal(config.nativeTraining, false); assert.equal(config.mode, 'hosted-reference'); assert.deepEqual(config.capabilities.referenceMedia, ['image']);
  assert.equal((await env.call('/api/roles/' + env.roleId + '/registration/quote', 'POST', {})).chargeable, false);
  const result = await env.call('/api/roles/' + env.roleId + '/registration', 'POST', { clientRequestId }); assert.equal(result.status, 'registering'); assert.equal(result.clientRequestId, clientRequestId); assert.doesNotMatch(JSON.stringify(result), /synthetic-role-reference-service-key|synthetic-model-only-key|role-references\/|sourceSha256/);
  assert.equal((await ready(env, env.roleId)).status, 'ready');
  const references = await resolveHostedRoleReferences(env.store, env.roleId, 'happywan-videos', { modelId: 'happywan' });
  assert.equal(references[0].assetId, env.imageId); assert.equal(references[0].url, 'data:image/png;base64,' + png.toString('base64'));
  const role = env.store.records.get(env.roleId); assert.equal(role.data.registration.nativeTraining, false); assert.equal(role.data.trained, undefined);
  assert.equal((await env.call('/api/roles/' + env.roleId + '/registration', 'POST', { clientRequestId })).id, result.id);
  await env.restart(); assert.equal((await resolveHostedRoleReferences(env.store, env.roleId, 'happywan-videos', { modelId: 'happywan' }))[0].url, references[0].url);
  await withOwner('bob', async () => { assert.equal(await resolveHostedRoleReferences(env.store, env.roleId, 'happywan-videos', { modelId: 'happywan' }), null); });
}));

test('hosted registry protects snapshot integrity, source authorization and explicit free model rebinding', async t => withOwner('alice', async () => {
  const env = await fixture(t);
  const result = await env.call('/api/roles/' + env.roleId + '/registration', 'POST', { clientRequestId: crypto.randomUUID() }); assert.equal((await ready(env, env.roleId)).status, 'ready');
  env.config.modelRoutes.happywan.apiKey = 'changed-synthetic-model-account'; await env.restart();
  await assert.rejects(resolveHostedRoleReferences(env.store, env.roleId, 'happywan-videos', { modelId: 'happywan' }), { code: 'ROLE_REGISTRATION_MODEL_CHANGED' });
  assert.equal((await env.call('/api/roles/' + env.roleId + '/registration', 'POST', { clientRequestId: crypto.randomUUID(), rebind: true })).id, result.id);
  assert.equal((await resolveHostedRoleReferences(env.store, env.roleId, 'happywan-videos', { modelId: 'happywan' })).length, 1);
  const path = join(env.dataDir, 'role-references', result.id, env.imageId); await chmod(path, 0o600); await writeFile(path, 'changed snapshot');
  await assert.rejects(resolveHostedRoleReferences(env.store, env.roleId, 'happywan-videos', { modelId: 'happywan' }), { code: 'ROLE_REFERENCE_INTEGRITY_FAILED' });
  env.store.records.get(env.roleId).data.authorized = false;
  await assert.rejects(resolveHostedRoleReferences(env.store, env.roleId, 'happywan-videos', { modelId: 'happywan' }), { code: 'ROLE_AUTHORIZATION_REQUIRED' });
}));

test('cloud reference S2S API needs trusted service key, explicit owner and never exposes anonymous media', async t => withOwner('alice', async () => {
  const env = await fixture(t);
  const result = await env.internal('/api/internal/role-references', 'POST', { ownerId: 'alice', roleId: env.roleId, clientRequestId: crypto.randomUUID() }); await ready(env, env.roleId);
  const manifest = await env.internal('/api/internal/role-references/' + result.id + '?ownerId=alice'); assert.equal(manifest.manifest.images[0].assetId, env.imageId); assert.equal(manifest.nativeTraining, false);
  const image = await env.internal('/api/internal/role-references/' + result.id + '/assets/' + env.imageId + '?ownerId=alice'); assert.deepEqual(Buffer.from(image.data, 'base64'), png);
  await assert.rejects(env.internal('/api/internal/role-references/' + result.id + '?ownerId=bob'), { code: 'NOT_FOUND' });
  await assert.rejects(env.internal('/api/internal/role-references/' + result.id + '?ownerId=alice', 'GET', undefined, { authorization: 'Bearer wrong' }), { code: 'SERVICE_UNAUTHORIZED' });
  await assert.rejects(env.internal('/api/internal/role-references/' + result.id + '?ownerId=alice', 'GET', undefined, { origin: 'https://browser.invalid' }), { code: 'SERVICE_FORBIDDEN' });
}));

test('hosted role registry rejects linked source assets and non-image creation without claiming ready', async t => withOwner('alice', async () => {
  const env = await fixture(t);
  await rm(join(env.dataDir, 'assets', env.imageId)); await symlink('/dev/null', join(env.dataDir, 'assets', env.imageId));
  await env.call('/api/roles/' + env.roleId + '/registration', 'POST', { clientRequestId: crypto.randomUUID() }); assert.equal((await ready(env, env.roleId)).status, 'failed');
  env.store.records.get(env.roleId).data.creationMethod = 'unknown';
  await assert.rejects(env.call('/api/roles/' + env.roleId + '/registration', 'POST', { clientRequestId: crypto.randomUUID() }), { code: 'ROLE_REFERENCE_IMAGES_REQUIRED' });
}));
