import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eraseVideoDimensions, importAviVideo, inspectAviVideo, isAviSignature, prepareEraseVideo } from './video-import.mjs';

const avi = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('AVI '), Buffer.alloc(30)]);
const mp4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(30)]);
async function fixture(t, overrides = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-video-import-')); t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets'));
  const state = { width: 3840, height: 2160, duration: 2, audio: true, calls: [], ...overrides };
  const context = { dataDir, ffmpegPath: '/controlled/ffmpeg', execute: async (_path, args, { signal }) => {
    signal?.throwIfAborted(); state.calls.push(args);
    const output = args.at(-1), converted = output.endsWith?.('prepared.mp4') || args.some(value => String(value).endsWith('prepared.mp4'));
    if (args.includes('libx264')) {
      await writeFile(output, mp4);
      if (state.onConvert) state.onConvert();
      if (state.failConvert) throw new Error('controlled ffmpeg failure');
      return { stdout: '', stderr: '' };
    }
    if (args.includes('-progress')) {
      if (state.failDecode) throw new Error('controlled decode failure');
      return { stdout: `frame=4\nout_time_us=${Math.round((state.outputDuration && converted ? state.outputDuration : state.duration) * 1000000)}\nprogress=end\n`, stderr: '' };
    }
    const target = eraseVideoDimensions(state.width, state.height);
    const width = converted ? state.outputWidth || (state.aviImport ? state.width : target.width) : state.width;
    const height = converted ? state.aviImport ? state.height : target.height : state.height;
    return { stdout: '', stderr: `Duration: 00:00:${(converted && state.outputDuration || state.duration).toFixed(2)}, start: 0\n Stream #0:0: Video: ${converted ? 'h264' : 'mpeg4'}, yuv420p, ${width}x${height}, 2 fps\n${state.audio && !(converted && state.dropAudio) ? ' Stream #0:1: Audio: ' + (converted ? 'aac' : 'pcm_s16le') + ', 48000 Hz\n' : ''}` };
  } };
  const asset = { id: crypto.randomUUID(), mime: 'video/mp4', name: 'source.mp4', duration: 999, width: 1, height: 1 };
  await writeFile(join(dataDir, 'assets', asset.id), mp4);
  return { state, context, asset, assertClean: async () => assert.deepEqual(await readdir(join(dataDir, 'outputs')), []) };
}

test('AVI签名校验区分RIFF/WAVE，擦除2K按长边2048与方向等比缩小，边界及以下不放大', () => {
  assert(isAviSignature(avi)); assert(!isAviSignature(Buffer.from('RIFF0000WAVE'))); assert(!isAviSignature(mp4));
  assert.deepEqual(eraseVideoDimensions(3840, 2160), { width: 2048, height: 1152, changed: true });
  assert.deepEqual(eraseVideoDimensions(2160, 3840), { width: 1152, height: 2048, changed: true });
  assert.deepEqual(eraseVideoDimensions(5120, 1440), { width: 2048, height: 576, changed: true });
  assert.deepEqual(eraseVideoDimensions(2048, 2048), { width: 2048, height: 2048, changed: false });
  assert.deepEqual(eraseVideoDimensions(960, 540), { width: 960, height: 540, changed: false });
  assert.deepEqual(eraseVideoDimensions(2048, 1152), { width: 2048, height: 1152, changed: false });
  assert.deepEqual(eraseVideoDimensions(1152, 2048), { width: 1152, height: 2048, changed: false });
  assert.deepEqual(eraseVideoDimensions(4096, 2160), { width: 2048, height: 1080, changed: true });
  const odd=eraseVideoDimensions(4095,2161);assert.equal(Math.max(odd.width,odd.height),2048);assert.equal(odd.width%2+odd.height%2,0);assert(odd.width<=4095&&odd.height<=2161);

});

test('AVI服务端检查与H264/AAC导入使用实际解码元数据并清理临时文件', async t => {
  const f = await fixture(t, { width: 640, height: 480, aviImport: true });
  assert.deepEqual(await inspectAviVideo(avi, f.context), { width: 640, height: 480, duration: 2 });
  const imported = await importAviVideo(avi, f.context);
  assert.equal(imported.mime, 'video/mp4'); assert.deepEqual(imported.metadata, { width: 640, height: 480, duration: 2 }); assert(imported.bytes.equals(mp4));
  assert(f.state.calls.some(args => args.includes('libx264') && args.includes('aac')));
  await f.assertClean();
});

test('2K准备保留原视频，超界创建可解码新字节且完整保留音轨/时长/比例', async t => {
  const f = await fixture(t), before = await readFile(join(f.context.dataDir, 'assets', f.asset.id));
  const prepared = await prepareEraseVideo(f.asset, f.context);
  assert.equal(prepared.changed, true); assert.deepEqual(prepared.metadata, { width: 2048, height: 1152, duration: 2 });
  assert.equal(prepared.sourceMetadata.width, 3840); assert((await readFile(join(f.context.dataDir, 'assets', f.asset.id))).equals(before));
  assert(f.state.calls.some(args => args.includes('scale=2048:1152'))); await f.assertClean();
});

test('长边≤2048只校验真实元数据，无转码或原文件改写', async t => {
  for(const [width,height] of [[960,540],[2048,1152],[1152,2048],[2048,2048]]){
    const f = await fixture(t, { width, height });
    const value = await prepareEraseVideo(f.asset, f.context);
    assert.deepEqual(value, { changed: false, metadata: { width, height, duration: 2 } });
    assert(!f.state.calls.some(args => args.includes('libx264'))); assert((await readFile(join(f.context.dataDir, 'assets', f.asset.id))).equals(mp4)); await f.assertClean();
  }
});

test('签名错误、超时长、解码/转码失败、输出音轨或画幅错误全部拒绝且清理', async t => {
  const invalid = await fixture(t); await assert.rejects(importAviVideo(mp4, invalid.context), error => error.status === 415); assert.equal(invalid.state.calls.length, 0);
  for (const overrides of [{ duration: 301 }, { duration: 31 }, { failDecode: true }, { failConvert: true }, { dropAudio: true }, { outputWidth: 1280 }]) {
    const f = await fixture(t, overrides); await assert.rejects(prepareEraseVideo(f.asset, f.context), error => error.status === 400); await f.assertClean();
  }
});

test('取消只中止本次准备并清理；符号链接源不会被跟随', async t => {
  const controller = new AbortController(), f = await fixture(t, { onConvert: () => controller.abort() });
  await assert.rejects(prepareEraseVideo(f.asset, { ...f.context, signal: controller.signal }), error => error.name === 'AbortError'); await f.assertClean();
  const target = join(f.context.dataDir, 'outside-video'), id = crypto.randomUUID(); await writeFile(target, mp4); await symlink(target, join(f.context.dataDir, 'assets', id));
  await assert.rejects(prepareEraseVideo({ ...f.asset, id }, f.context), error => error.status === 400); assert((await readFile(target)).equals(mp4));
});
