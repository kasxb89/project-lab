import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { streamEcommerceOssMedia } from './ecommerce-oss-media.mjs';

const bytes = Buffer.from('0123456789');
const hash = 'a'.repeat(64);
async function fixture(t, { mime = 'video/mp4', metadata: extra = {}, download = false } = {}) {
  const calls = [], metadata = { size: bytes.length, mime, sha256: hash, etag: '"fixture-etag"', name: '电商作品.mp4', ...extra };
  const store = { async get(input) {
    calls.push(input);
    let start = 0, end = bytes.length - 1;
    if (input.range) [start, end] = input.range.slice(6).split('-').map(Number);
    const body = bytes.subarray(start, end + 1);
    return new Response(body, { status: input.range ? 206 : 200, headers: { 'Content-Type': mime, 'Content-Length': String(body.length), ETag: metadata.etag,
      'x-oss-meta-sha256': hash, ...(input.range ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {}) } });
  } };
  const server = createServer(async (request, response) => {
    try { await streamEcommerceOssMedia({ request, response, store, key: 'ecommerce/ecommerce-prod/verified-key', metadata, download }); }
    catch { if (!response.headersSent) { response.writeHead(503); response.end(); } else response.destroy(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return { url: `http://127.0.0.1:${server.address().port}/media`, calls };
}

test('same-origin media streams original bytes with private no-store headers for video, image and audio', async t => {
  for (const mime of ['video/mp4', 'image/png', 'audio/wav']) {
    const f = await fixture(t, { mime });
    const response = await fetch(f.url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), mime);
    assert.equal(response.headers.get('content-length'), '10');
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-yunshu-artifact-storage'), 'oss');
    assert.equal(response.headers.get('location'), null);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].range, undefined);
  }
});

test('single closed, open, suffix and oversized-end ranges are canonicalized with exact206 headers', async t => {
  const f = await fixture(t);
  for (const [range, canonical, body] of [
    ['bytes=2-5', 'bytes=2-5', '2345'],
    ['bytes=7-', 'bytes=7-9', '789'],
    ['bytes=-3', 'bytes=7-9', '789'],
    ['bytes=8-100', 'bytes=8-9', '89'],
    ['bytes=-100', 'bytes=0-9', '0123456789'],
  ]) {
    const response = await fetch(f.url, { headers: { Range: range } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-length'), String(body.length));
    assert.equal(response.headers.get('content-range'), canonical.replace('=', ' ') + '/10');
    assert.equal(await response.text(), body);
    assert.equal(f.calls.at(-1).range, canonical);
  }
});

test('HEAD returns the same representation/range metadata without requesting any object bytes', async t => {
  const f = await fixture(t);
  const full = await fetch(f.url, { method: 'HEAD' });
  assert.equal(full.status, 200); assert.equal(full.headers.get('content-length'), '10'); assert.equal(await full.text(), '');
  assert.equal(full.headers.get('x-yunshu-artifact-storage'), 'oss');
  const partial = await fetch(f.url, { method: 'HEAD', headers: { Range: 'bytes=2-5' } });
  assert.equal(partial.status, 206); assert.equal(partial.headers.get('content-length'), '4');
  assert.equal(partial.headers.get('content-range'), 'bytes 2-5/10'); assert.equal(await partial.text(), '');
  assert.equal(f.calls.length, 0);
});

test('invalid, multiple and unsatisfiable ranges return416 without object fetches', async t => {
  const f = await fixture(t);
  for (const range of ['bytes=0-1,2-3', 'bytes=-0', 'bytes=10-', 'bytes=9-8', 'items=0-1', 'bytes=a-b', 'bytes=-', 'bytes=9007199254740993-']) {
    const response = await fetch(f.url, { headers: { Range: range } });
    assert.equal(response.status, 416, range);
    assert.equal(response.headers.get('content-range'), 'bytes */10');
    assert.equal(response.headers.get('x-yunshu-artifact-storage'), 'oss');
    assert.equal(response.headers.get('content-length'), '0'); assert.equal(await response.text(), '');
  }
  assert.equal(f.calls.length, 0);
});

test('matching strong If-Range supports206, while stale validators return the complete representation', async t => {
  const f = await fixture(t);
  const matched = await fetch(f.url, { headers: { Range: 'bytes=2-5', 'If-Range': '"fixture-etag"' } });
  assert.equal(matched.status, 206); assert.equal(await matched.text(), '2345');
  const stale = await fetch(f.url, { headers: { Range: 'bytes=2-5', 'If-Range': '"old-etag"' } });
  assert.equal(stale.status, 200); assert.equal(stale.headers.get('content-range'), null); assert.equal(await stale.text(), bytes.toString());
  assert.equal(f.calls.at(-1).range, undefined);
});

test('If-Range dates require known Last-Modified and downloads retain a safe same-origin filename', async t => {
  const f = await fixture(t, { download: true, metadata: { lastModified: 'Wed, 01 Jan 2025 00:00:00 GMT' } });
  const current = await fetch(f.url, { headers: { Range: 'bytes=1-2', 'If-Range': 'Thu, 02 Jan 2025 00:00:00 GMT' } });
  assert.equal(current.status, 206); assert.equal(await current.text(), '12');
  assert.equal(current.headers.get('last-modified'), 'Wed, 01 Jan 2025 00:00:00 GMT');
  assert.match(current.headers.get('content-disposition'), /^attachment; filename="download"; filename\*=UTF-8''%E7/);
  const stale = await fetch(f.url, { headers: { Range: 'bytes=1-2', 'If-Range': 'Tue, 31 Dec 2024 00:00:00 GMT' } });
  assert.equal(stale.status, 200); await stale.arrayBuffer();
});
