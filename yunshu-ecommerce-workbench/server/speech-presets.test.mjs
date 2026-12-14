import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createSpeechRoutes } from './speech-routes.mjs';
import { QwenSpeechClient } from './providers/speech-qwen.mjs';
import { OwnedMap, withOwner } from './tenant-context.mjs';
import { TaskQueue } from './task-queue.mjs';
import { ownedTestScratch } from './testing/owned-task-scratch.mjs';

function wav() { const bytes = Buffer.alloc(48044); bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVE', 8); bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(24000, 24); bytes.writeUInt32LE(48000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(48000, 40); return bytes; }
async function fixture(t, mode = 'success') {
  const scratch = await ownedTestScratch('speech-preset-'), dataDir = scratch.path; await mkdir(join(dataDir, 'assets'));
  const maps = Object.fromEntries(['creativeJobs', 'records', 'projects', 'assets', 'jobs'].map(name => [name, new Map()]));
  const store = { maps, persist: async () => {} }; for (const [name, map] of Object.entries(maps)) store[name] = new OwnedMap(map);
  const state = { calls: 0, enabled: true, finished: [], reserved: [] }, queue = new TaskQueue({ concurrency: 1 });
  const speech = new QwenSpeechClient({ baseUrl: 'https://maas.qianwenaiapi.com', apiKey: 'synthetic-qwen-only-test-token', fetchImpl: async () => {
    state.calls++;
    const task = [...store.creativeJobs.values()].at(-1); assert.equal(task.metadata.speechPending, true); assert.equal(task.billingSubmission, 'unknown');
    if (mode === 'unknown') throw new Error('synthetic connection lost');
    return Response.json({ output: { finish_reason: 'stop', audio: mode === 'download-failed' ? { url: 'https://unknown.example/forbidden.wav' } : { data: wav().toString('base64') } }, usage: { characters: 13 }, request_id: 'synthetic-usage-request' });
  } });
  const commerce = { hasPrice: () => true, assertReservedTask: async () => {}, quoteTask: async task => ({ modelId: task.settings.modelId, characterCount: task.metadata.characterCount, fingerprint: 'synthetic-quote' }), reserveTask: async task => { state.reserved.push(task.metadata.characterCount); task.saleSnapshot={signature:'private-signed-sale-receipt'};task.saleInputs=[{internal:'private-sale-inputs'}];task.providerCost={credential:'private-model-receipt'};task.metadata.saleUsage={internal:'private-sale-usage'};store.creativeJobs.set(task.id, task); }, finishTask: async task => { state.finished.push({ pending: task.metadata.speechPending, actual: task.metadata.speechUsage?.characters, status: task.status }); } };
  const routes = createSpeechRoutes({ store, dataDir, queue, commerce, provider: { speech, media: { ready: async () => {}, duration: async () => 1 } }, config: { modelAvailability: { refresh: async () => {}, assertFresh() {}, allows: () => state.enabled } }, readJson: async request => request.body, json: (response, body, status = 200) => { response.body = body; response.status = status; } });
  t.after(async () => { await routes.close(); await queue.close(); await scratch.dispose([...store.maps.assets.values()].map(asset => 'assets/' + asset.id), ['assets']); });
  return { store, state, async call(path, body, method = 'POST') { const result = {}; assert(await routes.handle({ body, headers: { 'content-type': 'application/json' } }, result, path, method)); return result.body; } };
}
async function done(env, id) { for (let i = 0; i < 200; i++) { const task = env.store.creativeJobs.get(id); if (['succeeded', 'failed'].includes(task.status) && env.state.finished.length) return task; await new Promise(resolve => setTimeout(resolve, 2)); } assert.fail('speech task did not finish'); }

test('preset speech quotes/creates without a role, retains real usage and produces playable business asset', async t => withOwner('alice', async () => {
  const env = await fixture(t), body = { text: '云枢语音测试。', presetVoiceId: 'Cherry', language: 'Chinese' };
  const quote = await env.call('/api/speech/presets/quote', body); assert.equal(quote.modelId, 'qwen3-tts-flash'); assert.equal(quote.characterCount, 14); assert.equal(env.state.calls, 0);
  const created = await env.call('/api/speech/presets', { ...body, quoteFingerprint: quote.fingerprint });
  const task = await done(env, created.id); assert.equal(task.status, 'succeeded'); assert.equal(task.metadata.operation, 'preset'); assert.equal(task.metadata.roleId, undefined); assert.equal(task.metadata.speechUsage.characters, 13); assert.equal(task.metadata.speechPending, false); assert.equal(task.outputs[0].mime, 'audio/wav'); assert.equal(task.outputs[0].duration, 1); assert.equal(env.state.calls, 1);
}));

for (const mode of ['download-failed', 'unknown']) test('speech failure preserves ' + mode + ' billing evidence', async t => withOwner('alice', async () => {
  const env = await fixture(t, mode), created = await env.call('/api/speech/presets', { text: '云枢语音测试。', presetVoiceId: 'Ethan' }), task = await done(env, created.id);
  assert.equal(task.status, 'failed'); assert.equal(task.outputs.length, 0); assert.equal(env.state.calls, 1);
  assert.equal(task.metadata.speechPending, mode === 'unknown'); assert.equal(task.metadata.speechUsage?.characters, mode === 'download-failed' ? 13 : undefined); assert.equal(task.billingSubmission, mode === 'unknown' ? 'unknown' : 'submitted');
}));

test('disabled audio channel and forged preset parameters reject before reserve or provider call', async t => withOwner('alice', async () => {
  const env = await fixture(t); env.state.enabled = false;
  await assert.rejects(env.call('/api/speech/presets/quote', { text: '测试', presetVoiceId: 'Cherry' }), { code: 'MODEL_CHANNEL_DISABLED' });
  env.state.enabled = true;
  await assert.rejects(env.call('/api/speech/presets', { text: '测试', presetVoiceId: 'Cherry', credits: 0 }), { code: 'INVALID_INPUT' });
  await assert.rejects(env.call('/api/speech/presets', { text: '文'.repeat(601), presetVoiceId: 'Cherry' }), { code: 'INVALID_INPUT' });
  assert.equal(env.state.reserved.length, 0); assert.equal(env.state.calls, 0);
}));

test('all speech POST/retry/cancel task DTOs exclude private signed receipts without mutating stored evidence', async t => withOwner('alice', async () => {
  const env = await fixture(t), roleId = crypto.randomUUID(), projectId = crypto.randomUUID(), text = '云枢语音测试。';
  env.store.records.set(roleId,{id:roleId,type:'role',title:'合成测试角色',data:{authorized:true,voice:{id:'Cherry',provider:'qwen-tts',model:'qwen3-tts-flash',method:'system-voice'}}});
  env.store.projects.set(projectId,{id:projectId,title:'合成项目',speech:{enabled:true,roleId},settings:{audio:true},analysis:{scenes:[{id:'scene-1',title:'合成镜头',dialogue:text,start:0,end:2}]}});
  const safe = response => {
    const serialized = JSON.stringify(response); assert.doesNotMatch(serialized,/private-signed-sale-receipt|private-sale-inputs|private-model-receipt|private-sale-usage|saleSnapshot|saleInputs|speechPending|speechUsage|snapshot/);
    assert.equal(response.tool,'speech');assert(response.id);assert(response.metadata.operation);
    assert.equal(env.store.creativeJobs.get(response.id).saleSnapshot.signature,'private-signed-sale-receipt');
  };
  for(const [path,body] of [
    ['/api/speech/presets',{text,presetVoiceId:'Cherry'}],
    ['/api/roles/'+roleId+'/speech',{text}],
    ['/api/projects/'+projectId+'/speech',{}],
  ]) {
    const response = await env.call(path,body);safe(response);await done(env,response.id);
    const retry=await env.call('/api/creative/jobs/'+response.id+'/retry',{});safe(retry);await done(env,retry.id);
  }
  const queued=await env.call('/api/speech/presets',{text,presetVoiceId:'Ethan'});safe(queued);
  const cancelled=await env.call('/api/creative/jobs/'+queued.id+'/cancel',{});safe(cancelled);assert.equal(cancelled.status,'cancelled');
}));
