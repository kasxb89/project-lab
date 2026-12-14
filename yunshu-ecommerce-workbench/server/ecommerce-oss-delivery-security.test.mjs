import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { createOssArtifactBridge } from './oss-artifact-bridge.mjs';
import { createEcommerceOssWorker, projectEcommerceOssAsset } from './ecommerce-oss-worker.mjs';

// No filesystem, Store, database, real credentials or remote network is used.
const origin = 'https://synthetic-bucket.oss-cn-beijing.aliyuncs.com';
const ownerId = 'user_33333333-3333-4333-8333-333333333333';
const foreignOwner = 'user_44444444-4444-4444-8444-444444444444';
const id = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const token = 'synthetic_service_token_012345678901234567890123';
const now = Date.parse('2026-12-11T04:00:00Z');
const hash = value => createHash('sha256').update(value).digest('hex');
const objectKey = owner => `synthetic/ecommerce-instance/sources/ecommerce/owners/${hash(owner)}/assets/${id}`;
const config = () => ({ mode: 'proxy', baseUrl: 'http://127.0.0.1:4382', sourceId: 'ecommerce', tokenFile: '/synthetic/private-service-token', deliveryOrigin: origin });
function signedUrl({ download = true, issuedAt = now, expiresSeconds = 900 } = {}) {
  const stamp = new Date(issuedAt).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const url = new URL(origin + '/' + objectKey(ownerId));
  const pairs = {
    'response-content-disposition': `${download ? 'attachment' : 'inline'}; filename="download"; filename*=UTF-8''${encodeURIComponent('电商作品.mp4')}`,
    'x-oss-signature-version': 'OSS4-HMAC-SHA256', 'x-oss-date': stamp, 'x-oss-expires': String(expiresSeconds),
    'x-oss-credential': `synthetic-ak/${stamp.slice(0, 8)}/cn-beijing/oss/aliyun_v4_request`,
    'x-oss-additional-headers': 'host', 'x-oss-signature': 'a'.repeat(64),
  };
  for (const [name, value] of Object.entries(pairs)) url.searchParams.set(name, value);
  return url;
}
class MemoryResponse extends EventEmitter {
  constructor() { super(); this.headersSent = false; this.destroyed = false; this.writableEnded = false; this.writableFinished = false; this.calls = []; }
  writeHead(status, headers) { assert.equal(this.headersSent, false); this.headersSent = true; this.calls.push({ status, headers }); return this; }
  end() { this.writableEnded = true; this.writableFinished = true; }
  destroy() { this.destroyed = true; this.emit('close'); }
}
function incoming(method = 'GET', headers = {}) { return Object.assign(new EventEmitter(), { method, headers }); }
async function runBridge(payload, { method = 'GET', download = true, display = false, response = new MemoryResponse(), options = config() } = {}) {
  const calls = [];
  const bridge = createOssArtifactBridge(options, { token, now: () => now, fetchImpl: async (address, init) => {
    const url = new URL(address); calls.push({ url, init });
    assert.equal(url.origin, 'http://127.0.0.1:4382'); assert.equal(init.redirect, 'error');
    assert.deepEqual(init.headers, { Authorization: 'Bearer ' + token });
    if (url.pathname === '/location') return Response.json(payload);
    if (url.pathname === '/resolve') return Response.json({ ready: false });
    assert.fail('A rejected location must not contact another URL or stream a media body');
  } });
  const handled = await bridge.redirect(incoming(method, { authorization: 'Bearer synthetic-browser-secret', cookie: 'synthetic-private-cookie', 'x-workspace-owner': foreignOwner, range: 'bytes=5-9' }), response, { ownerId, namespace: 'assets', id, download, display });
  return { handled, response, calls };
}
async function assertRejectedLocation(payload) {
  const result = await runBridge(payload);
  assert.equal(result.handled, false); assert.deepEqual(result.response.calls, []);
  assert.deepEqual(result.calls.map(call => call.url.pathname), ['/location', '/resolve']);
}

test('direct delivery requires exact configured origin and the verified business, owner, namespace and asset', async t => {
  const attacks = {
    'foreign-origin': url => { url.hostname = 'another-bucket.oss-cn-beijing.aliyuncs.com'; },
    'same-host-untrusted-port': url => { url.port = '444'; },
    'userinfo': url => { url.username = 'synthetic-secret'; },
    'fragment': url => { url.hash = 'untrusted'; },
    'foreign-source': url => { url.pathname = url.pathname.replace('/sources/ecommerce/', '/sources/anime/'); },
    'foreign-owner': url => { url.pathname = url.pathname.replace(hash(ownerId), hash(foreignOwner)); },
    'wrong-namespace': url => { url.pathname = url.pathname.replace('/assets/', '/outputs/'); },
    'another-asset': url => { url.pathname = url.pathname.replace(id, otherId); },
    'encoded-path-segment': url => { url.pathname = '/%2Foutside' + url.pathname; },
    'active-document-suffix': url => { url.pathname += '.svg'; },
  };
  for (const [name, mutate] of Object.entries(attacks)) await t.test(name, async () => {
    const url = signedUrl(); mutate(url); await assertRejectedLocation({ ready: true, url: url.href, expiresSeconds: 900 });
  });
});

test('malformed, duplicated and altered signed protocol fields never become a browser redirect', async t => {
  const attacks = {
    'duplicate-signature': url => url.searchParams.append('x-oss-signature', 'b'.repeat(64)),
    'unknown-representation-override': url => url.searchParams.set('response-content-type', 'text/html'),
    'missing-signature': url => url.searchParams.delete('x-oss-signature'),
    'invalid-signature': url => url.searchParams.set('x-oss-signature', 'not-a-signature'),
    'legacy-signature': url => url.searchParams.set('x-oss-signature-version', 'OSS2'),
    'unexpected-signed-header': url => url.searchParams.set('x-oss-additional-headers', 'host;authorization'),
    'credential-date-mismatch': url => url.searchParams.set('x-oss-credential', 'synthetic-ak/20261210/cn-beijing/oss/aliyun_v4_request'),
    'wrong-service-scope': url => url.searchParams.set('x-oss-credential', 'synthetic-ak/20261211/cn-beijing/sts/aliyun_v4_request'),
    'incorrect-download-disposition': url => url.searchParams.set('response-content-disposition', "inline; filename=\"download\"; filename*=UTF-8''movie.mp4"),
    'control-in-filename': url => url.searchParams.set('response-content-disposition', "attachment; filename=\"download\"; filename*=UTF-8''movie%0D%0AInjected.mp4"),
    'path-in-filename': url => url.searchParams.set('response-content-disposition', "attachment; filename=\"download\"; filename*=UTF-8''..%2Fsecret"),
  };
  for (const [name, mutate] of Object.entries(attacks)) await t.test(name, async () => {
    const url = signedUrl(); mutate(url); await assertRejectedLocation({ ready: true, url: url.href, expiresSeconds: 900 });
  });
});

test('expired, nearly expired, future-issued and excessive-lifetime URLs fall back through the authenticated path', async t => {
  const cases = [
    ['expired', { ready: true, url: signedUrl({ issuedAt: now - 901000 }).href, expiresSeconds: 900 }],
    ['nearly-expired', { ready: true, url: signedUrl({ issuedAt: now - 896000 }).href, expiresSeconds: 900 }],
    ['future-issued', { ready: true, url: signedUrl({ issuedAt: now + 61000 }).href, expiresSeconds: 900 }],
    ['excessive-ttl', { ready: true, url: signedUrl({ expiresSeconds: 3600 }).href, expiresSeconds: 3600 }],
    ['mismatched-ttl', { ready: true, url: signedUrl({ expiresSeconds: 300 }).href, expiresSeconds: 900 }],
    ['not-ready', { ready: false, url: signedUrl().href, expiresSeconds: 900 }],
  ];
  for (const [name, value] of cases) await t.test(name, () => assertRejectedLocation(value));
});

test('ordinary same-origin reads never opt into direct delivery and browser headers cannot select the owner', async () => {
  const local = await runBridge({ ready: true, url: signedUrl().href, expiresSeconds: 900 }, { download: false });
  assert.equal(local.handled, false); assert.deepEqual(local.calls.map(call => call.url.pathname), ['/resolve']);
  assert.equal(local.calls[0].url.searchParams.get('ownerId'), ownerId);
  const noOptIn = config(); delete noOptIn.deliveryOrigin;
  const download = await runBridge({ ready: true, url: signedUrl().href, expiresSeconds: 900 }, { options: noOptIn });
  assert.deepEqual(download.calls.map(call => call.url.pathname), ['/resolve']);
  const post = await runBridge({}, { method: 'POST' }); assert.equal(post.handled, false); assert.equal(post.calls.length, 0);
});

test('HEAD targets its own signature and a committed redirect cannot fall through or leak service credentials', async () => {
  const result = await runBridge({ ready: true, url: signedUrl().href, expiresSeconds: 900 }, { method: 'HEAD' });
  assert.equal(result.handled, true); assert.equal(result.calls.length, 1);
  assert.equal(result.calls[0].url.searchParams.get('method'), 'HEAD'); assert.equal(result.calls[0].url.searchParams.get('download'), '1');
  assert.equal(result.calls[0].init.method, undefined, 'The private location lookup is GET even for a HEAD target');
  const redirect = result.response.calls[0]; assert.equal(redirect.status, 307);
  assert.equal(redirect.headers['Cache-Control'], 'private, no-store'); assert.equal(redirect.headers['Referrer-Policy'], 'no-referrer');
  assert(!JSON.stringify(redirect).includes(token)); assert(!JSON.stringify(redirect).includes('synthetic-browser-secret'));
  const broken = new MemoryResponse(); broken.end = () => { throw Error('synthetic-private transport failure'); };
  const failed = await runBridge({ ready: true, url: signedUrl().href, expiresSeconds: 900 }, { response: broken });
  assert.equal(failed.handled, true); assert.equal(failed.response.destroyed, true); assert.equal(failed.calls.length, 1);
});

async function privateWorker(t, mime = 'video/mp4') {
  const row = { id, owner_id: ownerId, asset: { id, ownerId, source: 'generated', mime, name: 'owned-media.mp4', size: 10 } };
  const candidate = projectEcommerceOssAsset(row), queries = [], signed = [];
  const receipt = { asset_fingerprint: candidate ? hash(JSON.stringify(candidate)) : '', status: 'archived', size: 10, sha256: 'a'.repeat(64), mime, name: 'owned-media.mp4', object_key: objectKey(ownerId), etag: '"synthetic-etag"' };
  const database = { async query(sql, args = []) {
    queries.push({ sql, args });
    if (sql.startsWith('SELECT current_database()')) return { rows: [{ database: 'yunshu_ecommerce_workbench', schema: 'public' }] };
    if (sql.includes('pg_try_advisory_lock')) return { rows: [{ acquired: true }] };
    if (sql.startsWith('SELECT id,owner_id,')) return { rows: row.id === args[0] && (!sql.includes(' AND owner_id=$2') || row.owner_id === args[1]) ? [row] : [] };
    if (sql.startsWith('SELECT asset_fingerprint,status')) return { rows: [receipt] };
    return { rows: [] };
  } };
  const store = { keyFor: () => objectKey(ownerId), uploadFile: async () => assert.fail('This test must not archive or upload anything'), signedDownload: input => { signed.push(input); return signedUrl({ download: input.disposition === 'attachment' }).href; } };
  const fileSystem = { realpath: async path => path, lstat: async () => ({ isDirectory: () => true }) };
  const worker = await createEcommerceOssWorker({ database, store, fileSystem, dataDir: '/synthetic-ecommerce-oss', token });
  t.after(() => worker.close());
  const address = await worker.listen(0);
  const base = 'http://127.0.0.1:' + address.port;
  const location = (patch = {}) => base + '/location?' + new URLSearchParams({ ownerId, namespace: 'assets', id, sourceId: 'ecommerce', method: 'GET', download: '0', ...patch });
  return { location, queries, signed, headers: { Authorization: 'Bearer ' + token } };
}

test('the private worker never signs inline images or active documents as video display sources', async t => {
  for (const mime of ['image/png', 'image/svg+xml']) await t.test(mime, async t => {
    const f = await privateWorker(t, mime);
    const response = await fetch(f.location(), { headers: f.headers });
    assert([400, 404].includes(response.status)); assert(!JSON.stringify(await response.json()).includes('x-oss-signature'));
    assert.equal(f.signed.length, 0);
  });
});

test('worker location authorization and current owner validation occur before any URL is signed', async t => {
  const f = await privateWorker(t);
  const baseline = f.queries.length;
  assert.equal((await fetch(f.location({ download: '1' }))).status, 401); assert.equal(f.queries.length, baseline);
  const foreign = await fetch(f.location({ ownerId: foreignOwner, download: '1' }), { headers: f.headers });
  assert.equal(foreign.status, 404); assert(!JSON.stringify(await foreign.json()).includes('x-oss-signature'));
  assert.equal((await fetch(f.location({ id: otherId, download: '1' }), { headers: f.headers })).status, 404);
  assert.equal((await fetch(f.location({ sourceId: 'anime', download: '1' }), { headers: f.headers })).status, 400);
  assert.equal((await fetch(f.location({ namespace: 'outputs', download: '1' }), { headers: f.headers })).status, 400);
  assert.equal((await fetch(f.location({ method: 'POST', download: '1' }), { headers: f.headers })).status, 400);
  assert.equal(f.signed.length, 0);
});
