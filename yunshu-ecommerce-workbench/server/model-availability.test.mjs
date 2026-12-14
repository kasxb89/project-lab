import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelAvailability } from './model-availability.mjs';
import { createModelCatalog } from './provider-catalog.mjs';
import { createCreativeTools } from './creative-tools.mjs';
import { createTextPriceSnapshot } from './text-pricing.mjs';

const wallet = { enabled: true, baseUrl: 'http://127.0.0.1:4181/api/yunshu-video/wallet', key: 'synthetic-private-service-key' };
test('channel availability refreshes from the private service, shares concurrent reads and expires without fallback', async () => {
  let time = 0, reads = 0, enabled = ['happywan'], fail = false;
  const availability = createModelAvailability({ wallet, now: () => time, fetchImpl: async (url, init) => {
    reads++; assert.equal(url.pathname, '/api/yunshu-video/wallet/models'); assert.equal(init.headers.Authorization, `Bearer ${wallet.key}`); assert.equal(init.redirect, 'error');
    if (fail) return new Response('', {status:503});
    return Response.json({schema:1, source:'ecommerce-api', models:enabled});
  }});
  assert.equal(availability.allows('happywan'), false);
  await Promise.all([availability.refresh(), availability.refresh()]); assert.equal(reads, 1); assert.equal(availability.allows('happywan'), true);
  enabled = []; await availability.refresh({force:true}); assert.equal(availability.allows('happywan'), false);
  enabled = ['happywan']; await availability.refresh({force:true}); time += 5001; assert.throws(()=>availability.assertFresh(), {code:'MODEL_AVAILABILITY_UNAVAILABLE'});
  fail = true; await assert.rejects(availability.refresh(), {code:'MODEL_AVAILABILITY_UNAVAILABLE'}); assert.equal(availability.allows('happywan'), false);
});
test('invalid bridge responses do not restore the independent catalog', async () => {
  for (const payload of [{schema:1, source:'other-business', models:['happywan']}, {schema:1, source:'ecommerce-api', models:[{}]}]) {
    const availability = createModelAvailability({wallet, fetchImpl:async()=>Response.json(payload)});
    await assert.rejects(availability.refresh(), {code:'MODEL_AVAILABILITY_UNAVAILABLE'});
    assert.equal(availability.allows('happywan'), false);
  }
  assert.equal(createModelAvailability(), undefined);
  assert.throws(()=>createModelAvailability({wallet:{...wallet,baseUrl:'http://remote.invalid/wallet'}}), /HTTPS/);
});
test('preferences and admission use enabled native channels, preserving pending adapter status and rejecting old YCAPI selections', async () => {
  let enabled = ['yunshu-internal-gpt-image-2', 'happywan', 'happywan-prime'];
  const availability = createModelAvailability({wallet,fetchImpl:async()=>Response.json({schema:1,source:'ecommerce-api',models:enabled})});
  await availability.refresh();
  const config = {imageProvider:'toapis',imageKey:'synthetic-image-key',ycapi:{apiKey:'synthetic-ycapi-key',retailOnly:true},modelAvailability:availability};
  const catalog = createModelCatalog({provider:{info:()=>({mode:'live'})},config});
  assert.deepEqual(catalog.list().images.map(model=>model.id), ['toapis-image']);
  assert.deepEqual(catalog.list().videos.map(model=>model.id), ['happywan','happywan-prime']);
  assert.ok(catalog.list().videos.every(model=>model.executionMode==='unavailable'));
  assert.equal(catalog.validate('toapis-image','image').executionMode,'live');
  const fingerprint = catalog.fingerprint('toapis-image');
  assert.throws(()=>catalog.validate('ycapi-minimax-h3','video'), {code:'MODEL_CHANNEL_DISABLED'});
  assert.throws(()=>catalog.validate('happywan','video'), {code:'MODEL_NOT_CONFIGURED'});
  enabled = []; await availability.refresh({force:true}); assert.deepEqual(catalog.list().images, []);
  assert.equal(catalog.fingerprint('toapis-image'), fingerprint, 'channel switch does not rewrite a submitted provider identity');
  assert.throws(()=>catalog.validate('toapis-image','image'), {code:'MODEL_CHANNEL_DISABLED'});
  assert.doesNotMatch(JSON.stringify(catalog.list()), /synthetic|Authorization|baseUrl/);
});

test('configured HappyWan channels expose implemented bounded capabilities without server credentials', async () => {
  let enabled = ['happywan', 'happywan-prime'];
  const availability = createModelAvailability({wallet,fetchImpl:async()=>Response.json({schema:1,source:'ecommerce-api',models:enabled})});
  await availability.refresh();
  const modelRoutes = Object.fromEntries(enabled.map(id => [id, { protocol:'happywan-videos', model:id, baseUrl:'https://gateway.invalid/compatible-mode/v1', apiKey:'synthetic-happywan-private-key' }]));
  const catalog = createModelCatalog({provider:{info:()=>({mode:'live'})},config:{modelRoutes,modelAvailability:availability}});
  for (const model of catalog.list().videos) {
    assert.equal(catalog.validate(model.id, 'video').executionMode, 'live');
    assert.equal(model.protocol, 'happywan-videos');
    assert.deepEqual(model.capabilities.resolutions, ['480p','720p','1080p']);
    assert.equal(model.capabilities.durations.at(-1),45);
    assert.equal(model.capabilities.maxVideos,0); assert.equal(model.capabilities.maxAudio,0);
    assert.equal(model.capabilities.audioControl,true);
  }
  assert.doesNotMatch(JSON.stringify(catalog.list()), /synthetic|gateway|apiKey/);
  enabled=[]; await availability.refresh({force:true});
  assert.throws(()=>catalog.validate('happywan','video'),{code:'MODEL_CHANNEL_DISABLED'});
});

test('native text channel is the configured exact model, independent from the YCAPI-only retail catalog', async () => {
  let enabled = ['deepseek-v4.1-flash', 'happywan'];
  const availability = createModelAvailability({wallet,fetchImpl:async()=>Response.json({schema:1,source:'ecommerce-api',models:enabled})});
  await availability.refresh();
  const config = { modelAvailability: availability, ycapi: { retailOnly: true }, textModel: 'deepseek-v4.1-flash', textKey: 'synthetic-text-private-key', textBaseUrl: 'https://text-gateway.fixture.invalid/compatible-mode/v1',
    modelRoutes: { happywan: { protocol: 'happywan-videos', model: 'happywan', apiKey: 'synthetic-video-private-key', baseUrl: 'https://video-gateway.fixture.invalid/api/v1' } } };
  const provider = { info: () => ({ mode: 'live' }) };
  const catalog = createModelCatalog({provider,config});
  assert.deepEqual(catalog.list().texts.map(model=>model.id), ['deepseek-v4.1-flash']);
  assert.equal(catalog.validate('deepseek-v4.1-flash','text').executionMode, 'live');
  assert.equal(catalog.route('deepseek-v4.1-flash').baseUrl, config.textBaseUrl);
  assert.doesNotMatch(JSON.stringify(catalog.list()), /fixture\.invalid|synthetic|apiKey|baseUrl/);
  assert.throws(()=>catalog.validate('ycapi-gpt-6.1-sol','text'), {code:'MODEL_CHANNEL_DISABLED'});

  const calls = [], store = { assets: new Map(), records: new Map(), creativeJobs: new Map(), async persist() {} };
  const tools = createCreativeTools({store,provider,config,dataDir:'/unused-pure-memory',fetchImpl:async(address,init)=>{
    calls.push({address,body:JSON.parse(init.body)});
    return Response.json({ model: 'deepseek-v4.1-flash', usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }, choices: [{finish_reason:'stop',message:{role:'assistant',content:'这是一段真实传输契约测试正文。'}}] });
  }});
  const draft = { tool:'director', prompt:'为陶瓷杯编写六秒广告脚本，不虚构产品参数。', assetIds:[], settings:{modelId:'happywan',duration:6,ratio:'16:9',resolution:'480p',audio:false} };
  const task = tools.validate(draft);
  assert.equal(task.textModel.id, 'deepseek-v4.1-flash');
  assert.equal(task.settings.modelId, 'happywan', 'The media renderer is context, not the text planning model');
  const priceInput = await tools.quoteCost(task);
  assert.equal(priceInput.modelId, 'deepseek-v4.1-flash');
  assert.equal(priceInput.baseUrl, config.textBaseUrl);
  assert.equal(JSON.parse(priceInput.requestBody).model, 'deepseek-v4.1-flash');
  assert.equal(calls.length,0,'A quote must not execute a text or media model');
  assert.throws(()=>createTextPriceSnapshot(priceInput), {code:'TEXT_PRICE_UNAVAILABLE'}, 'A proxy alias cannot inherit an unverified official price');
  for (const duration of [46,240]) assert.throws(()=>tools.validate({...draft,settings:{...draft.settings,duration}}), /4–45/);

  const chat = tools.validate({tool:'chat',prompt:'请写一句商品介绍。',assetIds:[],settings:{modelId:'deepseek-v4.1-flash'}});
  const result = await tools.execute(chat);
  assert.equal(result.text,'这是一段真实传输契约测试正文。');
  assert.equal(calls.length,1);
  assert.equal(calls[0].address,config.textBaseUrl+'/chat/completions');
  assert.equal(calls[0].body.model,'deepseek-v4.1-flash');
  enabled = ['happywan']; await availability.refresh({force:true});
  assert.deepEqual(catalog.list().texts,[]);
  assert.throws(()=>tools.validate(draft),{code:'MODEL_CHANNEL_DISABLED'});
});

test('director accepts text-only briefs but rejects visual inputs before transport when analysis is not configured', () => {
  const image = {id:'20000000-0000-4000-8000-000000000001',kind:'product',mime:'image/png',name:'商品.png'};
  const config = {ycapi:{retailOnly:true},textModel:'deepseek-v4.1-flash',textKey:'synthetic-text-key',textBaseUrl:'https://text-gateway.fixture.invalid/compatible-mode/v1'};
  const tools = createCreativeTools({store:{assets:new Map([[image.id,image]]),records:new Map(),async persist(){}},provider:{info:()=>({mode:'live'})},config,dataDir:'/unused-pure-memory',fetchImpl:()=>assert.fail('No model request is allowed during validation')});
  const draft = {tool:'director',prompt:'编写六秒商品脚本',assetIds:[],settings:{duration:6}};
  assert.equal(tools.validate(draft).textModel.id, 'deepseek-v4.1-flash');
  assert.throws(()=>tools.validate({...draft,assetIds:[image.id]}),{code:'ANALYSIS_NOT_CONFIGURED'});
});
