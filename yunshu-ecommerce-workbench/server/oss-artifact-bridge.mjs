import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { streamEcommerceOssMedia } from './ecommerce-oss-media.mjs';

async function privateBytes(path, maximum) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || !info.size || (info.mode & 0o077) || info.size > maximum || typeof process.getuid === 'function' && info.uid !== process.getuid()) throw new Error();
    const buffer = Buffer.alloc(maximum + 1); let length = 0;
    while (length < buffer.length) { const { bytesRead } = await file.read(buffer, length, buffer.length - length, length); if (!bytesRead) break; length += bytesRead; }
    if (length > maximum) throw new Error();
    return buffer.subarray(0, length);
  } catch (error) {
    const safe = new Error('Invalid private OSS bridge file');
    if (error.code === 'ENOENT') safe.code = 'ENOENT';
    throw safe;
  } finally { await file?.close(); }
}
async function privateJson(path) {
  const bytes = await privateBytes(path, 16384);
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw new Error('Invalid private OSS bridge configuration'); }
}
async function responseJson(response) {
  const maximum = 8192;
  if (!response.body) throw new Error();
  if (Number(response.headers.get('content-length')) > maximum) { await response.body.cancel(); throw new Error(); }
  const reader = response.body.getReader(), chunks = []; let length = 0;
  try {
    for (;;) { const { value, done } = await reader.read(); if (done) break; length += value.byteLength; if (length > maximum) { await reader.cancel(); throw new Error(); } chunks.push(value); }
    return JSON.parse(Buffer.concat(chunks, length).toString('utf8'));
  } finally { reader.releaseLock(); }
}

function bridgeConfiguration(config) {
  let base, deliveryOrigin;
  try {
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error();
    base = new URL(config.baseUrl);
    if (config.mode !== undefined && !['redirect', 'proxy'].includes(config.mode)) throw new Error();
    if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.port !== (config.mode === 'proxy' ? '4382' : '4182') || base.pathname !== '/' || base.search || base.hash || base.username || base.password || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(config.sourceId) || typeof config.tokenFile !== 'string' || !isAbsolute(config.tokenFile)) throw new Error();
    if (config.deliveryOrigin !== undefined) {
      const delivery = new URL(config.deliveryOrigin);
      if (config.mode !== 'proxy' || config.sourceId !== 'ecommerce' || typeof config.deliveryOrigin !== 'string' || delivery.protocol !== 'https:' || delivery.origin !== config.deliveryOrigin || !delivery.hostname.includes('.') || /^[\d.]+$/.test(delivery.hostname) || delivery.port || delivery.username || delivery.password) throw new Error();
      deliveryOrigin = delivery.origin;
    }
  } catch { throw new Error('Invalid OSS bridge configuration'); }
  return { base, deliveryOrigin };
}

function deliveryUrl(resolved, { origin, sourceId, ownerId, namespace, id, download, now }) {
  if (resolved?.ready !== true || typeof resolved.url !== 'string' || resolved.url.length > 8192 || /[\x00-\x20\x7f\\]/.test(resolved.url) || !Number.isFinite(now) || !Number.isInteger(resolved.expiresSeconds) || resolved.expiresSeconds < 1 || resolved.expiresSeconds > 900 || namespace !== 'assets' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id) || typeof ownerId !== 'string' || !ownerId || ownerId !== ownerId.trim() || !ownerId.isWellFormed() || Buffer.byteLength(ownerId) > 512 || /[\x00-\x1f\x7f]/.test(ownerId)) throw new Error();
  const url = new URL(resolved.url), parts = url.pathname.split('/').slice(1);
  const ownerHash = createHash('sha256').update(ownerId).digest('hex');
  if (url.origin !== origin || url.username || url.password || url.hash || parts.length < 8 || parts.some(part => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(part) || part === '.' || part === '..') || !url.pathname.endsWith(`/sources/${sourceId}/owners/${ownerHash}/${namespace}/${id}`)) throw new Error();
  const query = url.searchParams;
  const fields = new Set(['response-content-disposition', 'x-oss-signature-version', 'x-oss-date', 'x-oss-expires', 'x-oss-credential', 'x-oss-additional-headers', 'x-oss-signature', 'x-oss-security-token']);
  for (const name of query.keys()) if (!fields.has(name) || query.getAll(name).length !== 1) throw new Error();
  if (query.get('x-oss-signature-version') !== 'OSS4-HMAC-SHA256' || !/^[a-f0-9]{64}$/.test(query.get('x-oss-signature') || '') || query.get('x-oss-additional-headers') !== 'host' || query.get('x-oss-expires') !== String(resolved.expiresSeconds)) throw new Error();
  const timestamp = query.get('x-oss-date') || '', match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(timestamp);
  const issuedAt = match ? Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`) : NaN;
  if (!Number.isFinite(issuedAt) || new Date(issuedAt).toISOString().replace(/[-:]|\.\d{3}/g, '') !== timestamp || issuedAt > now + 60_000 || issuedAt + resolved.expiresSeconds * 1000 <= now + 5000) throw new Error();
  const credential = /^([A-Za-z0-9_-]{2,128})\/(\d{8})\/([a-z]{2}-[a-z0-9-]{2,40})\/oss\/aliyun_v4_request$/.exec(query.get('x-oss-credential') || '');
  if (!credential || credential[2] !== timestamp.slice(0, 8)) throw new Error();
  const disposition = /^(inline|attachment); filename="download"; filename\*=UTF-8''(.+)$/.exec(query.get('response-content-disposition') || '');
  if (!disposition || disposition[1] !== (download ? 'attachment' : 'inline')) throw new Error();
  const filename = decodeURIComponent(disposition[2]);
  if (!filename || filename.length > 250 || !filename.isWellFormed() || /[\x00-\x1f\x7f/\\]/.test(filename)) throw new Error();
  return url;
}

// The bridge receives only identities already verified by the application's
// existing owner checks. It cannot be selected by a browser-supplied URL/header.
export async function loadOssArtifactBridge(dataDir, { fetchImpl = fetch } = {}) {
  let config;
  try { config = await privateJson(join(dataDir, 'oss-bridge.json')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  bridgeConfiguration(config);
  const token = (await privateBytes(config.tokenFile, 1024)).toString('utf8').trim();
  return createOssArtifactBridge(config, { token, fetchImpl });
}

/** Pure construction also lets transport/security checks run without disk fixtures. */
export function createOssArtifactBridge(config, { token, fetchImpl = fetch, now = Date.now } = {}) {
  const { base, deliveryOrigin } = bridgeConfiguration(config);
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw new Error('Invalid OSS bridge token');
  if (typeof fetchImpl !== 'function' || typeof now !== 'function') throw new Error('Invalid OSS bridge configuration');
  return {
    supportsLocalPlayback: config.mode === 'proxy',
    async redirect(request, response, { ownerId, namespace, id, download = false, display = false }) {
      if (!['GET', 'HEAD'].includes(request.method)) return false;
      const target = new URL('/resolve', base);
      if (config.mode === 'proxy') {
        for (const [key, value] of Object.entries({ sourceId: config.sourceId, ownerId, namespace, id })) target.searchParams.set(key, value);
        const controller = new AbortController();
        const abort = () => { if (!controller.signal.aborted) controller.abort(); };
        const closed = () => { if (!response.writableFinished) abort(); };
        request.on?.('aborted', abort); response.on('close', closed);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(300000)]);
        try {
          if (deliveryOrigin && (download || display)) {
            const location = new URL('/location', base);
            location.search = target.search;
            location.searchParams.set('method', request.method);
            location.searchParams.set('download', download ? '1' : '0');
            try {
              const result = await fetchImpl(location, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) });
              if (result.status === 200) {
                const signed = deliveryUrl(await responseJson(result), { origin: deliveryOrigin, sourceId: config.sourceId, ownerId, namespace, id, download, now: now() });
                signal.throwIfAborted();
                response.writeHead(307, { Location: signed.href, 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Yunshu-Artifact-Storage': 'oss-direct' });
                response.end(); return true;
              }
              await result.body?.cancel();
            } catch { if (response.headersSent || response.destroyed || response.writableEnded) { response.destroy(); return true; } }
          }
          const result = await fetchImpl(target, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) });
          if (result.status !== 200) { await result.body?.cancel(); return false; }
          const resolved = await responseJson(result);
          if (resolved?.ready !== true || !resolved.metadata || typeof resolved.metadata !== 'object') return false;
          const media = new URL('/media', base); media.search = target.search;
          return await streamEcommerceOssMedia({ request, response, key: 'verified-worker-media', metadata: resolved.metadata, download, signal,
            store: { get: ({ range, signal }) => fetchImpl(media, { method: 'GET', headers: { Authorization: `Bearer ${token}`, ...(range ? { Range: range } : {}) }, redirect: 'error', signal }) },
          });
        } catch {
          // Once media headers/bytes have started, never splice in local bytes.
          if (response.headersSent || response.destroyed || response.writableEnded) { response.destroy(); return true; }
          return false;
        } finally {
          request.removeListener?.('aborted', abort); response.removeListener('close', closed);
        }
      }
      for (const [key, value] of Object.entries({sourceId: config.sourceId, ownerId, namespace, id, method: request.method, download: download ? '1' : '0'})) target.searchParams.set(key, value);
      try {
        const result = await fetchImpl(target, {headers: {Authorization: `Bearer ${token}`}, redirect: 'error', signal: AbortSignal.timeout(1500)});
        if (result.status !== 200) { await result.body?.cancel(); return false; }
        const url = new URL((await responseJson(result)).url);
        if (url.protocol !== 'https:' || url.hostname !== (process.env.YUNSHU_ARTIFACT_HOST || 'oss.example.invalid') || url.port || url.username || url.password || url.hash) return false;
        response.writeHead(307, {Location: url.href, 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer'});
        response.end(); return true;
      } catch { return false; } // OSS outages retain the local authenticated path.
    },
  };
}
