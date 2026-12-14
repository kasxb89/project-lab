import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { createIdentity } from './identity.mjs';
import { createWorkspaceIdentityBridge, createWorkspaceIdentitySync } from './workspace-identity-bridge.mjs';
import { createWorkbenchControlBridge } from './workbench-control-bridge.mjs';
import { currentClientSource, currentOwner, withContext } from './tenant-context.mjs';

// These fixtures deliberately use Map, not Store or application bootstrap.
// No database, real OTP, provider request or account credit is created.
const SECRET = 'synthetic-identity-signing-secret-0000001';
const KEY = 'synthetic-commerce-identity-bridge-key-00001';
const OWNER_A = 'user_00000000-0000-4000-8000-000000000001';
const OWNER_B = 'user_00000000-0000-4000-8000-000000000002';
const PHONE_A = '+8613800001234';
const PHONE_B = '+8613899991234';
const MASK = '+86138****1234';
const wallet = { enabled: true, key: KEY, baseUrl: 'http://127.0.0.1:4381/api/yunshu-video/wallet' };
const stamp = '2026-12-10T00:00:00.000Z';
const identityDigest = phone => createHmac('sha256', SECRET).update('identity\0phone\0' + phone).digest('hex');
function record(ownerId, data, type = 'identity-account') {
  return { id: randomUUID(), type, ownerId, data, archived: false, createdAt: stamp, updatedAt: stamp };
}
function verified(ownerId = OWNER_A, phone = PHONE_A, masked = MASK) {
  return record(ownerId, { channel: 'phone', identityDigest: identityDigest(phone), masked });
}
function response() {
  return { headers: {}, status: 0, body: undefined,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    writeHead(status, headers) { this.status = status; for (const [name, value] of Object.entries(headers)) this.setHeader(name, value); },
    end(body) { this.body = body && JSON.parse(body); },
  };
}
function fixture({ accounts = [], onVerifiedIdentity, onIdentitySyncFailure, persist } = {}) {
  let clock = Date.parse(stamp), persistence = 0;
  const deliveries = [], records = new Map(accounts.map(item => [item.id, item]));
  const store = { maps: { records }, persist: async () => { persistence++; await persist?.(); } };
  const identity = createIdentity({ store, now: () => clock, onVerifiedIdentity, onIdentitySyncFailure,
    config: { secret: SECRET, secureCookie: true, otpBridge: { url: 'https://otp.invalid/send', apiKey: 'synthetic-otp-key' } },
    fetchImpl: async (_url, options) => { deliveries.push(JSON.parse(options.body)); return Response.json({ ok: true }); },
  });
  return { identity, records, deliveries, store, get persistence() { return persistence; },
    advance(ms) { clock += ms; },
    async call(path, body, cookie, headers = {}) {
      const request = { headers: { ...headers, ...(cookie ? { cookie } : {}) }, socket: { remoteAddress: '127.0.0.1' } };
      const result = response();
      assert.equal(await identity.handle(request, result, path, body === undefined ? 'GET' : 'POST', {
        readJson: async () => body, json: (_, value) => { result.body = value; },
      }), true);
      return result;
    },
    async send(phone = PHONE_A) {
      return this.call('/api/auth/code', { channel: 'phone', destination: phone });
    },
    async login(phone = PHONE_A, headers) {
      const sent = await this.send(phone), code = deliveries.at(-1).code;
      const result = await this.call('/api/auth/verify', { challengeId: sent.body.challengeId, code, agreementAccepted: true }, undefined, headers);
      return { ...result, cookie: result.headers['set-cookie']?.split(';')[0] };
    },
  };
}

test('only a persisted, successfully verified phone projects its server-owned identity', async () => {
  const projections = [];
  let f;
  f = fixture({ onVerifiedIdentity: async value => {
    assert.ok(f.persistence >= 3);
    assert.equal([...f.records.values()].filter(item => item.type === 'identity-session').length, 1);
    projections.push(value);
  } });
  const sent = await f.send();
  const code = f.deliveries[0].code, wrong = code === '000000' ? '000001' : '000000';
  await assert.rejects(f.call('/api/auth/verify', { challengeId: sent.body.challengeId, code: wrong, agreementAccepted: true }), { code: 'OTP_INVALID' });
  assert.equal(projections.length, 0);
  const login = await f.call('/api/auth/verify', { challengeId: sent.body.challengeId, code, agreementAccepted: true }, undefined,
    { 'x-workspace-owner': OWNER_B, 'x-client-source': 'miniapp' });
  const ownerId = login.body.ownerId;
  assert.match(ownerId, /^user_[0-9a-f-]{36}$/);
  assert.notEqual(ownerId, OWNER_B);
  assert.deepEqual(projections, [{ ownerId, channel: 'phone', masked: MASK }]);
  assert.equal(Object.isFrozen(projections[0]), true);
  assert.match(login.headers['set-cookie'], /; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+; Secure$/);
  const cookie = login.headers['set-cookie'].split(';')[0];
  const profile = await f.call('/api/auth/profile', undefined, cookie);
  await f.call('/api/auth/status', undefined, cookie);
  await f.identity.syncVerifiedAccounts();
  assert.equal(projections.length, 1);
  assert.deepEqual(profile.body.contacts.phone, { bound: true, masked: MASK });
  for (const publicBody of [login.body, profile.body]) {
    const text = JSON.stringify(publicBody);
    for (const privateValue of [PHONE_A, PHONE_A.slice(3), code, SECRET, identityDigest(PHONE_A), 'tokenDigest']) assert.equal(text.includes(privateValue), false);
  }
  await assert.rejects(f.call('/api/auth/verify', { challengeId: sent.body.challengeId, code, agreementAccepted: true }), { code: 'OTP_INVALID' });
  assert.equal(projections.length, 1);

  const expired = fixture({ onVerifiedIdentity: async value => projections.push(value) });
  const pending = await expired.send(PHONE_B);
  expired.advance(300_001);
  await assert.rejects(expired.call('/api/auth/verify', { challengeId: pending.body.challengeId, code: expired.deliveries[0].code, agreementAccepted: true }), { code: 'OTP_INVALID' });
  assert.equal(projections.length, 1);
  await f.identity.close(); await expired.identity.close();
});

test('projection failure preserves login and durable account; authenticated retry is shared and then cached', async () => {
  let calls = 0, release;
  const warnings = [];
  const f = fixture({ onIdentitySyncFailure: (...args) => warnings.push(args), onVerifiedIdentity: async () => {
    calls++;
    if (calls === 1) throw new Error('provider may contain credentials; never report this text');
    await new Promise(resolve => { release = resolve; });
  } });
  const login = await f.login();
  assert.equal(login.body.authenticated, true);
  assert.ok(login.cookie);
  assert.equal([...f.records.values()].filter(item => item.type === 'identity-account').length, 1);
  assert.deepEqual(f.identity.identitySyncState(), { enabled: true, synced: 0, pending: 1, inFlight: 0 });
  assert.deepEqual(warnings, [[]]);
  const profiles = Array.from({ length: 5 }, () => f.call('/api/auth/profile', undefined, login.cookie));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.equal(f.identity.identitySyncState().inFlight, 1);
  release();
  for (const profile of await Promise.all(profiles)) assert.equal(profile.body.authenticated, true);
  await f.call('/api/auth/status', undefined, login.cookie);
  assert.equal(calls, 2);
  assert.deepEqual(f.identity.identitySyncState(), { enabled: true, synced: 1, pending: 0, inFlight: 0 });
  await f.identity.close();
});

test('failed account persistence does not project or leave an authenticated session', async () => {
  let calls = 0, rejectWrites = false;
  const f = fixture({ onVerifiedIdentity: async () => { calls++; }, persist: () => { if (rejectWrites) throw new Error('synthetic storage failure'); } });
  const sent = await f.send();
  rejectWrites = true;
  await assert.rejects(f.call('/api/auth/verify', { challengeId: sent.body.challengeId, code: f.deliveries[0].code, agreementAccepted: true }), /synthetic storage failure/);
  assert.equal(calls, 0);
  assert.equal([...f.records.values()].some(item => ['identity-account', 'identity-session'].includes(item.type)), false);
  await f.identity.close();
});

test('phone bind stays invisible to existing sessions and private lookup until persistence commits', async () => {
  for (const outcome of ['reject', 'resolve']) {
    let blocked;
    const projections = [];
    const f = fixture({ onVerifiedIdentity: async value => projections.push(value), persist: () => blocked?.promise });
    const sent = await f.call('/api/auth/code', { channel: 'email', destination: 'owner@example.invalid' });
    const login = await f.call('/api/auth/verify', { challengeId: sent.body.challengeId, code: f.deliveries.at(-1).code, agreementAccepted: true });
    const cookie = login.headers['set-cookie'].split(';')[0];
    const linkCode = await f.call('/api/auth/link/code', { channel: 'phone', destination: PHONE_A }, cookie);
    let release, reject;
    blocked = { promise: new Promise((resolve, fail) => { release = resolve; reject = fail; }) };
    const binding = f.call('/api/auth/link/verify', { challengeId: linkCode.body.challengeId, code: f.deliveries.at(-1).code }, cookie);
    const expected = outcome === 'reject' ? assert.rejects(binding, /synthetic deferred persistence failure/) : binding;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal([...f.records.values()].some(item => item.type === 'identity-account' && item.data.channel === 'phone'), true);
    const bridge = createWorkspaceIdentityBridge({ wallet, identity: f.identity });
    const [profile, status, lookup] = await Promise.all([
      f.call('/api/auth/profile', undefined, cookie),
      f.call('/api/auth/status', undefined, cookie),
      privateCall(bridge),
      f.identity.syncVerifiedAccounts(),
    ]);
    assert.equal(profile.body.authenticated, true);
    assert.equal(profile.body.contacts.phone, undefined);
    assert.equal(status.body.authenticated, true);
    assert.equal(lookup.body.found, false);
    assert.equal(projections.length, 0);
    blocked = undefined;
    if (outcome === 'reject') reject(new Error('synthetic deferred persistence failure'));
    else release();
    await expected;
    const after = await f.call('/api/auth/profile', undefined, cookie);
    assert.equal(after.body.authenticated, true);
    assert.equal(projections.length, outcome === 'resolve' ? 1 : 0);
    assert.equal((await privateCall(bridge)).body.found, outcome === 'resolve');
    if (outcome === 'resolve') {
      assert.deepEqual(projections[0], { ownerId: login.body.ownerId, channel: 'phone', masked: MASK });
      assert.deepEqual(after.body.contacts.phone, { bound: true, masked: MASK });
    } else {
      assert.equal(after.body.contacts.phone, undefined);
      assert.equal([...f.records.values()].some(item => item.type === 'identity-account' && item.data.channel === 'phone'), false);
      // A later successful bind proves that the failed pending entry is gone.
      f.advance(60_001);
      const retry = await f.call('/api/auth/link/code', { channel: 'phone', destination: PHONE_A }, cookie);
      await f.call('/api/auth/link/verify', { challengeId: retry.body.challengeId, code: f.deliveries.at(-1).code }, cookie);
      assert.equal(projections.length, 1);
      assert.equal((await privateCall(bridge)).body.ownerId, login.body.ownerId);
    }
    await f.identity.close();
  }
});

test('new sign-in and legacy mask backfill cannot expose an uncommitted phone account', async () => {
  for (const legacy of [false, true]) {
    let blocked;
    const account = verified(); delete account.data.masked;
    let projections = 0;
    const f = fixture({ accounts: legacy ? [account] : [], onVerifiedIdentity: async () => { projections++; }, persist: () => blocked?.promise });
    const sent = await f.send();
    let reject;
    blocked = { promise: new Promise((_resolve, fail) => { reject = fail; }) };
    const signIn = f.call('/api/auth/verify', { challengeId: sent.body.challengeId, code: f.deliveries.at(-1).code, agreementAccepted: true });
    const expected = assert.rejects(signIn, /synthetic deferred persistence failure/);
    await new Promise(resolve => setImmediate(resolve));
    await f.identity.syncVerifiedAccounts();
    assert.deepEqual(f.identity.lookupVerifiedPhone({ channel: 'phone', destination: PHONE_A }), { found: false });
    assert.equal((await privateCall(createWorkspaceIdentityBridge({ wallet, identity: f.identity }))).body.found, false);
    assert.equal(projections, 0);
    blocked = undefined; reject(new Error('synthetic deferred persistence failure'));
    await expected;
    await f.identity.syncVerifiedAccounts();
    assert.equal(projections, 0);
    assert.deepEqual(f.identity.lookupVerifiedPhone({ channel: 'phone', destination: PHONE_A }), { found: false });
    assert.equal([...f.records.values()].filter(item => item.type === 'identity-session').length, 0);
    if (legacy) assert.equal(Object.hasOwn(account.data, 'masked'), false);
    else assert.equal([...f.records.values()].filter(item => item.type === 'identity-account').length, 0);
    await f.identity.close();
  }
});

test('startup backfill only projects durable phone accounts, with bounded concurrency and success idempotence', async () => {
  const accounts = Array.from({ length: 7 }, () => verified('user_' + randomUUID()));
  const email = record(OWNER_B, { channel: 'email', identityDigest: 'a'.repeat(64), masked: 'a***@example.invalid' });
  const password = record(OWNER_B, { channel: 'password', identityDigest: 'b'.repeat(64), masked: MASK });
  const localTest = record(OWNER_B, { channel: 'phone', identityDigest: 'c'.repeat(64), masked: MASK }, 'identity-local-test-access');
  const archived = { ...verified(OWNER_B), archived: true };
  const invalid = verified(OWNER_B); invalid.data.masked = PHONE_A;
  let active = 0, maximum = 0, calls = 0;
  const f = fixture({ accounts: [...accounts, email, password, localTest, archived, invalid], onVerifiedIdentity: async projection => {
    assert.equal(accounts.some(item => item.ownerId === projection.ownerId), true);
    active++; calls++; maximum = Math.max(maximum, active);
    await new Promise(resolve => setImmediate(resolve)); active--;
  } });
  await Promise.all([f.identity.syncVerifiedAccounts(), f.identity.syncVerifiedAccounts()]);
  assert.equal(calls, 7);
  assert.ok(maximum <= 4);
  await f.identity.syncVerifiedAccounts();
  assert.equal(calls, 7);
  await f.identity.close();
});

test('wallet identity adapter binds verified owner and web source, then validates exact Go acknowledgement', async () => {
  let requests = 0, acknowledgement;
  const sync = createWorkspaceIdentitySync({ wallet, fetchImpl: async (url, options) => {
    requests++;
    assert.equal(url, wallet.baseUrl + '/identity');
    assert.equal(options.headers.Authorization, 'Bearer ' + KEY);
    assert.equal(options.redirect, 'error');
    assert.equal(currentOwner(), OWNER_A);
    assert.equal(currentClientSource(), 'web');
    const body = JSON.parse(options.body);
    assert.deepEqual(body, { ownerId: OWNER_A, identityChannel: 'phone', identityMasked: MASK });
    return Response.json(acknowledgement || { schema: 1, source: 'ecommerce-api', ownerId: OWNER_A, gatewayUserId: 4, identityChannel: 'phone', identityMasked: MASK });
  } });
  await withContext({ ownerId: OWNER_B, clientSource: 'miniapp' }, () => sync({ ownerId: OWNER_A, channel: 'phone', masked: MASK }));
  acknowledgement = { schema: 1, source: 'ecommerce-api', ownerId: OWNER_B, gatewayUserId: 4, identityChannel: 'phone', identityMasked: MASK };
  await assert.rejects(sync({ ownerId: OWNER_A, channel: 'phone', masked: MASK }), /not acknowledged/);
  await assert.rejects(sync({ ownerId: OWNER_A, channel: 'email', masked: MASK }), /Invalid verified identity/);
  assert.equal(requests, 2);
  assert.equal(currentOwner(), 'local');
  assert.equal(createWorkspaceIdentitySync({ wallet: { enabled: false } }), undefined);
});

test('exact phone lookup uses private HMAC, normalizes the login format, and never mixes matching masks', async () => {
  const f = fixture({ accounts: [verified(), verified(OWNER_B, PHONE_B)] });
  const before = JSON.stringify([...f.records]);
  assert.deepEqual(f.identity.lookupVerifiedPhone({ channel: 'phone', destination: '138 0000-1234' }), { found: true, ownerId: OWNER_A, channel: 'phone', masked: MASK });
  assert.equal(f.identity.lookupVerifiedPhone({ channel: 'phone', destination: PHONE_A }).ownerId, OWNER_A);
  assert.equal(f.identity.lookupVerifiedPhone({ channel: 'phone', destination: PHONE_B }).ownerId, OWNER_B);
  assert.deepEqual(f.identity.lookupVerifiedPhone({ channel: 'phone', destination: '+8613877771234' }), { found: false });
  assert.throws(() => f.identity.lookupVerifiedPhone({ channel: 'email', destination: PHONE_A }), { code: 'IDENTITY_LOOKUP_INPUT' });
  assert.throws(() => f.identity.lookupVerifiedPhone({ channel: 'phone', destination: PHONE_A, ownerId: OWNER_B }), { code: 'AUTH_INPUT' });
  assert.equal(JSON.stringify([...f.records]), before);
  f.records.set('duplicate', { ...verified(OWNER_B), id: 'duplicate' });
  assert.throws(() => f.identity.lookupVerifiedPhone({ channel: 'phone', destination: PHONE_A }), { status: 409, code: 'IDENTITY_LOOKUP_AMBIGUOUS' });
  await f.identity.close();
});

async function privateCall(bridge, { headers = {}, remoteAddress = '127.0.0.1', encrypted = false, method = 'POST', path = '/api/internal/workbench/identity-lookup', body = { channel: 'phone', destination: PHONE_A }, rawBody } = {}) {
  const bytes = Buffer.from(rawBody ?? JSON.stringify(body));
  const request = Readable.from([bytes]);
  Object.assign(request, { method, socket: { remoteAddress, encrypted }, headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json', ...headers } });
  const result = response();
  result.handled = await bridge.handle(request, result, new URL(path, 'http://127.0.0.1'));
  return result;
}

test('private lookup independently rejects untrusted services, origins, public cleartext and malformed/oversized inputs', async () => {
  const f = fixture({ accounts: [verified()] });
  let calls = 0;
  const bridge = createWorkspaceIdentityBridge({ wallet, identity: { lookupVerifiedPhone(body) { calls++; return f.identity.lookupVerifiedPhone(body); } } });
  const forbidden = [
    [{ headers: { authorization: undefined } }, 401],
    [{ headers: { authorization: 'Bearer wrong-key' } }, 401],
    [{ headers: { origin: 'https://ecommerce.invalid' } }, 403],
    [{ headers: { origin: '' } }, 403],
    [{ remoteAddress: '203.0.113.10' }, 403],
    [{ method: 'GET' }, 405],
    [{ path: '/api/internal/workbench/identity-lookup?destination=' + PHONE_A }, 400],
    [{ headers: { 'content-type': 'text/plain' } }, 400],
    [{ headers: { 'content-length': '4097' } }, 400],
    [{ rawBody: ' '.repeat(4097) }, 400],
    [{ rawBody: '{broken' }, 400],
    [{ body: { channel: 'phone', destination: PHONE_A, ownerId: OWNER_B } }, 400],
    [{ body: { channel: 'email', destination: PHONE_A } }, 400],
  ];
  for (const [options, status] of forbidden) await assert.rejects(privateCall(bridge, options), { status });
  assert.equal(calls, 0);
  const result = await privateCall(bridge);
  assert.deepEqual(result.body, { schema: 1, source: 'yunshu-workbench', found: true, ownerId: OWNER_A, channel: 'phone', masked: MASK });
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.equal(result.headers['x-content-type-options'], 'nosniff');
  assert.equal((await privateCall(bridge, { remoteAddress: '203.0.113.10', encrypted: true })).body.ownerId, OWNER_A);
  assert.equal((await privateCall(bridge, { remoteAddress: '::ffff:127.0.0.1' })).body.ownerId, OWNER_A);
  for (const value of [PHONE_A, SECRET, KEY, identityDigest(PHONE_A), 'tokenDigest', 'identityDigest']) assert.equal(JSON.stringify(result.body).includes(value), false);
  const missing = await privateCall(bridge, { body: { channel: 'phone', destination: '+8613877771234' } });
  assert.deepEqual(missing.body, { schema: 1, source: 'yunshu-workbench', found: false });
  assert.equal((await privateCall(bridge, { path: '/api/auth/verify' })).handled, false);
  await assert.rejects(privateCall(createWorkspaceIdentityBridge({ wallet: { enabled: false }, identity: f.identity })), { status: 404 });
  await f.identity.close();
});

test('real HTTP lookup reaches the dedicated bridge before the broad control bridge; app keeps that ordering', async t => {
  const f = fixture({ accounts: [verified()] });
  let controlCalls = 0;
  const identityBridge = createWorkspaceIdentityBridge({ wallet, identity: f.identity });
  const controlBridge = createWorkbenchControlBridge({ wallet, control: {}, store: { maps: { jobs: new Map(), creativeJobs: new Map() } } });
  const server = createServer(async (request, result) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    try {
      if (await identityBridge.handle(request, result, url)) return;
      controlCalls++;
      if (await controlBridge.handle(request, result, url)) return;
      result.writeHead(404); result.end();
    } catch (error) { result.writeHead(error.status || 500); result.end(JSON.stringify({ code: error.code })); }
  });
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await f.identity.close(); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const result = await fetch(base + '/api/internal/workbench/identity-lookup', { method: 'POST', headers: { Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: 'phone', destination: PHONE_A }) });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).ownerId, OWNER_A);
  assert.equal(controlCalls, 0);
  const unknown = await fetch(base + '/api/internal/workbench/unknown', { headers: { Authorization: 'Bearer ' + KEY } });
  assert.equal(unknown.status, 400);
  assert.equal(controlCalls, 1);
  const source = await readFile(new URL('./app.mjs', import.meta.url), 'utf8');
  const dedicated = source.indexOf('await workspaceIdentityBridge.handle(request, response, url)');
  const broad = source.indexOf('await workbenchControlBridge.handle(request, response, url)');
  const publicOriginCheck = source.indexOf('session.checkOrigin(request)');
  assert.ok(dedicated > 0 && dedicated < broad && broad < publicOriginCheck);
  assert.match(source, /onVerifiedIdentity:createWorkspaceIdentitySync/);
  assert.match(source, /identity\.syncVerifiedAccounts\(\)/);
  assert.match(source, /path==='\/api\/auth\/status'[\s\S]{0,80}await identity\.syncAuthenticated\(request\)/);
});
