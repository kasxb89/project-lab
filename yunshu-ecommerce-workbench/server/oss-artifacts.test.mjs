import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { createOssArtifactStore, loadOssArtifactConfig, OssArtifactError, OSS_ARTIFACT_MEDIA_MIMES } from './oss-artifacts.mjs';

const ID = '11111111-1111-4111-8111-111111111111';
const when = new Date('2026-10-27T01:02:03.000Z');
const now = () => new Date(when);
const rawConfig = { bucket: 'examplebucket', region: 'cn-hangzhou', endpoint: 'oss-cn-hangzhou.aliyuncs.com', publicBaseUrl: 'https://media.example.com', prefix: 'artifacts', instanceId: 'test-node', accessKeyId: 'fixture-ak', accessKeySecret: 'fixture-secret' };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = { ownerId: 'owner-1', namespace: 'assets', id: ID };
const code = expected => error => error instanceof OssArtifactError && error.code === expected;
async function fixture(t, overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-oss-artifacts-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, 'config.json');
  await writeFile(configPath, JSON.stringify({ ...rawConfig, ...overrides }), { mode: 0o600 });
  const config = await loadOssArtifactConfig({ OSS_CONFIG_FILE: configPath });
  return { directory, configPath, config, store: (fetchImpl, extra) => createOssArtifactStore(config, { now, fetchImpl, ...extra }) };
}
const metadata = (bytes, extras = {}) => ({ 'content-length': String(bytes.length), 'content-type': 'image/png', 'x-oss-meta-sha256': digest(bytes), etag: '"fixture-etag"', 'x-oss-version-id': 'fixture-version', ...extras });

test('explicit private config is opaque and aliases do not silently override each other', async t => {
  assert.equal(await loadOssArtifactConfig({}), null);
  const f = await fixture(t);
  assert.equal(f.config.bucket, rawConfig.bucket);
  assert.ok(Object.isFrozen(f.config));
  assert.equal(JSON.stringify(f.config).includes('fixture-ak'), false);
  assert.equal(inspect(f.config, { showHidden: true }).includes('fixture-secret'), false);
  assert.equal(f.config.accessKeySecret, undefined);
  assert.throws(() => createOssArtifactStore({ ...f.config }), code('OSS_INVALID_CONFIG'));
  assert.equal((await loadOssArtifactConfig({ YUNSHU_OSS_CONFIG: f.configPath })).bucket, rawConfig.bucket);
  await assert.rejects(loadOssArtifactConfig({ OSS_CONFIG_FILE: f.configPath, YUNSHU_OSS_CONFIG: '/different' }), code('OSS_INVALID_CONFIG'));
});

test('config rejects public permissions, symlinks and untrusted endpoint/path inputs without quoting contents', async t => {
  const f = await fixture(t);
  await chmod(f.configPath, 0o644);
  await assert.rejects(loadOssArtifactConfig({ OSS_CONFIG_FILE: f.configPath }), code('OSS_INVALID_CONFIG'));
  await chmod(f.configPath, 0o600);
  const link = join(f.directory, 'link.json'); await symlink(f.configPath, link);
  await assert.rejects(loadOssArtifactConfig({ OSS_CONFIG_FILE: link }), code('OSS_INVALID_CONFIG'));
  for (const change of [{ endpoint: 'https://other.example.com' }, { endpoint: 'https://oss-cn-beijing.aliyuncs.com' }, { publicBaseUrl: 'http://media.example.com' }, { publicBaseUrl: 'https://media.example.com/path' }, { prefix: '../assets' }, { instanceId: '../other' }]) {
    await writeFile(f.configPath, JSON.stringify({ ...rawConfig, ...change }), { mode: 0o600 });
    await assert.rejects(loadOssArtifactConfig({ OSS_CONFIG_FILE: f.configPath }), error => code('OSS_INVALID_CONFIG')(error) && !String(error).includes(rawConfig.accessKeySecret));
  }
});

test('object keys isolate instance, source and owner while rejecting traversal and malformed identities', async t => {
  const f = await fixture(t), store = f.store(() => { throw Error('unexpected network'); });
  const key = store.keyFor(identity);
  assert.equal(key, `artifacts/test-node/sources/default/owners/${digest('owner-1')}/assets/${ID}`);
  assert.notEqual(key, store.keyFor({ ...identity, ownerId: 'owner-2' }));
  assert.notEqual(key, store.keyFor({ ...identity, sourceId: 'second-source' }));
  for (const patch of [{ ownerId: '' }, { ownerId: ' other' }, { ownerId: '\ud800' }, { sourceId: '../a' }, { namespace: '__proto__' }, { id: '../' + ID }, { namespace: 'outputs', id: ID }]) assert.throws(() => store.keyFor({ ...identity, ...patch }), code('OSS_INVALID_KEY'));
  assert.throws(() => store.signedDownload({ key: 'artifacts/other/sources/default/owners/' + digest('owner-1') + '/assets/' + ID, filename: 'x.png' }), code('OSS_INVALID_KEY'));
});

// Expected signatures were generated independently with the official Python SDK SignerV4,
// fixed UTC time, fixture-ak/fixture-secret and the exact request fields below:
// https://github.com/aliyun/alibabacloud-oss-python-sdk-v2/blob/master/alibabacloud_oss_v2/signer/v4.py
test('HEAD V4 signature agrees with the official SDK and missing objects remain distinct', async t => {
  const f = await fixture(t); let calls = 0;
  const store = f.store(async (url, init) => {
    assert.equal(init.method, 'HEAD'); assert.equal(init.redirect, 'error');
    assert.equal(new URL(url).host, 'examplebucket.oss-cn-hangzhou.aliyuncs.com');
    assert.equal(init.headers.authorization, 'OSS4-HMAC-SHA256 Credential=fixture-ak/20261027/cn-hangzhou/oss/aliyun_v4_request,AdditionalHeaders=host,Signature=b0c62bec3d76709b2efa9308ab9d6372c8dc88848d67855a0f6d2e010e2ef644');
    return ++calls === 1 ? new Response(null, { headers: metadata(Buffer.from('x')) }) : new Response(null, { status: 404 });
  });
  const key = store.keyFor(identity);
  assert.equal((await store.head({ key })).sha256, digest('x'));
  assert.equal(await store.head({ key }), null);
});

test('CNAME URL signature matches the official SDK, preserves Unicode filenames and expires within 15 minutes', async t => {
  const f = await fixture(t), store = f.store(() => { throw Error('signing must stay offline'); }), key = store.keyFor(identity);
  const url = new URL(store.signedDownload({ key, filename: '成片 1.mp4', disposition: 'attachment' }));
  assert.equal(url.host, 'media.example.com');
  assert.equal(url.searchParams.get('x-oss-signature'), '2c3cf5c37f5b4002aa40b7ad9cc67aff65cdc4250b9b9d0666fb54f4ce9724be');
  assert.equal(url.searchParams.get('x-oss-expires'), '300');
  assert.match(url.searchParams.get('response-content-disposition'), /attachment;.*filename\*=UTF-8''%E6%88%90%E7%89%87%201.mp4/);
  assert.equal(url.href.includes(rawConfig.accessKeySecret), false);
  const inline = new URL(store.signedDownload({ key, filename: 'x.png', disposition: 'inline', expiresSeconds: 900, method: 'HEAD' }));
  assert.match(inline.searchParams.get('response-content-disposition'), /^inline;/);
  assert.notEqual(inline.searchParams.get('x-oss-signature'), url.searchParams.get('x-oss-signature'));
  for (const patch of [{ expiresSeconds: 901 }, { expiresSeconds: 0 }, { method: 'PUT' }, { filename: 'x\r\nInjected: yes' }, { filename: '../x' }]) assert.throws(() => store.signedDownload({ key, filename: 'x.png', ...patch }), code('OSS_INVALID_DOWNLOAD'));
});

test('streamed PUT signature agrees with official SDK, sets private/no-overwrite and verifies metadata', async t => {
  const f = await fixture(t), bytes = Buffer.from('artifact-bytes\n'), filePath = join(f.directory, 'output');
  await writeFile(filePath, bytes, { mode: 0o600 }); let calls = 0;
  const store = f.store(async (url, init) => {
    calls++;
    if (init.method === 'HEAD') return calls === 1 ? new Response(null, { status: 404 }) : new Response(null, { headers: metadata(bytes) });
    assert.equal(init.headers.authorization, 'OSS4-HMAC-SHA256 Credential=fixture-ak/20261027/cn-hangzhou/oss/aliyun_v4_request,AdditionalHeaders=content-length;host,Signature=76f981aa0221b7f6d90c9f99b400014ab44327b2b066b727d2555903c937825e');
    assert.equal(init.method, 'PUT'); assert.equal(init.duplex, 'half'); assert.equal(init.redirect, 'error');
    assert.equal(init.headers['x-oss-object-acl'], 'private'); assert.equal(init.headers['x-oss-forbid-overwrite'], 'true');
    assert.equal(Buffer.isBuffer(init.body), false);
    const chunks = []; for await (const chunk of init.body) chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), bytes);
    return new Response(null);
  });
  const result = await store.uploadFile({ ...identity, filePath, mime: 'image/png', sha256: digest(bytes) });
  assert.deepEqual(result, { bucket: 'examplebucket', key: store.keyFor(identity), size: bytes.length, sha256: digest(bytes), mime: 'image/png', etag: '"fixture-etag"', versionId: 'fixture-version', archivedAt: when.toISOString() });
  assert.equal(calls, 3); assert.deepEqual(await readFile(filePath), bytes);
});

test('large files are chunked, and upload never removes its local input', async t => {
  const f = await fixture(t), bytes = Buffer.alloc(1024 * 1024 + 17, 7), filePath = join(f.directory, 'large');
  await writeFile(filePath, bytes, { mode: 0o600 }); let chunks = 0, uploaded = 0;
  const store = f.store(async (url, init) => {
    if (init.method === 'HEAD') return uploaded === 0 ? new Response(null, { status: 404 }) : new Response(null, { headers: metadata(bytes) });
    for await (const chunk of init.body) { chunks++; uploaded += chunk.length; assert.ok(chunk.length <= 256 * 1024); }
    return new Response(null);
  });
  await store.uploadFile({ ...identity, filePath, mime: 'image/png' });
  assert.ok(chunks >= 5); assert.equal(uploaded, bytes.length); assert.equal((await stat(filePath)).size, bytes.length);
});

test('symlinks, directories, limits, hash mismatch and cancellation fail before upload', async t => {
  const f = await fixture(t, { maximumBytes: 16 }), filePath = join(f.directory, 'source');
  await writeFile(filePath, 'fixture', { mode: 0o600 }); const link = join(f.directory, 'link'); await symlink(filePath, link);
  let calls = 0; const store = f.store(async () => { calls++; throw Error('unexpected network'); });
  await assert.rejects(store.uploadFile({ ...identity, filePath: link, mime: 'image/png' }), code('OSS_FILE_ERROR'));
  await assert.rejects(store.uploadFile({ ...identity, filePath: f.directory, mime: 'image/png' }), code('OSS_INVALID_FILE'));
  await assert.rejects(store.uploadFile({ ...identity, filePath, mime: 'image/png', sha256: '0'.repeat(64) }), code('OSS_FILE_CHANGED'));
  await writeFile(filePath, Buffer.alloc(17));
  await assert.rejects(store.uploadFile({ ...identity, filePath, mime: 'image/png' }), code('OSS_INVALID_FILE'));
  await assert.rejects(store.uploadFile({ ...identity, filePath, mime: 'image/png', signal: AbortSignal.abort() }), code('OSS_ABORTED'));
  assert.equal(calls, 0);
});

test('a changed input or failed remote verification cannot become a successful archive', async t => {
  const f = await fixture(t), bytes = Buffer.from('artifact-bytes\n'), filePath = join(f.directory, 'output'); await writeFile(filePath, bytes);
  let calls = 0;
  const changed = f.store(async (url, init) => {
    calls++; if (init.method === 'HEAD') return new Response(null, { status: 404 });
    await writeFile(filePath, Buffer.from('DIFFERENT-SIZE'));
    for await (const chunk of init.body) void chunk;
    return new Response(null);
  });
  await assert.rejects(changed.uploadFile({ ...identity, filePath, mime: 'image/png' }), code('OSS_FILE_CHANGED')); assert.equal(calls, 2);
  await writeFile(filePath, bytes);
  let sent = false;
  const wrong = f.store(async (url, init) => {
    if (init.method === 'HEAD') return !sent ? new Response(null, { status: 404 }) : new Response(null, { headers: metadata(bytes, { 'x-oss-meta-sha256': '0'.repeat(64) }) });
    sent = true;
    for await (const chunk of init.body) void chunk; return new Response(null);
  });
  await assert.rejects(wrong.uploadFile({ ...identity, filePath, mime: 'image/png' }), code('OSS_VERIFY_FAILED'));
  assert.deepEqual(await readFile(filePath), bytes);
});

test('same-content archives are idempotent while existing different or unverifiable objects are never overwritten', async t => {
  const f = await fixture(t), bytes = Buffer.from('saved'), filePath = join(f.directory, 'output'); await writeFile(filePath, bytes);
  for (const [hash, succeeds] of [[digest(bytes), true], ['0'.repeat(64), false], ['', false]]) {
    let calls = 0;
    const store = f.store(async (url, init) => { calls++; assert.equal(init.method, 'HEAD'); return new Response(null, { headers: metadata(bytes, { 'x-oss-meta-sha256': hash }) }); });
    const action = store.uploadFile({ ...identity, filePath, mime: 'image/png' });
    if (succeeds) assert.equal((await action).reused, true);
    else await assert.rejects(action, code('OSS_OBJECT_CONFLICT'));
    assert.equal(calls, 1);
  }
  let calls = 0;
  const raced = f.store(async (url, init) => {
    calls++;
    if (init.method === 'PUT') return new Response(null, { status: 409 });
    return calls === 1 ? new Response(null, { status: 404 }) : new Response(null, { headers: metadata(bytes) });
  });
  assert.equal((await raced.uploadFile({ ...identity, filePath, mime: 'image/png' })).reused, true); assert.equal(calls, 3);
});

test('network and HTTP failures do not leak URLs, credentials or server response bodies, and never retry', async t => {
  const f = await fixture(t);
  for (const status of [307, 403, 409]) {
    let calls = 0;
    const store = f.store(async () => { calls++; return new Response('fixture-secret body with signed URL', { status, headers: { location: 'https://evil.example.com' } }); });
    await assert.rejects(store.head({ key: store.keyFor(identity) }), error => code(status === 409 ? 'OSS_OBJECT_EXISTS' : 'OSS_HTTP_ERROR')(error) && !String(error).includes('fixture-secret') && error.status === status);
    assert.equal(calls, 1);
  }
  const store = f.store(async () => { throw Error('fixture-secret https://signed.example'); });
  await assert.rejects(store.head({ key: store.keyFor(identity) }), error => code('OSS_NETWORK_ERROR')(error) && !String(error).includes('fixture-secret'));
});

test('GET binds a single range and STS token remains opaque except in required signed protocol fields', async t => {
  const f = await fixture(t, { securityToken: 'fixture-sts+/=' }); let calls = 0;
  const store = f.store(async (url, init) => {
    calls++; assert.equal(init.method, 'GET'); assert.equal(init.headers.range, 'bytes=2-4');
    assert.equal(init.headers['x-oss-security-token'], 'fixture-sts+/=');
    assert.match(init.headers.authorization, /AdditionalHeaders=host;range/);
    return new Response('cde', { status: 206, headers: { 'content-range': 'bytes 2-4/10' } });
  });
  const key = store.keyFor(identity), response = await store.get({ key, range: 'bytes=2-4' });
  assert.equal(response.status, 206); assert.equal(await response.text(), 'cde');
  await assert.rejects(store.get({ key, range: 'bytes=1-2,3-4' }), code('OSS_INVALID_RANGE')); assert.equal(calls, 1);
  const signed = new URL(store.signedDownload({ key, filename: 'x.png' }));
  assert.equal(signed.searchParams.get('x-oss-security-token'), 'fixture-sts+/=');
  assert.equal(JSON.stringify(f.config).includes('fixture-sts'), false);
});

test('all worker media formats can archive while active documents and manifest JSON are excluded', async t => {
  const f = await fixture(t), bytes = Buffer.from('validated pipeline media fixture'), filePath = join(f.directory, 'media'); await writeFile(filePath, bytes);
  for (const mime of OSS_ARTIFACT_MEDIA_MIMES) {
    let sent = false;
    const store = f.store(async (url, init) => {
      if (init.method === 'HEAD') return sent ? new Response(null, { headers: metadata(bytes, { 'content-type': mime }) }) : new Response(null, { status: 404 });
      sent = true; for await (const chunk of init.body) void chunk; return new Response(null);
    });
    assert.equal((await store.uploadFile({ ...identity, filePath, mime })).mime, mime);
  }
  let calls = 0; const store = f.store(async () => { calls++; throw Error('must not contact OSS'); });
  for (const mime of ['text/html', 'image/svg+xml', 'application/json', 'application/javascript', 'application/octet-stream']) await assert.rejects(store.uploadFile({ ...identity, filePath, mime }), code('OSS_INVALID_UPLOAD'));
  for (const extension of ['gif', 'webm', 'ogg', 'm4a', 'flac', 'aac']) assert.ok(store.keyFor({ ...identity, namespace: 'outputs', id: `${ID}.${extension}` }).endsWith(`.${extension}`));
  for (const extension of ['html', 'svg', 'json']) assert.throws(() => store.keyFor({ ...identity, namespace: 'outputs', id: `${ID}.${extension}` }), code('OSS_INVALID_KEY'));
  assert.throws(() => store.keyFor({ ...identity, namespace: 'manifests', id: `${ID}.json` }), code('OSS_INVALID_KEY')); assert.equal(calls, 0);
});
