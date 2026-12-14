import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { parseEnv } from 'node:util';

const failure = () => new Error('统一测试后台私有配置无效，请检查文件、权限与启动位置');
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const keys = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
async function privateText(path, maximum, openImpl) {
  let file;
  try {
    file = await openImpl(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await file.stat();
    if (!before.isFile() || !before.size || before.size > maximum || (before.mode & 0o777) !== 0o600 || before.nlink !== 1 || typeof process.getuid === 'function' && before.uid !== process.getuid()) throw failure();
    const buffer = Buffer.alloc(maximum + 1); let length = 0;
    while (length < buffer.length) { const part = await file.read(buffer, length, buffer.length - length, length); if (!part.bytesRead) break; length += part.bytesRead; }
    const after = await file.stat();
    if (length !== before.size || length > maximum || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw failure();
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
  } catch (error) { const safe = failure(); if (error.code === 'ENOENT') safe.code = 'ENOENT'; throw safe; }
  finally { await file?.close(); }
}

/** Private local-only switch. Never imports model, payment or database settings. */
export async function loadUnifiedLocalRuntime({ root = process.cwd(), host, port, dataDir, environment = {}, openImpl = open } = {}) {
  if (environment.LAN_OPEN_ACCESS === '1') return null;
  const projectRoot = resolve(root); let manifest;
  try { manifest = JSON.parse(await privateText(join(projectRoot, '.data/unified-backend/runtime.json'), 16384, openImpl)); }
  catch (error) { if (error.code === 'ENOENT') return null; throw failure(); }
  if (!keys(manifest, ['version', 'enabled', 'canonicalOwnerId', 'identityFile', 'webLogin']) || manifest.version !== 1 || typeof manifest.enabled !== 'boolean') throw failure();
  if (!manifest.enabled) return null;
  if (environment.NODE_ENV === 'production') throw new Error('生产环境禁止本地测试登录配置，请使用正式身份认证。');
  const login = manifest.webLogin;
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) || port !== 4174 || typeof dataDir !== 'string' || resolve(dataDir) !== join(projectRoot, '.data')
    || manifest.canonicalOwnerId !== 'local' || manifest.identityFile !== '.env.wechat.local'
    || !keys(login, ['id', 'codeHash', 'expiresAtMs']) || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(login.id || '')
    || !/^[a-f0-9]{64}$/i.test(login.codeHash || '') || !Number.isSafeInteger(login.expiresAtMs) || login.expiresAtMs <= 0) throw failure();
  let identity;
  try { identity = parseEnv(await privateText(join(projectRoot, manifest.identityFile), 65536, openImpl)); }
  catch { throw failure(); }
  if (typeof identity.AUTH_SECRET !== 'string' || identity.AUTH_SECRET.length < 32 || identity.AUTH_SECRET.length > 4096 || identity.AUTH_SECRET.includes('\0')
    || !/^wx[0-9a-f]{16}$/i.test(identity.WECHAT_MINIPROGRAM_APP_ID || '') || !/^[a-z0-9]{32}$/i.test(identity.WECHAT_MINIPROGRAM_APP_SECRET || '')) throw failure();
  return Object.freeze({
    enabled: true, identityRequired: true,
    identityConfig: Object.freeze({ secret: identity.AUTH_SECRET, wechat: Object.freeze({ appId: identity.WECHAT_MINIPROGRAM_APP_ID, appSecret: identity.WECHAT_MINIPROGRAM_APP_SECRET }),
      localTestAccess: Object.freeze({ id: login.id, ownerId: 'local', codeHash: login.codeHash, expiresAtMs: login.expiresAtMs }) }),
    sessionConfig: Object.freeze({ tokens: Object.freeze([]) }),
  });
}
