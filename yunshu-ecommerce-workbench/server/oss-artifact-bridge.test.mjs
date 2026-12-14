import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadOssArtifactBridge } from './oss-artifact-bridge.mjs';

const TOKEN = 'fixturePrivateBridgeToken01234567890123456789';
const ID = '11111111-1111-4111-8111-111111111111';
const LINK = 'https://oss.example.invalid/private/result.mp4?x-oss-signature=fixture';
const asset = { ownerId: 'verified-owner', namespace: 'assets', id: ID };
function response() { return { calls: [], ended: false, writeHead(status, headers) { this.calls.push({ status, headers }); }, end() { this.ended = true; } }; }
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-oss-bridge-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const tokenFile = join(directory, 'bridge-token'), configFile = join(directory, 'oss-bridge.json');
  await writeFile(tokenFile, TOKEN, { mode: 0o600 });
  const config = { baseUrl: 'http://127.0.0.1:4182', sourceId: 'configured-source', tokenFile };
  await writeFile(configFile, JSON.stringify(config), { mode: 0o600 });
  return { directory, tokenFile, configFile, config, bridge: fetchImpl => loadOssArtifactBridge(directory, { fetchImpl }) };
}

test('disabled bridge makes no requests; config and tokens require private regular files', async t => {
  const f = await fixture(t); await rm(f.configFile);
  assert.equal(await f.bridge(() => { throw Error('no network'); }), null);
  await writeFile(f.configFile, JSON.stringify(f.config), { mode: 0o600 });
  await chmod(f.tokenFile, 0o644);
  await assert.rejects(f.bridge(() => {}), /Invalid private OSS bridge file/);
  await chmod(f.tokenFile, 0o600);
  const link = join(f.directory, 'linked-token'); await symlink(f.tokenFile, link);
  await writeFile(f.configFile, JSON.stringify({ ...f.config, tokenFile: link }));
  await assert.rejects(f.bridge(() => {}), /Invalid private OSS bridge file/);
  await rm(f.configFile); const actual = join(f.directory, 'actual-config'); await writeFile(actual, JSON.stringify(f.config), { mode: 0o600 }); await symlink(actual, f.configFile);
  await assert.rejects(f.bridge(() => {}), /Invalid private OSS bridge file/);
});

test('invalid private JSON and destinations fail with sanitized errors', async t => {
  const f = await fixture(t);
  await writeFile(f.configFile, 'fixture-private-value-invalid-json');
  await assert.rejects(f.bridge(() => {}), error => !String(error).includes('fixture-private-value') && /Invalid OSS bridge configuration|Invalid private OSS bridge configuration/.test(error.message));
  for (const patch of [{ baseUrl: 'http://127.0.0.1:4183' }, { baseUrl: 'http://localhost:4182' }, { baseUrl: 'http://127.0.0.1:4182/other' }, { baseUrl: 'https://external.example.com' }, { tokenFile: 'relative' }, { sourceId: '_invalid-source' }]) {
    await writeFile(f.configFile, JSON.stringify({ ...f.config, ...patch }));
    await assert.rejects(f.bridge(() => {}), /Invalid OSS bridge configuration/);
  }
});

test('redirect uses verified arguments, a fixed resolver and private service token instead of browser headers', async t => {
  const f = await fixture(t); let calls = 0;
  const bridge = await f.bridge(async (target, init) => {
    calls++; assert.equal(target.origin, 'http://127.0.0.1:4182'); assert.equal(target.pathname, '/resolve');
    assert.equal(target.searchParams.get('sourceId'), 'configured-source'); assert.equal(target.searchParams.get('ownerId'), 'verified-owner');
    assert.equal(target.searchParams.get('id'), ID); assert.equal(target.searchParams.get('namespace'), 'assets');
    assert.equal(target.searchParams.get('method'), 'HEAD'); assert.equal(target.searchParams.get('download'), '1');
    assert.deepEqual(init.headers, { Authorization: `Bearer ${TOKEN}` }); assert.equal(init.redirect, 'error'); assert.ok(init.signal instanceof AbortSignal);
    return new Response(JSON.stringify({ url: LINK }));
  });
  const result = response();
  assert.equal(await bridge.redirect({ method: 'HEAD', url: '/?ownerId=attacker', headers: { authorization: 'Bearer attacker', 'x-workspace-owner': 'attacker' } }, result, { ...asset, download: true }), true);
  assert.equal(calls, 1); assert.equal(result.ended, true);
  assert.deepEqual(result.calls, [{ status: 307, headers: { Location: LINK, 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } }]);
  assert.equal(JSON.stringify(result.calls).includes(TOKEN), false);
});

test('HEAD and GET remain distinct and unsupported methods do not reach the resolver', async t => {
  const f = await fixture(t), methods = [];
  const bridge = await f.bridge(async target => { methods.push(target.searchParams.get('method')); assert.equal(target.searchParams.get('download'), '0'); return new Response(JSON.stringify({ url: LINK })); });
  for (const method of ['GET', 'HEAD']) assert.equal(await bridge.redirect({ method }, response(), asset), true);
  assert.equal(await bridge.redirect({ method: 'POST' }, response(), asset), false);
  assert.deepEqual(methods, ['GET', 'HEAD']);
});

test('wrong domains, protocols, ports, userinfo and fragments never become redirects', async t => {
  const f = await fixture(t);
  for (const url of ['http://oss.example.invalid/a', 'https://evil.example.com/a', 'https://oss.example.invalid.evil.example/a', 'https://oss.example.invalid:444/a', 'https://secret@oss.example.invalid/a', LINK + '#fragment']) {
    const bridge = await f.bridge(async () => new Response(JSON.stringify({ url }))), result = response();
    assert.equal(await bridge.redirect({ method: 'GET' }, result, asset), false); assert.deepEqual(result.calls, []); assert.equal(result.ended, false);
  }
});

test('resolver errors and malformed JSON preserve the local authenticated fallback', async t => {
  const f = await fixture(t);
  for (const fetchImpl of [async () => { throw Error(TOKEN); }, async () => new Response('not JSON'), async () => new Response('{}'), async () => new Response('missing', { status: 404 })]) {
    const bridge = await f.bridge(fetchImpl), result = response();
    assert.equal(await bridge.redirect({ method: 'GET' }, result, asset), false); assert.deepEqual(result.calls, []);
  }
  let cancelled = false;
  const bridge = await f.bridge(async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 503 }));
  assert.equal(await bridge.redirect({ method: 'GET' }, response(), asset), false); assert.equal(cancelled, true);
});

test('resolver bodies are limited while streaming, with or without Content-Length', async t => {
  const f = await fixture(t);
  for (const headers of [{}, { 'content-length': '1000000000' }]) {
    let cancelled = false, reads = 0;
    const stream = new ReadableStream({ pull(controller) { reads++; controller.enqueue(new Uint8Array(5000)); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
    const bridge = await f.bridge(async () => new Response(stream, { headers })), result = response();
    assert.equal(await bridge.redirect({ method: 'GET' }, result, asset), false); assert.equal(cancelled, true); assert.ok(reads <= 2); assert.deepEqual(result.calls, []);
  }
});
