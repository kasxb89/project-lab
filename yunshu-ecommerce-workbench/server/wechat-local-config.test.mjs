import test from 'node:test';
import assert from 'node:assert/strict';
import { wechatLocalOptions } from './wechat-local-config.mjs';
import { billingConfigFromEnv, commerceConfigFromEnv } from './commerce-environment.mjs';
import { readWechatLocalStartupOptions } from '../scripts/start-wechat-local.mjs';
import { LocalSpeechClient } from './providers/speech.mjs';

const identity = { AUTH_SECRET: 's'.repeat(40), WECHAT_MINIPROGRAM_APP_ID: 'wx0000000000000000', WECHAT_MINIPROGRAM_APP_SECRET: 'a'.repeat(32) };
test('WeChat runtime defaults live and refuses mock without inspecting model configuration', () => {
  const result = wechatLocalOptions(identity, {}, { root: '/workspace' });
  assert.equal(result.providerMode, 'live');
  assert.equal(result.providerConfig.commerce.billing.enabled, false);
  assert.equal(result.identityRequired, true);
  assert.equal(result.dataDir, '/workspace/.data/wechat-local');
  assert.throws(() => wechatLocalOptions({ ...identity, PROVIDER_MODE: 'mock' }, new Proxy({}, { get() { throw Error('must not inspect model configuration'); } })), error => error.code === 'PROVIDER_MODE_FORBIDDEN');
});
test('live mode shares model and billing policy while keeping WeChat identity and account isolation', () => {
  const result = wechatLocalOptions({ ...identity, PROVIDER_MODE: 'live', DATA_DIR: '/unsafe', PORT: '80', HOST: '0.0.0.0' }, {
    IMAGE_PROVIDER: 'toapis', IMAGE_API_KEY: 'image-private', IMAGE_MODEL_ID: 'gpt-image-2',
    VIDEO_API_KEY: 'video-private', VIDEO_MODEL_ID: 'MiniMax-H3', YCAPI_API_KEY: 'ycapi-private',
    AUTH_REQUIRED: '0', AUTH_SECRET: 'different', WECHAT_MINIPROGRAM_APP_SECRET: 'different',
    WORKSPACE_TOKENS: '["unsafe"]', CREDIT_BILLING_ENABLED: '1', CREDIT_PRICES: '[{"tool":"image","unit":"image","credits":3}]', CREDIT_BILLING_WEBHOOK_SECRET: 'controlled-billing-signature', PAYMENT_BRIDGE_KEY: 'payment-private', REDEEM_CODES: 'invalid',
    SPEECH_API_KEY: 'speech-private', ROLE_REGISTRATION_BRIDGE_KEY: 'role-private',
  }, { root: '/workspace' });
  assert.equal(result.providerMode, 'live');
  assert.equal(result.providerConfig.imageKey, 'image-private');
  assert.equal(result.providerConfig.videoModel, 'MiniMax-H3');
  assert.equal(result.providerConfig.ycapi.apiKey, 'ycapi-private');
  assert.equal(result.identityConfig.secret, identity.AUTH_SECRET);
  assert.equal(result.identityConfig.wechat.appSecret, identity.WECHAT_MINIPROGRAM_APP_SECRET);
  assert.equal(result.identityRequired, true);
  assert.equal(result.dataDir, '/workspace/.data/wechat-local');
  assert.deepEqual(result.sessionConfig, { tokens: [], allowedOrigins: [] });
  assert.deepEqual(result.providerConfig.commerce, { billing: { enabled: true, prices: [{ tool: 'image', unit: 'image', credits: 3 }], webhookSecret: 'controlled-billing-signature', creditsPerCny: 1000 } });
  for (const key of ['payment', 'invoice', 'redeemCodes']) assert.equal(key in result.providerConfig.commerce, false);
  for (const key of ['speechKey', 'roleRegistration', 'AUTH_SECRET', 'WORKSPACE_TOKENS']) assert.equal(key in result.providerConfig, false);
});

test('shared commerce parser keeps one explicit billing policy, defaults disabled, and never mutates inputs', () => {
  assert.deepEqual(billingConfigFromEnv(), { enabled: false, prices: [], webhookSecret: undefined, creditsPerCny: 1000 });
  for (const flag of [undefined, '', '0', 'true', true]) assert.equal(billingConfigFromEnv({ CREDIT_BILLING_ENABLED: flag }).enabled, false);
  const environment = Object.freeze({ CREDIT_BILLING_ENABLED: '1', CREDIT_BILLING_CREDITS_PER_CNY: '1000', CREDIT_PRICES: '[{"tool":"video","unit":"second","credits":5}]', CREDIT_BILLING_WEBHOOK_SECRET: 'controlled-task-secret', PAYMENT_BRIDGE_URL: 'https://payment.example.test', PAYMENT_BRIDGE_KEY: 'controlled-payment-token', PAYMENT_WEBHOOK_SECRET: 'controlled-payment-secret', INVOICE_BRIDGE_URL: 'https://invoice.example.test', INVOICE_BRIDGE_KEY: 'controlled-invoice-token', INVOICE_WEBHOOK_SECRET: 'controlled-invoice-secret', REDEEM_CODES: '[{"id":"controlled-code"}]' });
  const commerce = commerceConfigFromEnv(environment);
  assert.deepEqual(commerce.billing, billingConfigFromEnv(environment));
  assert.deepEqual(commerce.payment, { baseUrl: environment.PAYMENT_BRIDGE_URL, token: environment.PAYMENT_BRIDGE_KEY, webhookSecret: environment.PAYMENT_WEBHOOK_SECRET });
  assert.deepEqual(commerce.invoice, { baseUrl: environment.INVOICE_BRIDGE_URL, token: environment.INVOICE_BRIDGE_KEY, webhookSecret: environment.INVOICE_WEBHOOK_SECRET });
  assert.deepEqual(commerce.redeemCodes, [{ id: 'controlled-code' }]);
  commerce.billing.prices[0].credits = 999;
  assert.equal(billingConfigFromEnv(environment).prices[0].credits, 5);
  assert.equal(commerceConfigFromEnv().payment.baseUrl, undefined);
});

test('invalid shared JSON or a stale conversion fails closed without echoing configuration contents', () => {
  for (const name of ['CREDIT_PRICES', 'REDEEM_CODES']) {
    for (const value of ['{"secret":"controlled-never-echo"}', 'controlled-never-echo', 'null', '1']) {
      assert.throws(() => commerceConfigFromEnv({ [name]: value }), error => error.message === `${name} 必须是 JSON 数组` && !error.message.includes('controlled-never-echo'));
    }
  }
  assert.throws(() => wechatLocalOptions({ ...identity, PROVIDER_MODE: 'live' }, { CREDIT_BILLING_CREDITS_PER_CNY: '100' }), /必须为 1000/);
  assert.throws(() => wechatLocalOptions({ ...identity, PROVIDER_MODE: 'live' }, { CREDIT_PRICES: '{}' }), /CREDIT_PRICES/);
});

const envText = values => Object.entries(values).map(([name, value]) => `${name}='${value}'`).join('\n');
test('startup rejects mock before reading shared model or billing configuration', async () => {
  const reads = [];
  await assert.rejects(readWechatLocalStartupOptions({ root: '/controlled', environment: new Proxy({}, { get() { throw new Error('must not inspect shared environment'); } }), readFileImpl: async (path, encoding) => {
    reads.push(path); assert.equal(encoding, 'utf8'); assert.equal(path, '/controlled/.env.wechat.local'); return envText({ ...identity, PROVIDER_MODE: 'mock', CREDIT_BILLING_ENABLED: '1' });
  } }), /微信本机配置无效/);
  assert.deepEqual(reads, ['/controlled/.env.wechat.local']);
});

test('startup live billing uses Web process-over-file precedence but models, identity and data remain isolated', async () => {
  const reads = [], files = { '/controlled/.env.wechat.local': envText({ ...identity, PROVIDER_MODE: 'live', CREDIT_BILLING_ENABLED: '0', DATA_DIR: '/incorrect' }), '/controlled/.env': envText({ CREDIT_BILLING_ENABLED: '0', CREDIT_PRICES: '[{"tool":"image","unit":"image","credits":2}]', CREDIT_BILLING_WEBHOOK_SECRET: 'file-controlled', IMAGE_API_KEY: 'file-image', PAYMENT_BRIDGE_KEY: 'file-payment', REDEEM_CODES: 'invalid' }) };
  const options = await readWechatLocalStartupOptions({ root: '/controlled', environment: { CREDIT_BILLING_ENABLED: '1', CREDIT_PRICES: '[{"tool":"image","unit":"image","credits":7}]', CREDIT_BILLING_WEBHOOK_SECRET: 'process-controlled', CREDIT_BILLING_CREDITS_PER_CNY: '1000', IMAGE_API_KEY: 'process-image', AUTH_SECRET: 'process-auth', DATA_DIR: '/unsafe', PAYMENT_BRIDGE_KEY: 'process-payment' }, readFileImpl: async path => { reads.push(path); return files[path]; } });
  assert.deepEqual(reads, ['/controlled/.env.wechat.local', '/controlled/.env']);
  assert.deepEqual(options.providerConfig.commerce, { billing: { enabled: true, prices: [{ tool: 'image', unit: 'image', credits: 7 }], webhookSecret: 'process-controlled', creditsPerCny: 1000 } });
  assert.equal(options.providerConfig.imageKey, 'file-image'); assert.equal(options.identityConfig.secret, identity.AUTH_SECRET); assert.equal(options.dataDir, '/controlled/.data/wechat-local');
  const disabled = await readWechatLocalStartupOptions({ root: '/controlled', environment: { CREDIT_BILLING_ENABLED: '0' }, readFileImpl: async path => path.endsWith('/.env') ? envText({ CREDIT_BILLING_ENABLED: '1' }) : files[path] });
  assert.equal(disabled.providerConfig.commerce.billing.enabled, false);
});

test('startup configuration errors stay generic and never disclose private input', async () => {
  await assert.rejects(readWechatLocalStartupOptions({ root: '/controlled', environment: {}, readFileImpl: async () => { throw new Error('controlled-never-echo'); } }), error => !error.message.includes('controlled-never-echo'));
  await assert.rejects(readWechatLocalStartupOptions({ root: '/controlled', environment: {}, readFileImpl: async path => path.endsWith('/.env') ? 'CREDIT_PRICES=controlled-never-echo' : envText({ ...identity, PROVIDER_MODE: 'live' }) }), error => error.message.startsWith('微信本机配置无效') && !error.message.includes('controlled-never-echo'));
});
test('invalid identities or unsupported modes fail closed', () => {
  for (const patch of [{ AUTH_SECRET: '' }, { WECHAT_MINIPROGRAM_APP_ID: '' }, { WECHAT_MINIPROGRAM_APP_SECRET: '' }, { PROVIDER_MODE: 'production' }, { PROVIDER_MODE: 'mock' }]) {
    assert.throws(() => wechatLocalOptions({ ...identity, ...patch }));
  }
});

test('live ASR inherits only the authenticated local worker configuration, never broader Web services', () => {
  const speechEnvironment=Object.freeze({ASR_ENABLED:'1',SPEECH_PROVIDER:'local-http',SPEECH_API_BASE_URL:'http://127.0.0.1:4191',SPEECH_API_KEY:'controlled-asr-key',SPEECH_TOKEN_FILE:'.data/voice/controlled-token',SPEECH_TIMEOUT_MS:'12345',FFMPEG_PATH:'/controlled/ffmpeg',SPEECH_MODEL:'must-not-copy',SPEECH_MINIMAX_API_KEY:'must-not-copy',AUTH_SECRET:'must-not-copy',PAYMENT_BRIDGE_KEY:'must-not-copy',REDEEM_CODES:'must-not-copy',INVOICE_BRIDGE_KEY:'must-not-copy'});
  const result=wechatLocalOptions({...identity,PROVIDER_MODE:'live'},{},{root:'/controlled',speechEnvironment});
  assert.equal(result.providerConfig.speechProvider,'local-http');assert.equal(result.providerConfig.speechBaseUrl,'http://127.0.0.1:4191');assert.equal(result.providerConfig.speechKey,'controlled-asr-key');assert.equal(result.providerConfig.speechTokenFile,'/controlled/.data/voice/controlled-token');assert.equal(result.providerConfig.speechTimeoutMs,12345);assert.equal(result.providerConfig.asrEnabled,true);assert.equal(result.providerConfig.ffmpegPath,'/controlled/ffmpeg');
  assert.equal(result.providerConfig.speechModel,undefined);assert.equal(result.providerConfig.roleRegistration,undefined);assert.equal(result.identityConfig.secret,identity.AUTH_SECRET);assert.equal(result.dataDir,'/controlled/.data/wechat-local');assert.deepEqual(result.sessionConfig,{tokens:[],allowedOrigins:[]});
  for(const key of ['payment','invoice','redeemCodes'])assert.equal(key in result.providerConfig.commerce,false);
  const client=new LocalSpeechClient({baseUrl:result.providerConfig.speechBaseUrl,apiKey:result.providerConfig.speechKey,tokenFile:result.providerConfig.speechTokenFile,timeoutMs:result.providerConfig.speechTimeoutMs,fetchImpl:()=>assert.fail('configuration must not call a worker')});
  assert.equal(client.info().configured,true);assert.doesNotMatch(JSON.stringify(client.info()),/controlled-asr-key|controlled-token/);
});

test('ASR must be explicitly enabled and local; cloud providers, remote targets and mock mode cannot inherit speech credentials',()=>{
  const base={ASR_ENABLED:'1',SPEECH_PROVIDER:'local-http',SPEECH_API_BASE_URL:'http://127.0.0.1:4191',SPEECH_API_KEY:'controlled-asr-key',SPEECH_TOKEN_FILE:'/controlled/token'};
  for(const patch of [{ASR_ENABLED:'0'},{ASR_ENABLED:undefined},{SPEECH_PROVIDER:'minimax'},{SPEECH_API_BASE_URL:'https://remote.example.test'},{SPEECH_API_BASE_URL:'http://127.0.0.1:4192'},{SPEECH_API_BASE_URL:'http://user:password@127.0.0.1:4191'},{SPEECH_API_BASE_URL:'http://127.0.0.1:4191/v1'}]){
    const result=wechatLocalOptions({...identity,PROVIDER_MODE:'live'},{},{root:'/controlled',speechEnvironment:{...base,...patch}});
    assert.notEqual(result.providerConfig.asrEnabled,true,JSON.stringify(patch));assert.equal(result.providerConfig.speechKey,undefined);assert.equal(result.providerConfig.speechTokenFile,undefined);
  }
  assert.throws(()=>wechatLocalOptions({...identity,PROVIDER_MODE:'mock'},{}, {root:'/controlled',speechEnvironment:new Proxy({}, {get(){throw Error('must not inspect ASR configuration');}})}),error=>error.code==='PROVIDER_MODE_FORBIDDEN');
});

test('startup live discovers the existing local worker credential path without reading it or starting a worker',async()=>{
  const reads=[],files={'/controlled/.env.wechat.local':envText({...identity,PROVIDER_MODE:'live'}),'/controlled/.env':envText({ASR_ENABLED:'1',SPEECH_PROVIDER:'local-http',SPEECH_API_BASE_URL:'http://127.0.0.1:4191',SPEECH_API_KEY:'',SPEECH_TOKEN_FILE:'',SPEECH_TIMEOUT_MS:'24000',FFMPEG_PATH:'/controlled/ffmpeg',DATA_DIR:'.data-web',PAYMENT_BRIDGE_KEY:'excluded-private',REDEEM_CODES:'invalid'})};
  const result=await readWechatLocalStartupOptions({root:'/controlled',environment:{},readFileImpl:async path=>{reads.push(path);assert(path in files,'must not read a token or any other file');return files[path];}});
  assert.deepEqual(reads,['/controlled/.env.wechat.local','/controlled/.env']);assert.equal(result.providerConfig.asrEnabled,true);assert.equal(result.providerConfig.speechTokenFile,'/controlled/.data-web/voice/service-token');assert.equal(result.providerConfig.speechTimeoutMs,24000);assert.equal(result.dataDir,'/controlled/.data/wechat-local');assert.equal(result.identityConfig.secret,identity.AUTH_SECRET);
  const client=new LocalSpeechClient({baseUrl:result.providerConfig.speechBaseUrl,tokenFile:result.providerConfig.speechTokenFile,timeoutMs:result.providerConfig.speechTimeoutMs,fetchImpl:()=>assert.fail('must not probe or submit to a real worker')});assert.equal(client.info().configured,true);
});

test('startup ASR uses explicit process speech overrides while identity/data and unrelated configuration remain isolated',async()=>{
  const files={'/controlled/.env.wechat.local':envText({...identity,PROVIDER_MODE:'live',ASR_ENABLED:'0'}),'/controlled/.env':envText({ASR_ENABLED:'0',SPEECH_PROVIDER:'minimax',SPEECH_API_KEY:'excluded-file-cloud',DATA_DIR:'.data-web',FFMPEG_PATH:'/file/ffmpeg'})};
  const result=await readWechatLocalStartupOptions({root:'/controlled',environment:{ASR_ENABLED:'1',SPEECH_PROVIDER:'qwen-local',SPEECH_API_BASE_URL:'http://localhost:4191',SPEECH_API_KEY:'controlled-process-key',SPEECH_TOKEN_FILE:'private/shared-token',SPEECH_TIMEOUT_MS:'36000',FFMPEG_PATH:'/process/ffmpeg',DATA_DIR:'/unsafe',AUTH_SECRET:'excluded',PAYMENT_BRIDGE_KEY:'excluded'},readFileImpl:async path=>files[path]});
  assert.equal(result.providerConfig.asrEnabled,true);assert.equal(result.providerConfig.speechProvider,'qwen-local');assert.equal(result.providerConfig.speechKey,'controlled-process-key');assert.equal(result.providerConfig.speechBaseUrl,'http://localhost:4191');assert.equal(result.providerConfig.speechTokenFile,'/controlled/private/shared-token');assert.equal(result.providerConfig.speechTimeoutMs,36000);assert.equal(result.providerConfig.ffmpegPath,'/process/ffmpeg');assert.equal(result.dataDir,'/controlled/.data/wechat-local');assert.equal(result.identityConfig.secret,identity.AUTH_SECRET);assert.equal(result.providerConfig.commerce.payment,undefined);
  const disabled=await readWechatLocalStartupOptions({root:'/controlled',environment:{ASR_ENABLED:'0'},readFileImpl:async path=>path.endsWith('/.env')?envText({ASR_ENABLED:'1',SPEECH_PROVIDER:'local-http',SPEECH_TIMEOUT_MS:'controlled-never-echo'}):files[path]});assert.notEqual(disabled.providerConfig.asrEnabled,true);assert.equal(disabled.providerConfig.speechKey,undefined);
});

test('invalid enabled local ASR settings fail without echoing private configuration',async()=>{
  await assert.rejects(readWechatLocalStartupOptions({root:'/controlled',environment:{},readFileImpl:async path=>path.endsWith('/.env')?envText({ASR_ENABLED:'1',SPEECH_PROVIDER:'local-http',SPEECH_TIMEOUT_MS:'controlled-never-echo'}):envText({...identity,PROVIDER_MODE:'live'})}),error=>error.message.startsWith('微信本机配置无效')&&!error.message.includes('controlled-never-echo'));
});
