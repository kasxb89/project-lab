import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createApp } from './app.mjs';
import { findFfmpeg } from './providers/media-files.mjs';
import { withOwner } from './tenant-context.mjs';

const run = promisify(execFile), enabled = process.env.RUN_VIDEO_IMPORT_FFMPEG === '1';
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-video-import-real-')), ffmpeg = await findFfmpeg();
  const app = await createApp({ dataDir, providerConfig: { ffmpegPath: ffmpeg }, sessionConfig: { tokens: [{ ownerId: 'alice', token: 'alice-real-video-import-token' }, { ownerId: 'bob', token: 'bob-real-video-import-token22' }], secret: 'real-video-import-session-secret-at-least-32' } });
  const base = `http://127.0.0.1:${(await app.listen(0)).port}`;
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = (path, options = {}, owner = 'alice') => fetch(base + path, { ...options, headers: { Authorization: `Bearer ${owner === 'alice' ? 'alice-real-video-import-token' : 'bob-real-video-import-token22'}`, ...options.headers } });
  const upload = async (bytes, name, type, metadata = {}) => { const body = new FormData(); body.set('file', new Blob([bytes], { type }), name); body.set('kind', 'reference'); body.set('metadata', JSON.stringify(metadata)); const response = await call('/api/assets', { method: 'POST', body }); const value = await response.json(); assert.equal(response.status, 201, JSON.stringify(value)); return value; };
  const create = async (name, size, avi = false, audio = true) => {
    const path = join(dataDir, name);
    await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=blue:s=${size}:r=2:d=2`, ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2'] : []), '-c:v', avi ? 'mpeg4' : 'libx264', ...(avi ? ['-q:v', '3'] : ['-preset', 'ultrafast']), '-threads', '2', ...(audio ? ['-c:a', avi ? 'pcm_s16le' : 'aac'] : ['-an']), '-pix_fmt', 'yuv420p', '-f', avi ? 'avi' : 'mp4', path], { timeout: 120000 });
    return readFile(path);
  };
  const prepare = async id => { const response = await call(`/api/assets/${id}/prepare-video`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: 'erase' }) }); const value = await response.json(); assert(response.ok, JSON.stringify(value)); return value; };
  return { dataDir, ffmpeg, app, call, upload, create, prepare };
}

test('真实FFmpeg：AVI导入为H264/AAC可解码MP4，忽略伪元数据，原MP4不重编码', { skip: !enabled, timeout: 120000 }, async t => {
  const f = await fixture(t), bytes = await f.create('input.avi', '320x240', true);
  const evidence = resolve('verification/remaining-2026-10-21'); await mkdir(evidence, { recursive: true }); await writeFile(join(evidence, 'ui-import.avi'), bytes, { mode: 0o600 });
  const form = new FormData(); form.set('file', new Blob([bytes], { type: 'video/x-msvideo' }), 'input.avi');
  const inspected = await f.call('/api/video/inspect', { method: 'POST', body: form }); assert.equal(inspected.status, 200); const metadata = await inspected.json();
  assert.equal(metadata.width, 320); assert.equal(metadata.height, 240); assert(Math.abs(metadata.duration - 2) < .1);
  const imported = await f.upload(bytes, 'input.avi', 'video/x-msvideo', { duration: 299, width: 9000, height: 9000 });
  assert.equal(imported.mime, 'video/mp4'); assert.equal(imported.name, 'input.mp4'); assert.equal(imported.width, 320); assert.equal(imported.height, 240); assert(Math.abs(imported.duration - 2) < .1);
  const output = await readFile(join(f.dataDir, 'assets', imported.id)); assert.equal(output.toString('ascii', 4, 8), 'ftyp'); assert(!output.equals(bytes));
  let diagnostic; try { await run(f.ffmpeg, ['-hide_banner', '-i', join(f.dataDir, 'assets', imported.id)]); } catch (error) { diagnostic = error.stderr; }
  assert.match(diagnostic, /Video: h264/); assert.match(diagnostic, /Audio: aac/);
  const unchanged = await f.upload(output, 'already.mp4', 'video/mp4', { duration: imported.duration, width: 320, height: 240 }); assert((await readFile(join(f.dataDir, 'assets', unchanged.id))).equals(output));
  assert.deepEqual(await readdir(join(f.dataDir, 'outputs')), []);
});

test('真实FFmpeg：横竖4K擦除准备均缩到长边2048，保留音轨/时长，原件与其他工作区隔离', { skip: !enabled, timeout: 120000 }, async t => {
  const f = await fixture(t);
  for (const [size, expected, audio] of [['3840x2160', [2048, 1152], true], ['2160x3840', [1152, 2048], false]]) {
    const bytes = await f.create(size + '.mp4', size, false, audio), source = await f.upload(bytes, size + '.mp4', 'video/mp4', { duration: 2, width: 960, height: 540 });
    const prepared = await f.prepare(source.id); assert.notEqual(prepared.id, source.id); assert.deepEqual([prepared.width, prepared.height], expected); assert(Math.abs(prepared.duration - 2) < .15);
    const [sourceWidth, sourceHeight] = size.split('x').map(Number); assert(Math.abs(prepared.width / prepared.height - sourceWidth / sourceHeight) < 1e-6);
    let diagnostic; try { await run(f.ffmpeg, ['-hide_banner', '-i', join(f.dataDir, 'assets', prepared.id)]); } catch (error) { diagnostic = error.stderr; }
    assert.match(diagnostic, /Video: h264/); assert.equal(/Audio: aac/.test(diagnostic), audio);
    assert((await readFile(join(f.dataDir, 'assets', source.id))).equals(bytes)); assert.deepEqual(prepared.processing.sourceAssetIds, [source.id]);
    const response = await f.call(`/api/assets/${prepared.id}/file`, {}, 'bob'); assert.equal(response.status, 404);
    const again = await f.prepare(prepared.id); assert.equal(again.id, prepared.id);
  }
  assert.deepEqual(await readdir(join(f.dataDir, 'outputs')), []);
});

test('真实FFmpeg：≤2K只纠正真实元数据，保留URL、自定义引用与全部原始文件字节', { skip: !enabled, timeout: 120000 }, async t => {
  const f = await fixture(t), bytes = await f.create('small.mp4', '640x360'), source = await f.upload(bytes, 'small.mp4', 'video/mp4', { duration: 299, width: 9999, height: 9999 });
  await withOwner('alice', async () => { const asset = f.app.store.assets.get(source.id); asset.url += '?v=preserved'; asset.derivedUrl = '/private-test-derived-reference'; f.app.store.assets.set(asset.id, asset); await f.app.store.persist(); });
  const prepared = await f.prepare(source.id); assert.equal(prepared.id, source.id); assert.deepEqual([prepared.width, prepared.height], [640, 360]); assert(Math.abs(prepared.duration - 2) < .15); assert.equal(prepared.url, source.url + '?v=preserved'); assert.equal(prepared.derivedUrl, '/private-test-derived-reference');
  assert((await readFile(join(f.dataDir, 'assets', source.id))).equals(bytes)); assert.deepEqual(await readdir(join(f.dataDir, 'outputs')), []);
});
