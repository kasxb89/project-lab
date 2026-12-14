import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { prepareCreativeMessages } from './creative-analysis.mjs';
import { findFfmpeg } from './providers/media-files.mjs';

const run = promisify(execFile);
const isFullDecode = args => args.includes('s16le') && args.at(-1) === 'pipe:1';
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-analysis-duration-')), ffmpeg = await findFfmpeg();
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets')); await mkdir(join(dataDir, 'outputs'));
  const state = { calls: [], commands: [] };
  const provider = { speech: { info: () => ({ provider: 'qwen-local', configured: true, asr: { provider: 'whisper-local', protocol: 'private-whisper-http', configured: true } }), async transcribe({ audio }) {
    state.calls.push(audio.bytes);
    assert.equal(audio.bytes.toString('ascii', 0, 4), 'RIFF'); assert.equal(audio.bytes.toString('ascii', 8, 12), 'WAVE');
    assert.equal(audio.bytes.readUInt32LE(24), 16000); assert.equal(audio.bytes.readUInt16LE(22), 1);
    return { provider: 'whisper-local', segments: [{ start: 0, end: .5, text: '受控转写' }] };
  } } };
  const audio = async (seconds, { hint, compressedTimestamps = false, format = 'webm' } = {}) => {
    const asset = { id: crypto.randomUUID(), kind: 'audio', mime: format === 'wav' ? 'audio/wav' : 'audio/webm', name: 'controlled.' + format, ...(hint === undefined ? {} : { duration: hint }) };
    const { stdout } = await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=220:sample_rate=16000:duration=${seconds}`,
      ...(compressedTimestamps ? ['-af', 'asetpts=PTS/1000'] : []), '-c:a', format === 'wav' ? 'pcm_s16le' : 'libopus', '-f', format, 'pipe:1'], { encoding: 'buffer', maxBuffer: 6 * 1024 * 1024 });
    await writeFile(join(dataDir, 'assets', asset.id), stdout); return asset;
  };
  const prepare = (asset, options = {}) => prepareCreativeMessages({ assets: [asset], task: { settings: {} }, dataDir, config: { ffmpegPath: ffmpeg }, provider,
    runImpl: async (command, args, opts) => { state.commands.push(args); return run(command, args, opts); }, ...options });
  return { dataDir, ffmpeg, state, audio, prepare };
}

test('N/A WebM is fully measured without trusting hints; ASR uses the same complete samples', async t => {
  const env = await fixture(t);
  for (const hint of [undefined, 999]) {
    const asset = await env.audio(2, { hint }), original = await readFile(join(env.dataDir, 'assets', asset.id));
    const result = await env.prepare(asset), wav = env.state.calls.at(-1);
    assert.equal(result.metadata.audioTranscribed, true); assert.equal(result.metadata.transcripts[0].segments[0].text, '受控转写');
    assert.equal(wav.readUInt32LE(40), wav.length - 44); assert.equal((wav.length - 44) / 32000, 2);
    assert.equal(asset.duration, hint); assert.deepEqual(await readFile(join(env.dataDir, 'assets', asset.id)), original);
    assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
  }
  const decodes = env.state.commands.filter(isFullDecode); assert.equal(decodes.length, 2);
  for (const args of decodes) for (const clip of ['-t', '-ss', '-frames:a', '-fs']) assert.equal(args.includes(clip), false);
  assert.equal(env.state.commands.some(args => args.at(-1)?.endsWith('.vision-audio.wav')), false);
});

test('complete 120-second audio is accepted at the exact sample boundary', async t => {
  const env = await fixture(t); await env.prepare(await env.audio(120));
  assert.equal(env.state.calls.length, 1); assert.equal(env.state.calls[0].length - 44, 120 * 32000);
  assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});

test('overlong N/A audio cannot pass with short hints or compressed timestamps', async t => {
  const env = await fixture(t);
  for (const compressedTimestamps of [false, true]) {
    const asset = await env.audio(121, { hint: 1, compressedTimestamps });
    await assert.rejects(env.prepare(asset), error => error.code === 'CREATIVE_ANALYSIS_INPUT' && /120/.test(error.message));
    assert.equal(env.state.calls.length, 0); assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
  }
});

test('unknown-duration video cannot borrow a short audio track as proof of video length', async t => {
  const env = await fixture(t), asset = { id: crypto.randomUUID(), kind: 'reference', mime: 'video/webm', name: 'controlled.webm', duration: 1 };
  const { stdout } = await run(env.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=32x32:r=1:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=220:duration=1', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-f', 'webm', 'pipe:1'], { encoding: 'buffer', maxBuffer: 1024 * 1024 });
  await writeFile(join(env.dataDir, 'assets', asset.id), stdout);
  await assert.rejects(env.prepare(asset), error => error.code === 'CREATIVE_ANALYSIS_INPUT');
  assert.equal(env.state.calls.length, 0); assert.equal(env.state.commands.some(isFullDecode), false);
  assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});

test('incomplete/invalid PCM, subprocess errors, timeout and cancellation never reach ASR', async t => {
  const env = await fixture(t), asset = await env.audio(2);
  const cases = [
    ['empty output', () => ({ stdout: Buffer.alloc(0) })],
    ['odd sample bytes', () => ({ stdout: Buffer.alloc(3) })],
    ['over limit', () => ({ stdout: Buffer.alloc(120 * 32000 + 2) })],
    ['error with partial output', () => { throw Object.assign(new Error('/private/partial-decode'), { code: 1, stdout: Buffer.alloc(32000) }); }],
    ['timeout with partial output', () => { throw Object.assign(new Error('/private/timeout'), { killed: true, code: 'ETIMEDOUT', stdout: Buffer.alloc(32000) }); }],
    ['decoder error despite exit zero', () => ({ stdout: Buffer.alloc(32000), stderr: Buffer.from('/private/decoder-error') })],
  ];
  for (const [name, decode] of cases) await t.test(name, async () => {
    await assert.rejects(env.prepare(asset, { runImpl: (command, args, options) => isFullDecode(args) ? decode() : run(command, args, options) }), error => {
      assert.equal(error.code, 'CREATIVE_ANALYSIS_INPUT'); assert.doesNotMatch(error.message, /private|partial|timeout|decoder-error/); return true;
    });
    assert.equal(env.state.calls.length, 0); assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
  });
  const controller = new AbortController();
  await assert.rejects(env.prepare(asset, { signal: controller.signal, runImpl: (command, args, options) => {
    if (!isFullDecode(args)) return run(command, args, options);
    controller.abort(new DOMException('受控取消', 'AbortError')); throw controller.signal.reason;
  } }), error => error.name === 'AbortError');
  assert.equal(env.state.calls.length, 0); assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});

test('normal container-duration audio keeps the existing conversion path', async t => {
  const env = await fixture(t); await env.prepare(await env.audio(2, { format: 'wav', hint: 999 }));
  assert.equal(env.state.calls.length, 1); assert.equal(env.state.commands.some(isFullDecode), false);
  assert(env.state.commands.some(args => args.at(-1)?.endsWith('.vision-audio.wav')));
  assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});
