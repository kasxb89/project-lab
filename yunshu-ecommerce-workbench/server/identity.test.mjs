import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIdentity } from './identity.mjs';
import { Store, readStoreSnapshot } from './store.mjs';
import { captureContext, currentClientSource, currentOwner, withClientSource, withContext, withOwner } from './tenant-context.mjs';

const phone = '13800000000';
const email = 'Creator@Example.test';
const response = () => ({ headers: {}, setHeader(name, value) { this.headers[name.toLowerCase()] = value; } });
async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-identity-'));
  let clock = Date.UTC(2026, 9, 21), store = new Store(directory); await store.init();
  const calls = [];
  const config = options.noConfig ? {} : { secret: 'test-only-identity-secret-at-least-32-characters', otpBridge: { url: 'https://otp-bridge.invalid/send', apiKey: 'test-only-bridge-key' }, secureCookie: true, ...options.config };
  const fetchImpl = async (url, input) => {
    assert.equal(new URL(url).hostname, 'otp-bridge.invalid', '禁止测试发送真实短信或邮件');
    const body = JSON.parse(input.body); calls.push({ body, headers: input.headers });
    return options.bridge ? options.bridge(body) : new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
  };
  let identity = createIdentity({ store, config, fetchImpl, now: () => clock });
  t.after(async () => { await store.close(); await rm(directory, { recursive: true, force: true }); });
  const call = async (path, body, cookie, method = body ? 'POST' : 'GET', headers = {}) => {
    const reply = response(), request = { headers: { ...(cookie ? { cookie } : {}), ...headers }, socket: { remoteAddress: '127.0.0.1' } };
    let result;
    const handled = await identity.handle(request, reply, '/api/auth/' + path, method, { readJson: async () => body, json: (_, value) => { result = value; } });
    assert.equal(handled, true); return { value: result, headers: reply.headers, cookie: reply.headers['set-cookie']?.split(';')[0] };
  };
  return { calls, config, call, directory, advance(milliseconds) { clock += milliseconds; }, get identity() { return identity; }, get store() { return store; }, async restart() { await store.close(); store = new Store(directory); await store.init(); identity = createIdentity({ store, config, fetchImpl, now: () => clock }); } };
}
const send = (env, destination = phone, channel = 'phone') => env.call('code', { channel, destination });
const verify = (env, challengeId, code, extra = {}) => env.call('verify', { challengeId, code, agreementAccepted: true, ...extra });
async function assertPublicClientSource(env, request, clientSource) {
  const status = env.identity.status(request), profile = (await env.call('profile', undefined, undefined, 'GET', request.headers)).value;
  assert.deepEqual(Object.keys(status).sort(), ['authenticated', 'channels', 'clientSource', 'configured', 'expiresAt', 'ownerId']);
  assert.deepEqual(Object.keys(profile).sort(), ['authenticated', 'clientSource', 'configured', 'contacts', 'createdAt', 'nickname', 'ownerId']);
  for (const value of [status, profile]) {
    assert.equal(value.authenticated, true); assert.equal(value.clientSource, clientSource);
    assert(['web', 'miniapp', 'unknown'].includes(value.clientSource));
    assert.doesNotMatch(JSON.stringify(value), /tokenDigest|privateStatusCanary|never-public-session-data/);
  }
}

test('未配置真实桥接时返回503，不提供模拟验证码，状态不披露身份', async t => {
  const env = await fixture(t, { noConfig: true });
  assert.deepEqual((await env.call('status')).value, { configured: false, authenticated: false, channels: ['phone', 'email'] });
  await assert.rejects(send(env), { status: 503, code: 'OTP_NOT_CONFIGURED' }); assert.equal(env.calls.length, 0);
  assert.equal(env.store.maps.records.size, 0);
});

test('六位OTP只交给配置的桥接，HMAC存储，公开响应没有验证码或收件人', async t => {
  const env = await fixture(t), sent = await send(env);
  assert.match(env.calls[0].body.code, /^\d{6}$/); assert.equal(env.calls[0].body.destination, '+8613800000000');
  assert.equal(env.calls[0].headers.Authorization, 'Bearer test-only-bridge-key');
  assert.deepEqual(Object.keys(sent.value).sort(), ['challengeId', 'expiresIn', 'retryAfter']);
  const record = env.store.maps.records.get(sent.value.challengeId);
  assert.match(record.data.codeDigest, /^[a-f0-9]{64}$/); assert.match(record.data.identityDigest, /^[a-f0-9]{64}$/);
  assert.equal(record.data.code, undefined); assert.equal(record.data.destination, undefined);
  assert.equal(record.ownerId, '__identity__');
});

test('桥接发送失败使验证码永久不可用，仍保留60秒发送限流', async t => {
  const env = await fixture(t, { bridge: body => new Response(JSON.stringify({ ok: false, echoedCode: body.code }), { status: 503 }) });
  await assert.rejects(send(env), { code: 'OTP_SEND_FAILED', status: 503 });
  const challenge = [...env.store.maps.records.values()][0];
  assert.equal(challenge.data.status, 'failed'); assert.equal(challenge.data.codeDigest, undefined);
  await assert.rejects(verify(env, challenge.id, env.calls[0].body.code), { code: 'OTP_INVALID' });
  await assert.rejects(send(env), { code: 'OTP_RATE_LIMIT', status: 429 }); assert.equal(env.calls.length, 1);
});

test('发送未获桥接确认期间不能验证；成功后才启用', async t => {
  let release; const pending = new Promise(resolve => { release = resolve; });
  const env = await fixture(t, { bridge: () => pending });
  const sending = send(env);
  while (!env.calls.length) await new Promise(resolve => setTimeout(resolve, 1));
  const challenge = [...env.store.maps.records.values()][0];
  await assert.rejects(verify(env, challenge.id, env.calls[0].body.code), { code: 'OTP_INVALID' });
  release(new Response(JSON.stringify({ ok: true })));
  const sent = await sending;
  assert.equal((await verify(env, sent.value.challengeId, env.calls[0].body.code)).value.authenticated, true);
});

test('五次错误后锁定，正确旧验证码也不能使用；协议须明确同意', async t => {
  const env = await fixture(t), sent = await send(env), code = env.calls[0].body.code;
  await assert.rejects(verify(env, sent.value.challengeId, code, { agreementAccepted: false }), { code: 'AUTH_AGREEMENT_REQUIRED' });
  const wrong = code === '000000' ? '999999' : '000000';
  for (let index = 0; index < 5; index++) await assert.rejects(verify(env, sent.value.challengeId, wrong), { code: 'OTP_INVALID' });
  await assert.rejects(verify(env, sent.value.challengeId, code), { code: 'OTP_INVALID' });
  assert.equal(env.store.maps.records.get(sent.value.challengeId).data.attempts, 5);
  assert.equal([...env.store.maps.records.values()].some(record => record.type === 'identity-session'), false);
});

test('OTP五分钟过期，发送新验证码会使上一条失效', async t => {
  const env = await fixture(t), first = await send(env), firstCode = env.calls[0].body.code;
  env.advance(60_000); const second = await send(env), secondCode = env.calls[1].body.code;
  await assert.rejects(verify(env, first.value.challengeId, firstCode), { code: 'OTP_INVALID' });
  env.advance(300_001); await assert.rejects(verify(env, second.value.challengeId, secondCode), { code: 'OTP_INVALID' });
});

test('验证码并发核销只能成功一次，Cookie HttpOnly Strict Secure且服务端只存token hash', async t => {
  const env = await fixture(t), sent = await send(env), code = env.calls[0].body.code;
  const outcomes = await Promise.allSettled([verify(env, sent.value.challengeId, code), verify(env, sent.value.challengeId, code)]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  const signedIn = outcomes.find(item => item.status === 'fulfilled').value;
  assert.match(signedIn.headers['set-cookie'], /HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+; Secure/);
  const session = [...env.store.maps.records.values()].filter(record => record.type === 'identity-session'); assert.equal(session.length, 1);
  const rawToken = signedIn.cookie.split('=')[1]; assert.match(session[0].data.tokenDigest, /^[a-f0-9]{64}$/); assert.notEqual(session[0].data.tokenDigest, rawToken); assert.equal(session[0].data.token, undefined);
  await assert.rejects(verify(env, sent.value.challengeId, code), { code: 'OTP_INVALID' });
});

test('稳定ownerId、持久会话与同域媒体认证跨重启可用，退出立即撤销', async t => {
  const env = await fixture(t), sent = await send(env), signedIn = await verify(env, sent.value.challengeId, env.calls[0].body.code);
  const owner = signedIn.value.ownerId, cookie = signedIn.cookie;
  assert.equal(env.identity.authenticate({ headers: { cookie } }), owner);
  await env.restart(); assert.equal(env.identity.authenticate({ headers: { cookie } }), owner);
  const status = (await env.call('status', undefined, cookie)).value;
  assert.equal(status.ownerId, owner); assert.equal(status.authenticated, true); assert.equal(status.destination, undefined);
  env.advance(60_000); const next = await send(env, '+86 13800000000');
  assert.equal((await verify(env, next.value.challengeId, env.calls[1].body.code)).value.ownerId, owner);
  await env.call('logout', {}, cookie);
  assert.equal(env.identity.authenticate({ headers: { cookie } }), undefined);
  const snapshot = readStoreSnapshot(env.directory); assert.doesNotMatch(JSON.stringify(snapshot), /test-only-bridge-key|test-only-identity-secret|\+8613800000000/);
});

test('不同短信/邮箱身份隔离，邮箱大小写规范化；会话不能跨账号读取资产', async t => {
  const env = await fixture(t), sentPhone = await send(env), signedPhone = await verify(env, sentPhone.value.challengeId, env.calls[0].body.code);
  const sentEmail = await send(env, email, 'email'), signedEmail = await verify(env, sentEmail.value.challengeId, env.calls[1].body.code);
  assert.equal(env.calls[1].body.destination, email.toLowerCase()); assert.notEqual(signedPhone.value.ownerId, signedEmail.value.ownerId);
  const asset = { id: crypto.randomUUID(), name: 'private.png' };
  withOwner(signedPhone.value.ownerId, () => env.store.assets.set(asset.id, asset));
  withOwner(env.identity.authenticate({ headers: { cookie: signedEmail.cookie } }), () => assert.equal(env.store.assets.get(asset.id), undefined));
  withOwner(env.identity.authenticate({ headers: { cookie: signedPhone.cookie } }), () => assert.equal(env.store.assets.get(asset.id).name, 'private.png'));
  env.advance(60_000); const again = await send(env, email.toLowerCase(), 'email'); assert.equal((await verify(env, again.value.challengeId, env.calls[2].body.code)).value.ownerId, signedEmail.value.ownerId);
});

test('会话超时和伪造cookie不可认证，同源每小时请求上限跨收件人执行', async t => {
  const env = await fixture(t, { config: { sessionTtlSeconds: 3600 } }), sent = await send(env), signed = await verify(env, sent.value.challengeId, env.calls[0].body.code);
  assert.equal(env.identity.authenticate({ headers: { cookie: 'yunshu_identity=' + 'a'.repeat(43) } }), undefined);
  env.advance(3600_001); assert.equal(env.identity.authenticate({ headers: { cookie: signed.cookie } }), undefined);
  for (let index = 0; index < 20; index++) await send(env, `test-${index}@example.test`, 'email');
  await assert.rejects(send(env, 'one-more@example.test', 'email'), { code: 'OTP_RATE_LIMIT', status: 429 });
});

async function signInForLink(env, target = phone, channel = 'phone') {
  const sent = await send(env, target, channel);
  return verify(env, sent.value.challengeId, env.calls.at(-1).body.code);
}
const linkCode = (env, cookie, target = email, channel = 'email') => env.call('link/code', { channel, destination: target }, cookie);
const linkVerify = (env, cookie, challengeId, code) => env.call('link/verify', { challengeId, code }, cookie);

test('profile只返回当前账户掩码；绑定邮箱后两种登录方式保持同一owner且跨重启有效', async t => {
  const env = await fixture(t), login = await signInForLink(env);
  const before = (await env.call('profile', undefined, login.cookie)).value;
  assert.equal(before.contacts.phone.masked, '+86138****0000'); assert.equal(before.contacts.email, undefined);
  const sent = await linkCode(env, login.cookie), code = env.calls.at(-1).body.code;
  assert.equal(env.calls.at(-1).body.purpose, 'link-account');
  const linked = await linkVerify(env, login.cookie, sent.value.challengeId, code);
  assert.equal(linked.value.ownerId, login.value.ownerId); assert.equal(linked.cookie, undefined);
  assert.deepEqual(linked.value.contacts.email, { bound: true, masked: 'c***@example.test' });
  assert.equal(linked.value.createdAt, before.createdAt);
  assert.equal(JSON.stringify([...env.store.maps.records.values()]).includes('creator@example.test'), false);
  assert.equal(JSON.stringify(linked.value).includes('identityDigest'), false);
  env.advance(60_001);
  const emailLogin = await signInForLink(env, email.toLowerCase(), 'email');
  assert.equal(emailLogin.value.ownerId, login.value.ownerId);
  await env.restart();
  assert.equal((await env.call('profile', undefined, emailLogin.cookie)).value.contacts.phone.bound, true);
});

test('绑定挑战隔离用途、owner和会话；不能用登录码或其他会话挑战替换绑定', async t => {
  const env = await fixture(t), login = await signInForLink(env), sent = await linkCode(env, login.cookie), code = env.calls.at(-1).body.code;
  await assert.rejects(verify(env, sent.value.challengeId, code), { code: 'OTP_INVALID' });
  env.advance(60_001); const other = await signInForLink(env, '13900000000');
  await assert.rejects(linkVerify(env, other.cookie, sent.value.challengeId, code), { code: 'OTP_INVALID' });
  const sameOwnerSession = await signInForLink(env);
  assert.equal(sameOwnerSession.value.ownerId, login.value.ownerId);
  await assert.rejects(linkVerify(env, sameOwnerSession.cookie, sent.value.challengeId, code), { code: 'OTP_INVALID' });
  assert.equal((await linkVerify(env, login.cookie, sent.value.challengeId, code)).value.contacts.email.bound, true);
});

test('已有其他owner的邮箱不会合并工作区或更换当前登录身份', async t => {
  const env = await fixture(t), phoneLogin = await signInForLink(env), emailLogin = await signInForLink(env, email, 'email');
  env.advance(60_001); const sent = await linkCode(env, phoneLogin.cookie), code = env.calls.at(-1).body.code;
  await assert.rejects(linkVerify(env, phoneLogin.cookie, sent.value.challengeId, code), { code: 'AUTH_LINK_CONFLICT', status: 409 });
  const first = (await env.call('profile', undefined, phoneLogin.cookie)).value;
  assert.equal(first.ownerId, phoneLogin.value.ownerId); assert.equal(first.contacts.email, undefined);
  assert.equal((await env.call('profile', undefined, emailLogin.cookie)).value.ownerId, emailLogin.value.ownerId);
  assert.equal([...env.store.maps.records.values()].filter(record => record.type === 'identity-account').length, 2);
});

test('绑定并发只核销一次，已有渠道不可被新地址替换', async t => {
  const env = await fixture(t), login = await signInForLink(env), sent = await linkCode(env, login.cookie), code = env.calls.at(-1).body.code;
  const results = await Promise.allSettled([linkVerify(env, login.cookie, sent.value.challengeId, code), linkVerify(env, login.cookie, sent.value.challengeId, code)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  await assert.rejects(linkCode(env, login.cookie, 'another@example.test'), { code: 'AUTH_ALREADY_LINKED', status: 409 });
  assert.equal([...env.store.maps.records.values()].filter(record => record.type === 'identity-account' && record.ownerId === login.value.ownerId).length, 2);
});

test('绑定要求有效登录、拒绝旧页owner，退出后未完成挑战不能核销', async t => {
  const env = await fixture(t);
  assert.deepEqual((await env.call('profile')).value, { authenticated: false, configured: true, contacts: {} });
  await assert.rejects(linkCode(env), { code: 'AUTH_REQUIRED', status: 401 });
  const login = await signInForLink(env);
  await assert.rejects(env.call('link/code', { channel: 'email', destination: email }, login.cookie, 'POST', { 'x-workspace-owner': 'another-owner' }), { code: 'WORKSPACE_CHANGED', status: 409 });
  await assert.rejects(env.call('profile', undefined, login.cookie, 'GET', { 'x-workspace-owner': 'another-owner' }), { code: 'WORKSPACE_CHANGED', status: 409 });
  const sent = await linkCode(env, login.cookie), code = env.calls.at(-1).body.code;
  await env.call('logout', {}, login.cookie);
  await assert.rejects(linkVerify(env, login.cookie, sent.value.challengeId, code), { code: 'AUTH_REQUIRED', status: 401 });
});

test('绑定验证码沿用错误次数和过期限制，客户端不能注入owner或用途', async t => {
  const env = await fixture(t), login = await signInForLink(env), sent = await linkCode(env, login.cookie), code = env.calls.at(-1).body.code;
  await assert.rejects(env.call('link/code', { channel: 'email', destination: 'x@example.test', ownerId: 'fake' }, login.cookie), { code: 'AUTH_INPUT' });
  await assert.rejects(env.call('link/verify', { challengeId: sent.value.challengeId, code, ownerId: login.value.ownerId }, login.cookie), { code: 'AUTH_INPUT' });
  const wrong = code === '000000' ? '999999' : '000000';
  for(let index=0; index<5; index++) await assert.rejects(linkVerify(env, login.cookie, sent.value.challengeId, wrong), { code: 'OTP_INVALID' });
  await assert.rejects(linkVerify(env, login.cookie, sent.value.challengeId, code), { code: 'OTP_INVALID' });
  env.advance(60_001); const expired = await linkCode(env, login.cookie), oldCode = env.calls.at(-1).body.code;
  env.advance(300_001); await assert.rejects(linkVerify(env, login.cookie, expired.value.challengeId, oldCode), { code: 'OTP_INVALID' });
  assert.equal((await env.call('profile', undefined, login.cookie)).value.contacts.email, undefined);
});

test('绑定持久化失败不留下可登录的新身份，也不泄露完整收件人', async t => {
  const env = await fixture(t), login = await signInForLink(env), sent = await linkCode(env, login.cookie), code = env.calls.at(-1).body.code;
  const persist = env.store.persist.bind(env.store); let failOnce = true;
  env.store.persist = async () => { if(failOnce){failOnce=false;throw new Error('fixture persistence failure');}return persist(); };
  await assert.rejects(linkVerify(env, login.cookie, sent.value.challengeId, code), /fixture persistence failure/);
  assert.equal((await env.call('profile', undefined, login.cookie)).value.contacts.email, undefined);
  await env.restart();
  assert.equal((await env.call('profile', undefined, login.cookie)).value.contacts.email, undefined);
});

test('旧页owner不能撤销新登录的会话；正确owner及匿名退出保持幂等', async t => {
  const env = await fixture(t), first = await signInForLink(env), second = await signInForLink(env, '13900000000');
  await assert.rejects(env.call('logout', {}, second.cookie, 'POST', { 'x-workspace-owner': first.value.ownerId }), { code: 'WORKSPACE_CHANGED', status: 409 });
  assert.equal((await env.call('profile', undefined, second.cookie)).value.authenticated, true);
  await env.call('logout', {}, second.cookie, 'POST', { 'x-workspace-owner': second.value.ownerId });
  assert.equal((await env.call('profile', undefined, second.cookie)).value.authenticated, false);
  assert.equal((await env.call('logout', {})).value.authenticated, false);
});


test('trusted tenant context survives asynchronous capture and restore without cross-request source leakage', async () => {
  assert.equal(currentOwner(), 'local'); assert.equal(currentClientSource(), 'unknown');
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const pending = ['web', 'miniapp'].map(clientSource => withContext({ ownerId: 'shared-owner', clientSource }, async () => {
    const captured = captureContext();
    assert(Object.isFrozen(captured));
    assert.throws(() => { captured.clientSource = 'unknown'; }, TypeError);
    await gate;
    assert.equal(currentOwner(), 'shared-owner'); assert.equal(currentClientSource(), clientSource);
    withOwner('shared-owner', () => assert.equal(currentClientSource(), clientSource));
    withOwner('different-owner', () => assert.equal(currentClientSource(), 'unknown'));
    return captured;
  }));
  release();
  const captured = await Promise.all(pending);
  for (const [index, context] of captured.entries()) await withContext(context, async () => {
    await Promise.resolve(); assert.equal(currentClientSource(), ['web', 'miniapp'][index]);
  });
  assert.equal(currentOwner(), 'local'); assert.equal(currentClientSource(), 'unknown');
});

test('owner-only legacy calls stay unknown and mutable inputs cannot relabel a frozen tenant context', () => {
  const input = { ownerId: 'owner-a', clientSource: 'web' };
  withContext(input, () => {
    input.clientSource = 'miniapp';
    assert.deepEqual(captureContext(), { ownerId: 'owner-a', clientSource: 'web' });
    withClientSource('miniapp', () => { assert.equal(currentOwner(), 'owner-a'); assert.equal(currentClientSource(), 'miniapp'); });
    withClientSource('forged', () => assert.equal(currentClientSource(), 'unknown'));
    assert.equal(currentClientSource(), 'web');
  });
  withOwner('owner-a', () => assert.deepEqual(captureContext(), { ownerId: 'owner-a', clientSource: 'unknown' }));
  withContext({ ownerId: 'owner-a', clientSource: 'MiniApp' }, () => assert.equal(currentClientSource(), 'unknown'));
});

test('OTP authentication fixes web source for both cookie and bearer regardless of client hints', async t => {
  const env = await fixture(t);
  const credentials = [];
  for (const [target, channel, sessionType] of [[phone, 'phone', undefined], [email, 'email', 'bearer']]) {
    const sent = await send(env, target, channel), code = env.calls.at(-1).body.code;
    await assert.rejects(verify(env, sent.value.challengeId, code, { clientSource: 'miniapp' }), { code: 'AUTH_INPUT' });
    const signed = await env.call('verify', { challengeId: sent.value.challengeId, code, agreementAccepted: true, ...(sessionType ? { sessionType } : {}) }, undefined, 'POST', { 'x-client-source': 'miniapp' });
    const headers = signed.value.token ? { authorization: 'Bearer ' + signed.value.token } : { cookie: signed.cookie };
    const request = { headers: { ...headers, 'x-client-source': 'miniapp', 'x-billing-source': 'miniapp' }, body: { clientSource: 'miniapp' } };
    const context = env.identity.authenticateContext(request);
    assert.deepEqual(context, { ownerId: signed.value.ownerId, clientSource: 'web' });
    assert(Object.isFrozen(context));
    assert.equal(env.identity.authenticate(request), signed.value.ownerId);
    const session = [...env.store.maps.records.values()].find(record => record.type === 'identity-session' && record.ownerId === signed.value.ownerId);
    assert.equal(session.data.clientSource, 'web');
    session.data.privateStatusCanary = 'never-public-session-data';
    await assertPublicClientSource(env, request, 'web');
    credentials.push({ request, ownerId: signed.value.ownerId });
  }
  await env.store.persist();
  await env.restart();
  for (const { request, ownerId } of credentials) {
    assert.deepEqual(env.identity.authenticateContext(request), { ownerId, clientSource: 'web' });
    await assertPublicClientSource(env, request, 'web');
  }
});

test('historical or invalid session sources stay unknown without transport-based backfilling', async t => {
  const env = await fixture(t);
  const credentials = [];
  for (const [target, channel, sessionType] of [[phone, 'phone', undefined], [email, 'email', 'bearer']]) {
    const sent = await send(env, target, channel);
    const signed = await verify(env, sent.value.challengeId, env.calls.at(-1).body.code, sessionType ? { sessionType } : {});
    const session = [...env.store.maps.records.values()].find(record => record.type === 'identity-session' && record.ownerId === signed.value.ownerId);
    if (sessionType) session.data.clientSource = 'not-a-trusted-source'; else delete session.data.clientSource;
    const headers = signed.value.token ? { authorization: 'Bearer ' + signed.value.token } : { cookie: signed.cookie };
    const request = { headers: { ...headers, 'x-client-source': 'web', 'x-billing-source': 'miniapp' } };
    await assertPublicClientSource(env, request, 'unknown');
    credentials.push({ request, ownerId: signed.value.ownerId });
  }
  await env.store.persist(); await env.restart();
  for (const { request, ownerId } of credentials) {
    assert.deepEqual(env.identity.authenticateContext(request), { ownerId, clientSource: 'unknown' });
    await assertPublicClientSource(env, request, 'unknown');
  }
  assert.equal(env.identity.authenticateContext({ headers: { 'x-client-source': 'miniapp' } }), undefined);
  for (const path of ['status', 'profile']) {
    const value = (await env.call(path, undefined, undefined, 'GET', { 'x-client-source': 'miniapp' })).value;
    assert.equal(value.authenticated, false); assert.equal(Object.hasOwn(value, 'clientSource'), false); assert.equal(Object.hasOwn(value, 'ownerId'), false);
  }
  assert.throws(() => env.identity.authenticateContext({ headers: { authorization: 'Bearer ysmp_' + 'a'.repeat(43), 'x-client-source': 'miniapp' } }), { code: 'AUTH_SESSION_INVALID' });
});
