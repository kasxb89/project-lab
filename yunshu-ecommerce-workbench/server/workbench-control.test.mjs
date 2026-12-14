import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { createWorkbenchRuntimeControl, validateWorkbenchRuntime } from './workbench-runtime-control.mjs';
import { createWorkbenchControlBridge, workbenchTaskView } from './workbench-control-bridge.mjs';
import { createModelCatalog } from './provider-catalog.mjs';
import { createCreativeTools } from './creative-tools.mjs';
import { TaskQueue, isTaskExecution } from './task-queue.mjs';
import { MediaConcurrency, ResourceSlots } from './media-concurrency.mjs';
import { currentOwner } from './tenant-context.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const wallet = {enabled:true,key:'synthetic-workbench-service-key-32-characters',baseUrl:'http://127.0.0.1:4181/api/yunshu-video/wallet'};
const limits = (tasks=2,generation=2,localMedia=1) => ({schema:1,revision:hash(`workbench-concurrency:1:${tasks}:${generation}:${localMedia}`),tasks,generation,localMedia});
function snapshot(key='synthetic-key-a', concurrency=limits()) {
  const channels=[{modelId:'deepseek-v4.1-flash',channelId:2,kind:'text',protocol:'openai-chat-completions',baseUrl:'https://maas.qianwenaiapi.com/compatible-mode/v1',model:'deepseek-v4.1-flash',apiKey:key},
    {modelId:'happywan',channelId:3,kind:'video',protocol:'happywan-videos',baseUrl:'https://video.fixture.invalid/api/v1',model:'happywan',apiKey:key},
    {modelId:'qwen3-tts-flash',channelId:4,kind:'audio',protocol:'qwen-tts',baseUrl:'https://voice.fixture.invalid/api/v1',model:'qwen3-tts-flash',apiKey:key},
    {modelId:'yunshu-internal-gpt-image-2',channelId:1,kind:'image',protocol:'toapis-images',baseUrl:'https://image.fixture.invalid/v1',model:'gpt-image-2',apiKey:key}];
  const canonical=JSON.stringify(channels).replace(/[<>&\u2028\u2029]/g,ch=>`\\u${ch.charCodeAt(0).toString(16).padStart(4,'0')}`);
  return {schema:1,source:'ecommerce-api',revision:hash(canonical),models:channels.map(c=>c.modelId),channels,concurrency};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('official DeepSeek runtime installs its exact model and host without rewriting other channels', async()=>{
  const source=snapshot();
  Object.assign(source.channels[0],{modelId:'deepseek-flash',model:'deepseek-flash',baseUrl:'https://api.deepseek.com'});
  source.models=source.channels.map(c=>c.modelId);source.revision=hash(JSON.stringify(source.channels));
  const config={};const control=createWorkbenchRuntimeControl({wallet,config,fetchImpl:async()=>Response.json(source),applyLimits(){}});
  await control.refresh();
  assert.equal(config.textModel,'deepseek-flash');assert.equal(config.analysisModel,'deepseek-flash');assert.equal(config.textBaseUrl,'https://api.deepseek.com');
  assert.equal(config.modelRoutes.happywan.apiKey,'synthetic-key-a');assert.equal(control.allows('deepseek-flash'),true);assert.equal(control.allows('deepseek-v4.1-flash'),false);
});
const gate=()=>{let release;const promise=new Promise(resolve=>{release=resolve;});return{promise,release};};

test('director inventory reports its frozen text execution model rather than the HappyWan rendering target', () => {
  const task = { id:'10000000-0000-4000-8000-000000000001', ownerId:'synthetic-director-owner', tool:'director', status:'succeeded', progress:100,
    settings:{modelId:'happywan',duration:6,resolution:'480p'}, model:{id:'happywan',kind:'video',protocol:'happywan-videos'},
    textModel:{id:'deepseek-v4.1-flash',provider:'openai-compatible',protocol:'openai-chat-completions'},
    providerCost:{version:1,kind:'text',currency:'CNY',billingMode:'token_metered',fingerprint:'a'.repeat(64),modelId:'deepseek-v4.1-flash',baseUrl:'https://private-price.fixture.invalid',apiKey:'synthetic-do-not-expose'},
    modelBinding:'synthetic-private-binding', prompt:'synthetic-private-prompt', createdAt:'2026-12-10T00:00:00.000Z', updatedAt:'2026-12-10T00:00:00.000Z' };
  const result = workbenchTaskView(task,'creativeJobs'); assert.equal(result.modelId,'deepseek-v4.1-flash');
  assert.doesNotMatch(JSON.stringify(result),/providerCost|textModel|modelBinding|private|apiKey|baseUrl|synthetic-do-not-expose/);
  assert.equal(workbenchTaskView({...task,textModel:undefined},'creativeJobs').modelId,'deepseek-v4.1-flash','a verified frozen text price supplies the legacy execution model');
  for(const tool of ['chat','prompt','image-plan','workbench-analysis']) assert.equal(workbenchTaskView({...task,tool},'creativeJobs').modelId,'deepseek-v4.1-flash');
  for(const tool of ['image','image-set','video','clone']) assert.equal(workbenchTaskView({...task,tool},'creativeJobs').modelId,'happywan','media inventory retains its rendering selection');
  assert.equal(workbenchTaskView({...task,textModel:undefined,providerCost:{...task.providerCost,kind:'image'}},'creativeJobs').modelId,'happywan','a media price cannot impersonate a text execution snapshot');
  assert.equal(workbenchTaskView({...task,textModel:undefined,providerCost:{...task.providerCost,fingerprint:'unverified'}},'creativeJobs').modelId,'happywan','a malformed price receipt is not an execution identity');
});

test('runtime credentials are private, canonical and fail closed for unsupported snapshots',async()=>{
  assert.equal(validateWorkbenchRuntime(snapshot('synthetic<&>secret')).channels.length,4);
  for(const changed of [data=>{data.channels[0].protocol='wrong';},data=>{data.channels[0].baseUrl='http://remote.invalid/v1';},data=>{data.concurrency.tasks=17;},data=>{data.models.push('unknown');},data=>{data.revision='0'.repeat(64);}]){const data=snapshot();changed(data);assert.throws(()=>validateWorkbenchRuntime(data),{code:'WORKBENCH_CONTROL_UNAVAILABLE'});}
  const config={};let applied=0,reads=0,source=snapshot(),time=0,fail=false;
  const control=createWorkbenchRuntimeControl({wallet,config,now:()=>time,apply:()=>applied++,applyLimits:()=>{},fetchImpl:async(url,init)=>{reads++;assert.equal(url.pathname,'/api/yunshu-video/wallet/runtime-config');assert.equal(init.headers.Authorization,`Bearer ${wallet.key}`);assert.equal(init.redirect,'error');return fail?new Response('',{status:503}):Response.json(source);}});
  await Promise.all([control.refresh(),control.refresh()]);assert.equal(reads,1);assert.equal(applied,1);assert.equal(config.imageKey,'synthetic-key-a');assert.equal(config.analysisKey,config.textKey);assert.equal(config.speechProvider,'qwen-tts');assert.equal(config.modelRoutes.happywan.apiKey,'synthetic-key-a');
  assert.doesNotMatch(JSON.stringify(control.state()),/synthetic|apiKey|baseUrl|fixture/);
  time=5001;fail=true;await assert.rejects(control.refresh(),{code:'WORKBENCH_CONTROL_UNAVAILABLE'});assert.throws(()=>control.assertFresh(),{code:'WORKBENCH_CONTROL_UNAVAILABLE'});assert.equal(config.textKey,'synthetic-key-a');
});

test('channel rotation drains accepted work, blocks new quotes, preserves old identity and uses new credentials for the next task',async()=>{
  let source=snapshot(),time=0;const config={},queue=new TaskQueue({concurrency:2}),calls=[],release=gate(),entered=gate();
  const control=createWorkbenchRuntimeControl({wallet,config,now:()=>time,busy:()=>queue.info().active>0||queue.info().queued>0,applyLimits:c=>queue.setConcurrency(c.tasks),fetchImpl:async()=>Response.json(source)});
  config.workbenchControl=control;config.modelAvailability=control;await control.refresh();
  const provider={info:()=>({mode:'live'}),speech:{info:()=>({provider:'qwen-tts',configured:true})}};
  const catalog=createModelCatalog({provider,config}),store={assets:new Map(),records:new Map(),creativeJobs:new Map(),async persist(){}};
  const tools=createCreativeTools({store,provider,config,dataDir:'/unused-pure-memory',fetchImpl:async(url,init)=>{calls.push({url,key:init.headers.Authorization});return Response.json({model:'deepseek-v4.1-flash',usage:{prompt_tokens:4,completion_tokens:3,total_tokens:7},choices:[{finish_reason:'stop',message:{role:'assistant',content:'合成传输验证。'}}]});}});
  const input={tool:'chat',prompt:'一句商品介绍',assetIds:[],settings:{modelId:'deepseek-v4.1-flash'}},old=tools.validate(input),oldFingerprint=catalog.fingerprint('happywan');
  assert.equal(catalog.validate('qwen3-tts-flash','audio').executionMode,'live');assert.doesNotMatch(JSON.stringify(catalog.list()),/synthetic|apiKey|baseUrl|fixture/);
  const task=queue.enqueue('existing',async()=>{assert.equal(isTaskExecution(),true);await tools.execute(old);entered.release();await release.promise;control.assertFresh();await tools.execute(tools.validate(input));});
  await entered.promise;source=snapshot('synthetic-key-b',limits(1,1,1));await control.refresh({force:true});
  assert.equal(queue.info().concurrency,1);assert.equal(config.textKey,'synthetic-key-a');assert.equal(control.state().channelUpdatePending,true);assert.equal(catalog.fingerprint('happywan'),oldFingerprint);
  assert.throws(()=>tools.validate(input),{code:'CHANNEL_CONFIGURATION_PENDING'});time=99999;release.release();await task;
  assert.equal(calls.length,2);assert.ok(calls.every(call=>call.key==='Bearer synthetic-key-a'));
  await control.refresh({force:true});assert.equal(control.state().channelUpdatePending,false);assert.equal(config.textKey,'synthetic-key-b');assert.notEqual(catalog.fingerprint('happywan'),oldFingerprint);
  await tools.execute(tools.validate(input));assert.equal(calls.at(-1).key,'Bearer synthetic-key-b');
  await assert.rejects(tools.execute(old),/原.*配置|渠道|绑定|改变|不同/);assert.equal(calls.length,3,'an old snapshot cannot submit against the replacement account');await queue.close();
});

test('live queue and media limits affect scheduling without cancelling active work',async()=>{
  const queue=new TaskQueue({concurrency:2}),first=gate(),second=gate(),started=[];
  const a=queue.enqueue('a',async()=>{started.push('a');await first.promise;}),b=queue.enqueue('b',async()=>{started.push('b');await second.promise;}),c=queue.enqueue('c',async()=>{started.push('c');});await tick();assert.deepEqual(started,['a','b']);
  queue.setConcurrency(1);first.release();await a;await tick();assert.deepEqual(started,['a','b']);second.release();await Promise.all([b,c]);assert.deepEqual(started,['a','b','c']);await queue.close();
  const resource=new ResourceSlots(2),ra=await resource.acquire(),rb=await resource.acquire();resource.setMaximum(1);let admitted=false;const waiting=resource.acquire().then(release=>{admitted=true;release();});ra();await tick();assert.equal(admitted,false);rb();await waiting;
  const media=new MediaConcurrency({maximum:2}),hold=gate();const running=media.admit(async()=>hold.promise);await tick();media.setMaximum(1);assert.equal(media.info().active,1);hold.release();await running;assert.equal(media.info().active,0);await media.close();
});

function request(path,{method='GET',origin,authorization=`Bearer ${wallet.key}`,remote='127.0.0.1',body}={}){const req=Readable.from(body===undefined?[]:[Buffer.from(body)]);req.method=method;req.headers={authorization,...(origin!==undefined?{origin}:{} )};req.socket={remoteAddress:remote};return{req,url:new URL(path,'http://127.0.0.1')};}
function response(){return{status:0,body:'',writeHead(status,headers){this.status=status;this.headers=headers;},end(body){this.body=body;}};}
test('private admin task listing and cancellation guard origin, transport and owner while omitting secrets',async()=>{
  const id='10000000-0000-4000-8000-000000000001',task={id,ownerId:'owner-a',tool:'video',status:'running',progress:37,stage:'https://secret.invalid/sk-private',modelBinding:'private',prompt:'privateprompt',metadata:{apiKey:'private'},checkpoint:{key:'private'},createdAt:'2026-12-10T00:00:00.000Z',updatedAt:'2026-12-10T00:00:00.000Z',settings:{modelId:'happywan'}};
  const store={maps:{creativeJobs:new Map([[id,task]]),jobs:new Map()}},queue=new TaskQueue(),media=new MediaConcurrency({maximum:2}),control={refresh:async()=>{},state:()=>({applied:limits(),channelRevision:'a'.repeat(64),channelUpdatePending:false})};let cancelled=0;
  const bridge=createWorkbenchControlBridge({wallet,store,queue,mediaConcurrency:media,localMediaInfo:()=>({maximum:1,active:0,queued:0}),control,cancelTask:async()=>{assert.equal(currentOwner(),'owner-a');cancelled++;task.status='cancelled';}});
  for(const options of [{origin:''},{authorization:'Bearer wrong'},{remote:'192.0.2.1'}]){const{req,url}=request('/api/internal/workbench/tasks',options);await assert.rejects(bridge.handle(req,response(),url));}
  const{req,url}=request('/api/internal/workbench/tasks?page=1&pageSize=20'),res=response();assert.equal(await bridge.handle(req,res,url),true);assert.equal(JSON.parse(res.body).items[0].id,id);assert.doesNotMatch(res.body,/private|secret|checkpoint|metadata|modelBinding|prompt/);
  const cancel=request(`/api/internal/workbench/tasks/${id}/cancel`,{method:'POST',body:'{}'}),cancelledResponse=response();await bridge.handle(cancel.req,cancelledResponse,cancel.url);assert.equal(cancelled,1);assert.equal(JSON.parse(cancelledResponse.body).task.status,'cancelled');
  const invalid=request(`/api/internal/workbench/tasks/${id}/cancel`,{method:'POST',body:'{"ownerId":"other"}'});await assert.rejects(bridge.handle(invalid.req,response(),invalid.url),{code:'INVALID_CONTROL_REQUEST'});assert.equal(cancelled,1);await queue.close();await media.close();
});
