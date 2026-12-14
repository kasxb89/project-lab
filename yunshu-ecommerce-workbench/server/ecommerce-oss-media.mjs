import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { OSS_ARTIFACT_MEDIA_MIMES } from './oss-artifacts.mjs';

const MIMES = new Set(OSS_ARTIFACT_MEDIA_MIMES);
const MAXIMUM_BYTES = 1024 * 1024 * 1024;
const invalid = () => Object.assign(new Error('OSS media response is unavailable'), { code: 'OSS_MEDIA_UNAVAILABLE' });
const header = (request, name) => request.headers?.[name];
const strongEtag = value => typeof value === 'string' && /^"[^"\x00-\x20\x7f]{1,256}"$/.test(value);
const decimal = value => typeof value === 'string' && /^\d{1,16}$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : NaN;

function metadataFor(value) {
  if (!value || !Number.isSafeInteger(value.size) || value.size < 1 || value.size > MAXIMUM_BYTES || !MIMES.has(value.mime)) throw invalid();
  if (value.sha256 !== undefined && !/^[a-f0-9]{64}$/.test(value.sha256)) throw invalid();
  if (value.etag !== undefined && value.etag !== null && !strongEtag(value.etag)) throw invalid();
  const etag = value.etag || (value.sha256 ? `"sha256-${value.sha256}"` : undefined);
  const date = typeof value.lastModified === 'string' ? Date.parse(value.lastModified) : NaN;
  const lastModified = Number.isFinite(date) ? new Date(Math.floor(date / 1000) * 1000).toUTCString() : undefined;
  const name = typeof value.name === 'string' ? value.name.replace(/[\x00-\x1f\x7f/\\]/g, '').slice(0, 180).toWellFormed() : 'download';
  return { ...value, etag, lastModified, name: name || 'download' };
}

function rangeFor(request, metadata) {
  const raw = header(request, 'range');
  if (raw === undefined) return null;
  const condition = header(request, 'if-range');
  if (condition !== undefined) {
    const etagMatches = strongEtag(condition) && condition === metadata.etag;
    const dateMatches = typeof condition === 'string' && !condition.startsWith('W/') && !condition.startsWith('"') && metadata.lastModified && Number.isFinite(Date.parse(condition)) && Date.parse(metadata.lastModified) <= Date.parse(condition);
    // A stale/weak/unknown validator sends the complete representation.
    if (!etagMatches && !dateMatches) return null;
  }
  if (typeof raw !== 'string' || raw.length > 100) return false;
  const match = /^bytes=(\d*)-(\d*)$/.exec(raw);
  if (!match || !match[1] && !match[2]) return false;
  let start, end;
  if (!match[1]) {
    const suffix = decimal(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return false;
    start = Math.max(0, metadata.size - suffix); end = metadata.size - 1;
  } else {
    start = decimal(match[1]); end = match[2] ? decimal(match[2]) : metadata.size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= metadata.size || start > end) return false;
    end = Math.min(end, metadata.size - 1);
  }
  return { start, end, value: `bytes=${start}-${end}`, contentRange: `bytes ${start}-${end}/${metadata.size}` };
}

function responseHeaders(metadata, range, download) {
  const headers = { 'Content-Type': metadata.mime, 'Content-Length': String(range ? range.end - range.start + 1 : metadata.size), 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Yunshu-Artifact-Storage': 'oss' };
  if (range) headers['Content-Range'] = range.contentRange;
  if (metadata.etag) headers.ETag = metadata.etag;
  if (metadata.lastModified) headers['Last-Modified'] = metadata.lastModified;
  if (metadata.sha256) headers['X-Artifact-Sha256'] = metadata.sha256;
  if (download) headers['Content-Disposition'] = `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(metadata.name).replace(/['()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase())}`;
  return headers;
}

/**
 * Caller has verified ownership, the archive receipt and the object key.
 * Errors before response headers throw, allowing the app's owned local fallback.
 * Errors after headers destroy this response and return true: never splice local bytes.
 */
export async function streamEcommerceOssMedia({ request, response, store, key, metadata: rawMetadata, signal, download = false }) {
  if (!['GET', 'HEAD'].includes(request.method) || typeof store?.get !== 'function' || typeof key !== 'string' || !key) throw invalid();
  const metadata = metadataFor(rawMetadata), range = rangeFor(request, metadata);
  if (range === false) {
    response.writeHead(416, { 'Content-Range': `bytes */${metadata.size}`, 'Content-Length': '0', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'X-Yunshu-Artifact-Storage': 'oss' });
    response.end(); return true;
  }
  const headers = responseHeaders(metadata, range, download);
  if (request.method === 'HEAD') { response.writeHead(range ? 206 : 200, headers); response.end(); return true; }
  const controller = new AbortController();
  const abort = () => { if (!controller.signal.aborted) controller.abort(invalid()); };
  const closed = () => { if (!response.writableFinished) abort(); };
  request.on?.('aborted', abort); response.on('close', closed);
  const combined = AbortSignal.any([controller.signal, signal].filter(Boolean));
  let upstream;
  try {
    combined.throwIfAborted();
    upstream = await store.get({ key, ...(range ? { range: range.value } : {}), signal: combined });
    const expected = range ? range.end - range.start + 1 : metadata.size;
    const length = decimal(upstream?.headers?.get('content-length'));
    const mime = upstream?.headers?.get('content-type')?.split(';')[0].trim().toLowerCase();
    const encoding = upstream?.headers?.get('content-encoding');
    const hash = upstream?.headers?.get('x-oss-meta-sha256') || upstream?.headers?.get('x-artifact-sha256');
    if (!upstream?.body || upstream.status !== (range ? 206 : 200) || length !== expected || mime !== metadata.mime || encoding && encoding !== 'identity'
      || (range ? upstream.headers.get('content-range') !== range.contentRange : upstream.headers.get('content-range') !== null)
      || metadata.sha256 && hash !== metadata.sha256 || rawMetadata.etag && upstream.headers.get('etag') !== rawMetadata.etag) throw invalid();
    combined.throwIfAborted();
    response.writeHead(range ? 206 : 200, headers);
    let received = 0;
    const verifyLength = new Transform({ transform(chunk, _encoding, callback) {
      received += chunk.length;
      callback(received > expected ? invalid() : null, received > expected ? undefined : chunk);
    }, flush(callback) { callback(received === expected ? null : invalid()); } });
    try { await pipeline(Readable.fromWeb(upstream.body), verifyLength, response, { signal: combined }); }
    catch { response.destroy(); }
    return true;
  } catch (error) {
    await upstream?.body?.cancel().catch(() => {});
    if (response.headersSent || response.destroyed || response.writableEnded) { response.destroy(); return true; }
    throw invalid();
  } finally {
    request.removeListener?.('aborted', abort); response.removeListener('close', closed);
  }
}
