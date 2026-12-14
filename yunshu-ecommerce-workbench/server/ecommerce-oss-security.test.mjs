import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import { createHash } from 'node:crypto';
import { streamEcommerceOssMedia } from './ecommerce-oss-media.mjs';
import { projectEcommerceOssAsset } from './ecommerce-oss-worker.mjs';

// Security boundaries only: synthetic in-memory metadata, media and transports.
// No app/Store fixture, SQL driver, filesystem, supplier or real OSS request.
const bytes = Buffer.from('0123456789');
const hash = createHash('sha256').update(bytes).digest('hex');
const key = 'synthetic/ecommerce/owners/verified/assets/verified-object';
const metadata = () => ({ size: bytes.length, mime: 'video/mp4', name: '成片.mp4', sha256: hash, etag: '"synthetic-etag"' });

class MemoryResponse extends Writable {
  constructor() { super({ autoDestroy: false }); this.headersSent = false; this.statusCode = null; this.headers = {}; this.chunks = []; }
  writeHead(status, headers) { assert.equal(this.headersSent, false, 'Response headers must be written only once'); this.statusCode = status; this.headers = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value)])); this.headersSent = true; return this; }
  _write(chunk, _encoding, callback) { this.chunks.push(Buffer.from(chunk)); this.emit('media-chunk'); callback(); }
  body() { return Buffer.concat(this.chunks); }
}

function request(method = 'GET', headers = {}) { return Object.assign(new EventEmitter(), { method, headers }); }
function upstream(body = bytes, { status = 200, headers = {} } = {}) {
  return new Response(body, { status, headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length), 'x-oss-meta-sha256': hash, etag: '"synthetic-etag"', ...headers } });
}
async function rejectedBeforeHeaders(incoming) {
  const response = new MemoryResponse();
  await assert.rejects(streamEcommerceOssMedia({ request: request(), response, key, metadata: metadata(), store: { get: async () => incoming } }), error => error.code === 'OSS_MEDIA_UNAVAILABLE' && !/fixture-private|https?:|Authorization|cookie/i.test(error.message));
  assert.equal(response.headersSent, false); assert.equal(response.body().length, 0);
}

test('OSS media strips upstream credentials, redirects, cookies and private diagnostics from the browser response', async () => {
  const response = new MemoryResponse(), calls = [];
  const owned = { ...metadata(), name: '成片\r\nInjected: value/secret\\result.mp4' };
  await streamEcommerceOssMedia({ request: request('GET', { authorization: 'Bearer fixture-private-browser-token', cookie: 'fixture-private-cookie', 'x-workspace-owner': 'untrusted-owner' }), response, key, metadata: owned, download: true, store: { get: async input => {
    calls.push(input);
    return upstream(bytes, { headers: { authorization: 'fixture-private-upstream-token', 'set-cookie': 'fixture-private-cookie', location: 'https://private.invalid/object?signature=fixture-private', 'x-oss-security-token': 'fixture-private-sts', 'x-private-key': 'fixture-private-key' } });
  } } });
  assert.equal(calls.length, 1); assert.equal(calls[0].key, key); assert.deepEqual(Object.keys(calls[0]).sort(), ['key', 'signal']);
  assert.equal(response.statusCode, 200); assert.deepEqual(response.body(), bytes);
  assert.equal(response.headers['cache-control'], 'private, no-store'); assert.equal(response.headers['referrer-policy'], 'no-referrer');
  for (const name of ['authorization', 'set-cookie', 'location', 'x-oss-security-token', 'x-private-key']) assert.equal(response.headers[name], undefined);
  assert(!JSON.stringify(response.headers).includes('fixture-private'));
  assert(!/[\r\n]/.test(response.headers['content-disposition'])); assert.match(response.headers['content-disposition'], /^attachment; filename="download"; filename\*=UTF-8''/);
});

test('wrong upstream identity, type, size, encoding and HTTP status fail before any local fallback is committed', async t => {
  const cases = [
    ['wrong-hash', upstream(bytes, { headers: { 'x-oss-meta-sha256': '0'.repeat(64) } })],
    ['missing-hash', upstream(bytes, { headers: { 'x-oss-meta-sha256': '' } })],
    ['wrong-etag', upstream(bytes, { headers: { etag: '"another-object"' } })],
    ['active-document', upstream(bytes, { headers: { 'content-type': 'text/html' } })],
    ['wrong-length', upstream(bytes, { headers: { 'content-length': '99999999999999999' } })],
    ['compressed-body', upstream(bytes, { headers: { 'content-encoding': 'gzip' } })],
    ['unsolicited-range', upstream(bytes, { headers: { 'content-range': 'bytes 0-9/10' } })],
    ['redirect', upstream('fixture-private-response', { status: 307, headers: { location: 'https://private.invalid/fixture-private' } })],
    ['access-denied', upstream('fixture-private-response', { status: 403 })],
  ];
  for (const [name, value] of cases) await t.test(name, () => rejectedBeforeHeaders(value));
});

test('a Range request cannot accept a full response or a different byte slice', async t => {
  for (const [name, incoming] of [
    ['ignored-range', upstream(bytes)],
    ['wrong-start', upstream(Buffer.from('1234'), { status: 206, headers: { 'content-length': '4', 'content-range': 'bytes 1-4/10' } })],
    ['wrong-total', upstream(Buffer.from('0123'), { status: 206, headers: { 'content-length': '4', 'content-range': 'bytes 0-3/999' } })],
  ]) await t.test(name, async () => {
    const response = new MemoryResponse();
    await assert.rejects(streamEcommerceOssMedia({ request: request('GET', { range: 'bytes=0-3' }), response, key, metadata: metadata(), store: { get: async input => { assert.equal(input.range, 'bytes=0-3'); return incoming; } } }), { code: 'OSS_MEDIA_UNAVAILABLE' });
    assert.equal(response.headersSent, false); assert.equal(response.body().length, 0);
  });
});

test('stale and weak If-Range validators remove the Range from the upstream request', async () => {
  for (const condition of ['"stale-etag"', 'W/"synthetic-etag"', 'Wed, 01 Jan 2020 00:00:00 GMT']) {
    const response = new MemoryResponse();
    await streamEcommerceOssMedia({ request: request('GET', { range: 'bytes=0-3', 'if-range': condition }), response, key, metadata: metadata(), store: { get: async input => { assert.equal(input.range, undefined); return upstream(); } } });
    assert.equal(response.statusCode, 200); assert.equal(response.headers['content-range'], undefined); assert.deepEqual(response.body(), bytes);
  }
});

test('HEAD and invalid ranges do not open an object body or expose another representation', async () => {
  const store = { get: async () => assert.fail('HEAD/416 must not download an object body') };
  const head = new MemoryResponse();
  await streamEcommerceOssMedia({ request: request('HEAD'), response: head, store, key, metadata: metadata() });
  assert.equal(head.statusCode, 200); assert.equal(head.headers['content-length'], String(bytes.length)); assert.equal(head.body().length, 0);
  for (const range of ['bytes=-0', 'bytes=0-1,4-5', 'bytes=999-1000', 'bytes=9007199254740993-', 'bytes=3-2']) {
    const response = new MemoryResponse();
    await streamEcommerceOssMedia({ request: request('GET', { range }), response, store, key, metadata: metadata() });
    assert.equal(response.statusCode, 416); assert.equal(response.headers['content-range'], 'bytes */10'); assert.equal(response.body().length, 0);
  }
});

test('truncated or oversized media destroys the committed response and never falls through to local bytes', async t => {
  for (const [name, body] of [['truncated', Buffer.from('012')], ['oversized', Buffer.from('01234567890')]]) await t.test(name, async () => {
    const response = new MemoryResponse();
    const handled = await streamEcommerceOssMedia({ request: request(), response, store: { get: async () => upstream(body) }, key, metadata: metadata() });
    if (!handled && !response.destroyed) response.end('LOCAL-FALLBACK');
    assert.equal(handled, true); assert.equal(response.destroyed, true); assert.equal(response.headersSent, true);
    assert(!response.body().includes(Buffer.from('LOCAL-FALLBACK')));
  });
});

test('an upstream failure after an actual written chunk closes the response without leaking the failure', async () => {
  const response = new MemoryResponse(); let controller;
  const stream = new ReadableStream({ start(value) { controller = value; value.enqueue(Buffer.from('012')); } });
  response.once('media-chunk', () => controller.error(new Error('fixture-private signed URL and credential must not be rendered')));
  const handled = await streamEcommerceOssMedia({ request: request(), response, store: { get: async () => upstream(stream) }, key, metadata: metadata() });
  assert.equal(handled, true); assert.equal(response.destroyed, true); assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body(), Buffer.from('012')); assert(!response.body().includes(Buffer.from('fixture-private')));
});

test('an already cancelled request does not contact OSS or leave response listeners behind', async () => {
  const incoming = request(), response = new MemoryResponse();
  await assert.rejects(streamEcommerceOssMedia({ request: incoming, response, store: { get: async () => assert.fail('Cancelled requests cannot fetch media') }, key, metadata: metadata(), signal: AbortSignal.abort() }), { code: 'OSS_MEDIA_UNAVAILABLE' });
  assert.equal(response.headersSent, false); assert.equal(incoming.listenerCount('aborted'), 0); assert.equal(response.listenerCount('close'), 0);
});

const assetId = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';
const ownerId = 'user_33333333-3333-4333-8333-333333333333';
const otherOwner = 'user_44444444-4444-4444-8444-444444444444';
function assetRow(patch = {}) {
  return { id: assetId, owner_id: ownerId, asset: { id: assetId, ownerId, source: 'generated', mime: 'image/png', name: '真实本地精修.png', size: 123, ...patch } };
}
function taskRow(patch = {}) {
  return { kind: 'creativeJobs', id: taskId, owner_id: ownerId, task: { id: taskId, ownerId, status: 'succeeded', mode: 'live', ...patch } };
}

test('generated outputs without task IDs remain eligible without projecting private payload fields', () => {
  const row = assetRow({ processing: { tool: 'local-edit', method: 'ffmpeg-local' }, providerCost: { apiKey: 'fixture-private' }, metadata: { requestSecret: 'fixture-private' }, prompt: 'fixture-private', url: 'https://private.invalid/fixture-private' });
  const result = projectEcommerceOssAsset(row);
  assert(result, 'Real local editing outputs cannot require a model task');
  assert.equal(result.id, assetId); assert.equal(result.ownerId, ownerId); assert.equal(result.namespace, 'assets');
  assert.equal(result.mime, 'image/png'); assert.equal(result.size, 123);
  assert(!JSON.stringify(result).includes('fixture-private'));
  assert.deepEqual(Object.keys(result).sort(), ['createdAt', 'id', 'mime', 'name', 'namespace', 'ownerId', 'size']);
});

test('asset projection rejects forged owners, ghost identities, uploads, intermediate fragments and active documents', () => {
  for (const row of [
    { ...assetRow(), owner_id: otherOwner },
    assetRow({ ownerId: otherOwner }),
    { ...assetRow(), id: taskId },
    assetRow({ id: taskId }),
    assetRow({ source: 'upload' }),
    assetRow({ archived: true }),
    assetRow({ outputRole: 'segment' }),
    assetRow({ outputRole: 'last-frame' }),
    assetRow({ mime: 'text/html' }),
    assetRow({ mime: 'application/json' }),
    assetRow({ mime: 'image/svg+xml' }),
    assetRow({ size: 1024 * 1024 * 1024 + 1 }),
    { ...assetRow(), id: '../' + assetId },
    { id: assetId, owner_id: ownerId, asset: null },
  ]) assert.equal(projectEcommerceOssAsset(row), null, 'Only the current owned generated final media resource may be archived');
});

test('explicit simulation is excluded without treating filenames or local processing as simulation', () => {
  for (const provenance of [{ mode: 'mock' }, { result: { mode: 'mock' } }, { metadata: { mode: 'mock' } }, { analysis: { mode: 'mock' } }, { data: { runs: [{ mode: 'mock' }] } }]) {
    assert.equal(projectEcommerceOssAsset(assetRow(provenance)), null);
  }
  assert(projectEcommerceOssAsset(assetRow({ name: 'mock-product-name.png', processing: { method: 'local' } })), 'User filenames and local edits are not simulation evidence');
});

test('linked model tasks must be unique, owned and completed before an output becomes eligible', () => {
  const linked = assetRow({ taskId });
  assert(projectEcommerceOssAsset(linked, [taskRow()]));
  assert(projectEcommerceOssAsset(linked, [taskRow({ status: 'completed', mode: 'local' })]));
  for (const rows of [
    [],
    [taskRow(), taskRow()],
    [taskRow({ status: 'queued' })],
    [taskRow({ status: 'running' })],
    [taskRow({ status: 'failed' })],
    [taskRow({ status: 'cancelled' })],
    [taskRow({ mode: 'mock' })],
    [taskRow({ metadata: { mode: 'mock' } })],
    [taskRow({ ownerId: otherOwner })],
    [{ ...taskRow(), owner_id: otherOwner }],
    [{ ...taskRow(), kind: 'records' }],
    [taskRow({ id: assetId })],
  ]) assert.equal(projectEcommerceOssAsset(linked, rows), null, 'Dangling, cross-owner, ambiguous or simulated tasks cannot authorize archiving');
  assert(projectEcommerceOssAsset(assetRow({ processing: { taskId, method: 'local' } }), [taskRow({ mode: 'local' })]));
});
