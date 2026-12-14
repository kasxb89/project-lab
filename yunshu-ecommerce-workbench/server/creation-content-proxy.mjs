import { HttpError } from './validation.mjs';

const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/webm']);
const ASSET = /^\/api\/creation\/assets\/(cc_[a-f0-9]{64})$/;
const ETAGS = /^(?:\*|(?:W\/)?"cc_[a-f0-9]{64}"(?:,\s*(?:W\/)?"cc_[a-f0-9]{64}")*)$/;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const unavailable = () => new HttpError(502, '内容服务暂时不可用，请稍后重试', 'CREATION_CONTENT_UNAVAILABLE');
const invalid = () => new HttpError(400, '内容地址或读取参数无效', 'CREATION_CONTENT_INVALID_REQUEST');

export function creationContentConfigFromEnv(environment = {}) {
  return { baseUrl: environment.CREATION_CONTENT_BASE_URL || 'http://127.0.0.1:4181' };
}

function configuredBase(value) {
  if (value === undefined || value === '') return undefined;
  const invalidBase = () => new Error('运营内容后台地址配置无效');
  if (typeof value !== 'string' || value.length > 2048 || /[%\\\s?#]/.test(value) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(value)) throw invalidBase();
  let url;
  try { url = new URL(value); } catch { throw invalidBase(); }
  const prefixValid = url.pathname === '/' || /^\/(?:[a-zA-Z0-9._~-]+\/)*[a-zA-Z0-9._~-]+\/?$/.test(url.pathname);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !prefixValid) throw invalidBase();
  return url.href.replace(/\/+$/, '');
}

function lengthOf(headers, maximum, required = true) {
  const raw = headers.get('content-length');
  if (raw === null && !required) return undefined;
  if (!/^\d+$/.test(raw || '')) throw unavailable();
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) throw unavailable();
  return value;
}

function rangeHeader(value) {
  if (value === undefined) return undefined;
  const match = typeof value === 'string' && /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || !match[1] && !match[2] || [match[1], match[2]].some(part => part && !Number.isSafeInteger(Number(part))) || match[1] && match[2] && Number(match[1]) > Number(match[2]) || !match[1] && Number(match[2]) === 0) throw invalid();
  return value;
}

function requestHeaders(request, content) {
  const headers = { Accept: content ? 'application/json' : [...TYPES].join(', '), 'Accept-Encoding': 'identity' };
  const range = rangeHeader(request.headers.range);
  if (range && content) throw invalid();
  if (range) headers.Range = range;
  const etag = request.headers['if-none-match'];
  if (etag !== undefined) { if (typeof etag !== 'string' || etag.length > 2048 || !ETAGS.test(etag)) throw invalid(); headers['If-None-Match'] = etag; }
  for (const name of ['if-modified-since', 'if-range']) {
    const value = request.headers[name];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > 200 || !(name === 'if-range' && ETAGS.test(value) && !value.includes(',') && value !== '*' || Number.isFinite(Date.parse(value)))) throw invalid();
    headers[name] = value;
  }
  return headers;
}

function safeAssetHeaders(upstream, id) {
  const headers = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=31536000, immutable', 'Accept-Ranges': 'bytes' };
  const etag = upstream.headers.get('etag');
  if (etag && etag !== `"${id}"` && etag !== `W/"${id}"`) throw unavailable();
  if (etag) headers.ETag = etag;
  const modified = upstream.headers.get('last-modified');
  if (modified && Number.isFinite(Date.parse(modified))) headers['Last-Modified'] = new Date(modified).toUTCString();
  return headers;
}

async function boundedJson(upstream) {
  lengthOf(upstream.headers, MAX_JSON_BYTES, false);
  const reader = upstream.body?.getReader();
  if (!reader) throw unavailable();
  const parts = []; let size = 0;
  try {
    while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > MAX_JSON_BYTES) throw unavailable(); parts.push(value); }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts));
    const data = JSON.parse(text);
    if (!object(data) || data.success !== true || !object(data.data) || data.data.schemaVersion !== 1 || typeof data.data.revision !== 'string' || !object(data.data.image) || !object(data.data.video)) throw unavailable();
    return { success: true, message: '', data: data.data };
  } catch { await reader.cancel().catch(() => {}); throw unavailable(); }
  finally { reader.releaseLock(); }
}

function validSignature(bytes, mime) {
  if (mime === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'image/webp') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (mime === 'video/mp4') return bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp';
  return mime === 'video/webm' && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
}

function responseRange(upstream, requestRange, maximum) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(upstream.headers.get('content-range') || '');
  if (!requestRange || !match) throw unavailable();
  const [start, end, total] = match.slice(1).map(Number);
  if (![start, end, total].every(Number.isSafeInteger) || start > end || end >= total || total > maximum) throw unavailable();
  const [, left, right] = /^bytes=(\d*)-(\d*)$/.exec(requestRange);
  const expectedStart = left ? Number(left) : Math.max(0, total - Number(right));
  const expectedEnd = left && right ? Math.min(total - 1, Number(right)) : total - 1;
  if (start !== expectedStart || end !== expectedEnd) throw unavailable();
  return { start, end, total, header: `bytes ${start}-${end}/${total}` };
}

async function writeChunk(response, bytes) {
  if (response.destroyed) throw unavailable();
  if (response.write(bytes)) return;
  await new Promise((done, reject) => {
    const cleanup = () => { response.removeListener('drain', drained); response.removeListener('close', closed); response.removeListener('error', closed); };
    const drained = () => { cleanup(); done(); };
    const closed = () => { cleanup(); reject(unavailable()); };
    response.once('drain', drained); response.once('close', closed); response.once('error', closed);
    if (response.destroyed) closed();
  });
}

/** Public CMS reads only. The upstream is server configuration, never a URL supplied by a client. */
export function createCreationContentProxy({ config, fetchImpl = fetch } = {}) {
  const base = configuredBase(config?.baseUrl);
  const timeoutMs = config?.timeoutMs ?? 120000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120000) throw new Error('运营内容后台超时配置无效');
  return {
    async handle(request, response) {
      const path = request.url, content = path === '/api/creation/content', asset = ASSET.exec(path);
      if (!content && !asset) throw invalid();
      if (!(content ? request.method === 'GET' : ['GET', 'HEAD'].includes(request.method))) throw new HttpError(405, '运营内容仅提供公开读取', 'CREATION_CONTENT_READ_ONLY');
      const headers = requestHeaders(request, content);
      if (!base) throw new HttpError(503, '运营内容后台尚未配置', 'CREATION_CONTENT_NOT_CONFIGURED');
      const controller = new AbortController();
      const cancel = () => { if (!response.writableEnded) controller.abort(); };
      request.once('aborted', cancel); response.once('close', cancel);
      let upstream, reader;
      try {
        upstream = await fetchImpl(base + path, { method: request.method, headers, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(content ? Math.min(timeoutMs, 10000) : timeoutMs)]), redirect: 'error' });
        if (upstream.redirected || upstream.headers.get('content-encoding') && upstream.headers.get('content-encoding') !== 'identity') throw unavailable();
        if (upstream.status === 404) throw new HttpError(404, '运营内容或素材不存在', 'CREATION_CONTENT_NOT_FOUND');
        if (content) {
          if (upstream.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(upstream.headers.get('content-type') || '')) throw unavailable();
          const bytes = Buffer.from(JSON.stringify(await boundedJson(upstream)));
          response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': bytes.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }); response.end(bytes); return true;
        }
        const outputHeaders = safeAssetHeaders(upstream, asset[1]);
        if (upstream.status === 304) {
          if (!headers['If-None-Match'] && !headers['if-modified-since']) throw unavailable();
          response.writeHead(304, outputHeaders); response.end(); return true;
        }
        if (upstream.status === 416) {
          const match = /^bytes \*\/(\d+)$/.exec(upstream.headers.get('content-range') || '');
          if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) > MAX_VIDEO_BYTES) throw unavailable();
          response.setHeader('Content-Range', `bytes */${Number(match[1])}`);
          throw new HttpError(416, '媒体范围超出文件长度', 'CREATION_CONTENT_RANGE_INVALID');
        }
        if (![200, 206].includes(upstream.status)) throw unavailable();
        const mime = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (!TYPES.has(mime)) throw unavailable();
        const maximum = mime.startsWith('image/') ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
        const length = lengthOf(upstream.headers, maximum);
        const range = upstream.status === 206 ? responseRange(upstream, headers.Range, maximum) : undefined;
        if (!length || range && range.end - range.start + 1 !== length || !range && upstream.headers.has('content-range')) throw unavailable();
        Object.assign(outputHeaders, { 'Content-Type': mime, 'Content-Length': length });
        if (range) outputHeaders['Content-Range'] = range.header;
        if (request.method === 'HEAD') { response.writeHead(upstream.status, outputHeaders); response.end(); return true; }
        reader = upstream.body?.getReader(); if (!reader) throw unavailable();
        let read = 0, started = false, prefix = Buffer.alloc(0);
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          read += part.value.length; if (read > length || read > maximum) throw unavailable();
          if (!started) {
            prefix = Buffer.concat([prefix, part.value]);
            if (!range && prefix.length < Math.min(length, 12)) continue;
            if (!range && !validSignature(prefix, mime)) throw unavailable();
            response.writeHead(upstream.status, outputHeaders); started = true;
            await writeChunk(response, prefix); prefix = undefined;
          } else await writeChunk(response, part.value);
        }
        if (!started || read !== length) throw unavailable();
        response.end(); return true;
      } catch (error) {
        controller.abort();
        if (error instanceof HttpError) throw error;
        throw unavailable();
      } finally {
        await reader?.cancel().catch(() => {}); reader?.releaseLock();
        if (!reader) await upstream?.body?.cancel().catch(() => {});
        request.removeListener('aborted', cancel); response.removeListener('close', cancel);
      }
    },
  };
}
