import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LocalSpeechClient, SpeechError, createSpeechClient } from './providers/speech.mjs';

const id = 'ca6b3481-b6da-499a-8c1b-91fc46c87e55';
const token = 'private-service-token-for-tests-only';
const voice = { id, name: '示例音色', provider: 'qwen-local', model: 'Qwen3-TTS-0.6B-Base', language: 'chinese', referenceDuration: 5, status: 'ready', referenceText: '私有逐字稿', referenceSha256: 'private' };
const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const wav = Buffer.alloc(44 + 48000); wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVE', 8); wav.write('fmt ', 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(48000, 40);
const audio = { bytes: wav, mime: 'audio/wav', name: 'reference.wav' };
const generated = { id, voiceId: id, provider: 'qwen-local', model: 'Qwen3-TTS-0.6B-Base', sampleRate: 24000, duration: 1, audio: { data: wav.toString('base64'), mime: 'audio/wav' }, metrics: { elapsedSeconds: 2 } };

test('local speech stores reusable voice and returns only public metadata', async () => {
  let request;
  const client = new LocalSpeechClient({ apiKey: token, fetchImpl: async (url, options) => { request = { url, options, body: JSON.parse(options.body) }; return response(voice); } });
  const result = await client.createVoice({ name: '示例音色', reference: audio, referenceText: '这是参考录音。', authorizationConfirmed: true });
  assert.equal(request.url, 'http://127.0.0.1:4191/v1/voices');
  assert.equal(request.options.headers.Authorization, `Bearer ${token}`);
  assert.equal(request.body.reference.data, wav.toString('base64'));
  assert.equal(request.body.referenceText, '这是参考录音。');
  assert.equal(result.id, id);
  assert.equal('referenceText' in result, false);
  assert.equal('referenceSha256' in result, false);
  assert.equal(JSON.stringify(client.info()).includes(token), false);
});

test('local speech decodes generated WAV for the business asset store', async () => {
  const client = new LocalSpeechClient({ apiKey: token, fetchImpl: async () => response(generated) });
  const result = await client.generate({ voiceId: id, text: '今天推荐一款保温杯。' });
  assert.deepEqual(result.bytes, wav);
  assert.equal(result.mime, 'audio/wav');
  assert.equal(result.duration, 1);
  assert.equal(result.voiceId, id);
});

test('speech rejects missing authorization and invalid audio before submitting', async () => {
  let requests = 0;
  const client = new LocalSpeechClient({ apiKey: token, fetchImpl: async () => { requests++; return response(voice); } });
  await assert.rejects(client.createVoice({ name: '角色', reference: audio, referenceText: '录音文字' }), { code: 'INVALID_INPUT' });
  await assert.rejects(client.createVoice({ name: '角色', reference: { ...audio, mime: 'text/plain' }, referenceText: '录音文字', authorizationConfirmed: true }), { code: 'INVALID_INPUT' });
  await assert.rejects(client.generate({ voiceId: '../../etc/passwd', text: '你好' }), { code: 'INVALID_INPUT' });
  await assert.rejects(client.generate({ voiceId: id, text: ' ' }), { code: 'INVALID_INPUT' });
  assert.equal(requests, 0);
});

test('speech reads service token file without disclosing it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reframe-speech-'));
  try {
    const tokenFile = join(directory, 'token'); await writeFile(tokenFile, token, { mode: 0o600 });
    let header;
    const client = new LocalSpeechClient({ tokenFile, fetchImpl: async (_url, options) => { header = options.headers.Authorization; return response({ status: 'ok', provider: 'qwen-local', backend: 'mlx', tts: { loaded: false }, asr: { loaded: true }, activeOrQueued: 0 }); } });
    const health = await client.health();
    assert.equal(header, `Bearer ${token}`); assert.equal(health.asr.loaded, true); assert.equal(JSON.stringify(client.info()).includes(tokenFile), false);
    await symlink(tokenFile, join(directory, 'link'));
    await assert.rejects(new LocalSpeechClient({ tokenFile: join(directory, 'link') }).health(), { code: 'NOT_CONFIGURED' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('speech missing service and unknown cloud provider fail without fake fallback', async () => {
  await assert.rejects(new LocalSpeechClient().generate({ voiceId: id, text: '你好' }), { code: 'NOT_CONFIGURED' });
  assert.throws(() => createSpeechClient({ provider: 'unknown' }), { code: 'NOT_CONFIGURED' });
  await assert.rejects(new LocalSpeechClient({ apiKey: token, fetchImpl: async () => { throw new Error(`network ${token}`); } }).health(), error => error.code === 'UNAVAILABLE' && !error.message.includes(token));
});

test('speech handles queue rejection once and does not expose raw service data', async () => {
  let calls = 0;
  const client = new LocalSpeechClient({ apiKey: token, fetchImpl: async () => { calls++; return response({ error: { code: 'BUSY', message: `secret ${token}` } }, 429); } });
  await assert.rejects(client.generate({ voiceId: id, text: '你好' }), error => error instanceof SpeechError && error.code === 'BUSY' && error.status === 429 && !error.message.includes(token));
  assert.equal(calls, 1);
});

test('speech rejects malformed base64, wrong voice and non-WAV bytes', async () => {
  for (const value of [{ ...generated, voiceId: crypto.randomUUID() }, { ...generated, audio: { data: '!bad', mime: 'audio/wav' } }, { ...generated, audio: { data: Buffer.alloc(60).toString('base64'), mime: 'audio/wav' } }]) {
    const client = new LocalSpeechClient({ apiKey: token, fetchImpl: async () => response(value) });
    await assert.rejects(client.generate({ voiceId: id, text: '你好' }), { code: 'INVALID_RESPONSE' });
  }
});

test('speech transcription preserves source timestamps and rejects overlap', async () => {
  const result = { text: '商品很好。欢迎购买。', language: 'zh', duration: 5, provider: 'whisper-local', model: 'whisper-small', segments: [{ start: 0, end: 2, text: '商品很好。' }, { start: 2, end: 4.5, text: '欢迎购买。' }] };
  let posted;
  const client = new LocalSpeechClient({ apiKey: token, fetchImpl: async (_url, options) => { posted = JSON.parse(options.body); return response(result); } });
  assert.deepEqual((await client.transcribe({ audio })).segments, result.segments);
  assert.equal(posted.language, 'zh');
  result.segments[1].start = 1;
  await assert.rejects(client.transcribe({ audio }), { code: 'INVALID_RESPONSE' });
});

test('speech cancellation does not become an ordinary retryable error', async () => {
  const controller = new AbortController();
  const client = new LocalSpeechClient({ apiKey: token, fetchImpl: async (_url, options) => { controller.abort(); options.signal.throwIfAborted(); } });
  await assert.rejects(client.generate({ voiceId: id, text: '你好', signal: controller.signal }), { code: 'CANCELLED' });
});

test('speech forbids credentials in URL and insecure external worker endpoints', () => {
  for (const baseUrl of ['http://example.com:4190', 'http://192.168.evil.example', 'https://user:secret@example.com', 'https://example.com/path', 'http://127.0.0.1:4190?token=secret']) assert.throws(() => new LocalSpeechClient({ baseUrl, apiKey: token }), { code: 'INVALID_INPUT' });
  for (const baseUrl of ['http://voice-worker:4191', 'http://172.18.0.2:4191', 'http://speech.internal:4191']) assert.doesNotThrow(() => new LocalSpeechClient({ baseUrl, apiKey: token }));
});

test('MiniMax cloud clone persists provider ID, renders WAV and deletes upstream voice', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reframe-speech-cloud-'));
  try {
    const calls = []; const longWav = Buffer.concat([wav.subarray(0, 44), Buffer.alloc(48000 * 10)]);
    longWav.writeUInt32LE(longWav.length - 8, 4); longWav.writeUInt32LE(longWav.length - 44, 40);
    const client = createSpeechClient({ provider: 'minimax', apiKey: token, dataDir: directory, fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/files/upload')) { assert.equal(options.body.get('purpose'), 'voice_clone'); return response({ file: { file_id: '9223372036854770000' }, base_resp: { status_code: 0 } }); }
      if (url.endsWith('/voice_clone')) { assert.match(options.body, /"file_id":9223372036854770000/); assert.equal(JSON.parse(options.body).text, undefined); return response({ input_sensitive: false, base_resp: { status_code: 0 } }); }
      if (url.endsWith('/t2a_v2')) { const body = JSON.parse(options.body); assert.equal(body.stream, false); assert.equal(body.audio_setting.format, 'wav'); assert.match(body.voice_setting.voice_id, /^rf/); return response({ data: { status: 2, audio: wav.toString('hex') }, extra_info: { usage_characters: 8 }, base_resp: { status_code: 0 } }); }
      if (url.endsWith('/delete_voice')) { assert.equal(JSON.parse(options.body).voice_type, 'voice_cloning'); return response({ base_resp: { status_code: 0 } }); }
      throw new Error('Unexpected request');
    } });
    assert.equal((await client.health()).verified, false); assert.equal(calls.length, 0);
    const created = await client.createVoice({ name: '云端示例', reference: { bytes: longWav, mime: 'audio/wav' }, referenceText: '这是一段参考录音文字。', authorizationConfirmed: true });
    assert.equal(created.provider, 'minimax'); assert.equal(created.referenceDuration, 10); assert.equal(created.upstreamVoiceId, undefined);
    const restored = createSpeechClient({ provider: 'minimax', apiKey: token, dataDir: directory, fetchImpl: async () => response({ data: { status: 2, audio: wav.toString('hex') }, base_resp: { status_code: 0 } }) });
    assert.equal((await restored.getVoice(created.id)).name, '云端示例');
    assert.deepEqual((await client.generate({ voiceId: created.id, text: '商品现货，欢迎选购。' })).bytes, wav);
    assert.deepEqual(await client.deleteVoice(created.id), { id: created.id, deleted: true });
    await assert.rejects(client.getVoice(created.id), { code: 'VOICE_NOT_FOUND' });
    assert.equal(calls.length, 4);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('MiniMax cloud refuses missing credentials and clips shorter than vendor minimum', async () => {
  let calls = 0;
  const client = createSpeechClient({ provider: 'minimax', dataDir: '/tmp/unused', fetchImpl: async () => { calls++; throw new Error('Must not call'); } });
  assert.equal(client.info().configured, false);
  await assert.rejects(client.health(), { code: 'NOT_CONFIGURED' });
  await assert.rejects(client.createVoice({ name: '示例', reference: audio, referenceText: '你好', authorizationConfirmed: true }), { code: 'INVALID_INPUT' });
  assert.equal(calls, 0);
});
