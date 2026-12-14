import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat, open, chmod, rm, symlink, access } from 'node:fs/promises';
import { watch } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { inspectUploadedAudio, AUDIO_INSPECT_LIMITS } from './audio-inspect.mjs';
import { findFfmpeg } from './providers/media-files.mjs';

const run = promisify(execFile);
const audioInput = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100'];

async function setup(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-audio-test-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets'));
  const ffmpegPath = await findFfmpeg();
  try { await run(ffmpegPath, ['-version'], { timeout: 5000, maxBuffer: 1024 * 1024 }); }
  catch { t.skip('本机没有可运行的 FFmpeg；真实音频检查测试需要安装 FFmpeg。'); return null; }
  async function create(format, args, mime, extra = {}) {
    const asset = { id: crypto.randomUUID(), kind: 'audio', mime, ...extra };
    await run(ffmpegPath, ['-nostdin', '-hide_banner', '-v', 'error', ...args, '-f', format, join(dataDir, 'assets', asset.id)], { timeout: 20_000, maxBuffer: 1024 * 1024 });
    return asset;
  }
  async function raw(bytes, mime = 'audio/wav') {
    const asset = { id: crypto.randomUUID(), kind: 'audio', mime };
    await writeFile(join(dataDir, 'assets', asset.id), bytes);
    return asset;
  }
  const inspect = (asset, options = {}) => inspectUploadedAudio(asset, { dataDir, ffmpegPath, ...options });
  return { dataDir, ffmpegPath, create, raw, inspect };
}

function errorIs(code, status) {
  return error => {
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    assert.doesNotMatch(error.message, /yunshu-audio-test-|yunshu-audio-inspect-|source|ffmpeg version|Invalid data found|\/assets\//);
    assert.equal(error.stderr, undefined);
    return true;
  };
}

test('真实 WAV/MP3 解码时长覆盖不可信 metadata，读取不改写上传文件', async t => {
  const env = await setup(t); if (!env) return;
  for (const [format, mime, codec, seconds] of [['wav', 'audio/wav', 'pcm_s16le', 1.25], ['mp3', 'audio/mpeg', 'libmp3lame', 2.2]]) {
    const asset = await env.create(format, [...audioInput, '-t', String(seconds), '-c:a', codec], mime, { duration: 999, name: '../../../private', url: 'https://must-not-fetch.invalid/private' });
    const path = join(env.dataDir, 'assets', asset.id), before = await readFile(path), details = await stat(path);
    const result = await env.inspect(asset);
    assert.deepEqual(Object.keys(result), ['duration']);
    assert(Math.abs(result.duration - seconds) < .025, `${format} 实际解码时长为 ${result.duration}`);
    assert.equal(asset.duration, 999);
    assert.deepEqual(await readFile(path), before);
    assert.equal((await stat(path)).mtimeMs, details.mtimeMs);
    assert.deepEqual(await env.inspect({ ...asset, duration: .01 }), result);
  }
});

test('M4A/AAC 和录制式 WebM 使用实际音轨采样数测时', async t => {
  const env = await setup(t); if (!env) return;
  const m4a = await env.create('mp4', [...audioInput, '-t', '1.7', '-c:a', 'aac'], 'audio/x-m4a');
  assert(Math.abs((await env.inspect(m4a)).duration - 1.7) < .05);
  const webm = await env.create('webm', [...audioInput, '-t', '1.4', '-c:a', 'libopus', '-live', '1'], 'video/webm');
  assert(Math.abs((await env.inspect(webm)).duration - 1.4) < .025);
  await assert.rejects(env.inspect({ ...webm, kind: 'video' }), errorIs('AUDIO_INSPECT_INPUT', 400));
});

test('300 秒边界由真实解码确定，不相信上传的较短时长', async t => {
  const env = await setup(t); if (!env) return;
  const exact = await env.create('wav', ['-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '300', '-c:a', 'pcm_s16le'], 'audio/wav');
  assert.equal((await env.inspect(exact)).duration, 300);
  const long = await env.create('wav', ['-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '300.5', '-c:a', 'pcm_s16le'], 'audio/wav', { duration: 1 });
  await assert.rejects(env.inspect(long), errorIs('AUDIO_INSPECT_TOO_LONG', 400));
});

test('拒绝无音轨、损坏文件、MIME 伪装和播放列表，错误不包含解码器路径', async t => {
  const env = await setup(t); if (!env) return;
  const empty = await env.raw(Buffer.from('RIFFxxxxWAVEthis-is-a-broken-audio-payload'));
  await assert.rejects(env.inspect(empty), errorIs('AUDIO_INSPECT_INVALID', 415));
  const playlist = await env.raw(Buffer.from('#EXTM3U\n#EXTINF:12,\nhttps://must-not-fetch.invalid/media.mp3\n'), 'audio/mpeg');
  await assert.rejects(env.inspect(playlist), errorIs('AUDIO_INSPECT_INVALID', 415));
  const valid = await env.create('wav', [...audioInput, '-t', '1', '-c:a', 'pcm_s16le'], 'audio/wav');
  await assert.rejects(env.inspect({ ...valid, mime: 'audio/mpeg' }), errorIs('AUDIO_INSPECT_INVALID', 415));
  const video = await env.create('mp4', ['-f', 'lavfi', '-i', 'color=c=blue:s=32x32:r=1', '-t', '1', '-an', '-c:v', 'libx264', '-preset', 'ultrafast'], 'audio/mp4');
  await assert.rejects(env.inspect(video), errorIs('AUDIO_INSPECT_INVALID', 415));
  const corrupt = await readFile(join(env.dataDir, 'assets', valid.id));
  await assert.rejects(env.inspect(await env.raw(corrupt.subarray(0, 128))), errorIs('AUDIO_INSPECT_INVALID', 415));
});

test('素材路径只接受 UUID 普通文件，拒绝链接、目录、归档和读取大小超限', async t => {
  const env = await setup(t); if (!env) return;
  const valid = await env.create('wav', [...audioInput, '-t', '0.1', '-c:a', 'pcm_s16le'], 'audio/wav');
  for (const id of ['../outside', '/etc/passwd', 'https://example.invalid/audio', valid.id + '/other', valid.id.toUpperCase(), 123, '']) {
    await assert.rejects(env.inspect({ ...valid, id }), errorIs('AUDIO_INSPECT_INPUT', 400));
  }
  for (const mime of ['text/plain', 'toString', '__proto__', null]) await assert.rejects(env.inspect({ ...valid, mime }), errorIs('AUDIO_INSPECT_INPUT', 400));
  await assert.rejects(env.inspect({ ...valid, archived: true }), errorIs('AUDIO_INSPECT_INPUT', 400));
  await assert.rejects(env.inspect({ ...valid, id: crypto.randomUUID() }), errorIs('AUDIO_INSPECT_INPUT', 400));
  const linked = { ...valid, id: crypto.randomUUID() };
  await symlink(join(env.dataDir, 'assets', valid.id), join(env.dataDir, 'assets', linked.id));
  await assert.rejects(env.inspect(linked), errorIs('AUDIO_INSPECT_INPUT', 400));
  const directory = { ...valid, id: crypto.randomUUID() };
  await mkdir(join(env.dataDir, 'assets', directory.id));
  await assert.rejects(env.inspect(directory), errorIs('AUDIO_INSPECT_INPUT', 400));
  const large = { ...valid, id: crypto.randomUUID() };
  const file = await open(join(env.dataDir, 'assets', large.id), 'w');
  await file.truncate(AUDIO_INSPECT_LIMITS.maximumBytes + 1); await file.close();
  await assert.rejects(env.inspect(large), errorIs('AUDIO_INSPECT_INPUT', 400));
  await assert.rejects(env.inspect(valid, { dataDir: '' }), errorIs('AUDIO_INSPECT_INPUT', 400));
});

test('已取消和解码中取消均中止，不保留临时快照', { timeout: 5000 }, async t => {
  const env = await setup(t); if (!env) return;
  const valid = await env.create('wav', [...audioInput, '-t', '0.2', '-c:a', 'pcm_s16le'], 'audio/wav');
  const stopped = new AbortController(); stopped.abort();
  await assert.rejects(env.inspect(valid, { signal: stopped.signal }), { name: 'AbortError' });

  // A trusted local test binary announces its input snapshot, then waits. This
  // makes cancellation deterministic without sleeping or decoding huge media.
  const ready = join(env.dataDir, 'decoder-started'), fake = join(env.dataDir, 'decoder');
  await writeFile(fake, `#!${process.execPath}\nconst fs = require('node:fs');\nfs.writeFileSync(${JSON.stringify(ready)}, process.argv[process.argv.indexOf('-i') + 1]);\nsetInterval(() => {}, 1000);\n`);
  await chmod(fake, 0o700);
  const watcher = watch(env.dataDir); t.after(() => watcher.close());
  const started = (async () => { while (true) { try { await access(ready); return; } catch {} await once(watcher, 'change'); } })();
  const controller = new AbortController();
  const pending = env.inspect(valid, { ffmpegPath: fake, signal: controller.signal });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await started;
  const snapshot = await readFile(ready, 'utf8');
  assert.equal((await stat(snapshot)).mode & 0o777, 0o600);
  controller.abort(); await rejected;
  await assert.rejects(access(snapshot), { code: 'ENOENT' });
});

test('FFmpeg 缺失或不可执行的错误稳定且不泄漏配置路径', async t => {
  const env = await setup(t); if (!env) return;
  const valid = await env.create('wav', [...audioInput, '-t', '0.1', '-c:a', 'pcm_s16le'], 'audio/wav');
  await assert.rejects(env.inspect(valid, { ffmpegPath: join(env.dataDir, 'private-missing-binary') }), errorIs('AUDIO_INSPECT_UNAVAILABLE', 503));
  const executable = join(env.dataDir, 'private-nonexecutable-binary');
  await writeFile(executable, 'not a decoder', { mode: 0o600 });
  await assert.rejects(env.inspect(valid, { ffmpegPath: executable }), errorIs('AUDIO_INSPECT_UNAVAILABLE', 503));
});
