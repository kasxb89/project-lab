import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { inspectUploadedVideo } from './video-inspect.mjs';
import { findFfmpeg } from './providers/media-files.mjs';
import { runLocalMedia } from './media-concurrency.mjs';
const run = promisify(execFile), id = 'c3807b49-a927-445b-bf64-78854b44972e';
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-video-inspect-test-')); await mkdir(join(dataDir, 'assets'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const path = join(dataDir, 'assets', id), ffmpegPath = await findFfmpeg();
  await run(ffmpegPath, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=128x96:r=30000/1001', '-frames:v', '30', '-an', '-c:v', 'libx264', '-f', 'mp4', path], { timeout: 10000 });
  return { dataDir, ffmpegPath, path, asset: { id, mime: 'video/mp4', width: 999, height: 999, duration: 999, fps: 999, url: 'https://invalid.example/must-never-be-fetched' } };
}
test('video inspection reads actual fractional FPS without transcoding or trusting declared metadata/URL', async t => {
  const env = await fixture(t), original = await readFile(env.path), entries = await readdir(join(env.dataDir, 'assets'));
  const value = await inspectUploadedVideo(env.asset, env);
  assert.deepEqual({ width: value.width, height: value.height }, { width: 128, height: 96 });
  assert(Math.abs(value.fps - 30000 / 1001) < .000001); assert(Math.abs(value.duration - 1.001) < .02);
  assert.deepEqual(await readFile(env.path), original); assert.deepEqual(await readdir(join(env.dataDir, 'assets')), entries);
  assert.equal(env.asset.fps, 999, 'inspection returns metadata without mutating before persistence');
});
test('two probes share one resource slot each and complete without nested-pool deadlock', { timeout: 10000 }, async t => {
  const env = await fixture(t);
  const results = await Promise.all([1, 2].map(() => runLocalMedia(() => inspectUploadedVideo(env.asset, env))));
  assert(results.every(value => Math.abs(value.fps - 30000 / 1001) < .000001));
});
test('inspection rejects symlinks, archived/non-video assets, traversal and bad content, and honours abort', async t => {
  const env = await fixture(t), linked = '8bc081e6-1305-4264-bafb-0846544fc362';
  await symlink(env.path, join(env.dataDir, 'assets', linked));
  await assert.rejects(inspectUploadedVideo({ ...env.asset, id: linked }, env), error => error.code === 'VIDEO_INSPECT_INPUT');
  for (const asset of [{ ...env.asset, archived: true }, { ...env.asset, id: '../source.mp4' }, { ...env.asset, mime: 'audio/mp4' }]) await assert.rejects(inspectUploadedVideo(asset, env), error => error.code === 'VIDEO_INSPECT_INPUT');
  const controller = new AbortController(), reason = new Error('controlled cancellation'); controller.abort(reason);
  await assert.rejects(inspectUploadedVideo(env.asset, { ...env, signal: controller.signal }), error => error === reason);
  const broken = Buffer.alloc(64); broken.write('ftyp', 4); await writeFile(env.path, broken);
  await assert.rejects(inspectUploadedVideo(env.asset, env), error => error.code === 'VIDEO_INSPECT_INVALID' && !error.message.includes(env.dataDir));
});
