import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from './app.mjs';
import { withOwner } from './tenant-context.mjs';

test('local capability HTTP authenticates shared canonical owner, keeps private markers hidden and never bypasses code', { timeout: 10000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-local-login-http-')), code = Buffer.alloc(32, 0x72).toString('base64url');
  const app = await createApp({ dataDir, providerMode: 'mock', identityRequired: true, sessionConfig: { tokens: [] }, ossArtifactBridge: null,
    identityConfig: { secret: 'controlled-local-login-secret-at-least-32-characters', wechat: { appId: 'wx0123456789abcdef', appSecret: '0123456789abcdef0123456789abcdef' }, localTestAccess: { id: crypto.randomUUID(), ownerId: 'local', codeHash: createHash('sha256').update(code).digest('hex'), expiresAtMs: Date.now() + 60000 } },
    fetchImpl: async () => assert.fail('local login cannot issue an external request') });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + (await app.listen(0)).port;
  const call = async (path, { body, cookie, status = 200, origin = base } = {}) => {
    const response = await fetch(base + '/api' + path, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return { response, value };
  };
  const owned = { id: crypto.randomUUID(), type: 'profile', title: 'canonical-owned', data: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, other = { id: crypto.randomUUID(), type: 'profile', title: 'another-owner', data: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  withOwner('local', () => app.store.records.set(owned.id, owned)); withOwner('other-owner', () => app.store.records.set(other.id, other)); await app.store.persist();
  assert.equal((await call('/auth/status')).value.localTestAccess.available, true);
  await call('/account/summary', { status: 401 });
  await call('/auth/local-test/login', { body: { code: 'wrong', ownerId: 'other-owner' }, status: 400 });
  await call('/auth/local-test/login', { body: { code: 'wrong' }, status: 401 });
  await call('/auth/local-test/login', { body: { code }, origin: 'http://127.0.0.1:4183', status: 403 });
  const signed = await call('/auth/local-test/login', { body: { code } }), cookie = signed.response.headers.get('set-cookie').split(';')[0];
  assert.deepEqual(Object.keys(signed.value).sort(), ['authenticated', 'expiresAt', 'ownerId']); assert.equal(signed.value.ownerId, 'local');
  assert.equal((await call('/account/summary', { cookie })).value.ownerId, 'local');
  assert.deepEqual((await call('/records/profile', { cookie })).value.map(row => row.id), [owned.id]);
  await call('/records/profile/' + other.id, { cookie, status: 404 });
  for (const path of ['/records/identity-local-test-access', '/records/identity-session']) await call(path, { cookie, status: 400 });
  assert.equal((await call('/auth/status', { cookie })).value.localTestAccess.available, false);
  await call('/auth/local-test/login', { body: { code }, status: 401 });
  await call('/account/summary', { status: 401 });
  const record = [...app.store.maps.records.values()].find(row => row.type === 'identity-session'); assert.equal(record.data.clientSource, 'web');
});
