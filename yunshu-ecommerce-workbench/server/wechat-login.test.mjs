import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.mjs';
import { createIdentity } from './identity.mjs';
import { Store, readStoreSnapshot } from './store.mjs';

const secret = 'wechat-fixture-only-auth-secret-at-least-32-characters';
const appId = 'wx0123456789abcdef';
const appSecret = '0123456789abcdef0123456789abcdef';
const openid = user => 'o_' + user.padEnd(26, '_');
const sessionKey = 'fixture-only-wechat-session-key';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const config = extra => ({ secret, wechat: { appId, appSecret }, ...extra });
const headers = token => ({ Authorization: 'Bearer ' + token });
const loginBody = code => ({ code, agreementAccepted: true });
const assertClientSource = (value, source) => {
  assert.equal(value.authenticated, true); assert.equal(value.clientSource, source);
  assert(['web', 'miniapp', 'unknown'].includes(value.clientSource));
  assert.doesNotMatch(JSON.stringify(value), /tokenDigest|privateStatusCanary|never-public-session-data|openid|session_key|fixture-only/);
};
const tokensOnly = value => {
  assert.equal(value.authenticated, true);
  assert.match(value.ownerId, /^user_[a-f0-9-]{36}$/);
  assert.match(value.token, /^ysmp_[A-Za-z0-9_-]{43}$/);
  assert.equal(value.tokenType, 'Bearer');
  assert(Number.isFinite(Date.parse(value.expiresAt)));
  assert.doesNotMatch(JSON.stringify(value), /openid|session_key|fixture-only|0123456789abcdef/);
};

function upstream({ reply, otp = false } = {}) {
  const exchanges = [], deliveries = [];
  return {
    exchanges, deliveries,
    async fetch(address, input = {}) {
      const url = new URL(String(address));
      if (otp && url.origin === 'https://otp-fixture.invalid') {
        assert.equal(input.method, 'POST');
        const payload = JSON.parse(input.body); deliveries.push(payload);
        return jsonResponse({ ok: true });
      }
      assert.equal(url.origin, 'https://api.weixin.qq.com', '微信测试只能走受控官方端点替身');
      assert.equal(url.pathname, '/sns/jscode2session');
      assert.equal(input.method || 'GET', 'GET');
      assert.equal(url.searchParams.get('appid'), appId);
      assert.equal(url.searchParams.get('secret'), appSecret);
      assert.equal(url.searchParams.get('grant_type'), 'authorization_code');
      assert.equal(input.redirect, 'error');
      const code = url.searchParams.get('js_code'); exchanges.push(code);
      return reply ? reply(code, input) : jsonResponse({ openid: openid(code.startsWith('bob') ? 'bob' : 'alice'), session_key: sessionKey });
    },
  };
}

async function httpFixture(t, { identityConfig = config(), required = true, reply, otp = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-wechat-http-'));
  const provider = upstream({ reply, otp });
  const options = { dataDir: directory, providerMode: 'mock', stepMs: 0, identityConfig, identityRequired: required, fetchImpl: provider.fetch };
  let app, base;
  const start = async () => { app = await createApp(options); const address = await app.listen(0); base = `http://127.0.0.1:${address.port}`; };
  t.after(async () => { await app?.close(); await rm(directory, { recursive: true, force: true }); });
  await start();
  const request = (path, { method = 'GET', body, token, cookie, headers: extra = {} } = {}) => fetch(base + '/api' + path, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? headers(token) : {}), ...(cookie ? { Cookie: cookie } : {}), ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const call = async (path, { status = 200, ...options } = {}) => {
    const response = await request(path, options), value = await response.json();
    assert.equal(response.status, status, `${options.method || 'GET'} ${path}: ${JSON.stringify(value)}`);
    return { response, value };
  };
  return {
    ...provider, directory, call, request, get app() { return app; },
    async login(code = 'alice-login') {
      const result = await call('/auth/wechat/login', { method: 'POST', body: loginBody(code) });
      tokensOnly(result.value); assert.equal(result.response.headers.get('set-cookie'), null);
      return result.value;
    },
    async otpLogin(destination, sessionType) {
      const sent = await call('/auth/code', { method: 'POST', body: { channel: 'email', destination } });
      const verified = await call('/auth/verify', { method: 'POST', body: { challengeId: sent.value.challengeId, code: provider.deliveries.at(-1).code, agreementAccepted: true, ...(sessionType ? { sessionType } : {}) } });
      return { ...verified.value, cookie: verified.response.headers.get('set-cookie')?.split(';')[0], response: verified.response };
    },
    async upload(token) {
      const body = new FormData(); body.set('file', new Blob([png], { type: 'image/png' }), 'wechat-private.png'); body.set('kind', 'product');
      const response = await fetch(base + '/api/assets', { method: 'POST', headers: headers(token), body });
      const value = await response.json(); assert.equal(response.status, 201, JSON.stringify(value)); return value;
    },
    async restart() { await app.close(); app = undefined; await start(); },
  };
}

async function identityFixture(t, { extra, reply } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-wechat-unit-'));
  let store = new Store(directory); await store.init();
  const provider = upstream({ reply }); let clock = Date.UTC(2026, 9, 27);
  let identity = createIdentity({ store, config: config(extra), fetchImpl: provider.fetch, now: () => clock });
  t.after(async () => { await store.close(); await rm(directory, { recursive: true, force: true }); });
  const call = async (path, body, token, extraHeaders = {}, remoteAddress = '127.0.0.1') => {
    const request = { headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...extraHeaders }, socket: { remoteAddress } };
    const response = { headers: {}, setHeader(key, value) { this.headers[key.toLowerCase()] = value; } };
    let result;
    assert.equal(await identity.handle(request, response, '/api/auth/' + path, body === undefined ? 'GET' : 'POST', { readJson: async () => body, json: (_response, value) => { result = value; } }), true);
    return { value: result, headers: response.headers };
  };
  return {
    ...provider, directory, get store() { return store; }, get identity() { return identity; }, call, advance(milliseconds) { clock += milliseconds; },
    async restart() { await store.close(); store = new Store(directory); await store.init(); identity = createIdentity({ store, config: config(extra), fetchImpl: provider.fetch, now: () => clock }); },
  };
}

test('微信登录 HTTP：仅微信配置支持强制登录；code兑换自有bearer，不泄漏微信身份或写Cookie', async t => {
  const env = await httpFixture(t);
  const status = (await env.call('/auth/status')).value;
  assert.equal(status.configured, false, 'configured保持验证码渠道含义');
  assert.deepEqual(status.wechat, { configured: true });
  assert.deepEqual(status.channels, ['phone', 'email', 'wechat']);
  assert.equal(status.required, true); assert.equal(status.authenticated, false);
  assert.equal(Object.hasOwn(status, 'clientSource'), false); assert.equal(Object.hasOwn(status, 'workspaceOwnerId'), false);
  await env.call('/assets', { status: 401 });
  const login = await env.login();
  const authenticated = (await env.call('/auth/status', { token: login.token })).value;
  assert.equal(authenticated.ownerId, login.ownerId); assert.equal(authenticated.workspaceOwnerId, login.ownerId);
  assertClientSource(authenticated, 'miniapp');
  const profile = (await env.call('/auth/profile', { token: login.token })).value; assert.equal(profile.contacts.wechat.bound, true); assertClientSource(profile, 'miniapp');
  assert.deepEqual((await env.call('/assets', { token: login.token })).value, []);
  const snapshot = JSON.stringify(readStoreSnapshot(env.directory));
  for (const raw of [appSecret, sessionKey, openid('alice'), 'alice-login', login.token]) assert.equal(snapshot.includes(raw), false, raw + '不得写入身份持久数据');
  const repeated = await env.call('/auth/wechat/login', { method: 'POST', body: loginBody('alice-login'), status: 400 });
  assert.equal(repeated.value.code, 'WECHAT_CODE_USED'); assert.equal(env.exchanges.length, 1);
});

test('微信登录 HTTP：同微信并发登录与重启保持同owner，不同微信的记录及私有媒体隔离', async t => {
  const env = await httpFixture(t);
  const [first, parallel] = await Promise.all([env.login('alice-first'), env.login('alice-parallel')]);
  assert.equal(first.ownerId, parallel.ownerId);
  const sameCode = await Promise.all([0, 1].map(async () => {
    const response = await env.request('/auth/wechat/login', { method: 'POST', body: loginBody('alice-concurrent-code') });
    return { status: response.status, value: await response.json() };
  }));
  assert.deepEqual(sameCode.map(item => item.status).sort(), [200, 400]);
  assert.equal(sameCode.find(item => item.status === 400).value.code, 'WECHAT_CODE_USED');
  assert.equal(env.exchanges.filter(code => code === 'alice-concurrent-code').length, 1);
  const second = await env.login('bob-first'); assert.notEqual(second.ownerId, first.ownerId);
  const asset = await env.upload(first.token);
  const record = (await env.call('/records/profile', { method: 'POST', token: first.token, body: { title: '微信私有档案', data: {} }, status: 201 })).value;
  assert.equal((await env.call('/assets', { token: first.token })).value[0].id, asset.id);
  assert.deepEqual((await env.call('/assets', { token: second.token })).value, []);
  await env.call('/records/profile/' + record.id, { token: second.token, status: 404 });
  const own = await env.request(asset.url.slice(4), { token: first.token }); assert.equal(own.status, 200); assert.deepEqual(Buffer.from(await own.arrayBuffer()), png);
  await env.call(asset.url.slice(4), { token: second.token, status: 404 });
  const stale = await env.call('/assets', { token: second.token, headers: { 'X-Workspace-Owner': first.ownerId }, status: 409 }); assert.equal(stale.value.code, 'WORKSPACE_CHANGED');
  await env.restart();
  const restartedProfile = (await env.call('/auth/profile', { token: first.token })).value;
  assert.equal(restartedProfile.ownerId, first.ownerId); assertClientSource(restartedProfile, 'miniapp');
  assertClientSource((await env.call('/auth/status', { token: first.token, headers: { 'x-client-source': 'web' } })).value, 'miniapp');
  assert.equal((await env.call('/assets', { token: first.token })).value[0].id, asset.id);
  assert.equal((await env.call('/auth/wechat/login', { method: 'POST', body: loginBody('alice-first'), status: 400 })).value.code, 'WECHAT_CODE_USED', '服务重启不会让已兑换code重新可用');
  assert.equal((await env.login('alice-after-restart')).ownerId, first.ownerId);
});

test('微信登录 HTTP：无效、撤销和跨transport凭据不会降级匿名或撤销其他会话', async t => {
  const otpConfig = config({ otpBridge: { url: 'https://otp-fixture.invalid/send', apiKey: 'fixture-only-otp-key' } });
  const env = await httpFixture(t, { required: false, identityConfig: otpConfig, otp: true });
  const first = await env.login('alice-token'), second = await env.login('bob-token');
  const cookieLogin = await env.otpLogin('cookie@example.test'); assert(cookieLogin.cookie);
  for (const token of ['ysmp_' + 'a'.repeat(43), cookieLogin.cookie.split('=')[1]]) {
    const rejected = await env.call('/assets', { token, status: 401 }); assert.equal(rejected.value.code, 'AUTH_SESSION_INVALID');
  }
  await env.call('/assets', { cookie: 'yunshu_identity=' + first.token, status: 200 });
  assert.equal((await env.call('/auth/status', { cookie: 'yunshu_identity=' + first.token })).value.authenticated, false);
  const stale = await env.call('/auth/logout', { method: 'POST', token: second.token, headers: { 'X-Workspace-Owner': first.ownerId }, body: {}, status: 409 }); assert.equal(stale.value.code, 'WORKSPACE_CHANGED');
  await env.call('/auth/logout', { method: 'POST', token: first.token, body: {} });
  assert.equal((await env.call('/assets', { token: first.token, status: 401 })).value.code, 'AUTH_SESSION_INVALID');
  assert.equal((await env.call('/auth/profile', { token: second.token })).value.ownerId, second.ownerId);
  await env.restart();
  await env.call('/auth/status', { token: first.token, status: 401 });
  assert.equal((await env.call('/auth/profile', { cookie: cookieLogin.cookie })).value.authenticated, true);
});

test('微信绑定 HTTP：原账号通过OTP bearer绑定微信，两端登录保持同owner且不换会话', async t => {
  const env = await httpFixture(t, { identityConfig: config({ otpBridge: { url: 'https://otp-fixture.invalid/send', apiKey: 'fixture-only-otp-key' } }), otp: true });
  const otp = await env.otpLogin('existing@example.test', 'bearer'); tokensOnly(otp); assert.equal(otp.cookie, undefined);
  const sessions = () => [...env.app.store.maps.records.values()].filter(record => record.type === 'identity-session' && record.ownerId === otp.ownerId);
  assert.deepEqual(sessions().map(record => record.data.clientSource), ['web']);
  const linked = await env.call('/auth/wechat/link', { method: 'POST', token: otp.token, body: loginBody('alice-link') });
  assert.equal(linked.value.ownerId, otp.ownerId); assert.equal(linked.value.contacts.wechat.bound, true); assert.equal(linked.value.token, undefined);
  assert.equal(linked.response.headers.get('set-cookie'), null);
  assert.deepEqual(sessions().map(record => record.data.clientSource), ['web'], '微信绑定不能把原OTP会话改成小程序来源');
  assert.equal((await env.login('alice-login-linked')).ownerId, otp.ownerId);
  assert.deepEqual(sessions().map(record => record.data.clientSource).sort(), ['miniapp', 'web']);
  assert.equal((await env.call('/auth/profile', { token: otp.token })).value.ownerId, otp.ownerId);
  await env.restart();
  assert.equal((await env.login('alice-login-linked-after-restart')).ownerId, otp.ownerId);
});

test('微信绑定 HTTP：不能把其他owner已有微信合并到当前账号，匿名与旧页不得绑定', async t => {
  const env = await httpFixture(t, { identityConfig: config({ otpBridge: { url: 'https://otp-fixture.invalid/send', apiKey: 'fixture-only-otp-key' } }), otp: true });
  const wechat = await env.login('alice-original'), otp = await env.otpLogin('separate@example.test', 'bearer');
  const conflict = await env.call('/auth/wechat/link', { method: 'POST', token: otp.token, body: loginBody('alice-conflict'), status: 409 }); assert.equal(conflict.value.code, 'AUTH_LINK_CONFLICT');
  const stale = await env.call('/auth/wechat/link', { method: 'POST', token: otp.token, headers: { 'X-Workspace-Owner': wechat.ownerId }, body: loginBody('bob-stale-link'), status: 409 }); assert.equal(stale.value.code, 'WORKSPACE_CHANGED');
  await env.call('/auth/wechat/link', { method: 'POST', body: loginBody('bob-anonymous-link'), status: 401 });
  assert.equal((await env.call('/auth/profile', { token: otp.token })).value.contacts.wechat, undefined);
  assert.equal((await env.login('alice-still-original')).ownerId, wechat.ownerId);
});

test('微信绑定 HTTP：兑换等待期间退出会话，迟到响应不能完成绑定', async t => {
  let release, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const env = await httpFixture(t, {
    identityConfig: config({ otpBridge: { url: 'https://otp-fixture.invalid/send', apiKey: 'fixture-only-otp-key' } }), otp: true,
    reply: async () => { started(); return pending; },
  });
  const otp = await env.otpLogin('race@example.test', 'bearer');
  const linking = env.call('/auth/wechat/link', { method: 'POST', token: otp.token, body: loginBody('race-link'), status: 401 });
  await waiting;
  await env.call('/auth/logout', { method: 'POST', token: otp.token, body: {} });
  release(jsonResponse({ openid: openid('race'), session_key: sessionKey }));
  await linking;
  assert.equal([...env.app.store.maps.records.values()].filter(record => record.type === 'identity-account' && record.data.channel === 'wechat').length, 0);
});

test('微信登录 HTTP：未配置、未同意协议、非法输入及跨来源均在兑换前拒绝', async t => {
  const noConfig = await httpFixture(t, { required: false, identityConfig: config({ wechat: { appId, appSecret: '' } }) });
  assert.deepEqual((await noConfig.call('/auth/status')).value.wechat, { configured: false });
  assert.equal((await noConfig.call('/auth/wechat/login', { method: 'POST', body: loginBody('unconfigured'), status: 503 })).value.code, 'WECHAT_NOT_CONFIGURED');
  assert.equal(noConfig.exchanges.length, 0);
  const env = await httpFixture(t);
  assert.equal((await env.call('/auth/wechat/login', { method: 'POST', body: { code: 'no-consent', agreementAccepted: false }, status: 400 })).value.code, 'AUTH_AGREEMENT_REQUIRED');
  for (const body of [loginBody('contains space'), loginBody(''), loginBody('x'.repeat(257)), loginBody('含中文'), { ...loginBody('injected'), ownerId: 'local' }, { ...loginBody('injected-openid'), openid: openid('alice') }]) {
    await env.call('/auth/wechat/login', { method: 'POST', body, status: 400 });
  }
  await env.call('/auth/wechat/login', { method: 'GET', status: 405 });
  await env.call('/auth/wechat/login', { method: 'POST', headers: { Origin: 'https://untrusted-origin.invalid' }, body: loginBody('cross-origin'), status: 403 });
  assert.equal(env.exchanges.length, 0);
});

test('微信登录 HTTP：上游错误净化、不重试且不创建可登录身份', async t => {
  const cases = [
    { code: 'invalid-code', reply: () => jsonResponse({ errcode: 40029, errmsg: 'bad-secret-' + appSecret }), status: 400, error: 'WECHAT_CODE_INVALID' },
    { code: 'used-upstream-code', reply: () => jsonResponse({ errcode: 40163, errmsg: sessionKey }), status: 400, error: 'WECHAT_CODE_INVALID' },
    { code: 'rate-upstream', reply: () => jsonResponse({ errcode: 45011, errmsg: sessionKey }), status: 429, error: 'WECHAT_RATE_LIMIT' },
    { code: 'upstream-http', reply: () => jsonResponse({ echoed: sessionKey }, 503), status: 502, error: 'WECHAT_LOGIN_FAILED' },
    { code: 'malformed-json', reply: () => new Response('not-json-' + sessionKey), status: 502, error: 'WECHAT_LOGIN_FAILED' },
    { code: 'missing-openid', reply: () => jsonResponse({ session_key: sessionKey }), status: 502, error: 'WECHAT_LOGIN_FAILED' },
    { code: 'oversized-response', reply: () => jsonResponse({ openid: openid('alice'), session_key: sessionKey, padding: 'x'.repeat(20000) }), status: 502, error: 'WECHAT_LOGIN_FAILED' },
    { code: 'fetch-failure', reply: () => { throw new Error('network failure with ' + appSecret); }, status: 502, error: 'WECHAT_LOGIN_FAILED' },
  ];
  const env = await httpFixture(t, { reply: code => cases.find(item => item.code === code).reply() });
  for (const item of cases) {
    const failed = await env.call('/auth/wechat/login', { method: 'POST', body: loginBody(item.code), status: item.status });
    assert.equal(failed.value.code, item.error, item.code);
    for (const raw of [appSecret, sessionKey, openid('alice')]) assert.equal(JSON.stringify(failed.value).includes(raw), false);
  }
  assert.equal(env.exchanges.length, cases.length, '任何兑换失败都不自动重试');
  assert.equal([...env.app.store.maps.records.values()].filter(record => ['identity-account', 'identity-session'].includes(record.type)).length, 0);
});

test('微信会话：到期bearer立即拒绝，不能依赖匿名工作区继续执行', async t => {
  const env = await identityFixture(t, { extra: { sessionTtlSeconds: 3600 } });
  const login = (await env.call('wechat/login', loginBody('expiry-login'))).value; tokensOnly(login);
  assert.equal((await env.call('profile', undefined, login.token)).value.ownerId, login.ownerId);
  env.advance(3600_001);
  await assert.rejects(env.call('status', undefined, login.token), { status: 401, code: 'AUTH_SESSION_INVALID' });
});

test('微信登录：账号/会话持久化失败不留下内存身份或可恢复的新会话', async t => {
  const env = await identityFixture(t);
  const persist = env.store.persist.bind(env.store); let writes = 0;
  env.store.persist = async () => { if (++writes === 2) throw new Error('fixture identity persistence failure'); return persist(); };
  await assert.rejects(env.call('wechat/login', loginBody('persistence-failure')), /fixture identity persistence failure/);
  assert.equal(env.exchanges.length, 1);
  assert.equal([...env.store.maps.records.values()].filter(record => ['identity-account', 'identity-session'].includes(record.type)).length, 0);
  assert.equal(readStoreSnapshot(env.directory).records.filter(record => ['identity-account', 'identity-session'].includes(record.type)).length, 0);
});

test('微信绑定 HTTP：持久化失败回滚新绑定，原账号会话保留且重启后没有隐藏关联', async t => {
  const env = await httpFixture(t, { identityConfig: config({ otpBridge: { url: 'https://otp-fixture.invalid/send', apiKey: 'fixture-only-otp-key' } }), otp: true });
  const otp = await env.otpLogin('bind-persist@example.test', 'bearer');
  const persist = env.app.store.persist.bind(env.app.store); let writes = 0;
  env.app.store.persist = async () => { if (++writes === 2) throw new Error('fixture binding persistence failure'); return persist(); };
  await env.call('/auth/wechat/link', { method: 'POST', token: otp.token, body: loginBody('alice-bind-persistence'), status: 500 });
  assert.equal((await env.call('/auth/profile', { token: otp.token })).value.contacts.wechat, undefined);
  assert.equal(readStoreSnapshot(env.directory).records.filter(record => record.type === 'identity-account' && record.data.channel === 'wechat').length, 0);
  await env.restart();
  assert.equal((await env.call('/auth/profile', { token: otp.token })).value.contacts.wechat, undefined);
  assert.notEqual((await env.login('alice-after-failed-binding')).ownerId, otp.ownerId);
});

test('微信登录：30次/分钟限流跨重启保持，伪造转发地址不能绕过，窗口后恢复', async t => {
  const env = await identityFixture(t, { reply: () => jsonResponse({ errcode: 40029 }) });
  for (let index = 0; index < 30; index++) {
    await assert.rejects(env.call('wechat/login', loginBody('rate-' + index)), { status: 400, code: 'WECHAT_CODE_INVALID' });
  }
  await env.restart();
  await assert.rejects(env.call('wechat/login', loginBody('rate-over-limit'), undefined, { 'x-forwarded-for': '192.0.2.10', 'x-real-ip': '192.0.2.11' }), { status: 429, code: 'WECHAT_RATE_LIMIT' });
  assert.equal(env.exchanges.length, 30);
  env.advance(60_001);
  await assert.rejects(env.call('wechat/login', loginBody('rate-after-window')), { status: 400, code: 'WECHAT_CODE_INVALID' });
  assert.equal(env.exchanges.length, 31);
});

test('微信登录：精确可信代理使用单个真实IP隔离限流，非法多IP头落回连接来源', async t => {
  const env = await identityFixture(t, { extra: { trustedProxyIps: ['127.0.0.1'] }, reply: () => jsonResponse({ errcode: 40029 }) });
  const call = (code, extraHeaders = {}) => env.call('wechat/login', loginBody(code), undefined, extraHeaders, '::ffff:127.0.0.1');
  for (let index = 0; index < 30; index++) {
    await assert.rejects(call('proxy-client-a-' + index, { 'x-real-ip': '198.51.100.10' }), { status: 400, code: 'WECHAT_CODE_INVALID' });
  }
  await assert.rejects(call('proxy-client-a-over-limit', { 'x-real-ip': '198.51.100.10' }), { status: 429, code: 'WECHAT_RATE_LIMIT' });
  await assert.rejects(call('proxy-client-b', { 'x-real-ip': '198.51.100.11' }), { status: 400, code: 'WECHAT_CODE_INVALID' });
  assert.equal(env.exchanges.length, 31, '同一可信代理上的其他客户端仍可兑换');
  for (let index = 0; index < 30; index++) {
    await assert.rejects(call('proxy-no-real-ip-' + index), { status: 400, code: 'WECHAT_CODE_INVALID' });
  }
  for (const [index, invalid] of ['198.51.100.12, 198.51.100.13', '198.51.100.12:8080'].entries()) {
    await assert.rejects(call('proxy-invalid-' + index, { 'x-real-ip': invalid, 'x-forwarded-for': '198.51.100.14' }), { status: 429, code: 'WECHAT_RATE_LIMIT' });
  }
  assert.equal(env.exchanges.length, 61, '非法多IP或带端口的头不能开辟新的来源桶');
});


test('verified Mini Program login persists miniapp source and ignores caller-controlled classification hints', async t => {
  const env = await identityFixture(t);
  await assert.rejects(env.call('wechat/login', { ...loginBody('client-source-body'), clientSource: 'web' }), { code: 'AUTH_INPUT' });
  assert.equal(env.exchanges.length, 0);
  const login = (await env.call('wechat/login', loginBody('client-source-wechat'), undefined, { 'x-client-source': 'web', 'x-billing-source': 'web' })).value;
  const request = { headers: { authorization: 'Bearer ' + login.token, 'x-client-source': 'web' }, body: { clientSource: 'web' } };
  const context = env.identity.authenticateContext(request);
  assert.deepEqual(context, { ownerId: login.ownerId, clientSource: 'miniapp' });
  assert(Object.isFrozen(context));
  const session = [...env.store.maps.records.values()].find(record => record.type === 'identity-session');
  assert.equal(session.data.clientSource, 'miniapp');
  session.data.privateStatusCanary = 'never-public-session-data';
  for (const path of ['status', 'profile']) assertClientSource((await env.call(path, undefined, login.token, { 'x-client-source': 'web', 'x-billing-source': 'web' })).value, 'miniapp');
  await env.store.persist();
  await env.restart();
  assert.deepEqual(env.identity.authenticateContext(request), { ownerId: login.ownerId, clientSource: 'miniapp' });
  for (const path of ['status', 'profile']) assertClientSource((await env.call(path, undefined, login.token, { 'x-client-source': 'web' })).value, 'miniapp');
});

test('a historical WeChat bearer without source remains unknown rather than inferring miniapp from account or transport', async t => {
  const env = await identityFixture(t);
  const login = (await env.call('wechat/login', loginBody('legacy-wechat-source'))).value;
  const session = [...env.store.maps.records.values()].find(record => record.type === 'identity-session');
  for (const source of [undefined, 'MINIAPP']) {
    const current = [...env.store.maps.records.values()].find(record => record.id === session.id);
    if (source === undefined) delete current.data.clientSource; else current.data.clientSource = source;
    await env.store.persist(); await env.restart();
    assert.deepEqual(env.identity.authenticateContext({ headers: { authorization: 'Bearer ' + login.token, 'x-client-source': 'miniapp' } }), { ownerId: login.ownerId, clientSource: 'unknown' });
    for (const path of ['status', 'profile']) assertClientSource((await env.call(path, undefined, login.token, { 'x-client-source': 'miniapp' })).value, 'unknown');
  }
});

test('应用接线：绑定后同owner共钱包，微信与OTP bearer报价保留各自认证来源且忽略伪造端标记', async t => {
  const env = await httpFixture(t, { identityConfig: config({ otpBridge: { url: 'https://otp-fixture.invalid/send', apiKey: 'fixture-only-otp-key' } }), otp: true });
  const web = await env.otpLogin('source-wiring@example.test', 'bearer'); tokensOnly(web);
  await env.call('/auth/wechat/link', { method: 'POST', token: web.token, body: loginBody('alice-source-link') });
  const miniapp = await env.login('alice-source-login'); assert.equal(miniapp.ownerId, web.ownerId);
  const assertSources = async () => {
    for (const [token, source, forged] of [[web.token, 'web', 'miniapp'], [miniapp.token, 'miniapp', 'web']]) {
      for (const path of ['/auth/status', '/auth/profile']) {
        const view = (await env.call(path, { token, headers: { 'x-client-source': forged, 'x-billing-source': forged } })).value;
        assert.equal(view.ownerId, web.ownerId); assertClientSource(view, source);
      }
    }
  };
  await assertSources();
  const quote = async (token, forgedSource) => (await env.call('/creative/quote', { method: 'POST', token, headers: { 'x-client-source': forgedSource, 'x-billing-source': forgedSource }, body: { tool: 'chat', prompt: '受控来源报价，不提交生成', settings: {}, clientSource: forgedSource } })).value;
  const webQuote = await quote(web.token, 'miniapp'), miniappQuote = await quote(miniapp.token, 'web');
  assert.equal(webQuote.clientSource, 'web', 'OTP bearer来源不能由传输方式或自报字段改成小程序');
  assert.equal(miniappQuote.clientSource, 'miniapp', '微信code2Session会话不能由自报字段改成Web');
  assert.equal(webQuote.credits, 0); assert.equal(miniappQuote.credits, 0); assert.notEqual(webQuote.fingerprint, miniappQuote.fingerprint);
  const summary = async token => (await env.call('/account/summary', { token })).value;
  const webSummary = await summary(web.token), miniappSummary = await summary(miniapp.token);
  assert.equal(webSummary.ownerId, web.ownerId); assert.deepEqual(miniappSummary, webSummary); assert.equal(webSummary.balance, 0);
  assert.equal(webSummary.paymentConfigured, false);
  await env.restart();
  await assertSources();
  assert.equal((await quote(web.token, 'miniapp')).clientSource, 'web'); assert.equal((await quote(miniapp.token, 'web')).clientSource, 'miniapp');
  assert.deepEqual(env.exchanges, ['alice-source-link', 'alice-source-login']);
});
