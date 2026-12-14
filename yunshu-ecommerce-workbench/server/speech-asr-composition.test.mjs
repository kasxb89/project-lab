import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createSpeechClient, LocalSpeechClient } from './providers/speech.mjs';
import { createSpeechRoutes } from './speech-routes.mjs';
import { OwnedMap, withOwner } from './tenant-context.mjs';
import { ownedTestScratch } from './testing/owned-task-scratch.mjs';

const asrKey = 'synthetic-private-whisper-key-for-tests';
const cloudKey = 'synthetic-cloud-tts-key-never-used';
function wav() {
  const bytes = Buffer.alloc(32044); bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVE', 8); bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(32000, 40);
  for (let offset = 44; offset < bytes.length; offset += 2) bytes.writeInt16LE(Math.round(1000 * Math.sin((offset - 44) / 2 * 2 * Math.PI * 440 / 16000)), offset);
  return bytes;
}
async function jsonInput(request) { const chunks = []; for await (const chunk of request) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
function json(response, body, status = 200) { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); }
async function listen(server) { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return 'http://127.0.0.1:' + server.address().port; }
async function close(server) { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); }

test('Qwen cloud TTS composition keeps the actual HTTP transcription route on independent private Whisper', async t => {
  const scratch = await ownedTestScratch('speech-asr-http-'), dataDir = scratch.path, assetId = crypto.randomUUID(), source = wav();
  let upstream, server, routes;
  t.after(async () => { await routes?.close(); if(server)await close(server); if(upstream)await close(upstream); await scratch.dispose(['assets/' + assetId], ['assets']); });
  await mkdir(join(dataDir, 'assets')); await writeFile(join(dataDir, 'assets', assetId), source);
  const maps = { assets: new Map(), records: new Map(), projects: new Map(), creativeJobs: new Map() }, store = { maps, persist: async () => {} };
  for (const [key, map] of Object.entries(maps)) store[key] = new OwnedMap(map);
  withOwner('alice', () => store.assets.set(assetId, { id: assetId, kind: 'audio', mime: 'audio/wav', name: 'synthetic-reference.wav' }));
  const calls = [];
  upstream = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/v1/transcriptions'); assert.equal(request.method, 'POST'); assert.equal(request.headers.authorization, 'Bearer ' + asrKey); assert.notEqual(request.headers.authorization, 'Bearer ' + cloudKey);
      const body = await jsonInput(request); assert.equal(body.audio.mime, 'audio/wav'); assert.equal(body.language, 'zh'); assert.deepEqual(Buffer.from(body.audio.data, 'base64'), source); calls.push(request.url);
      json(response, { provider: 'whisper-local', model: 'whisper-small', text: '本地转写成功', language: 'zh', duration: 1, segments: [{ start: 0, end: 1, text: '本地转写成功' }] });
    } catch (error) { json(response, { error: error.message }, 500); }
  });
  const upstreamBase = await listen(upstream);
  const speech = createSpeechClient({ provider: 'qwen-tts', baseUrl: 'https://maas.qianwenaiapi.com', apiKey: cloudKey, asr: { baseUrl: upstreamBase, apiKey: asrKey }, fetchImpl: (url, options) => { assert.equal(new URL(url).origin, upstreamBase); return fetch(url, options); } });
  let implementation = speech;
  const provider = { get speech() { return implementation; }, media: { ready: async () => {}, duration: async () => 1, converted: async asset => readFile(join(dataDir, 'assets', asset.id)) } };
  routes = createSpeechRoutes({ store, provider, dataDir, readJson: jsonInput, json, config: { speechChannelRequired: true, modelAvailability: { refresh: async () => { throw new Error('ASR must not depend on cloud TTS admission'); } } } });
  server = createServer((request, response) => withOwner('alice', async () => { try { if (!await routes.handle(request, response, new URL(request.url, 'http://localhost').pathname, request.method)) json(response, { error: 'not found' }, 404); } catch (error) { json(response, { code: error.code, error: error.message }, error.status || 500); } }));
  const base = await listen(server);
  const transcribe = async () => { const response = await fetch(base + '/api/speech/transcriptions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assetId, language: 'zh' }) }); return { status: response.status, body: await response.json() }; };
  assert.equal(speech.info().provider, 'qwen-tts'); assert.deepEqual(speech.info().asr, { provider: 'whisper-local', protocol: 'private-whisper-http', configured: true });
  const result = await transcribe(); assert.equal(result.status, 200); assert.equal(result.body.text, '本地转写成功'); assert.equal(result.body.provider, 'whisper-local'); assert.deepEqual(calls, ['/v1/transcriptions']);
  assert.equal(withOwner('alice', () => store.assets.get(assetId).duration), 1);
  implementation = createSpeechClient({ provider: 'qwen-tts', baseUrl: 'https://maas.qianwenaiapi.com', apiKey: cloudKey, asr: { baseUrl: upstreamBase }, fetchImpl: () => assert.fail('ASR without its own credential must not call any model') });
  assert.equal(implementation.info().configured, true); assert.equal(implementation.info().asr.configured, false); assert.equal((await transcribe()).body.code, 'ASR_NOT_CONFIGURED');
  implementation = { info: () => ({ provider: 'arbitrary-cloud-model', configured: true, capabilities: { transcribe: true } }), transcribe: () => assert.fail('A cloud capability flag is not a private Whisper client') };
  assert.equal((await transcribe()).body.code, 'ASR_NOT_CONFIGURED'); assert.equal(calls.length, 1);
});

test('direct local speech publishes the same private Whisper configuration fact without TTS dependency', () => {
  const local = new LocalSpeechClient({ baseUrl: 'http://127.0.0.1:4391', apiKey: asrKey });
  assert.deepEqual(local.info().asr, { provider: 'whisper-local', protocol: 'private-whisper-http', configured: true });
  assert.equal(new LocalSpeechClient({ baseUrl: 'http://127.0.0.1:4391' }).info().asr.configured, false);
});
