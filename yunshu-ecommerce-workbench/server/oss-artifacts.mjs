import { createHash, createHmac } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { Readable } from 'node:stream';

// OSS V4, including CNAMEs, signs /bucket/key (not the HTTP URL pathname).
// https://help.aliyun.com/zh/oss/developer-reference/recommend-to-use-signature-version-4
// https://github.com/aliyun/alibabacloud-oss-python-sdk-v2/blob/master/alibabacloud_oss_v2/signer/v4.py
const credentials = new WeakMap();
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const IDS = { assets: new RegExp(`^${UUID}$`), outputs: new RegExp(`^${UUID}\\.(?:png|jpg|jpeg|webp|gif|mp4|webm|wav|mp3|ogg|m4a|flac|aac)$`) };
export const OSS_ARTIFACT_MEDIA_MIMES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/webm', 'audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp3', 'audio/ogg', 'audio/mp4', 'audio/flac', 'audio/aac']);
const MEDIA_MIMES = new Set(OSS_ARTIFACT_MEDIA_MIMES);
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_CONFIG_BYTES = 32 * 1024;
const CHUNK_BYTES = 256 * 1024;
const sha = value => createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value).digest();
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encodePath = value => value.split('/').map(encode).join('/');
const queryString = pairs => pairs.map(([k, v]) => [encode(k), encode(v)]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => v ? `${k}=${v}` : k).join('&');

export class OssArtifactError extends Error {
  constructor(code, message, status) { super(message); this.name = 'OssArtifactError'; this.code = code; if (status !== undefined) this.status = status; }
}
const fail = (code, message, status) => { throw new OssArtifactError(code, message, status); };
const invalid = () => fail('OSS_INVALID_CONFIG', 'OSS artifact configuration is invalid');
const aborted = signal => { if (signal?.aborted) fail('OSS_ABORTED', 'OSS artifact operation was cancelled'); };
function origin(value) {
  if (typeof value !== 'string' || !/^https:\/\/[a-zA-Z0-9.-]+\/?$/.test(value)) invalid();
  const url = new URL(value);
  if (!url.hostname.includes('.') || url.hostname.endsWith('.') || /^[\d.]+$/.test(url.hostname) || url.hostname.endsWith('.localhost')) invalid();
  return url.origin;
}
function makeConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const { bucket, region, prefix, instanceId, accessKeyId, accessKeySecret, securityToken = '' } = raw;
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket || '') || !/^[a-z]{2}-[a-z0-9-]{2,40}$/.test(region || '') || !SEGMENT.test(instanceId || '')) invalid();
  if (typeof prefix !== 'string' || !prefix || prefix.length > 256 || prefix.split('/').some(part => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(part) || part === '.' || part === '..')) invalid();
  if (typeof accessKeyId !== 'string' || !/^[A-Za-z0-9_-]{2,128}$/.test(accessKeyId) || typeof accessKeySecret !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(accessKeySecret) || typeof securityToken !== 'string' || securityToken.length > 16384 || /[^\x21-\x7e]/.test(securityToken)) invalid();
  const publicBaseUrl = origin(raw.publicBaseUrl);
  const endpoint = origin(raw.endpoint?.startsWith('https://') ? raw.endpoint : `https://${raw.endpoint || `oss-${region}.aliyuncs.com`}`);
  const endpointHost = new URL(endpoint).hostname;
  const regional = [`oss-${region}.aliyuncs.com`, `oss-${region}-internal.aliyuncs.com`];
  if (![...regional, ...regional.map(host => `${bucket}.${host}`), new URL(publicBaseUrl).hostname].includes(endpointHost)) invalid();
  const uploadBaseUrl = regional.includes(endpointHost) ? `https://${bucket}.${endpointHost}` : endpoint;
  const maximumBytes = raw.maximumBytes ?? 1024 * 1024 * 1024;
  const timeoutMs = raw.timeoutMs ?? 300000;
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > 1024 * 1024 * 1024 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 900000) invalid();
  const config = Object.freeze({ enabled: true, bucket, region, prefix, instanceId, endpoint, publicBaseUrl, uploadBaseUrl, maximumBytes, timeoutMs });
  credentials.set(config, Object.freeze({ accessKeyId, accessKeySecret, securityToken }));
  return config;
}

/** Only an explicitly configured private JSON file is read. Secrets never become enumerable properties. */
export async function loadOssArtifactConfig(environment = process.env) {
  const filePath = environment.OSS_CONFIG_FILE || environment.YUNSHU_OSS_CONFIG;
  if (!filePath) return null;
  if (environment.OSS_CONFIG_FILE && environment.YUNSHU_OSS_CONFIG && environment.OSS_CONFIG_FILE !== environment.YUNSHU_OSS_CONFIG) invalid();
  if (typeof filePath !== 'string' || !isAbsolute(filePath)) invalid();
  let file;
  try {
    file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const details = await file.stat();
    if (!details.isFile() || !details.size || details.size > MAX_CONFIG_BYTES || details.mode & 0o077 || typeof process.getuid === 'function' && details.uid !== process.getuid()) invalid();
    const buffer = Buffer.alloc(MAX_CONFIG_BYTES + 1); let length = 0;
    while (length < buffer.length) { const { bytesRead } = await file.read(buffer, length, buffer.length - length, length); if (!bytesRead) break; length += bytesRead; }
    if (length > MAX_CONFIG_BYTES) invalid();
    return makeConfig(JSON.parse(buffer.subarray(0, length).toString('utf8')));
  } catch { invalid(); }
  finally { await file?.close(); }
}

function signingTime(now) {
  const value = now();
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) fail('OSS_INVALID_TIME', 'OSS signing time is invalid');
  return value.toISOString().replace(/[-:]|\.\d{3}/g, '');
}
function signature(config, secret, method, key, headers, pairs, timestamp, additional) {
  const scope = `${timestamp.slice(0, 8)}/${config.region}/oss/aliyun_v4_request`;
  const names = Object.keys(headers).filter(name => name.startsWith('x-oss-') || ['content-type', 'content-md5', ...additional].includes(name)).sort();
  const canonical = [method, encodePath(`/${config.bucket}/${key}`), queryString(pairs), names.map(name => `${name}:${headers[name].trim()}\n`).join(''), additional.join(';'), 'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign = `OSS4-HMAC-SHA256\n${timestamp}\n${scope}\n${sha(canonical)}`;
  let signingKey = hmac(`aliyun_v4${secret.accessKeySecret}`, timestamp.slice(0, 8));
  signingKey = hmac(signingKey, config.region); signingKey = hmac(signingKey, 'oss'); signingKey = hmac(signingKey, 'aliyun_v4_request');
  return { scope, signature: hmac(signingKey, stringToSign).toString('hex') };
}
const sameFile = (before, after) => before.dev === after.dev && before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;

/** Caller owns authentication, reference tracking, queueing and cache leases. No local or remote deletion occurs here. */
export function createOssArtifactStore(config, { fetchImpl = fetch, now = () => new Date() } = {}) {
  const secret = credentials.get(config);
  if (!secret || typeof fetchImpl !== 'function' || typeof now !== 'function') invalid();
  const baseKey = `${config.prefix}/${config.instanceId}/sources/`;
  function keyFor({ sourceId = 'default', ownerId, namespace, id }) {
    if (typeof sourceId !== 'string' || !SEGMENT.test(sourceId) || typeof ownerId !== 'string' || !ownerId || ownerId !== ownerId.trim() || !ownerId.isWellFormed() || Buffer.byteLength(ownerId) > 512 || /[\x00-\x1f\x7f]/.test(ownerId) || !Object.hasOwn(IDS, namespace) || typeof id !== 'string' || !IDS[namespace].test(id)) fail('OSS_INVALID_KEY', 'OSS artifact identity is invalid');
    return `${baseKey}${sourceId}/owners/${sha(ownerId)}/${namespace}/${id}`;
  }
  function checkKey(key) {
    if (typeof key !== 'string' || !key.startsWith(baseKey)) fail('OSS_INVALID_KEY', 'OSS artifact key is outside this instance');
    const parts = key.slice(baseKey.length).split('/');
    if (parts.length !== 5 || !SEGMENT.test(parts[0]) || parts[1] !== 'owners' || !SHA256.test(parts[2]) || !Object.hasOwn(IDS, parts[3]) || !IDS[parts[3]].test(parts[4])) fail('OSS_INVALID_KEY', 'OSS artifact key is invalid');
    return key;
  }
  async function request(method, key, { signal, headers = {}, body, allowMissing = false } = {}) {
    checkKey(key); aborted(signal);
    const url = `${config.uploadBaseUrl}/${encodePath(key)}`;
    const timestamp = signingTime(now);
    headers = { ...headers, host: new URL(url).host, 'x-oss-content-sha256': 'UNSIGNED-PAYLOAD', 'x-oss-date': timestamp };
    if (secret.securityToken) headers['x-oss-security-token'] = secret.securityToken;
    const additional = ['host', ...('content-length' in headers ? ['content-length'] : []), ...('range' in headers ? ['range'] : [])].sort();
    const signed = signature(config, secret, method, key, headers, [], timestamp, additional);
    headers.authorization = `OSS4-HMAC-SHA256 Credential=${secret.accessKeyId}/${signed.scope},AdditionalHeaders=${additional.join(';')},Signature=${signed.signature}`;
    let response;
    try { response = await fetchImpl(url, { method, headers, body, ...(body ? { duplex: 'half' } : {}), redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs)].filter(Boolean)) }); }
    catch (error) { if (error instanceof OssArtifactError) throw error; aborted(signal); fail('OSS_NETWORK_ERROR', 'OSS artifact request failed'); }
    if (allowMissing && response.status === 404) { await response.body?.cancel().catch(() => {}); return null; }
    if (response.status < 200 || response.status >= 300) { await response.body?.cancel().catch(() => {}); fail(response.status === 409 ? 'OSS_OBJECT_EXISTS' : 'OSS_HTTP_ERROR', 'OSS artifact request was rejected', response.status); }
    return response;
  }
  async function head({ key, signal }) {
    const response = await request('HEAD', key, { signal, allowMissing: true });
    if (!response) return null;
    const rawSize = response.headers.get('content-length');
    const size = rawSize && /^\d+$/.test(rawSize) ? Number(rawSize) : NaN;
    if (!Number.isSafeInteger(size) || size < 1 || size > config.maximumBytes) fail('OSS_INVALID_RESPONSE', 'OSS artifact metadata is invalid');
    const hash = response.headers.get('x-oss-meta-sha256');
    return { key, size, mime: response.headers.get('content-type') || 'application/octet-stream', etag: response.headers.get('etag') || null, versionId: response.headers.get('x-oss-version-id') || null, sha256: SHA256.test(hash || '') ? hash : null };
  }
  async function get({ key, range, signal }) {
    if (range !== undefined && (typeof range !== 'string' || !/^bytes=(?:\d+-\d*|-\d+)$/.test(range))) fail('OSS_INVALID_RANGE', 'OSS artifact range is invalid');
    return request('GET', key, { signal, headers: range ? { range } : {} });
  }
  function signedDownload({ key, filename, disposition = 'inline', expiresSeconds = 300, method = 'GET' }) {
    checkKey(key);
    if (!['GET', 'HEAD'].includes(method) || !['inline', 'attachment'].includes(disposition) || !Number.isInteger(expiresSeconds) || expiresSeconds < 1 || expiresSeconds > 900 || typeof filename !== 'string' || !filename || !filename.isWellFormed() || filename.length > 250 || /[\x00-\x1f\x7f/\\]/.test(filename)) fail('OSS_INVALID_DOWNLOAD', 'OSS artifact download options are invalid');
    const timestamp = signingTime(now);
    const scope = `${timestamp.slice(0, 8)}/${config.region}/oss/aliyun_v4_request`;
    const pairs = [['response-content-disposition', `${disposition}; filename="download"; filename*=UTF-8''${encode(filename)}`], ['x-oss-signature-version', 'OSS4-HMAC-SHA256'], ['x-oss-date', timestamp], ['x-oss-expires', String(expiresSeconds)], ['x-oss-credential', `${secret.accessKeyId}/${scope}`], ['x-oss-additional-headers', 'host']];
    if (secret.securityToken) pairs.push(['x-oss-security-token', secret.securityToken]);
    const headers = { host: new URL(config.publicBaseUrl).host };
    const signed = signature(config, secret, method, key, headers, pairs, timestamp, ['host']);
    return `${config.publicBaseUrl}/${encodePath(key)}?${queryString([...pairs, ['x-oss-signature', signed.signature]])}`;
  }
  async function uploadFile({ sourceId = 'default', ownerId, namespace, id, filePath, mime, sha256: expectedHash, signal }) {
    const key = keyFor({ sourceId, ownerId, namespace, id });
    if (typeof filePath !== 'string' || !isAbsolute(filePath) || !MEDIA_MIMES.has(mime) || expectedHash !== undefined && !SHA256.test(expectedHash)) fail('OSS_INVALID_UPLOAD', 'OSS artifact upload options are invalid');
    aborted(signal);
    let file, body;
    try {
      file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const before = await file.stat();
      if (!before.isFile() || !before.size || before.size > config.maximumBytes) fail('OSS_INVALID_FILE', 'OSS artifact must be a bounded nonempty regular file');
      const hash = createHash('sha256'), md5 = createHash('md5');
      let position = 0;
      while (position < before.size) {
        aborted(signal);
        const buffer = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, before.size - position));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
        if (!bytesRead) fail('OSS_FILE_CHANGED', 'OSS artifact changed while being read');
        hash.update(buffer.subarray(0, bytesRead)); md5.update(buffer.subarray(0, bytesRead)); position += bytesRead;
      }
      const digest = hash.digest('hex'), contentMd5 = md5.digest('base64');
      if (!sameFile(before, await file.stat()) || expectedHash !== undefined && expectedHash !== digest) fail('OSS_FILE_CHANGED', 'OSS artifact changed or its checksum differs');
      const archived = (verified, reused = false) => ({ bucket: config.bucket, key, size: before.size, sha256: digest, mime, etag: verified.etag, versionId: verified.versionId, archivedAt: now().toISOString(), ...(reused ? { reused: true } : {}) });
      const reuse = async verified => {
        if (!verified || verified.size !== before.size || verified.sha256 !== digest || verified.mime.split(';')[0] !== mime) fail('OSS_OBJECT_CONFLICT', 'OSS artifact key already contains different or unverified content', 409);
        if (!sameFile(before, await file.stat())) fail('OSS_FILE_CHANGED', 'OSS artifact changed while checking the archive');
        return archived(verified, true);
      };
      const existing = await head({ key, signal });
      if (existing) return await reuse(existing);
      const sentHash = createHash('sha256'); let sentBytes = 0, consumed = false;
      body = Readable.from((async function* () {
        for (let offset = 0; offset < before.size;) {
          aborted(signal);
          const buffer = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, before.size - offset));
          const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
          if (!bytesRead) fail('OSS_FILE_CHANGED', 'OSS artifact changed while being uploaded');
          const chunk = buffer.subarray(0, bytesRead); sentHash.update(chunk); sentBytes += bytesRead; offset += bytesRead; yield chunk;
        }
        consumed = true;
      })(), { objectMode: false, highWaterMark: CHUNK_BYTES });
      let response;
      try { response = await request('PUT', key, { signal, body, headers: { 'content-type': mime, 'content-length': String(before.size), 'content-md5': contentMd5, 'x-oss-object-acl': 'private', 'x-oss-forbid-overwrite': 'true', 'x-oss-meta-sha256': digest } }); }
      catch (error) { if (error.code === 'OSS_OBJECT_EXISTS') return await reuse(await head({ key, signal })); throw error; }
      await response.body?.cancel().catch(() => {});
      if (!consumed || sentBytes !== before.size || sentHash.digest('hex') !== digest || !sameFile(before, await file.stat())) fail('OSS_FILE_CHANGED', 'OSS artifact changed or was not fully uploaded');
      const verified = await head({ key, signal });
      if (!verified || verified.size !== before.size || verified.sha256 !== digest || verified.mime.split(';')[0] !== mime) fail('OSS_VERIFY_FAILED', 'OSS artifact upload could not be verified');
      return archived(verified);
    } catch (error) {
      if (error instanceof OssArtifactError) throw error;
      aborted(signal); fail('OSS_FILE_ERROR', 'OSS artifact file could not be read');
    } finally { body?.destroy(); await file?.close(); }
  }
  return Object.freeze({ keyFor, uploadFile, head, get, signedDownload });
}
