import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createApp } from './app.mjs';
import { findFfmpeg } from './providers/media-files.mjs';
const run = promisify(execFile);
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-video-inspect-http-')), ffmpegPath = await findFfmpeg();
  const alice = 'video-inspect-alice-secret-test-only', bob = 'video-inspect-bob-secret-test-only';
  const options = { dataDir, providerMode: 'mock', stepMs: 0, providerConfig: { ffmpegPath }, sessionConfig: { tokens: [{ ownerId: 'alice', token: alice }, { ownerId: 'bob', token: bob }], secret: 'video-inspection-test-secret-at-least-32-characters' }, fetchImpl: async () => assert.fail('Video inspection must not call an external service') };
  let app, base; const start = async () => { app = await createApp(options); base = 'http://127.0.0.1:' + (await app.listen(0)).port; }; await start();
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  const headers = token => token ? { Authorization: 'Bearer ' + token } : {};
  const call = async (route, { token = alice, method = 'GET', body, status = 200 } = {}) => {
    const response = await fetch(base + '/api' + route, { method, headers: { ...headers(token), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return value;
  };
  const source = join(dataDir, 'reference.mp4');
  await run(ffmpegPath, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=128x96:r=30000/1001', '-frames:v', '30', '-an', '-c:v', 'libx264', source], { timeout: 10000 });
  const bytes = await readFile(source);
  const upload = async (metadata = {}) => {
    const form = new FormData(); form.set('file', new Blob([bytes], { type: 'video/mp4' }), 'reference.mp4'); form.set('kind', 'reference'); form.set('metadata', JSON.stringify(metadata));
    const response = await fetch(base + '/api/assets', { method: 'POST', headers: headers(alice), body: form }); const value = await response.json(); assert.equal(response.status, 201, JSON.stringify(value)); return value;
  };
  return { call, upload, alice, bob, dataDir, get app() { return app; }, restart: async () => { await app.close(); await start(); } };
}
test('video inspection HTTP isolates owners, rejects client metadata and persists trusted fractional FPS across restart', async t => {
  const env = await fixture(t), asset = await env.upload({ duration: 99, width: 999, height: 999, fps: 99 }); assert.equal(asset.fps, undefined);
  const route = '/assets/' + asset.id + '/inspect-video';
  await env.call(route, { token: null, method: 'POST', status: 401 });
  await env.call(route, { token: env.bob, method: 'POST', status: 404 });
  for (const body of [{ fps: 24 }, { url: 'https://example.com/video.mp4' }, { metadata: { fps: 24 } }, []]) await env.call(route, { method: 'POST', body, status: 400 });
  const result = await env.call(route, { method: 'POST', body: {} });
  assert.equal(result.id, asset.id); assert.equal(result.width, 128); assert.equal(result.height, 96); assert(Math.abs(result.fps - 30000 / 1001) < .000001); assert(Math.abs(result.duration - 1.001) < .02);
  assert.equal((await env.call('/assets', { token: env.bob })).length, 0);
  await env.restart(); assert.equal((await env.call('/assets'))[0].fps, result.fps);
});
test('two different video HTTP probes finish without nested local slots and failures preserve old metadata', { timeout: 10000 }, async t => {
  const env = await fixture(t), first = await env.upload({ duration: 99 }), second = await env.upload();
  const results = await Promise.all([first, second].map(asset => env.call('/assets/' + asset.id + '/inspect-video', { method: 'POST' })));
  assert(results.every(value => Math.abs(value.fps - 30000 / 1001) < .000001));
  const stale = await env.upload({ duration: 99 }), persist = env.app.store.persist.bind(env.app.store); let fail = true;
  env.app.store.persist = () => { if (fail) { fail = false; return Promise.reject(new Error('controlled video metadata persistence failure')); } return persist(); };
  await env.call('/assets/' + stale.id + '/inspect-video', { method: 'POST', status: 500 });
  const unchanged = (await env.call('/assets')).find(asset => asset.id === stale.id); assert.equal(unchanged.duration, 99); assert.equal(unchanged.fps, undefined);
  const corrected = await env.call('/assets/' + stale.id + '/inspect-video', { method: 'POST' }); assert(Math.abs(corrected.fps - 30000 / 1001) < .000001);
  await env.call('/assets/' + stale.id, { method: 'PATCH', body: { archived: true } });
  await env.call('/assets/' + stale.id + '/inspect-video', { method: 'POST', status: 404 });
});
