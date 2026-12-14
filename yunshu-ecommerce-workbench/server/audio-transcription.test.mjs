import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ReferenceAudioTranscriptionClient } from './providers/audio-transcription.mjs';
import { findFfmpeg } from './providers/media-files.mjs';

const run = promisify(execFile);
const id = '10000000-0000-4000-8000-000000000001';
const wav = Buffer.alloc(60); wav.write('RIFF', 0); wav.write('WAVE', 8);
const privateAsrInfo = () => ({ asr: { provider: 'whisper-local', protocol: 'private-whisper-http', configured: true } });

async function fixture(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'reference-transcription-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets'));
  await writeFile(join(dataDir, 'assets', id), Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431', 'hex'));
  const assets = [{ id, kind: 'reference', mime: 'video/mp4', duration: 6 }];
  const project = { referenceId: id };
  let audioCalls = 0;
  const speechClient = { info: privateAsrInfo, transcribe: async input => { audioCalls++; assert.equal(input.language, 'zh'); assert.equal(input.audio.mime, 'audio/wav'); assert(Buffer.isBuffer(input.audio.bytes)); return { provider: 'whisper-local', segments: [{ start: 0.5, end: 3.5, text: ' 原片口播 ' }] }; } };
  const runImpl = async (_binary, args) => {
    if (args.length === 4) throw Object.assign(new Error('Expected probe exit'), { stderr: 'Duration: 00:00:06.00\n  Stream #0:0: Video: h264\n  Stream #0:1: Audio: aac\n' });
    await writeFile(args.at(-1), wav); return { stdout: '', stderr: '' };
  };
  const adapter = overrides => { const merged = { dataDir, speechClient, runImpl, ffmpegPath: '/fake/ffmpeg', timeoutMs: 1000, ...options, ...overrides }; if (merged.speechClient) merged.speechClient = { info: privateAsrInfo, ...merged.speechClient }; return new ReferenceAudioTranscriptionClient(merged); };
  return { dataDir, assets, project, adapter, audioCalls: () => audioCalls, speechClient, runImpl };
}

test('原片音轨转写：抽音轨交给本地ASR，保留时间段原文，临时音频必清理', async t => {
  const env = await fixture(t); const result = await env.adapter().transcribe(env);
  assert.deepEqual(result, { status: 'transcribed', method: 'whisper-local', segments: [{ start: 0.5, end: 3.5, text: '原片口播' }] });
  assert.equal(env.audioCalls(), 1); assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});

test('原片音轨转写：没有音轨时正常留空，无需启动ASR；探测失败不冒充无声', async t => {
  const env = await fixture(t);
  const silent = env.adapter({ speechClient: undefined, runImpl: async () => { throw Object.assign(new Error(), { stderr: 'Duration: 00:00:06.00\n  Stream #0:0: Video: h264\n' }); } });
  assert.deepEqual(await silent.transcribe(env), { status: 'silent', method: 'no-audio', segments: [] });
  await assert.rejects(env.adapter({ runImpl: async () => { throw new Error('private-key'); } }).transcribe(env), /无法检查原片音轨/);
  assert.equal(env.audioCalls(), 0);
});

test('原片音轨转写：含音轨但服务失败、未配置或无效返回均显式失败并清理', async t => {
  const env = await fixture(t);
  await assert.rejects(env.adapter({ speechClient: undefined }).transcribe(env), { code: 'NOT_CONFIGURED' });
  for (const transcribe of [
    async () => { throw new Error('sk-private-secret'); },
    async () => ({ segments: [{ start: 0, end: 7, text: '超出原片' }] }),
    async () => ({ segments: [{ start: 0, end: 2, text: '第一句' }, { start: 1, end: 3, text: '重叠' }] }),
    async () => ({ segments: [{ start: 0, end: 1, text: '' }] }),
    async () => ({ text: '只有文字没有时间段' }),
  ]) {
    await assert.rejects(env.adapter({ speechClient: { transcribe } }).transcribe(env), caught => { assert(!caught.message.includes('sk-private-secret')); return true; });
    assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
  }
  const musicOnly = await env.adapter({ speechClient: { transcribe: async () => ({ provider: 'whisper-local', segments: [] }) } }).transcribe(env);
  assert.equal(musicOnly.status, 'silent'); assert.equal(musicOnly.method, 'whisper-local');
});

test('原片音轨转写：路径、符号链接、元数据时长与真实时长在ASR前校验', async t => {
  const env = await fixture(t);
  for (const modify of [copy => { copy.project.referenceId = '../private'; }, copy => { copy.assets[0].duration = 121; }, copy => { copy.assets[0].mime = 'audio/wav'; }]) {
    const input = structuredClone({ project: env.project, assets: env.assets }); modify(input);
    await assert.rejects(env.adapter().transcribe(input), { code: 'INVALID_INPUT' });
  }
  await assert.rejects(env.adapter({ runImpl: async () => { throw Object.assign(new Error(), { stderr: 'Duration: 00:00:20.00\n  Stream #0:0: Video: h264\n  Stream #0:1: Audio: aac\n' }); } }).transcribe(env), /实际时长/);
  const target = join(env.dataDir, 'assets', 'other'); await writeFile(target, 'private');
  await rm(join(env.dataDir, 'assets', id)); await symlink(target, join(env.dataDir, 'assets', id));
  await assert.rejects(env.adapter().transcribe(env), /转写失败/);
  assert.equal(env.audioCalls(), 0);
});

test('原片音轨转写：超时和取消停止不响应abort的服务，不泄漏外部abort原因', async t => {
  const env = await fixture(t);
  await assert.rejects(env.adapter({ timeoutMs: 20, speechClient: { transcribe: async () => new Promise(() => {}) } }).transcribe(env), { code: 'TIMEOUT' });
  assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
  const controller = new AbortController();
  await assert.rejects(env.adapter({ speechClient: { transcribe: async () => { controller.abort(new Error('private-secret')); return new Promise(() => {}); } } }).transcribe({ ...env, signal: controller.signal }), caught => caught.code === 'CANCELLED' && !caught.message.includes('private-secret'));
  assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});

test('原片音轨转写：真实FFmpeg抽取16k单声道WAV，与无音轨视频区分', async t => {
  const ffmpeg = await findFfmpeg();
  try { await run(ffmpeg, ['-version'], { timeout: 10000 }); } catch { t.skip('FFmpeg unavailable'); return; }
  const env = await fixture(t);
  const temporary = join(env.dataDir, 'audio-source.mp4');
  await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=32x32:d=2:r=10', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', temporary], { timeout: 10000 });
  await writeFile(join(env.dataDir, 'assets', id), await readFile(temporary)); env.assets[0].duration = 2;
  let received;
  const speechClient = { info: privateAsrInfo, transcribe: async input => { received = input.audio.bytes; return { provider: 'whisper-local', segments: [{ start: 0, end: 1.9, text: '测试时间段' }] }; } };
  const result = await env.adapter({ runImpl: run, ffmpegPath: ffmpeg, speechClient }).transcribe(env);
  assert.equal(result.status, 'transcribed'); assert.equal(received.toString('ascii', 0, 4), 'RIFF');
  assert.equal(received.readUInt16LE(22), 1); assert.equal(received.readUInt32LE(24), 16000);
  assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
  const silent = join(env.dataDir, 'silent-source.mp4');
  await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', temporary, '-c:v', 'copy', '-an', silent], { timeout: 10000 });
  await writeFile(join(env.dataDir, 'assets', id), await readFile(silent));
  assert.deepEqual(await env.adapter({ runImpl: run, ffmpegPath: ffmpeg, speechClient: undefined }).transcribe(env), { status: 'silent', method: 'no-audio', segments: [] });
});
