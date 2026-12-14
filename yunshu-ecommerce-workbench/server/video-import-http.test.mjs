import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.mjs';

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-video-import-http-'));
  const app = await createApp({ dataDir, sessionConfig: { tokens: [{ ownerId: 'alice', token: 'alice-video-import-test-token' }, { ownerId: 'bob', token: 'bob-video-import-test-token-2' }], secret: 'video-import-test-session-secret-at-least-32' } });
  const base = `http://127.0.0.1:${(await app.listen(0)).port}`;
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = (path, { owner = 'alice', ...options } = {}) => fetch(base + path, { ...options, headers: { ...(owner ? { Authorization: `Bearer ${owner === 'bob' ? 'bob-video-import-test-token-2' : 'alice-video-import-test-token'}` } : {}), ...options.headers } });
  const upload = (bytes, name, type, owner) => { const body = new FormData(); body.set('file', new Blob([bytes], { type }), name); body.set('kind', 'reference'); return call('/api/assets', { method: 'POST', body, owner }); };
  return { dataDir, call, upload };
}

test('AVI上传/探测拒绝伪签名，普通MP4原始字节不转码；准备接口保留工作区隔离', async t => {
  const f = await fixture(t), bytes = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(30)]);
  assert.equal((await f.upload(bytes, 'fake.avi', 'video/x-msvideo')).status, 415);
  const inspect = new FormData(); inspect.set('file', new Blob([Buffer.from('RIFF0000WAVE')], { type: 'video/x-msvideo' }), 'fake.avi');
  assert.equal((await f.call('/api/video/inspect', { method: 'POST', body: inspect })).status, 415);
  const response = await f.upload(bytes, 'ordinary.mp4', 'video/mp4'); assert.equal(response.status, 201); const asset = await response.json();
  assert((await readFile(join(f.dataDir, 'assets', asset.id))).equals(bytes)); assert.equal(asset.mime, 'video/mp4'); assert.equal(asset.name, 'ordinary.mp4');
  const prepare = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: 'erase' }) };
  assert.equal((await f.call(`/api/assets/${asset.id}/prepare-video`, { ...prepare, owner: 'bob' })).status, 404);
  assert.equal((await f.call(`/api/assets/${asset.id}/prepare-video`, { ...prepare, owner: null })).status, 401);
  assert.equal((await f.call(`/api/assets/${asset.id}/prepare-video`, { ...prepare, body: JSON.stringify({ profile: 'quality' }) })).status, 400);
  assert.deepEqual((await f.call('/api/assets', { owner: 'bob' }).then(value => value.json())), []);
  assert.equal((await readdir(join(f.dataDir, 'assets'))).length, 1);
});
