import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readDevelopmentEnvironment, localVoicePlan, localVoiceInstalled, startLocalVoice, startDevelopment, stopOwnedChild } from '../scripts/dev-lifecycle.mjs';

const secret = 'test-internal-token-at-least-24-characters';
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const health = () => reply({ status: 'ok', provider: 'qwen-local', tts: { installed: true, loaded: false }, asr: { installed: true, loaded: false } });
const refused = () => { const error = new TypeError('Fetch failed'); error.cause = { code: 'ECONNREFUSED' }; throw error; };
const kill = (record, signal) => record.child.kill(signal);
class FakeChild extends EventEmitter {
  constructor(name, events, delay = 0, closeOnTerm = true) {
    super(); this.name = name; this.events = events; this.delay = delay; this.closeOnTerm = closeOnTerm;
    this.stdout = new PassThrough(); this.stderr = new PassThrough(); this.signals = []; this.pid = 12345; this.exitCode = null;
  }
  kill(signal) {
    this.signals.push(signal); this.events.push(`${this.name}:${signal}`);
    if (signal === 'SIGKILL' || this.closeOnTerm) setTimeout(() => this.close(0), this.delay);
    return true;
  }
  close(code) { if (this.exitCode !== null) return; this.exitCode = code; this.events.push(`${this.name}:closed`); this.emit('close', code); this.stdout.end(); this.stderr.end(); }
}

test('PG管理后台与创作API、Web一起启动，后台退出后关闭本次启动的其他服务', async () => {
  const children = [], events = [];
  const session = await startDevelopment({ root: '/fixture', env: { SPEECH_PROVIDER: 'minimax', ECOMMERCE_MANAGEMENT_MODE: 'local', ECOMMERCE_DATABASE_URL: 'postgresql://fixture/fixture' }, message: () => {}, killImpl: kill,
    spawnImpl: (command, args, options) => { const child = new FakeChild(args[0], events); children.push(child); assert.equal(options.cwd, '/fixture'); return child; } });
  assert.deepEqual(children.map(child => child.name), ['scripts/start-management.mjs', 'server/index.mjs', 'node_modules/vite/bin/vite.js']);
  children[0].close(1); assert.equal(await session.finished, 1);
  for (const child of children.slice(1)) assert.deepEqual(child.signals, ['SIGTERM']);
});
test('远程电商-api 不在 Web 服务器启动，即使误留后台数据库地址也不启动副本', async () => {
  for (const mode of [undefined, 'remote']) {
    const children = [], events = [];
    const session = await startDevelopment({ root: '/fixture', env: { SPEECH_PROVIDER: 'minimax', ECOMMERCE_MANAGEMENT_MODE: mode, ECOMMERCE_DATABASE_URL: 'postgresql://fixture/fixture' }, message: () => {}, killImpl: kill,
      spawnImpl: (command, args) => { const child = new FakeChild(args[0], events); children.push(child); return child; } });
    assert.deepEqual(children.map(child => child.name), ['server/index.mjs', 'node_modules/vite/bin/vite.js']);
    await session.stop();
  }
});
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'reframe-dev-startup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.venv-voice', 'bin'), { recursive: true });
  await writeFile(join(root, '.venv-voice', 'bin', 'python'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  for (const model of ['qwen3-tts-0.6b', 'qwen3-tts-0.6b/speech_tokenizer', 'whisper-small']) {
    const folder = join(root, '.models', model); await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'config.json'), '{}');
    await writeFile(join(folder, model === 'whisper-small' ? 'weights.npz' : 'model.safetensors'), 'fixture');
    if (model === 'qwen3-tts-0.6b') { await writeFile(join(folder, 'tokenizer_config.json'), '{}'); await writeFile(join(folder, 'vocab.json'), '{}'); }
  }
  await mkdir(join(root, '.data', 'voice'), { recursive: true });
  await writeFile(join(root, '.data', 'voice', 'service-token'), secret, { mode: 0o600 });
  return root;
}

test('开发配置静默读取.env，外部环境优先且保留外部测试预算计划', async t => {
  const root = await fixture(t);
  await writeFile(join(root, '.env'), 'SPEECH_PROVIDER=local-http\nAPP_TEST_BUDGET_PLAN=from-file\nIMAGE_API_KEY=private-fixture-key\nASR_ENABLED=1\n');
  const env = await readDevelopmentEnvironment(root, { APP_TEST_BUDGET_PLAN: 'external-plan', PATH: '/fake/bin' });
  assert.equal(env.APP_TEST_BUDGET_PLAN, 'external-plan'); assert.equal(env.ASR_ENABLED, '1'); assert.equal(env.IMAGE_API_KEY, 'private-fixture-key');
  const plan = localVoicePlan(root, env, 'darwin');
  assert.equal(plan.eligible, true); assert.equal(plan.asrRequired, true);
  assert(!JSON.stringify(plan).includes('private-fixture-key')); assert(!JSON.stringify(plan).includes('external-plan'));
  assert(await localVoiceInstalled(plan));
});

test('ASR启用时Whisper可独立启动，缺少合成权重不阻断转写；缺失Whisper仍拒绝', async t => {
  const root = await fixture(t);
  await rm(join(root, '.models/qwen3-tts-0.6b/model.safetensors'));
  await rm(join(root, '.models/qwen3-tts-0.6b/speech_tokenizer/model.safetensors'));
  const plan = localVoicePlan(root, {ASR_ENABLED:'1'}, 'darwin');
  assert.equal(await localVoiceInstalled(plan), true);
  assert.equal(await localVoiceInstalled(localVoicePlan(root, {}, 'darwin')), false);
  let live = false; const events = [];
  const result = await startLocalVoice({root,env:{ASR_ENABLED:'1'},platform:'darwin',pollMs:1,message:()=>{},killImpl:kill,
    fetchImpl:async()=>{if(!live)return refused();return reply({status:'ok',provider:'qwen-local',tts:{installed:false},asr:{installed:true,supported:true}});},
    spawnImpl:(command,args,options)=>{assert.equal(command,'sh');assert.equal(options.env.VOICE_ASR_MODEL,plan.asrPath);live=true;return new FakeChild('voice',events);}});
  assert.equal(result.status,'started');await stopOwnedChild(result.record,{killImpl:kill});
  await rm(join(root,'.models/whisper-small/weights.npz'));
  assert.equal(await localVoiceInstalled(plan), false);
});

test('ASR启用时已有服务缺失Whisper或不支持转写，不误报健康且不抢占端口', async t => {
  const root = await fixture(t);
  for(const asr of [{installed:false,supported:true},{installed:true,supported:false}]){
    const result=await startLocalVoice({root,env:{ASR_ENABLED:'1'},platform:'darwin',message:()=>{},spawnImpl:()=>assert.fail('Existing worker must not be replaced'),
      fetchImpl:async()=>reply({status:'ok',provider:'qwen-local',tts:{installed:true},asr})});
    assert.equal(result.status,'unverified');
  }
});

test('仅本机4191及本地provider自动启动，ASR启用不改变云端factory', async t => {
  const root = await fixture(t);
  for (const provider of ['local-http', 'local', 'qwen-local']) assert(localVoicePlan(root, { SPEECH_PROVIDER: provider }, 'darwin').eligible);
  for (const env of [
    { SPEECH_PROVIDER: 'minimax', ASR_ENABLED: '1', SPEECH_API_BASE_URL: 'http://127.0.0.1:4191' },
    { SPEECH_API_BASE_URL: 'http://voice-worker:4191' }, { SPEECH_API_BASE_URL: 'https://voice.example.com' },
    { SPEECH_API_BASE_URL: 'http://127.0.0.1:5000' }, { SPEECH_API_BASE_URL: 'http://user:password@127.0.0.1:4191' },
  ]) {
    let calls = 0;
    const result = await startLocalVoice({ root, env, fetchImpl: async () => { calls++; return health(); }, spawnImpl: () => { throw new Error('不应启动'); }, message: () => {}, platform: 'darwin' });
    assert.equal(result.status, 'skipped'); assert.equal(calls, 0);
  }
});

test('已有声音服务仅health及内部auth检查，voice-only复用不spawn或终止', async t => {
  const root = await fixture(t), messages = [], requests = []; let spawns = 0;
  const session = await startDevelopment({ root, env: {}, voiceOnly: true, platform: 'darwin', message: value => messages.push(value),
    spawnImpl: () => { spawns++; throw new Error('不应启动'); }, killImpl: () => { throw new Error('不应停止'); },
    fetchImpl: async (url, options) => { requests.push({ url, options }); return options.headers?.Authorization === `Bearer ${secret}` ? health() : reply({ error: { code: 'UNAUTHORIZED' } }, 401); } });
  assert.equal(session.voiceStatus, 'reused'); assert.equal(await session.finished, 0); await session.stop();
  assert.equal(spawns, 0); assert.equal(requests.length, 2); assert(requests.every(item => item.url.endsWith('/health') && item.options.method === 'GET'));
  assert(messages.some(value => value.includes('复用'))); assert(!messages.join('\n').includes(secret));
});

test('4191占用或凭据错误均不抢占端口，日志不包含上游正文或密钥', async t => {
  const root = await fixture(t), messages = []; let spawned = 0;
  const result = await startLocalVoice({ root, env: {}, platform: 'darwin', message: value => messages.push(value), spawnImpl: () => { spawned++; },
    fetchImpl: async () => reply({ error: { code: 'UNAUTHORIZED', message: secret } }, 401) });
  assert.equal(result.status, 'unverified'); assert.equal(spawned, 0); assert(!messages.join('\n').includes(secret));
  const timed = await startLocalVoice({ root, env: {}, platform: 'darwin', message: value => messages.push(value), spawnImpl: () => { spawned++; }, fetchImpl: async () => { throw new DOMException('timeout', 'TimeoutError'); } });
  assert.equal(timed.status, 'unverified'); assert.equal(spawned, 0);
});

test('缺模型仍打开业务及页面，不自动安装/下载，只给一条安装说明', async t => {
  const root = await fixture(t); await rm(join(root, '.models/qwen3-tts-0.6b/model.safetensors'));
  const children = [], messages = [], events = [];
  const session = await startDevelopment({ root, env: {}, platform: 'darwin', message: value => messages.push(value), fetchImpl: async () => refused(), killImpl: kill,
    spawnImpl: (command, args) => { assert.notEqual(command, 'sh'); const child = new FakeChild(args[0], events); children.push(child); return child; } });
  assert.equal(session.voiceStatus, 'not-installed'); assert.equal(children.length, 2);
  assert.equal(messages.length, 1); assert.match(messages[0], /sh scripts\/setup-voice\.sh/);
  await session.stop(); assert.equal(await session.finished, 0); assert(children.every(child => child.signals.join() === 'SIGTERM'));
});

test('完整本地启动先health后业务，私有worker强制离线并剥离图片/视频/预算密钥', async t => {
  const root = await fixture(t), events = [], children = [], specs = [], messages = []; let live = false;
  const env = { ASR_ENABLED: '1', APP_TEST_BUDGET_PLAN: 'external-plan', IMAGE_API_KEY: 'fixture-image-private', VIDEO_API_KEY: 'fixture-video-private', PATH: '/fake/bin', VOICE_HOST: '0.0.0.0' };
  const session = await startDevelopment({ root, env, platform: 'darwin', message: value => messages.push(value), fetchImpl: async (url, options) => {
    if (!live) return refused(); assert(url.endsWith('/health')); assert.equal(options.headers.Authorization, `Bearer ${secret}`); return health();
  }, spawnImpl: (command, args, options) => {
    const name = command === 'sh' ? 'voice' : args[0].startsWith('server') ? 'api' : 'web'; if (name === 'voice') live = true;
    const child = new FakeChild(name, events); children.push(child); specs.push({ command, args, options, name }); return child;
  }, killImpl: kill, healthWaitMs: 500, pollMs: 5 });
  assert.equal(session.voiceStatus, 'started'); assert.deepEqual(specs.map(item => item.name), ['voice', 'api', 'web']);
  const worker = specs[0].options.env;
  assert.equal(worker.HF_HUB_OFFLINE, '1'); assert.equal(worker.TRANSFORMERS_OFFLINE, '1'); assert.equal(worker.VOICE_HOST, '127.0.0.1'); assert.equal(worker.VOICE_PORT, '4191');
  assert.equal(worker.IMAGE_API_KEY, undefined); assert.equal(worker.VIDEO_API_KEY, undefined); assert.equal(worker.APP_TEST_BUDGET_PLAN, undefined);
  assert(specs.slice(1).every(item => item.options.env.APP_TEST_BUDGET_PLAN === 'external-plan'));
  assert(!messages.join('\n').includes(secret));
  await session.stop(); assert.equal(await session.finished, 0); assert(children.every(child => child.signals.join() === 'SIGTERM'));
});

test('关闭等待业务Node超过旧200ms清理时间，仅在Node关闭后停止自己的声音进程', async t => {
  const root = await fixture(t), events = [], children = []; let live = false;
  const session = await startDevelopment({ root, env: {}, platform: 'darwin', message: () => {}, killImpl: kill, graceMs: 1000, killGraceMs: 100,
    fetchImpl: async () => live ? health() : refused(), spawnImpl: (command, args) => {
      const name = command === 'sh' ? 'voice' : args[0].startsWith('server') ? 'api' : 'web'; if (name === 'voice') live = true;
      const child = new FakeChild(name, events, name === 'api' ? 350 : 5); children.push(child); return child;
    } });
  const before = Date.now(); const first = session.stop(0), second = session.stop(1);
  assert.equal(first, second); await first;
  assert(Date.now() - before >= 300); assert.equal(await session.finished, 0);
  assert(events.indexOf('api:closed') < events.indexOf('voice:SIGTERM'));
  assert(children.every(child => child.signals.join() === 'SIGTERM'));
});

test('启动或退出超时只停止自己的worker；未知共享进程记录不被信号影响', async t => {
  const root = await fixture(t), events = [], children = [], messages = [];
  const session = await startDevelopment({ root, env: {}, voiceOnly: true, platform: 'darwin', message: value => messages.push(value), fetchImpl: async () => refused(),
    healthWaitMs: 30, pollMs: 3, graceMs: 10, killGraceMs: 100, killImpl: kill, spawnImpl: () => { const child = new FakeChild('voice', events, 0, false); children.push(child); return child; } });
  assert.equal(session.voiceStatus, 'failed'); assert.equal(await session.finished, 0);
  assert.deepEqual(children[0].signals, ['SIGTERM', 'SIGKILL']); assert.equal(messages.length, 1);
  const foreign = new FakeChild('shared', events);
  await stopOwnedChild({ child: foreign, done: false }, { killImpl: kill, graceMs: 1 });
  assert.deepEqual(foreign.signals, []);
});

test('Ctrl+C在声音启动期间也清理自建进程，不再启动Node/Vite', async t => {
  const root = await fixture(t), events = [], controller = new AbortController(); let spawns = 0;
  const session = await startDevelopment({ root, env: {}, platform: 'darwin', signal: controller.signal, message: () => {}, fetchImpl: async () => refused(), pollMs: 2,
    killImpl: kill, spawnImpl: () => { spawns++; const child = new FakeChild('voice', events); setImmediate(() => controller.abort()); return child; } });
  assert.equal(await session.finished, 0); assert.equal(spawns, 1); assert.equal(session.voiceStatus, 'cancelled');
  assert.deepEqual(events, ['voice:SIGTERM', 'voice:closed']);
});

test('业务退出时清理自建子进程，声音意外退出不会强制停业务', async t => {
  const root = await fixture(t), children = [], events = [], messages = []; let live = false;
  const session = await startDevelopment({ root, env: {}, platform: 'darwin', message: value => messages.push(value), fetchImpl: async () => live ? health() : refused(), killImpl: kill,
    spawnImpl: (command, args) => { const name = command === 'sh' ? 'voice' : args[0].startsWith('server') ? 'api' : 'web'; if (name === 'voice') live = true; const child = new FakeChild(name, events); children.push(child); return child; } });
  children[0].close(1); await new Promise(resolveWait => setImmediate(resolveWait));
  assert(children.slice(1).every(child => child.signals.length === 0)); assert(messages.some(value => value.includes('工作台继续运行')));
  children[1].close(2); assert.equal(await session.finished, 2); assert.deepEqual(children[2].signals, ['SIGTERM']);
});
