import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createIdentity } from './identity.mjs';
import { Store, readStoreSnapshot } from './store.mjs';
const code = Buffer.alloc(32, 0x51).toString('base64url');
const codeHash = createHash('sha256').update(code).digest('hex');
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-local-test-login-')); let store = new Store(dataDir); await store.init();
  let clock = Date.UTC(2026, 9, 27);
  const config = { secret: 'fixture-only-identity-secret-at-least-32-characters', localTestAccess: { id: crypto.randomUUID(), ownerId: 'local', codeHash, expiresAtMs: clock + 3600000 } };
  const create = () => createIdentity({ store, config, now: () => clock, fetchImpl: async () => assert.fail('local capability cannot call an external service') }); let identity = create();
  t.after(async () => { await store.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (body, changes = {}, path = 'local-test/login') => {
    const headers = {}, response = { setHeader(key, value) { headers[key.toLowerCase()] = value; } }, request = { headers: { host: '127.0.0.1:4174', origin: 'http://127.0.0.1:4174', ...changes.headers }, socket: { remoteAddress: '127.0.0.1', localPort: 4174, ...changes.socket } }; let value;
    const handled = await identity.handle(request, response, '/api/auth/' + path, body === undefined ? 'GET' : 'POST', { readJson: async () => body, json: (_, result) => { value = result; } });
    assert.equal(handled, true); return { value, headers, cookie: headers['set-cookie']?.split(';')[0] };
  };
  return { config, call, dataDir, get store() { return store; }, get identity() { return identity; }, advance(ms) { clock += ms; }, async restart() { await store.close(); store = new Store(dataDir); await store.init(); identity = create(); } };
}
test('local capability creates one standard Web identity cookie and persistent private consumption marker', async t => {
  const env = await fixture(t), before = await env.call(undefined, {}, 'status');
  assert.deepEqual(before.value.localTestAccess, { available: true, expiresAt: new Date(env.config.localTestAccess.expiresAtMs).toISOString() });
  assert.doesNotMatch(JSON.stringify(before.value), /local"|codeHash|fixture-only|capabilityId/);
  const signed = await env.call({ code }); assert.equal(signed.value.ownerId, 'local'); assert.equal(signed.value.authenticated, true);
  assert.match(signed.headers['set-cookie'], /^yunshu_identity=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+$/);
  assert.deepEqual(env.identity.authenticateContext({ headers: { cookie: signed.cookie } }), { ownerId: 'local', clientSource: 'web' });
  const snapshot = readStoreSnapshot(env.dataDir); assert.equal(snapshot.records.filter(row => row.type === 'identity-local-test-access').length, 1); assert.equal(snapshot.records.filter(row => row.type === 'identity-session').length, 1);
  assert.equal(snapshot.records.find(row => row.type === 'identity-local-test-access').ownerId, '__identity__');
  assert.doesNotMatch(JSON.stringify(snapshot), new RegExp(code + '|' + codeHash + '|fixture-only'));
  assert.equal((await env.call(undefined, {}, 'status')).value.localTestAccess.available, false);
  await assert.rejects(env.call({ code }), { code: 'LOCAL_TEST_ACCESS_INVALID', status: 401 });
  await env.restart(); await assert.rejects(env.call({ code }), { code: 'LOCAL_TEST_ACCESS_INVALID', status: 401 });
  assert.equal(env.identity.authenticateContext({ headers: { cookie: signed.cookie } }).clientSource, 'web');
});

test('local capability rejects expiry, replay and concurrent redemption without creating duplicate sessions', async t => {
  const expired = await fixture(t); expired.advance(3600001);
  assert.equal((await expired.call(undefined, {}, 'status')).value.localTestAccess.available, false);
  await assert.rejects(expired.call({ code }), { code: 'LOCAL_TEST_ACCESS_INVALID', status: 401 }); assert.equal(expired.store.maps.records.size, 0);
  const env = await fixture(t), attempts = await Promise.allSettled(Array.from({ length: 8 }, () => env.call({ code })));
  assert.equal(attempts.filter(value => value.status === 'fulfilled').length, 1);
  assert.ok(attempts.filter(value => value.status === 'rejected').every(value => value.reason.code === 'LOCAL_TEST_ACCESS_INVALID'));
  assert.equal([...env.store.maps.records.values()].filter(row => row.type === 'identity-session').length, 1);
  assert.equal([...env.store.maps.records.values()].filter(row => row.type === 'identity-local-test-access').length, 1);
});

test('local capability refuses remote sockets, hostile origins and forwarded-loopback spoofing', async t => {
  const env = await fixture(t);
  for (const changes of [
    { socket: { remoteAddress: '192.168.1.100' }, headers: { 'x-real-ip': '127.0.0.1', 'x-forwarded-for': '127.0.0.1' } },
    { headers: { host: 'evil.example:4174', origin: 'http://evil.example:4174' } },
    { headers: { origin: 'https://evil.example' } },
    { headers: { origin: 'http://127.0.0.1:4183' } },
    { headers: { origin: 'null' } },
    { headers: { origin: undefined } },
    { headers: { host: '127.0.0.1:4183', origin: 'http://127.0.0.1:4183' } },
  ]) await assert.rejects(env.call({ code }, changes), { code: 'LOCAL_TEST_ACCESS_FORBIDDEN', status: 403 });
  assert.equal((await env.call(undefined, { socket: { remoteAddress: '10.1.1.1' } }, 'status')).value.localTestAccess.available, false);
  assert.equal(env.store.maps.records.size, 0);
  const signed = await env.call({ code }, { headers: { host: 'localhost:5173', origin: 'http://localhost:5173', 'x-client-source': 'miniapp', 'x-workspace-owner': 'other-owner' } });
  assert.deepEqual(env.identity.authenticateContext({ headers: { cookie: signed.cookie } }), { ownerId: 'local', clientSource: 'web' });
});

test('local capability accepts only code, never body-selected owner/source or a reduced-entropy code', async t => {
  const env = await fixture(t);
  for (const extra of [{ ownerId: 'other-owner' }, { clientSource: 'miniapp' }, { source: 'miniapp' }, { sessionType: 'bearer' }]) await assert.rejects(env.call({ code, ...extra }), { code: 'AUTH_INPUT', status: 400 });
  for (const invalid of ['', '123456', code.slice(1), 'z'.repeat(43), null]) await assert.rejects(env.call({ code: invalid }), { code: 'LOCAL_TEST_ACCESS_INVALID', status: 401 });
  assert.equal(env.store.maps.records.size, 0);
  assert.throws(() => createIdentity({ store: env.store, config: { ...env.config, localTestAccess: { ...env.config.localTestAccess, ownerId: 'other-owner' } } }), /本地测试登录配置无效/);
  const signed = await env.call({ code }); assert.equal(signed.value.token, undefined); assert.equal(signed.value.ownerId, 'local');
});

test('local capability persistence failure rolls back marker and session atomically and leaks no credential', async t => {
  const env = await fixture(t), persist = env.store.persist.bind(env.store); let failed = false;
  env.store.persist = () => {
    if (!failed && [...env.store.maps.records.values()].some(row => row.type === 'identity-local-test-access')) { failed = true; return Promise.reject(new Error('private storage details ' + code)); }
    return persist();
  };
  await assert.rejects(env.call({ code }), error => error.code === 'LOCAL_TEST_ACCESS_UNAVAILABLE' && error.status === 503 && !error.message.includes(code));
  assert.equal(env.store.maps.records.size, 0); assert.equal(readStoreSnapshot(env.dataDir).records.length, 0);
  assert.equal((await env.call(undefined, {}, 'status')).value.localTestAccess.available, true);
  const signed = await env.call({ code }); assert.equal(signed.value.authenticated, true);
  assert.equal(readStoreSnapshot(env.dataDir).records.filter(row => row.type === 'identity-session').length, 1);
});
