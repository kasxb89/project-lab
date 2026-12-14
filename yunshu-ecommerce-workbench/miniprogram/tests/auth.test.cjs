const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const build = process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;
if (!build) throw new Error('请使用 node miniprogram/scripts/check.mjs 运行测试');
const { SessionStore } = require(path.join(build, 'lib/session.js'));
const { HttpClient, ApiError, normalizeApiBaseUrl } = require(path.join(build, 'lib/http.js'));
const { AuthClient } = require(path.join(build, 'lib/auth.js'));

const session = (letter = 'a', owner = 'user_example') => ({ token: 'ysmp_' + letter.repeat(43), ownerId: owner, expiresAt: new Date(Date.now() + 86400000).toISOString() });
const profile = (owner = 'user_example', wechat = true) => ({ authenticated: true, ownerId: owner, nickname: '测试账号', contacts: wechat ? { wechat: { bound: true } } : {} });
const status = (owner) => ({ configured: true, channels: ['phone', 'email', 'wechat'], wechat: { configured: true }, authenticated: !!owner, ...(owner ? { ownerId: owner } : {}) });
function fixture(handler, saved) {
  const memory = new Map(saved || []), requests = [];
  let loginCount = 0;
  const platform = {
    getStorageSync: key => memory.get(key),
    setStorageSync: (key, value) => memory.set(key, value),
    removeStorageSync: key => memory.delete(key),
    login: options => { loginCount++; options.success({ code: 'fresh-single-use-code-' + loginCount }); },
    request: options => { requests.push(options); handler(options); },
  };
  const sessions = new SessionStore(platform, 'https://video.example.com');
  let auth;
  const http = new HttpClient(platform, 'https://video.example.com', sessions, 15000, () => auth.invalidate());
  auth = new AuthClient(platform, http, sessions);
  return { platform, memory, requests, sessions, http, auth, logins: () => loginCount };
}
const ok = (request, data) => request.success({ statusCode: 200, data });
const reject = (request, code, statusCode = 401) => request.success({ statusCode, data: { error: '受控错误', code } });

test('业务查询参数独立编码且禁止凭据键，认证仍仅通过请求头',async()=>{
 const env=fixture(request=>ok(request,[])),issued=session();env.sessions.save(issued);
 await env.http.request('/api/records/role',{query:{archived:'1',search:'中文 & 查询'}});
 assert.equal(env.requests[0].url,'https://video.example.com/api/records/role?archived=1&search='+encodeURIComponent('中文 & 查询'));
 assert.equal(env.requests[0].header.Authorization,'Bearer '+issued.token);
 assert.equal(env.requests[0].url.includes(issued.token),false);
 for(const query of [{token:issued.token},{AppSecret:'private'},{code:'once'},{archived:Infinity},{search:{unexpected:true}}])await assert.rejects(env.http.request('/api/records/role',{query}));
 assert.equal(env.requests.length,1);
});

test('微信登录只提交新code和显式同意，重复点击共享一次提交，保存自有会话', async () => {
  const issued = session(); let pending;
  const env = fixture(request => {
    if (request.url.endsWith('/wechat/login')) { pending = request; return; }
    if (request.url.endsWith('/profile')) return ok(request, profile());
    throw new Error('Unexpected request');
  });
  const first = env.auth.login(true), second = env.auth.login(true);
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(env.logins(), 1); assert.equal(env.requests.length, 1);
  assert.deepEqual(pending.data, { code: 'fresh-single-use-code-1', agreementAccepted: true });
  assert.equal(pending.header.Authorization, undefined); assert.equal(pending.header['X-Workspace-Owner'], undefined);
  ok(pending, { authenticated: true, tokenType: 'Bearer', ...issued }); await first;
  assert.equal(env.auth.snapshot().authenticated, true); assert.equal(env.auth.snapshot().profile.nickname, '测试账号');
  assert.deepEqual(env.sessions.get(), issued);
  assert.equal(JSON.stringify(env.auth.snapshot()).includes(issued.token), false);
  assert.equal(env.requests[1].header.Authorization, 'Bearer ' + issued.token);
  assert.equal(env.requests[1].header['X-Workspace-Owner'], issued.ownerId);
  assert.equal(env.requests.some(request => request.url.includes(issued.token)), false);
});

test('未主动同意不调用微信或后台，失败响应不创建本地账号', async () => {
  const env = fixture(request => reject(request, 'WECHAT_NOT_CONFIGURED', 503));
  await assert.rejects(env.auth.login(false), /同意/);
  assert.equal(env.logins(), 0); assert.equal(env.requests.length, 0);
  await assert.rejects(env.auth.login(true), error => error.code === 'WECHAT_NOT_CONFIGURED');
  assert.equal(env.sessions.get(), undefined); assert.equal(env.auth.snapshot().authenticated, false);
  assert.equal(env.requests.length, 1); // POST is never automatically retried.
});

test('重新进入按已保存会话核对身份，退出先请求服务端撤销再清本地', async () => {
  const issued = session(); const saved = [['yunshu.mp.session.v1:https://video.example.com', issued]];
  const env = fixture(request => {
    if (request.url.endsWith('/status')) return ok(request, status(issued.ownerId));
    if (request.url.endsWith('/profile')) return ok(request, profile());
    if (request.url.endsWith('/logout')) { assert.equal(env.sessions.get().token, issued.token); return ok(request, { authenticated: false }); }
    throw new Error('Unexpected request');
  }, saved);
  await env.auth.restore(); assert.equal(env.auth.snapshot().authenticated, true); assert.equal(env.logins(), 0);
  await env.auth.logout(); assert.equal(env.sessions.get(), undefined); assert.equal(env.memory.size, 0); assert.equal(env.auth.snapshot().authenticated, false);
  assert.equal(env.requests.at(-1).header.Authorization, 'Bearer ' + issued.token);
});

test('401立即清理会话，旧请求的迟到401不会清除另一次登录', async () => {
  let pending;
  const env = fixture(request => { pending = request; });
  const firstSession = session('a'), secondSession = session('b', 'user_second');
  env.sessions.save(firstSession);
  const firstRequest = env.http.request('/api/assets');
  env.sessions.save(secondSession);
  reject(pending, 'AUTH_SESSION_INVALID');
  await assert.rejects(firstRequest, error => error.status === 401);
  assert.equal(env.sessions.get().token, secondSession.token);
  const secondRequest = env.http.request('/api/assets'); reject(pending, 'AUTH_SESSION_INVALID');
  await assert.rejects(secondRequest, error => error.status === 401);
  assert.equal(env.sessions.get(), undefined); assert.equal(env.auth.snapshot().authenticated, false);
});

test('断网不自动重发登录；退出断网保留原会话供显式重试', async () => {
  let offline = false;
  const env = fixture(request => {
    if (offline) return request.fail({ errMsg: 'request:fail timeout' });
    if (request.url.endsWith('/status')) return ok(request, status('user_example'));
    if (request.url.endsWith('/profile')) return ok(request, profile());
    throw new Error('Unexpected request');
  });
  env.sessions.save(session()); await env.auth.restore(); offline = true;
  await assert.rejects(env.auth.logout(), error => error.code === 'NETWORK_ERROR');
  assert.equal(env.auth.snapshot().authenticated, true); assert.ok(env.sessions.get());
  const calls = env.requests.length;
  await assert.rejects(env.auth.login(true), error => error.code === 'NETWORK_ERROR');
  assert.equal(env.requests.length, calls + 1); assert.equal(env.logins(), 1);
});

test('已有账号验证码登录请求bearer，绑定微信保留owner且冲突不自动合并', async () => {
  const original = session('c', 'user_original'); let conflict = false;
  const env = fixture(request => {
    if (request.url.endsWith('/auth/code')) { assert.deepEqual(request.data, { channel: 'email', destination: 'name@example.com' }); return ok(request, { challengeId: 'challenge', expiresIn: 300, retryAfter: 60 }); }
    if (request.url.endsWith('/verify')) { assert.deepEqual(request.data, { challengeId: 'challenge', code: '123456', agreementAccepted: true, sessionType: 'bearer' }); return ok(request, { authenticated: true, tokenType: 'Bearer', ...original }); }
    if (request.url.endsWith('/profile')) return ok(request, profile(original.ownerId, false));
    if (request.url.endsWith('/wechat/link')) {
      assert.equal(request.header['X-Workspace-Owner'], original.ownerId);
      if (conflict) return reject(request, 'AUTH_LINK_CONFLICT', 409);
      return ok(request, profile(original.ownerId));
    }
    throw new Error('Unexpected request');
  });
  await env.auth.sendCode('email', 'name@example.com'); await env.auth.verifyCode('challenge', '123456', true);
  await env.auth.linkWechat(true); assert.equal(env.auth.snapshot().profile.contacts.wechat.bound, true);
  conflict = true; await assert.rejects(env.auth.linkWechat(true), error => error.code === 'AUTH_LINK_CONFLICT');
  assert.equal(env.sessions.get().ownerId, original.ownerId); assert.equal(env.auth.snapshot().authenticated, true);
});

test('未配置OTP与缺少微信能力都保持真实状态，伪造登录响应无法保存', async () => {
  const env = fixture(request => request.url.endsWith('/status') ? ok(request, { configured: false, authenticated: false, channels: ['phone', 'email'] }) : ok(request, { authenticated: true, token: 'not-a-server-session', tokenType: 'Bearer', ownerId: 'user_fake', expiresAt: new Date(Date.now() + 100000).toISOString() }));
  await env.auth.restore(); assert.equal(env.auth.snapshot().wechatConfigured, false); assert.equal(env.auth.snapshot().otpConfigured, false);
  await assert.rejects(env.auth.login(true), /会话无效/); assert.equal(env.sessions.get(), undefined);
});

test('本地过期与后台owner不匹配均不能保持已登录视图', async () => {
  const issued = session(); let expired = false;
  const memory = new Map();
  const platform = { getStorageSync: key => memory.get(key), setStorageSync: (key, value) => memory.set(key, value), removeStorageSync: key => memory.delete(key) };
  const store = new SessionStore(platform, 'https://video.example.com', () => expired ? Date.parse(issued.expiresAt) + 1 : Date.now());
  store.save(issued); expired = true; assert.equal(store.get(), undefined); assert.equal(memory.size, 0);
  const env = fixture(request => request.url.endsWith('/status') ? ok(request, status(issued.ownerId)) : ok(request, profile('user_wrong')));
  env.sessions.save(issued); await env.auth.restore(); assert.equal(env.sessions.get(), undefined); assert.equal(env.auth.snapshot().authenticated, false);
});

test('正式域名拒绝HTTP/IP/凭据/路径，开发HTTP只允许本机或局域网', () => {
  assert.equal(normalizeApiBaseUrl('https://video.example.com/', true), 'https://video.example.com');
  assert.equal(normalizeApiBaseUrl('http://192.168.18.5:4174', false), 'http://192.168.18.5:4174');
  for (const value of ['http://video.example.com', 'https://127.0.0.1', 'https://192.168.18.5', 'https://video.example.com/path', 'https://u:p@video.example.com', 'https://video.example.com?token=x']) assert.throws(() => normalizeApiBaseUrl(value, true));
  assert.throws(() => normalizeApiBaseUrl('http://public.example.com', false));
});

test('业务请求限制在同一API域名，缓存清理失败也能完成401拒绝', async () => {
  const env = fixture(request => reject(request, 'AUTH_SESSION_INVALID'));
  await assert.rejects(env.http.request('https://other.example.com/api/assets'), ApiError);
  env.sessions.save(session()); env.platform.removeStorageSync = () => { throw new Error('storage unavailable'); };
  await assert.rejects(env.http.request('/api/assets'), error => error.status === 401);
  assert.equal(env.sessions.get(), undefined); assert.equal([...env.memory.values()][0], null);
});

test('过期或缺少会话时私有请求在本地拒绝，不掉回后台匿名工作区', async () => {
  const env = fixture(() => { throw new Error('Private request must not be sent without a session'); });
  await assert.rejects(env.http.request('/api/assets'), error => error.status === 401 && error.code === 'AUTH_SESSION_INVALID');
  assert.equal(env.requests.length, 0);
  const expired = { ...session(), expiresAt: new Date(Date.now() - 1000).toISOString() };
  const stored = fixture(() => { throw new Error('Expired token must not become anonymous API access'); }, [['yunshu.mp.session.v1:https://video.example.com', expired]]);
  await assert.rejects(stored.http.request('/api/creative/jobs'), error => error.status === 401);
  assert.equal(stored.requests.length, 0); assert.equal(stored.memory.size, 0);
});
