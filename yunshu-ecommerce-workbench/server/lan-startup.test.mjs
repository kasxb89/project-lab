import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { lanEnvironment, startLan } from '../scripts/lan.mjs';
import { localVoicePlan } from '../scripts/dev-lifecycle.mjs';
import { createProvider } from './providers/index.mjs';
import { billingConfigFromEnv, commerceConfigFromEnv } from './commerce-environment.mjs';

const secret = 'controlled-lan-voice-internal-token-at-least-24';
const interfaces = { en0: [{ address: '192.168.1.154', family: 'IPv4', internal: false }], lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }] };
const health = () => new Response(JSON.stringify({ status: 'ok', provider: 'qwen-local', tts: { installed: true, loaded: false }, asr: { installed: true, loaded: false } }), { headers: { 'Content-Type': 'application/json' } });
const unauthorized = () => new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED' } }), { status: 401, headers: { 'Content-Type': 'application/json' } });
const refused = () => { throw Object.assign(new TypeError('failed'), { cause: { code: 'ECONNREFUSED' } }); };
test('独立免码LAN测试库不继承主账户支付client，避免付款通知进入另一个账本',()=>{
  const inherited={PAYMENT_BRIDGE_ADAPTER:'ecommerce-api',PAYMENT_BRIDGE_URL:'http://127.0.0.1:4181/api/yunshu-video/payments',PAYMENT_BRIDGE_KEY:'controlled-primary-payment-client',PAYMENT_WEBHOOK_SECRET:'controlled-primary-payment-webhook',PAYMENT_METHODS:'["wechat_native","alipay"]'};
  const plan=lanEnvironment('/tmp/controlled-yunshu-lan',inherited,interfaces),payment=commerceConfigFromEnv(plan.env).payment;
  assert.equal(payment.baseUrl,'');assert.equal(payment.token,'');assert.equal(payment.webhookSecret,'');assert.deepEqual(payment.methods,[]);
  assert.equal(plan.env.AUTH_REQUIRED,'0');assert.equal(plan.dataDir,'/tmp/controlled-yunshu-lan/.data/lan-test');
  assert.equal(inherited.PAYMENT_BRIDGE_KEY,'controlled-primary-payment-client');assert.equal(inherited.PAYMENT_METHODS,'["wechat_native","alipay"]');
});
class Child extends EventEmitter {
  constructor(name, events) { super(); this.name = name; this.events = events; this.stdout = new PassThrough(); this.stderr = new PassThrough(); this.pid = 12345; this.exitCode = null; this.signals = []; }
  kill(signal) { this.signals.push(signal); this.events.push(this.name + ':' + signal); setImmediate(() => { this.exitCode = 0; this.events.push(this.name + ':closed'); this.emit('close', 0); }); }
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'yunshu-lan-startup-')); t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'dist'), { recursive: true }); await writeFile(join(root, 'dist/index.html'), 'fixture');
  await mkdir(join(root, '.data/voice'), { recursive: true }); await writeFile(join(root, '.data/voice/service-token'), secret, { mode: 0o600 });
  await mkdir(join(root, '.venv-voice/bin'), { recursive: true }); await writeFile(join(root, '.venv-voice/bin/python'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  for (const model of ['qwen3-tts-0.6b', 'qwen3-tts-0.6b/speech_tokenizer', 'whisper-small']) {
    const path = join(root, '.models', model); await mkdir(path, { recursive: true }); await writeFile(join(path, 'config.json'), '{}'); await writeFile(join(path, model === 'whisper-small' ? 'weights.npz' : 'model.safetensors'), 'fixture');
    if (model === 'qwen3-tts-0.6b') { await writeFile(join(path, 'tokenizer_config.json'), '{}'); await writeFile(join(path, 'vocab.json'), '{}'); }
  }
  return root;
}

test('LAN仍为免码私网独立数据库，Node和worker显式使用同一私有tokenFile', async t => {
  const root = await fixture(t), inherited = { DATA_DIR: '.data', ASR_ENABLED: '1', IMAGE_API_KEY: 'controlled-private-image' }, plan = lanEnvironment(root, inherited, interfaces), voice = localVoicePlan(root, plan.env, 'darwin');
  assert.equal(plan.url, 'http://192.168.1.154:4175'); assert.equal(plan.dataDir, join(root, '.data/lan-test')); assert.equal(plan.env.DATA_DIR, plan.dataDir);
  assert.equal(plan.env.SPEECH_TOKEN_FILE, join(root, '.data/voice/service-token')); assert.equal(voice.tokenFile, plan.env.SPEECH_TOKEN_FILE); assert.equal(voice.voiceDataDir, join(root, '.data/voice')); assert.notEqual(voice.voiceDataDir, join(plan.dataDir, 'voice'));
  assert.equal(plan.env.AUTH_REQUIRED, '0'); assert.equal(plan.env.LAN_OPEN_ACCESS, '1'); assert.equal(plan.env.WORKSPACE_TOKENS, '[]'); assert.equal(plan.env.CREDIT_BILLING_ENABLED, undefined); assert.equal(billingConfigFromEnv(plan.env).enabled, false); assert.equal(plan.env.IMAGE_API_KEY, inherited.IMAGE_API_KEY); assert.equal(inherited.SPEECH_TOKEN_FILE, undefined);
});

test('LAN继承Web扣费开关及价目表，不再把已开启的积分扣费覆盖为免费', async t => {
  const root = await fixture(t), environment = { CREDIT_BILLING_ENABLED: '1', CREDIT_PRICES: '[{"tool":"video","unit":"second","credits":4}]', CREDIT_BILLING_CREDITS_PER_CNY: '1000', CREDIT_BILLING_WEBHOOK_SECRET: 'controlled-signature' }, plan = lanEnvironment(root, environment, interfaces);
  assert.deepEqual(billingConfigFromEnv(plan.env), billingConfigFromEnv(environment));
  assert.equal(plan.env.CREDIT_BILLING_ENABLED, '1'); assert.equal(plan.env.DATA_DIR, join(root, '.data/lan-test')); assert.equal(environment.DATA_DIR, undefined); assert.equal(plan.env.AUTH_REQUIRED, '0');
  let launched;
  const session = await startLan({ root, env: environment, interfaces, startImpl: async options => { launched = options; return { finished: Promise.resolve(0) }; } });
  assert.equal(launched.env.CREDIT_BILLING_ENABLED, '1'); assert.equal(launched.web, false); assert.equal(billingConfigFromEnv(launched.env).creditsPerCny, 1000); assert.equal(await session.finished, 0);
});

test('LAN遵从显式SPEECH_TOKEN_FILE及VOICE_DATA_DIR，相对路径在项目根统一解析', async t => {
  const root = await fixture(t), plan = lanEnvironment(root, { SPEECH_TOKEN_FILE: 'private-worker/auth-token', VOICE_DATA_DIR: 'private-worker/data', DATA_DIR: 'creator-workspace' }, interfaces), voice = localVoicePlan(root, plan.env, 'darwin');
  assert.equal(plan.env.SPEECH_TOKEN_FILE, join(root, 'private-worker/auth-token')); assert.equal(plan.env.VOICE_DATA_DIR, join(root, 'private-worker/data')); assert.equal(voice.tokenFile, plan.env.SPEECH_TOKEN_FILE); assert.equal(voice.voiceDataDir, plan.env.VOICE_DATA_DIR); assert.equal(plan.env.DATA_DIR, join(root, '.data/lan-test'));
});

test('已有worker经health授权后直接复用，只启动API不启动Vite，停止LAN不影响共享worker', async t => {
  const root = await fixture(t), specs = [], events = [], messages = [], before = await readFile(join(root, '.data/voice/service-token'));
  const session = await startLan({ root, env: { ASR_ENABLED: '1' }, interfaces, platform: 'darwin', message: value => messages.push(value), killImpl: (record, signal) => record.child.kill(signal),
    fetchImpl: async (url, options) => { assert(url.endsWith('/health')); assert.equal(options.method, 'GET'); return options.headers?.Authorization === 'Bearer ' + secret ? health() : unauthorized(); },
    spawnImpl: (command, args, options) => { assert.notEqual(command, 'sh'); assert.deepEqual(args, ['server/index.mjs']); const child = new Child('api', events); specs.push({ command, args, options, child }); return child; },
  });
  assert.equal(session.voiceStatus, 'reused'); assert.equal(specs.length, 1); assert.equal(specs[0].options.env.SPEECH_TOKEN_FILE, join(root, '.data/voice/service-token')); await session.stop(); assert.equal(await session.finished, 0); assert.deepEqual(specs[0].child.signals, ['SIGTERM']); assert.deepEqual(await readFile(join(root, '.data/voice/service-token')), before); assert(!messages.join('\n').includes(secret));
});

test('无worker时复用已有开发启动/健康逻辑，先启动声音再API且退出顺序保证先业务后声音', async t => {
  const root = await fixture(t), specs = [], events = [], messages = []; let live = false;
  const session = await startLan({ root, env: { ASR_ENABLED: '1', IMAGE_API_KEY: 'controlled-private-image' }, interfaces, platform: 'darwin', message: value => messages.push(value), killImpl: (record, signal) => record.child.kill(signal), pollMs: 2,
    fetchImpl: async (url, options) => { if (!live) return refused(); assert.equal(options.headers.Authorization, 'Bearer ' + secret); return health(); },
    spawnImpl: (command, args, options) => { const name = command === 'sh' ? 'voice' : 'api'; if (name === 'voice') live = true; const child = new Child(name, events); specs.push({ name, args, options, child }); return child; },
  });
  assert.equal(session.voiceStatus, 'started'); assert.deepEqual(specs.map(spec => spec.name), ['voice', 'api']); assert.equal(specs[0].options.env.VOICE_SERVICE_TOKEN_FILE, specs[1].options.env.SPEECH_TOKEN_FILE); assert.equal(specs[0].options.env.VOICE_DATA_DIR, join(root, '.data/voice')); assert.equal(specs[0].options.env.IMAGE_API_KEY, undefined); assert.equal(specs[0].options.env.HF_HUB_OFFLINE, '1'); await session.stop(); assert(events.indexOf('api:closed') < events.indexOf('voice:SIGTERM')); assert(!messages.join('\n').includes(secret));
});

test('4191未通过授权时不抢占、不更改已有凭据，只启动API并明确报告未核验', async t => {
  const root = await fixture(t), specs = [], events = [], messages = [], tokenPath = join(root, '.data/voice/service-token'), before = await readFile(tokenPath);
  const session = await startLan({ root, env: {}, interfaces, platform: 'darwin', message: value => messages.push(value), fetchImpl: async () => unauthorized(), killImpl: (record, signal) => record.child.kill(signal), spawnImpl: (command, args) => { assert.notEqual(command, 'sh'); const child = new Child('api', events); specs.push(child); return child; } });
  assert.equal(session.voiceStatus, 'unverified'); assert.equal(specs.length, 1); assert.deepEqual(await readFile(tokenPath), before); assert(messages.some(message => message.includes('未启动重复进程'))); await session.stop(); assert(!messages.join('\n').includes(secret));
});

test('Node provider显式tokenFile优先于LAN DATA_DIR默认路径，真实授权头与worker一致', async t => {
  const root = await fixture(t), plan = lanEnvironment(root, {}, interfaces), requests = [], provider = createProvider({ mode: 'live', dataDir: plan.dataDir, config: { speechTokenFile: plan.env.SPEECH_TOKEN_FILE }, fetchImpl: async (url, options) => { requests.push({ url, method: options.method, authorized: options.headers.Authorization === 'Bearer ' + secret }); return health(); } });
  assert.equal((await provider.speech.health()).status, 'ok'); assert.equal(requests.length, 1); assert.equal(requests[0].authorized, true); assert.equal(requests[0].method, 'GET');
});

test('LAN部署前仍检查build、端口及本机私网接口，不在失败时启动子进程', async t => {
  const root = await fixture(t); for (const env of [{ LAN_HOST: '0.0.0.0' }, { LAN_HOST: '192.168.1.99' }, { LAN_PORT: '80' }, { LAN_PORT: 'invalid' }]) assert.throws(() => lanEnvironment(root, env, interfaces));
  let starts = 0; await assert.rejects(startLan({ root, env: {}, interfaces, accessImpl: async () => { throw new Error('missing'); }, startImpl: async () => { starts++; } }), /先运行 npm run build/); assert.equal(starts, 0);
});
