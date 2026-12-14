import test from 'node:test';
import assert from 'node:assert/strict';
import { QwenSpeechClient } from './speech-qwen.mjs';
import { createSpeechClient } from './speech.mjs';

const key = 'synthetic-test-only-qwen-token';
function wav() {
  const data = Buffer.alloc(48044); data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVE', 8); data.write('fmt ', 12); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(24000, 24); data.writeUInt32LE(48000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(48000, 40); return data;
}
const client = fetchImpl => new QwenSpeechClient({ baseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1', apiKey: key, fetchImpl });
const payload = (patch = {}) => ({ output: { finish_reason: 'stop', audio: { data: wav().toString('base64') } }, usage: { characters: 13 }, request_id: 'test-request-1', ...patch });

test('Qwen TTS uses real native request, system voice and supplier character usage', async () => {
  let calls = 0;
  const speech = client(async (url, options) => {
    calls++; assert.equal(url, 'https://maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation');
    assert.equal(options.headers.Authorization, 'Bearer ' + key);
    assert.deepEqual(JSON.parse(options.body), { model: 'qwen3-tts-flash', input: { text: '云枢语音测试。', voice: 'Cherry', language_type: 'Chinese' } });
    return Response.json(payload());
  });
  assert.equal((await speech.health()).verified, false); assert.equal(calls, 0);
  assert.equal(speech.selectVoice({ presetVoiceId: 'Cherry' }).method, 'system-voice');
  await assert.rejects(speech.createVoice({}), { code: 'VOICE_CLONING_UNAVAILABLE' }); assert.equal(calls, 0);
  const result = await speech.generate({ voiceId: 'Cherry', text: '云枢语音测试。' });
  assert.equal(calls, 1); assert.equal(result.duration, 1); assert.equal(result.sampleRate, 24000); assert.equal(result.usage.characters, 13); assert.deepEqual(result.bytes, wav());
  assert.equal((await speech.health()).verified, true); assert(!JSON.stringify(speech.info()).includes(key));
});

test('Qwen TTS validates before billing, bounds actual usage and never retries', async () => {
  let calls = 0; const speech = client(async () => { calls++; return Response.json(payload()); });
  for (const input of [{ voiceId: 'forged', text: 'test' }, { voiceId: 'Cherry', text: '文'.repeat(601) }, { voiceId: 'Cherry', text: '' }]) await assert.rejects(speech.generate(input), { code: 'INVALID_INPUT' });
  assert.equal(calls, 0);
  const sixHundredHan = client(async () => Response.json(payload({ usage: { characters: 1200 } })));
  assert.equal((await sixHundredHan.generate({ voiceId: 'Cherry', text: '文'.repeat(600) })).usage.characters, 1200);
  for (const usage of [{}, { characters: -1 }, { characters: 1201 }, { characters: 2.5 }]) await assert.rejects(client(async () => Response.json(payload({ usage }))).generate({ voiceId: 'Cherry', text: '测试' }), { code: 'INVALID_RESPONSE' });
  calls = 0; await assert.rejects(client(async () => { calls++; throw new Error(key); }).generate({ voiceId: 'Cherry', text: '测试' }), error => error.code === 'UNAVAILABLE' && !error.message.includes(key)); assert.equal(calls, 1);
});

test('Qwen output download has no channel credential and rejects private/uncontrolled URLs', async () => {
  const calls = [];
  const speech = client(async (url, options) => {
    calls.push({ url, options });
    return calls.length === 1 ? Response.json(payload({ output: { finish_reason: 'stop', audio: { data: '', url: 'http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/voice.wav?Signature=synthetic' } } })) : new Response(wav());
  });
  await speech.generate({ voiceId: 'Ethan', text: '测试' });
  assert.match(calls[1].url, /^https:\/\/dashscope-result/); assert.equal(calls[1].options.headers, undefined); assert.equal(calls[1].options.redirect, 'error');
  for (const url of ['https://127.0.0.1/private', 'https://unknown.example/private', 'https://cloud.local/private', 'https://safe.aliyuncs.com/' + key]) {
    let count = 0; await assert.rejects(client(async () => { count++; return Response.json(payload({ output: { finish_reason: 'stop', audio: { url } } })); }).generate({ voiceId: 'Cherry', text: '测试' }), { code: 'INVALID_RESPONSE' }); assert.equal(count, 1);
  }
});

test('Qwen synthesis composition retains independent local Whisper ASR', async () => {
  const calls = [];
  const speech = createSpeechClient({ provider: 'qwen-tts', baseUrl: 'https://maas.qianwenaiapi.com', apiKey: key, asr: { baseUrl: 'http://127.0.0.1:4391', apiKey: 'synthetic-asr-only-token' }, fetchImpl: async (url, options) => {
    calls.push(url); assert.equal(options.headers.Authorization, 'Bearer synthetic-asr-only-token');
    return Response.json({ provider: 'whisper-local', model: 'whisper-small', text: '测试', duration: 1, language: 'zh', segments: [{ start: 0, end: 1, text: '测试' }] });
  } });
  const transcript = await speech.transcribe({ audio: { bytes: wav(), mime: 'audio/wav' }, language: 'zh' });
  assert.equal(transcript.text, '测试'); assert.deepEqual(calls, ['http://127.0.0.1:4391/v1/transcriptions']); assert.equal(speech.info().capabilities.voiceCloning, false);
});

function streamingWav() {
  const bytes=Buffer.alloc(53804);
  Buffer.from('52494646bfffff7f57415645666d74201000000001000100c05d000080bb000002001000646174619bffff7f','hex').copy(bytes);
  for(let offset=44;offset<bytes.length;offset+=2)bytes.writeInt16LE(Math.round(1200*Math.sin((offset-44)/2*2*Math.PI*440/24000)),offset);
  return bytes;
}
test('confirmed real Qwen unknown-length WAV header normalizes only the received complete PCM samples',async()=>{
 const original=streamingWav(),before=Buffer.from(original);
 const result=await client(async()=>Response.json(payload({output:{finish_reason:'stop',audio:{data:original.toString('base64')}},usage:{characters:5}}))).generate({voiceId:'Cherry',text:'你好。'});
 assert.equal(result.bytes.length,53804);assert.equal(result.sampleRate,24000);assert.equal(result.duration,1.12);assert.equal(result.usage.characters,5);
 assert.equal(result.bytes.readUInt32LE(4),53796);assert.equal(result.bytes.readUInt32LE(40),53760);assert.deepEqual(result.bytes.subarray(44),original.subarray(44));assert.deepEqual(original,before);
});
test('WAV normalization rejects partial frames, unsupported placeholder/format and normal finite truncation while retaining real usage',async()=>{
 const odd=streamingWav().subarray(0,53803),unknown=streamingWav(),wrongFormat=streamingWav(),tooLong=Buffer.concat([streamingWav().subarray(0,44),Buffer.alloc(48000*120+2)]),finiteTruncated=wav().subarray(0,48043);
 unknown.writeUInt32LE(0xffffffff,4);unknown.writeUInt32LE(0xffffffff,40);wrongFormat.writeUInt16LE(2,22);
 for(const bytes of [odd,unknown,wrongFormat,tooLong,finiteTruncated]){
  let calls=0;await assert.rejects(client(async()=>{calls++;return Response.json(payload({output:{finish_reason:'stop',audio:{data:bytes.toString('base64')}}}));}).generate({voiceId:'Cherry',text:'云枢语音测试。'}),error=>error.code==='INVALID_RESPONSE'&&error.speechUsage?.characters===13);assert.equal(calls,1);
 }
});
