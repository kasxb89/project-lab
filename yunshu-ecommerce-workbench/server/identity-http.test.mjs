import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const phone = '13800000000', email = 'Creator@Example.test';
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

async function fixture(t, { noConfig = false, required = true, bridge } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-identity-http-'));
  const calls = [];
  const options = {
    dataDir, providerMode: 'mock', stepMs: 0, identityRequired: required,
    identityConfig: noConfig ? {} : {
      secret: 'http-test-only-identity-secret-at-least-32-characters',
      otpBridge: { url: 'https://otp-bridge.invalid/send', apiKey: 'http-test-only-bridge-key' },
      secureCookie: false,
    },
    fetchImpl: async (address, input = {}) => {
      const url = new URL(String(address));
      assert.equal(url.origin, 'https://otp-bridge.invalid', '所有验证码发送必须由测试桥接接管');
      assert.equal(url.pathname, '/send');
      assert.equal(input.method, 'POST');
      assert.equal(new Headers(input.headers).get('Authorization'), 'Bearer http-test-only-bridge-key');
      const body = JSON.parse(input.body); calls.push(body);
      return bridge ? bridge(body) : json({ ok: true });
    },
  };
  let app, base;
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  const start = async () => { app = await createApp(options); const address = await app.listen(0); base = `http://127.0.0.1:${address.port}`; };
  await start();
  const request = (path, { method = 'GET', body, cookie, headers = {} } = {}) => fetch(base + '/api' + path, {
    method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const call = async (path, { status = 200, ...input } = {}) => {
    const response = await request(path, input), value = await response.json();
    assert.equal(response.status, status, `${input.method || 'GET'} ${path}: ${JSON.stringify(value)}`);
    return { value, response };
  };
  return {
    calls, call, request, get app() { return app; },
    async login(destination = phone, channel = 'phone') {
      const sent = await call('/auth/code', { method: 'POST', body: { channel, destination } });
      const code = calls.at(-1).code;
      const verified = await call('/auth/verify', { method: 'POST', body: { challengeId: sent.value.challengeId, code, agreementAccepted: true } });
      const setCookie = verified.response.headers.get('set-cookie');
      assert.match(setCookie, /^yunshu_identity=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+$/);
      return { ownerId: verified.value.ownerId, cookie: setCookie.split(';')[0], challengeId: sent.value.challengeId, code };
    },
    async upload(cookie, name = 'private.png') {
      const form = new FormData(); form.set('file', new Blob([png], { type: 'image/png' }), name); form.set('kind', 'product');
      const response = await fetch(base + '/api/assets', { method: 'POST', headers: { Cookie: cookie }, body: form });
      const value = await response.json(); assert.equal(response.status, 201, JSON.stringify(value)); return value;
    },
    async restart() { await app.close(); app = undefined; await start(); },
  };
}

function assertPublicStatus(value, authenticated, ownerId, configured = true, required = true, clientSource = authenticated ? 'web' : 'unknown') {
  const workspaceOwnerId = authenticated ? ownerId : required ? undefined : 'local';
  const fields = authenticated ? ['authenticated', 'channels', 'configured', 'expiresAt', 'ownerId', 'required'] : ['authenticated', 'channels', 'configured', 'required'];
  if (workspaceOwnerId) fields.push('workspaceOwnerId', 'clientSource');
  assert.deepEqual(Object.keys(value).sort(), fields.sort()); assert.equal(value.workspaceOwnerId, workspaceOwnerId);
  if (workspaceOwnerId) { assert.equal(value.clientSource, clientSource); assert(['web', 'miniapp', 'unknown'].includes(value.clientSource)); }
  else assert.equal(Object.hasOwn(value, 'clientSource'), false);
  assert.equal(value.configured, configured); assert.equal(value.required, required); assert.equal(value.authenticated, authenticated);
  assert.deepEqual(value.channels, ['phone', 'email']);
  if (authenticated) { assert.equal(value.ownerId, ownerId); assert.equal(typeof value.expiresAt, 'string'); assert(Number.isFinite(Date.parse(value.expiresAt))); }
  assert.doesNotMatch(JSON.stringify(value), /13800000000|creator@example\.test|http-test-only/);
}

function assertPublicProfile(value, clientSource) {
  assert.deepEqual(Object.keys(value).sort(), ['authenticated', 'clientSource', 'configured', 'contacts', 'createdAt', 'nickname', 'ownerId']);
  assert.equal(value.authenticated, true); assert.equal(value.clientSource, clientSource);
  assert(['web', 'miniapp', 'unknown'].includes(value.clientSource));
  assert.doesNotMatch(JSON.stringify(value), /tokenDigest|privateStatusCanary|never-public-session-data|13800000000|http-test-only/);
}

test('验证码登录 HTTP：AUTH_REQUIRED 拦截未登录私有接口，状态和健康检查保持公开', async t => {
  const env = await fixture(t);
  assertPublicStatus((await env.call('/auth/status')).value, false);
  assert.equal((await env.call('/health')).value.status, 'ok');
  for (const path of ['/assets', '/projects', '/jobs', '/creative/jobs', '/records/profile', '/providers', '/models']) {
    const { value } = await env.call(path, { status: 401 }); assert.equal(value.code, 'AUTH_REQUIRED', path);
  }
  assert.equal((await env.call('/projects', { method: 'POST', body: { title: '不能匿名建立' }, status: 401 })).value.code, 'AUTH_REQUIRED');
  assert.equal((await env.call('/assets', { cookie: 'yunshu_identity=' + 'a'.repeat(43), status: 401 })).value.code, 'AUTH_REQUIRED');
  assert.equal(env.calls.length, 0);
});

test('验证码登录 HTTP：fake bridge 完整验证、协议确认、Cookie 及一次核销；公开响应不泄漏目的地址或验证码', async t => {
  const env = await fixture(t);
  const sent = await env.call('/auth/code', { method: 'POST', body: { channel: 'phone', destination: phone } });
  assert.deepEqual(Object.keys(sent.value).sort(), ['challengeId', 'expiresIn', 'retryAfter']);
  assert.equal(sent.value.expiresIn, 300); assert.equal(sent.value.retryAfter, 60);
  assert.equal(env.calls.length, 1); assert.equal(env.calls[0].destination, '+8613800000000'); assert.match(env.calls[0].code, /^\d{6}$/);
  const input = { challengeId: sent.value.challengeId, code: env.calls[0].code, agreementAccepted: true };
  assert.equal((await env.call('/auth/verify', { method: 'POST', body: { ...input, agreementAccepted: false }, status: 400 })).value.code, 'AUTH_AGREEMENT_REQUIRED');
  const verified = await env.call('/auth/verify', { method: 'POST', body: input });
  assert.deepEqual(Object.keys(verified.value).sort(), ['authenticated', 'expiresAt', 'ownerId']);
  assert.equal(verified.value.authenticated, true); assert.match(verified.value.ownerId, /^user_[a-f0-9-]{36}$/);
  const setCookie = verified.response.headers.get('set-cookie'); assert.match(setCookie, /; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+$/);
  const cookie = setCookie.split(';')[0];
  const status = await env.call('/auth/status', { cookie });
  assertPublicStatus(status.value, true, verified.value.ownerId); assert.equal(status.response.headers.get('cache-control'), 'no-store');
  assertPublicStatus((await env.call('/auth/status')).value, false);
  assert.equal((await env.call('/auth/verify', { method: 'POST', body: input, status: 400 })).value.code, 'OTP_INVALID');
  const limited = await env.call('/auth/code', { method: 'POST', body: { channel: 'phone', destination: phone }, status: 429 });
  assert(Number(limited.response.headers.get('retry-after')) > 0 && Number(limited.response.headers.get('retry-after')) <= 60);
  assert.deepEqual((await env.call('/assets', { cookie })).value, []);
});

test('状态和profile只公开可信来源枚举，历史来源不猜测，重启及伪造header不能泄漏会话字段', async t => {
  const env = await fixture(t), signed = await env.login();
  const forged = { 'x-client-source': 'miniapp', 'x-billing-source': 'miniapp' };
  const record = [...env.app.store.maps.records.values()].find(item => item.type === 'identity-session' && item.ownerId === signed.ownerId);
  record.data.privateStatusCanary = 'never-public-session-data';
  assertPublicStatus((await env.call('/auth/status', { cookie: signed.cookie, headers: forged })).value, true, signed.ownerId);
  assertPublicProfile((await env.call('/auth/profile', { cookie: signed.cookie, headers: forged })).value, 'web');
  for (const source of [undefined, { invalid: 'miniapp' }]) {
    const current = [...env.app.store.maps.records.values()].find(item => item.id === record.id);
    if (source === undefined) delete current.data.clientSource; else current.data.clientSource = source;
    await env.app.store.persist(); await env.restart();
    assertPublicStatus((await env.call('/auth/status', { cookie: signed.cookie, headers: forged })).value, true, signed.ownerId, true, true, 'unknown');
    assertPublicProfile((await env.call('/auth/profile', { cookie: signed.cookie, headers: forged })).value, 'unknown');
  }
  assertPublicStatus((await env.call('/auth/status', { headers: forged })).value, false);
  const anonymous = (await env.call('/auth/profile', { headers: forged })).value;
  assert.deepEqual(anonymous, { authenticated: false, configured: true, contacts: {} });
});

test('验证码登录 HTTP：短信与邮箱 Cookie 的数据、素材 GET/HEAD/下载严格隔离，内部身份记录不可 CRUD', async t => {
  const env = await fixture(t), first = await env.login(), second = await env.login(email, 'email');
  assert.notEqual(first.ownerId, second.ownerId); assert.equal(env.calls[1].destination, email.toLowerCase());
  const firstAsset = await env.upload(first.cookie, 'first.png'), secondAsset = await env.upload(second.cookie, 'second.png');
  const firstRecord = (await env.call('/records/profile', { method: 'POST', cookie: first.cookie, body: { title: 'first profile', data: { marker: 'first-only' } }, status: 201 })).value;
  const secondRecord = (await env.call('/records/profile', { method: 'POST', cookie: second.cookie, body: { title: 'second profile', data: { marker: 'second-only' } }, status: 201 })).value;
  const stalePage = await env.call('/records/profile', { method: 'POST', cookie: second.cookie, headers: { 'x-workspace-owner': first.ownerId }, body: { title: '旧 A 页面不能写入 B', data: { marker: 'stale-page-write' } }, status: 409 });
  assert.equal(stalePage.value.code, 'WORKSPACE_CHANGED');
  assert.deepEqual((await env.call('/records/profile', { cookie: second.cookie, headers: { 'x-workspace-owner': second.ownerId } })).value.map(item => item.id), [secondRecord.id], '有效 B Cookie 不得让旧 A 页面留下 B 记录');
  for (const [own, other, asset, record] of [[first, second, firstAsset, firstRecord], [second, first, secondAsset, secondRecord]]) {
    assert.deepEqual((await env.call('/assets', { cookie: own.cookie })).value.map(item => item.id), [asset.id]);
    assert.deepEqual((await env.call('/records/profile', { cookie: own.cookie })).value.map(item => item.id), [record.id]);
    await env.call(`/records/profile/${record.id}`, { cookie: other.cookie, status: 404 });
    await env.call(`/records/profile/${record.id}`, { method: 'PATCH', cookie: other.cookie, body: { title: 'cross-owner overwrite' }, status: 404 });
    await env.call(`/assets/${asset.id}`, { method: 'PATCH', cookie: other.cookie, body: { name: 'cross-owner.png' }, status: 404 });
    for (const method of ['GET', 'HEAD']) {
      const ownFile = await env.request(asset.url.slice(4), { method, cookie: own.cookie });
      assert.equal(ownFile.status, 200); assert.equal(ownFile.headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(await ownFile.arrayBuffer()), method === 'GET' ? png : Buffer.alloc(0));
      const denied = await env.request(asset.url.slice(4), { method, cookie: other.cookie });
      assert.equal(denied.status, 404); if (method === 'HEAD') assert.equal((await denied.arrayBuffer()).byteLength, 0); else await denied.json();
      const anonymous = await env.request(asset.url.slice(4), { method }); assert.equal(anonymous.status, 401); await anonymous.arrayBuffer();
    }
    await env.call(`/assets/${asset.id}/download`, { cookie: other.cookie, status: 404 });
    assert.equal((await env.call(`/records/profile/${record.id}`, { cookie: own.cookie })).value.title, record.title);
  }
  for (const type of ['identity-challenge', 'identity-session', 'identity-account']) {
    await env.call('/records/' + type, { cookie: first.cookie, status: 400 });
    await env.call('/records/' + type, { method: 'POST', cookie: first.cookie, body: { title: 'blocked' }, status: 400 });
  }
  assertPublicStatus((await env.call('/auth/status', { cookie: first.cookie })).value, true, first.ownerId);
  assertPublicStatus((await env.call('/auth/status', { cookie: second.cookie })).value, true, second.ownerId);
});

test('验证码登录 HTTP：重启后 Cookie 身份、私有记录和同域媒体继续可用，不重发验证码', async t => {
  const env = await fixture(t), identity = await env.login(), asset = await env.upload(identity.cookie);
  const record = (await env.call('/records/profile', { method: 'POST', cookie: identity.cookie, body: { title: 'persistent owner' }, status: 201 })).value;
  await env.restart();
  assertPublicStatus((await env.call('/auth/status', { cookie: identity.cookie })).value, true, identity.ownerId);
  assert.equal((await env.call('/records/profile', { cookie: identity.cookie })).value[0].id, record.id);
  assert.equal((await env.call('/assets', { cookie: identity.cookie })).value[0].id, asset.id);
  const media = await env.request(asset.url.slice(4), { cookie: identity.cookie }); assert.equal(media.status, 200); assert.deepEqual(Buffer.from(await media.arrayBuffer()), png);
  await env.call('/assets', { status: 401 }); assert.equal(env.calls.length, 1);
});

test('验证码登录 HTTP：退出撤销旧 Cookie，跨重启不可复用，另一身份会话保留', async t => {
  const env = await fixture(t), first = await env.login(), second = await env.login(email, 'email');
  const loggedOut = await env.call('/auth/logout', { method: 'POST', cookie: first.cookie, body: {} });
  assert.deepEqual(loggedOut.value, { authenticated: false }); assert.match(loggedOut.response.headers.get('set-cookie'), /^yunshu_identity=; HttpOnly; SameSite=Strict; Path=\/; Max-Age=0$/);
  assertPublicStatus((await env.call('/auth/status', { cookie: first.cookie })).value, false);
  await env.call('/assets', { cookie: first.cookie, status: 401 });
  assertPublicStatus((await env.call('/auth/status', { cookie: second.cookie })).value, true, second.ownerId);
  await env.restart();
  await env.call('/assets', { cookie: first.cookie, status: 401 }); await env.call('/assets', { cookie: second.cookie });
  assert.deepEqual((await env.call('/auth/logout', { method: 'POST', body: {} })).value, { authenticated: false });
  assertPublicStatus((await env.call('/auth/status', { cookie: second.cookie })).value, true, second.ownerId);
});

test('验证码登录 HTTP：桥接失败不泄漏响应中的验证码且不能核销，失败限流仍有效', async t => {
  const env = await fixture(t, { bridge: body => json({ ok: false, destination: body.destination, code: body.code, bridgeKey: 'http-test-only-bridge-key' }, 503) });
  const failed = await env.call('/auth/code', { method: 'POST', body: { channel: 'phone', destination: phone }, status: 503 });
  assert.equal(failed.value.code, 'OTP_SEND_FAILED'); assert.deepEqual(Object.keys(failed.value).sort(), ['code', 'error']);
  assert.doesNotMatch(JSON.stringify(failed.value), /13800000000|http-test-only/);
  const challenge = [...env.app.store.maps.records.values()].find(item => item.type === 'identity-challenge'); assert(challenge);
  assert.equal((await env.call('/auth/verify', { method: 'POST', body: { challengeId: challenge.id, code: env.calls[0].code, agreementAccepted: true }, status: 400 })).value.code, 'OTP_INVALID');
  assert.equal((await env.call('/auth/code', { method: 'POST', body: { channel: 'phone', destination: phone }, status: 429 })).value.code, 'OTP_RATE_LIMIT');
  assert.equal(env.calls.length, 1); assertPublicStatus((await env.call('/auth/status')).value, false);
});

test('验证码登录 HTTP：默认本地模式继续可用，无桥接时验证码返回503并且不发送', async t => {
  const env = await fixture(t, { noConfig: true, required: false });
  assertPublicStatus((await env.call('/auth/status')).value, false, undefined, false, false);
  assert.deepEqual((await env.call('/assets')).value, []);
  const failed = await env.call('/auth/code', { method: 'POST', body: { channel: 'email', destination: email }, status: 503 });
  assert.equal(failed.value.code, 'OTP_NOT_CONFIGURED'); assert.equal(env.calls.length, 0);
});
