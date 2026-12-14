import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { isIP } from 'node:net';
import { HttpError } from './validation.mjs';
import { normalizeClientSource } from './tenant-context.mjs';
import { createWechatLogin } from './wechat-login.mjs';

const COOKIE = 'yunshu_identity';
const CHALLENGE_TTL = 300_000;
const COOLDOWN = 60_000;
const MAX_ATTEMPTS = 5;
const WECHAT_CODE_TTL = 10 * 60_000;
const INTERNAL_OWNER = '__identity__';
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const derivePassword = promisify(scrypt);
const deny = (message, code = 'AUTH_INPUT', status = 400) => { throw new HttpError(status, message, code); };

function destination(channel, value) {
  if (typeof value !== 'string' || value.length > 254) deny('请输入有效的手机号或邮箱');
  const trimmed = value.trim();
  if (channel === 'phone') {
    let phone = trimmed.replace(/[\s()-]/g, '');
    if (/^1[3-9]\d{9}$/.test(phone)) phone = '+86' + phone;
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) deny('请输入有效的手机号，国际号码请包含区号');
    return phone;
  }
  if (channel === 'email' && /^[^\s@]{1,64}@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,63}$/.test(trimmed)) return trimmed.toLowerCase();
  deny('请输入有效的邮箱地址');
}

function maskedDestination(channel, value) {
  if (channel === 'phone') return value.length > 8 ? value.slice(0, -8) + '****' + value.slice(-4) : '已绑定';
  const [name, domain] = value.split('@');
  return name.slice(0, 1) + '***@' + domain;
}

/** Phone/email OTP through a deployment-owned bridge. No built-in SMS or email vendor is implied. */
export function assertProductionIdentityConfig(config = {}) {
  if (process.env.NODE_ENV === 'production' && config.localTestAccess !== undefined) throw new Error('上线环境禁止配置本地测试登录；请使用真实登录渠道。');
}
export function createIdentity({ store, config = {}, fetchImpl = fetch, now = Date.now, onVerifiedIdentity, onIdentitySyncFailure = () => console.warn('Verified workbench identity projection pending') } = {}) {
  assertProductionIdentityConfig(config);
  if (!store?.maps?.records || typeof store.persist !== 'function') throw new Error('身份服务需要持久存储');
  if (onVerifiedIdentity !== undefined && typeof onVerifiedIdentity !== 'function') throw new Error('身份同步回调配置无效');
  const secret = typeof config.secret === 'string' ? config.secret : '';
  const bridge = config.otpBridge || {};
  let bridgeUrl;
  try {
    const url = new URL(bridge.url);
    if ((url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) && !url.username && !url.password && !url.hash && !url.search) bridgeUrl = url.href;
  } catch { /* Default local mode does not require an OTP bridge. */ }
  const configured = Boolean(secret.length >= 32 && bridgeUrl && typeof bridge.apiKey === 'string' && bridge.apiKey.trim() && !/[\x00-\x1f\x7f]/.test(bridge.apiKey));
  const passwordConfigured = config.passwordLogin === true && secret.length >= 32;
  const wechat = createWechatLogin({ config: config.wechat, fetchImpl });
  const wechatConfigured = secret.length >= 32 && wechat.configured;
  const normalizeIp = value => typeof value === 'string' && value.startsWith('::ffff:') && isIP(value.slice(7)) === 4 ? value.slice(7) : value;
  const trustedProxyIps = config.trustedProxyIps || [];
  if (!Array.isArray(trustedProxyIps) || trustedProxyIps.some(value => typeof value !== 'string' || !isIP(value))) throw new Error('AUTH_TRUSTED_PROXY_IPS 必须为可信代理的精确 IP 列表');
  const trustedProxies = new Set(trustedProxyIps.map(normalizeIp));
  function sourceAddress(request) {
    const remote = normalizeIp(request.socket?.remoteAddress || 'unknown');
    const forwarded = request.headers?.['x-real-ip'];
    // The trusted last-hop proxy MUST overwrite X-Real-IP; arbitrary clients
    // and X-Forwarded-For lists do not get to choose their rate-limit bucket.
    return trustedProxies.has(remote) && typeof forwarded === 'string' && isIP(forwarded) ? normalizeIp(forwarded) : remote;
  }
  const ttl = Number.isInteger(config.sessionTtlSeconds) && config.sessionTtlSeconds >= 3600 && config.sessionTtlSeconds <= 30 * 86400 ? config.sessionTtlSeconds : 7 * 86400;
  const mac = value => createHmac('sha256', secret).update(value).digest('hex');
  const records = store.maps.records;
  const localTest = config.localTestAccess === undefined ? undefined : structuredClone(config.localTestAccess);
  if (localTest !== undefined && (!object(localTest) || Object.keys(localTest).some(key => !['id', 'ownerId', 'codeHash', 'expiresAtMs'].includes(key)) || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(localTest.id || '') || localTest.ownerId !== 'local' || !/^[a-f0-9]{64}$/.test(localTest.codeHash || '') || !Number.isSafeInteger(localTest.expiresAtMs) || localTest.expiresAtMs <= 0 || localTest.expiresAtMs > 8640000000000000 || secret.length < 32)) throw new Error('本地测试登录配置无效');
  let localTestWrites = Promise.resolve();
  const localConsumed = () => [...records.values()].some(record => record.type === 'identity-local-test-access' && record.ownerId === INTERNAL_OWNER && record.data.capabilityId === localTest?.id);
  function localRequestAllowed(request, requireOrigin = true) {
    const remote = normalizeIp(request.socket?.remoteAddress);
    if (!['127.0.0.1', '::1'].includes(remote)) return false;
    let host; try { host = new URL('http://' + request.headers?.host); } catch { return false; }
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname) || host.username || host.password || host.pathname !== '/' || host.search || host.hash) return false;
    const vite = host.port === '5173' && ['127.0.0.1', 'localhost'].includes(host.hostname);
    if (Number.isInteger(request.socket?.localPort) && Number(host.port || 80) !== request.socket.localPort && !vite) return false;
    const origin = request.headers?.origin;
    if (origin === undefined) return !requireOrigin;
    const protocol = request.socket?.encrypted ? 'https:' : 'http:';
    return origin === protocol + '//' + host.host || ['http://localhost:5173', 'http://127.0.0.1:5173'].includes(origin);
  }
  function localTestStatus(request) {
    if (process.env.NODE_ENV === 'production') return { available: false };
    const available = Boolean(localTest && localRequestAllowed(request, false) && localTest.expiresAtMs > now() && !localConsumed());
    return { available, ...(available ? { expiresAt: new Date(localTest.expiresAtMs).toISOString() } : {}) };
  }
  const values = type => [...records.values()].filter(record => record.type === type);
  const write = (type, data, ownerId = INTERNAL_OWNER) => { const date = new Date(now()).toISOString(), record = { id: crypto.randomUUID(), type, ownerId, data, archived: false, createdAt: date, updatedAt: date }; records.set(record.id, record); return record; };
  const projectedIdentities = new Set(), projectingIdentities = new Map(), projectionFailures = new Map();
  // Records enter the shared Map before asynchronous persistence finishes.
  // Until then they are neither committed contacts nor verified projections.
  const uncommittedAccounts = new Set();
  let identityClosing = false;
  function verifiedPhone(account) {
    return account?.type === 'identity-account' && !account.archived && !uncommittedAccounts.has(account.id) && account.ownerId !== INTERNAL_OWNER
      && typeof account.ownerId === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(account.ownerId)
      && account.data?.channel === 'phone' && /^[a-f0-9]{64}$/.test(account.data.identityDigest || '')
      && /^\+(?:[1-9][0-9]{0,6})?\*{4}[0-9]{4}$/.test(account.data.masked || '');
  }
  async function syncVerifiedAccount(account) {
    if (!onVerifiedIdentity || identityClosing || !verifiedPhone(account)) return false;
    const projection = Object.freeze({ ownerId: account.ownerId, channel: 'phone', masked: account.data.masked });
    const key = projection.ownerId + '\0' + projection.masked;
    if (projectedIdentities.has(key)) return true;
    if (projectingIdentities.has(key)) return projectingIdentities.get(key);
    const pending = Promise.resolve().then(async () => {
      try {
        await onVerifiedIdentity(projection);
        projectedIdentities.add(key); projectionFailures.delete(key);
        return true;
      } catch {
        // Authenticated accounts are already durable. A separate admin outage
        // must not consume another OTP or invalidate a successfully saved login.
        const previous = projectionFailures.get(key);
        projectionFailures.set(key, { failedAt: now(), warnedAt: previous?.warnedAt ?? now() });
        if (!previous || now() - previous.warnedAt >= 60_000) {
          projectionFailures.get(key).warnedAt = now();
          try { onIdentitySyncFailure(); } catch { /* Never log provider data or fail authentication. */ }
        }
        return false;
      } finally { projectingIdentities.delete(key); }
    });
    projectingIdentities.set(key, pending);
    return pending;
  }
  async function syncVerifiedAccounts() {
    if (!onVerifiedIdentity || identityClosing) return;
    const accounts = values('identity-account').filter(verifiedPhone);
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(4, accounts.length) }, async () => {
      while (!identityClosing && index < accounts.length) await syncVerifiedAccount(accounts[index++]);
    }));
  }
  function credential(request) {
    const authorization = request.headers?.authorization;
    const bearer = typeof authorization === 'string' && /^Bearer\s+(ysmp_.*)$/i.exec(authorization);
    if (bearer) {
      if (!/^ysmp_[A-Za-z0-9_-]{43}$/.test(bearer[1])) deny('登录已失效，请重新登录', 'AUTH_SESSION_INVALID', 401);
      return { value: bearer[1], transport: 'bearer' };
    }
    const cookie = request.headers?.cookie;
    if (typeof cookie !== 'string' || cookie.length > 16384) return undefined;
    const value = cookie.split(';').map(item => item.trim()).find(item => item.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
    return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value) ? { value, transport: 'cookie' } : undefined;
  }
  function currentSession(request) {
    const input = credential(request); if (!input) return undefined;
    const digest = hash(input.value);
    const session = values('identity-session').find(record => (record.data.transport || 'cookie') === input.transport && record.data.tokenDigest === digest && record.data.revokedAt === undefined && record.data.expiresAt > now());
    if (!session && input.transport === 'bearer') deny('登录已失效，请重新登录', 'AUTH_SESSION_INVALID', 401);
    return session;
  }
  async function syncAuthenticated(request) {
    const session = currentSession(request);
    if (!session) return;
    for (const account of values('identity-account')) if (account.ownerId === session.ownerId && verifiedPhone(account)) await syncVerifiedAccount(account);
  }
  function lookupVerifiedPhone(body) {
    fields(body, ['channel', 'destination']);
    if (body.channel !== 'phone') deny('身份查询参数无效', 'IDENTITY_LOOKUP_INPUT');
    if (secret.length < 32) deny('身份查询暂不可用', 'IDENTITY_LOOKUP_UNAVAILABLE', 503);
    const target = destination('phone', body.destination);
    const identityDigest = mac('identity\0phone\0' + target);
    const accounts = values('identity-account').filter(account => verifiedPhone(account) && account.data.identityDigest === identityDigest);
    if (accounts.length > 1) deny('身份记录需要核对', 'IDENTITY_LOOKUP_AMBIGUOUS', 409);
    const account = accounts[0];
    if (!account) return { found: false };
    return { found: true, ownerId: account.ownerId, channel: 'phone', masked: account.data.masked };
  }
  const authenticateContext = request => {
    const session = currentSession(request);
    if (!session) return undefined;
    return Object.freeze({ ownerId: session.ownerId, clientSource: normalizeClientSource(session.data.clientSource) });
  };
  const authenticate = request => authenticateContext(request)?.ownerId;
  const status = request => { const record = currentSession(request); return { configured, authenticated: !!record, channels: ['phone', 'email', ...(wechatConfigured ? ['wechat'] : [])], ...(config.wechat ? { wechat: { configured: wechatConfigured } } : {}), ...(localTest && process.env.NODE_ENV !== 'production' ? { localTestAccess: localTestStatus(request) } : {}), ...(record ? { ownerId: record.ownerId, clientSource: normalizeClientSource(record.data.clientSource), expiresAt: new Date(record.data.expiresAt).toISOString() } : {}) }; };
  function requireSession(request) {
    const session = currentSession(request);
    if (!session) deny('请先登录当前账号', 'AUTH_REQUIRED', 401);
    if (request.headers?.['x-workspace-owner'] && request.headers['x-workspace-owner'] !== session.ownerId) deny('工作区身份已改变，请重新加载后继续', 'WORKSPACE_CHANGED', 409);
    return session;
  }
  function profile(request) {
    const session = currentSession(request);
    if (!session) return { authenticated: false, configured, contacts: {} };
    requireSession(request);
    const accounts = values('identity-account').filter(record => record.ownerId === session.ownerId && !uncommittedAccounts.has(record.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const local = values('profile').find(record => record.ownerId === session.ownerId && !record.archived);
    const contacts = Object.fromEntries(accounts.map(record => [record.data.channel, { bound: true, masked: record.data.masked || '已绑定' }]));
    const username = accounts.find(record => record.data.channel === 'password')?.data.username;
    return { authenticated: true, configured, ownerId: session.ownerId, clientSource: normalizeClientSource(session.data.clientSource), nickname: local?.title || username || (contacts.wechat?.bound ? '微信用户' : '用户' + hash(session.ownerId).slice(-4)), ...(username ? { username } : {}), createdAt: accounts[0]?.createdAt || session.createdAt, contacts };
  }
  const cookie = (response, value, maximum) => response.setHeader('Set-Cookie', `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maximum}${config.secureCookie ? '; Secure' : ''}`);
  function fields(body, allowed) { if (!object(body) || Object.keys(body).some(key => !allowed.includes(key))) deny('登录请求字段无效'); }
  function cleanup() {
    for (const record of records.values()) if (record.type === 'identity-challenge' && record.data.createdAt < now() - 86400_000 || record.type === 'identity-session' && record.data.expiresAt < now() - 86400_000 || record.type === 'identity-wechat-attempt' && record.data.expiresAt <= now()) records.delete(record.id);
  }
  async function persistNew(created, maskUpdates = []) {
    const accounts = [...created.filter(record => record.type === 'identity-account'), ...maskUpdates.map(update => update.account)];
    for (const account of accounts) uncommittedAccounts.add(account.id);
    try { await store.persist(); }
    catch (error) {
      for (const record of created) records.delete(record.id);
      for (const { account, previousMasked } of maskUpdates) {
        if (previousMasked === undefined) delete account.data.masked;
        else account.data.masked = previousMasked;
      }
      await store.persist().catch(() => {}); throw error;
    }
    finally { for (const account of accounts) uncommittedAccounts.delete(account.id); }
  }
  function sessionRecord(account, transport, clientSource) {
    if (!['web', 'miniapp'].includes(clientSource)) throw new Error('Invalid authenticated client source');
    const rawToken = (transport === 'bearer' ? 'ysmp_' : '') + randomBytes(32).toString('base64url');
    const expiresAt = now() + ttl * 1000;
    const record = write('identity-session', { accountId: account.id, transport, clientSource, tokenDigest: hash(rawToken), expiresAt, agreementAcceptedAt: now() }, account.ownerId);
    return { record, result: { authenticated: true, ownerId: account.ownerId, expiresAt: new Date(expiresAt).toISOString(), ...(transport === 'bearer' ? { token: rawToken, tokenType: 'Bearer' } : {}) }, rawToken };
  }
  let passwordWrites = Promise.resolve(), passwordWork = 0;
  const dummySalt = randomBytes(32).toString('hex');
  async function passwordRequest(request, response, body, action) {
    if (!passwordConfigured) deny('账号密码登录暂未开放', 'PASSWORD_NOT_CONFIGURED', 503);
    fields(body, action === 'register' ? ['username', 'password', 'agreementAccepted'] : ['username', 'password']);
    if (typeof body.username !== 'string' || !/^[a-zA-Z0-9_]{3,32}$/.test(body.username.trim()) || typeof body.password !== 'string' || body.password.length < 10 || body.password.length > 128 || /[\x00-\x1f\x7f]/.test(body.password)) deny('用户名须为3–32位字母、数字或下划线，密码须为10–128位', 'PASSWORD_INPUT');
    if (action === 'register' && body.agreementAccepted !== true) deny('请先阅读并同意用户协议和隐私政策', 'AUTH_AGREEMENT_REQUIRED');
    const bindingSession = action === 'bind' ? requireSession(request) : undefined;
    const username = body.username.trim().toLowerCase(), digest = mac('password-account\0' + username), ipDigest = mac('password-source\0' + sourceAddress(request));
    const recent = values('identity-password-attempt');
    for (const item of recent) if (item.data.createdAt < now() - 3600_000) records.delete(item.id);
    const locked = recent.filter(item => item.data.createdAt > now() - 900_000 && item.data.identityDigest === digest && ['pending', 'rejected'].includes(item.data.status)).length >= 5;
    if (locked || recent.filter(item => item.data.ipDigest === ipDigest && item.data.createdAt > now() - 3600_000).length >= 30) { response.setHeader('Retry-After', '900'); deny('登录操作过于频繁，请稍后重试', 'PASSWORD_RATE_LIMIT', 429); }
    if (passwordWork >= 2) { response.setHeader('Retry-After', '3'); deny('登录服务繁忙，请稍后重试', 'PASSWORD_BUSY', 429); }
    passwordWork++;
    let attempt;
    try {
      attempt = write('identity-password-attempt', { identityDigest: digest, ipDigest, createdAt: now(), status: 'pending' });
      await persistNew([attempt]);
      const existing = values('identity-account').find(item => item.data.channel === 'password' && item.data.identityDigest === digest);
      const salt = action === 'login' ? existing?.data.passwordSalt || dummySalt : randomBytes(32).toString('hex');
      const derived = await derivePassword(body.password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
      if (action === 'login') {
        const expected = Buffer.from(existing?.data.passwordHash || '0'.repeat(128), 'hex');
        if (!existing || expected.length !== derived.length || !timingSafeEqual(derived, expected)) { attempt.data.status = 'rejected'; await store.persist(); deny('用户名或密码错误', 'PASSWORD_INVALID', 401); }
        const signed = sessionRecord(existing, 'cookie', 'web'); attempt.data.status = 'accepted';
        await persistNew([signed.record]); cookie(response, signed.rawToken, ttl); return signed.result;
      }
      const work = async () => {
        const owner = bindingSession ? requireSession(request).ownerId : 'user_' + crypto.randomUUID();
        if (bindingSession && owner !== bindingSession.ownerId) deny('登录状态已改变，请重新打开账号设置', 'WORKSPACE_CHANGED', 409);
        if (values('identity-account').some(item => item.data.channel === 'password' && (item.data.identityDigest === digest || bindingSession && item.ownerId === owner))) deny('用户名已被使用，或当前账号已设置登录密码', 'PASSWORD_EXISTS', 409);
        const account = write('identity-account', { channel: 'password', identityDigest: digest, username, masked: username, passwordSalt: salt, passwordHash: derived.toString('hex'), passwordAlgorithm: 'scrypt-v1' }, owner);
        const signed = bindingSession ? undefined : sessionRecord(account, 'cookie', 'web'); attempt.data.status = 'accepted';
        await persistNew([account, ...(signed ? [signed.record] : [])]);
        if (!signed) return profile(request);
        cookie(response, signed.rawToken, ttl); return signed.result;
      };
      const pending = passwordWrites.catch(() => {}).then(work); passwordWrites = pending.catch(() => {});
      return await pending;
    } catch (error) {
      if (attempt && attempt.data.status === 'pending') { attempt.data.status = 'rejected'; await store.persist(); }
      throw error;
    } finally { passwordWork--; }
  }
  async function localTestLogin(request, response, body) {
    if (process.env.NODE_ENV === 'production') deny('上线环境不提供本地测试登录。', 'LOCAL_TEST_ACCESS_DISABLED', 404);
    fields(body, ['code']);
    if (!localRequestAllowed(request)) deny('本地测试登录仅限本机同源页面', 'LOCAL_TEST_ACCESS_FORBIDDEN', 403);
    // The code is a 256-bit capability, never an owner selector or workspace token.
    const validCode = typeof body.code === 'string' && /^[A-Za-z0-9_-]{43}$/.test(body.code) && Buffer.from(body.code, 'base64url').toString('base64url') === body.code;
    const actual = createHash('sha256').update(validCode ? body.code : '').digest();
    const expected = Buffer.from(localTest?.codeHash || '0'.repeat(64), 'hex');
    const matches = timingSafeEqual(actual, expected);
    if (!validCode || !matches) deny('本地测试登录码无效、过期或已使用', 'LOCAL_TEST_ACCESS_INVALID', 401);
    const work = async () => {
      if (process.env.NODE_ENV === 'production') deny('上线环境不提供本地测试登录。', 'LOCAL_TEST_ACCESS_DISABLED', 404);
      if (!localTest || localTest.expiresAtMs <= now() || localConsumed()) deny('本地测试登录码无效、过期或已使用', 'LOCAL_TEST_ACCESS_INVALID', 401);
      const marker = write('identity-local-test-access', { capabilityId: localTest.id, consumedAt: now() });
      const session = sessionRecord({ id: marker.id, ownerId: localTest.ownerId }, 'cookie', 'web');
      marker.data.sessionId = session.record.id;
      try { await persistNew([marker, session.record]); }
      catch { deny('本地测试登录暂时无法保存，请稍后重试', 'LOCAL_TEST_ACCESS_UNAVAILABLE', 503); }
      cookie(response, session.rawToken, ttl); return session.result;
    };
    const pending = localTestWrites.catch(() => {}).then(work); localTestWrites = pending.catch(() => {});
    return pending;
  }
  // Serialize account creation through persistence, so failed writes cannot
  // leave another concurrent login referencing a rolled-back account.
  let wechatWrites = Promise.resolve();
  function withWechatWrite(work) { const result = wechatWrites.then(work); wechatWrites = result.catch(() => {}); return result; }
  async function wechatLogin(request, response, body, linking = false) {
    fields(body, ['code', 'agreementAccepted']);
    const bindingSession = linking ? requireSession(request) : undefined;
    if (!wechatConfigured) deny('微信登录尚未配置，请联系管理员', 'WECHAT_NOT_CONFIGURED', 503);
    if (body.agreementAccepted !== true) deny('请先阅读并同意用户协议和隐私政策', 'AUTH_AGREEMENT_REQUIRED');
    if (typeof body.code !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(body.code)) deny('微信登录凭证无效，请重新登录', 'WECHAT_CODE_INVALID');
    const codeDigest = mac('wechat-code\0' + config.wechat.appId + '\0' + body.code);
    cleanup();
    const attempts = values('identity-wechat-attempt');
    if (attempts.some(record => record.data.codeDigest === codeDigest)) deny('此微信登录凭证已使用，请重新登录', 'WECHAT_CODE_USED');
    const sourceDigest = mac('wechat-source\0' + sourceAddress(request));
    if (attempts.filter(record => record.data.sourceDigest === sourceDigest && record.data.createdAt > now() - 60_000).length >= 30) { response.setHeader('Retry-After', '60'); deny('微信登录过于频繁，请稍后重试', 'WECHAT_RATE_LIMIT', 429); }
    const attempt = write('identity-wechat-attempt', { codeDigest, sourceDigest, createdAt: now(), expiresAt: now() + WECHAT_CODE_TTL });
    await persistNew([attempt]);
    const { openid } = await wechat.exchange(body.code);
    const identityDigest = mac('identity\0wechat\0' + config.wechat.appId + '\0' + openid);
    return withWechatWrite(async () => {
      if (bindingSession) {
        // Exchange is asynchronous: a logout/expiry during it must win.
        const current = requireSession(request);
        if (current.id !== bindingSession.id || current.ownerId !== bindingSession.ownerId) deny('登录身份已改变，请重新登录后绑定', 'WORKSPACE_CHANGED', 409);
      }
      let account = values('identity-account').find(record => record.data.identityDigest === identityDigest);
      if (bindingSession) {
        if (account && account.ownerId !== bindingSession.ownerId) deny('此微信已绑定其他账号，不能自动合并', 'AUTH_LINK_CONFLICT', 409);
        if (account) return profile(request);
        if (values('identity-account').some(record => record.ownerId === bindingSession.ownerId && record.data.channel === 'wechat')) deny('当前账号已绑定微信', 'AUTH_ALREADY_LINKED', 409);
        account = write('identity-account', { identityDigest, channel: 'wechat', masked: '已绑定微信', linkedAt: now() }, bindingSession.ownerId);
        await persistNew([account]);
        return profile(request);
      }
      const created = [];
      if (!account) { account = write('identity-account', { identityDigest, channel: 'wechat', masked: '已绑定微信' }, 'user_' + crypto.randomUUID()); created.push(account); }
      // This endpoint verifies Mini Program code2Session, not website OAuth.
      const session = sessionRecord(account, 'bearer', 'miniapp'); created.push(session.record);
      await persistNew(created);
      return session.result;
    });
  }
  async function send(request, response, body, purpose = 'sign-in') {
    fields(body, ['channel', 'destination']);
    const bindingSession = purpose === 'link' ? requireSession(request) : undefined;
    if (!configured) deny('验证码发送服务尚未配置，请联系管理员', 'OTP_NOT_CONFIGURED', 503);
    if (!['phone', 'email'].includes(body.channel)) deny('请选择短信或邮箱验证码');
    const target = destination(body.channel, body.destination), identityDigest = mac('identity\0' + body.channel + '\0' + target);
    if (bindingSession && values('identity-account').some(record => record.ownerId === bindingSession.ownerId && record.data.channel === body.channel)) deny('当前账号已绑定该登录方式', 'AUTH_ALREADY_LINKED', 409);
    const ipDigest = mac('source\0' + sourceAddress(request));
    const recent = values('identity-challenge');
    const previous = recent.filter(record => record.data.identityDigest === identityDigest).sort((a, b) => b.data.createdAt - a.data.createdAt)[0];
    const remaining = previous ? COOLDOWN - (now() - previous.data.createdAt) : 0;
    if (remaining > 0) { response.setHeader('Retry-After', String(Math.ceil(remaining / 1000))); deny('验证码发送过于频繁，请稍后重试', 'OTP_RATE_LIMIT', 429); }
    if (recent.filter(record => record.data.ipDigest === ipDigest && record.data.createdAt > now() - 3600_000).length >= 20) { response.setHeader('Retry-After', '3600'); deny('验证码请求过多，请稍后重试', 'OTP_RATE_LIMIT', 429); }
    cleanup();
    for(const old of recent)if(old.data.identityDigest===identityDigest&&old.data.status==='ready'){old.data.status='superseded';delete old.data.codeDigest;}
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const challenge = write('identity-challenge', { channel: body.channel, identityDigest, ipDigest, purpose, masked: maskedDestination(body.channel, target), ...(bindingSession ? { bindingOwnerId: bindingSession.ownerId, bindingSessionId: bindingSession.id } : {}), createdAt: now(), expiresAt: now() + CHALLENGE_TTL, attempts: 0, status: 'sending' });
    challenge.data.codeDigest = mac(challenge.id + '\0' + code);
    // Reserve the cooldown durably before sending. An interrupted/failed bridge call is never usable.
    await store.persist();
    const timeout = AbortSignal.timeout(10_000);
    try {
      const result = await fetchImpl(bridgeUrl, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bridge.apiKey.trim() }, body: JSON.stringify({ channel: body.channel, destination: target, code, expiresIn: 300, purpose: purpose === 'link' ? 'link-account' : 'sign-in' }), signal: timeout });
      if (!result.ok || Number(result.headers?.get('content-length')) > 16384 || !result.body?.getReader) throw new Error('Bridge rejected request');
      const reader = result.body.getReader(); let size = 0; const chunks = [];
      try {
        while (true) { const item = await reader.read(); if (item.done) break; size += item.value.byteLength; if (size > 16384) { await reader.cancel(); throw new Error('Bridge response too large'); } chunks.push(item.value); }
      } finally { reader.releaseLock(); }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (payload?.ok !== true || timeout.aborted) throw new Error('Bridge did not acknowledge delivery');
      challenge.data.status = 'ready'; await store.persist();
      return { challengeId: challenge.id, expiresIn: 300, retryAfter: 60 };
    } catch {
      challenge.data.status = 'failed'; delete challenge.data.codeDigest; await store.persist();
      deny('验证码未发送成功，请稍后重试', 'OTP_SEND_FAILED', 503);
    }
  }
  async function verify(response, body, request, purpose = 'sign-in') {
    fields(body, purpose === 'link' ? ['challengeId', 'code'] : ['challengeId', 'code', 'agreementAccepted', 'sessionType']);
    const bindingSession = purpose === 'link' ? requireSession(request) : undefined;
    if (!configured) deny('验证码登录服务尚未配置', 'OTP_NOT_CONFIGURED', 503);
    if (purpose === 'sign-in' && body.agreementAccepted !== true) deny('请先阅读并同意用户协议和隐私政策', 'AUTH_AGREEMENT_REQUIRED');
    if (purpose === 'sign-in' && body.sessionType !== undefined && body.sessionType !== 'bearer') deny('登录会话类型无效');
    if (typeof body.challengeId !== 'string' || !/^[a-f0-9-]{36}$/.test(body.challengeId) || typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) deny('请输入六位验证码', 'OTP_INVALID');
    const challenge = records.get(body.challengeId);
    if (!challenge || challenge.type !== 'identity-challenge' || challenge.data.status !== 'ready' || (challenge.data.purpose || 'sign-in') !== purpose || challenge.data.expiresAt <= now() || challenge.data.attempts >= MAX_ATTEMPTS || bindingSession && (challenge.data.bindingOwnerId !== bindingSession.ownerId || challenge.data.bindingSessionId !== bindingSession.id)) deny('验证码无效或已过期，请重新获取', 'OTP_INVALID');
    const expected = Buffer.from(challenge.data.codeDigest, 'hex'), actual = Buffer.from(mac(challenge.id + '\0' + body.code), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      challenge.data.attempts += 1;
      if (challenge.data.attempts >= MAX_ATTEMPTS) { challenge.data.status = 'locked'; delete challenge.data.codeDigest; }
      await store.persist(); deny('验证码错误或已过期，请重新核对', 'OTP_INVALID');
    }
    // Mark consumed synchronously, so concurrent verification cannot redeem the same challenge twice.
    challenge.data.status = 'used'; challenge.data.usedAt = now(); delete challenge.data.codeDigest;
    let account = values('identity-account').find(record => record.data.identityDigest === challenge.data.identityDigest);
    if (bindingSession) {
      if (account && account.ownerId !== bindingSession.ownerId) { await store.persist(); deny('此登录方式无法绑定到当前账号', 'AUTH_LINK_CONFLICT', 409); }
      if (values('identity-account').some(record => record.ownerId === bindingSession.ownerId && record.data.channel === challenge.data.channel)) { await store.persist(); deny('当前账号已绑定该登录方式', 'AUTH_ALREADY_LINKED', 409); }
      const linked = write('identity-account', { identityDigest: challenge.data.identityDigest, channel: challenge.data.channel, masked: challenge.data.masked, linkedAt: now() }, bindingSession.ownerId);
      await persistNew([linked]);
      await syncVerifiedAccount(linked);
      return profile(request);
    }
    const created = [], maskUpdates = [];
    if (!account) { account = write('identity-account', { identityDigest: challenge.data.identityDigest, channel: challenge.data.channel, masked: challenge.data.masked }, 'user_' + crypto.randomUUID()); created.push(account); }
    else if (!account.data.masked && challenge.data.masked) { maskUpdates.push({ account, previousMasked: account.data.masked }); account.data.masked = challenge.data.masked; }
    const transport = body.sessionType === 'bearer' ? 'bearer' : 'cookie';
    // Bearer is only a credential transport; OTP never declares a Mini Program.
    const session = sessionRecord(account, transport, 'web'); created.push(session.record);
    await persistNew(created, maskUpdates);
    await syncVerifiedAccount(account);
    if (transport === 'cookie') cookie(response, session.rawToken, ttl);
    return session.result;
  }
  return {
    authenticate, authenticateContext, status, profile, passwordConfigured, syncAuthenticated, syncVerifiedAccounts, lookupVerifiedPhone,
    identitySyncState: () => ({ enabled: !!onVerifiedIdentity, synced: projectedIdentities.size, pending: projectionFailures.size, inFlight: projectingIdentities.size }),
    async close() { identityClosing = true; await Promise.allSettled([...projectingIdentities.values()]); },
    async handle(request, response, path, method, { readJson, json }) {
      if (!/^\/api\/auth\/(status|profile|code|verify|logout|password\/(status|login|register|bind)|link\/(code|verify)|wechat\/(login|link)|local-test\/login)$/.test(path)) return false;
      response.setHeader('Cache-Control', 'no-store');
      if (path === '/api/auth/status' && method === 'GET') { await syncAuthenticated(request); json(response, status(request)); return true; }
      if (path === '/api/auth/password/status' && method === 'GET') { json(response, { configured: passwordConfigured }); return true; }
      const passwordAction = /^\/api\/auth\/password\/(login|register|bind)$/.exec(path);
      if (passwordAction && method === 'POST') { json(response, await passwordRequest(request, response, await readJson(request), passwordAction[1])); return true; }
      if (path === '/api/auth/local-test/login' && method === 'POST') { json(response, await localTestLogin(request, response, await readJson(request))); return true; }
      if (path === '/api/auth/profile' && method === 'GET') { await syncAuthenticated(request); json(response, profile(request)); return true; }
      if (path === '/api/auth/wechat/login' && method === 'POST') { json(response, await wechatLogin(request, response, await readJson(request))); return true; }
      if (path === '/api/auth/wechat/link' && method === 'POST') { json(response, await wechatLogin(request, response, await readJson(request), true)); return true; }
      if (path === '/api/auth/code' && method === 'POST') { json(response, await send(request, response, await readJson(request))); return true; }
      if (path === '/api/auth/verify' && method === 'POST') { json(response, await verify(response, await readJson(request), request)); return true; }
      if (path === '/api/auth/link/code' && method === 'POST') { json(response, await send(request, response, await readJson(request), 'link')); return true; }
      if (path === '/api/auth/link/verify' && method === 'POST') { json(response, await verify(response, await readJson(request), request, 'link')); return true; }
      if (path === '/api/auth/logout' && method === 'POST') { const record = currentSession(request); if (record) { requireSession(request); record.data.revokedAt = now(); await store.persist(); } cookie(response, '', 0); json(response, { authenticated: false }); return true; }
      deny('不支持的登录请求方式', 'AUTH_METHOD', 405);
    },
  };
}
