import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PoryfImageClient } from './providers/poryf.mjs';
import { ToApisImageClient } from './providers/toapis.mjs';
import { QuotaFallbackImageClient } from './providers/image-fallback.mjs';
import { LiveProvider } from './providers/live.mjs';
import { createCreativeTools } from './creative-tools.mjs';

const primaryKey = 'fake-primary-private-key';
const fallbackKey = 'fake-fallback-private-key';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6HhoAAAAASUVORK5CYII=', 'base64');
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const quota = (status = 429) => response({ error: { code: 'insufficient_user_quota', message: `${primaryKey} 额度不足，不应显示原文` } }, status);
const config = { imageProvider:'poryf', imageKey:primaryKey, imageBaseUrl:'https://primary.invalid/v1', imageModel:'gpt-image-2', imageFallbackKey:fallbackKey, imageFallbackBaseUrl:'https://fallback.invalid/v1', imageFallbackModel:'gpt-image-2', pollMs:1, timeoutMs:500 };
const file = name => ({ name, mime:'image/png', bytes:png });
function clients(fetchImpl, options = {}) {
  const primary = new PoryfImageClient({ apiKey:primaryKey, baseUrl:config.imageBaseUrl, fetchImpl, timeoutMs:options.timeoutMs || 500 });
  const fallback = new ToApisImageClient({ apiKey:fallbackKey, baseUrl:config.imageFallbackBaseUrl, fetchImpl, pollMs:1, timeoutMs:500 });
  return new QuotaFallbackImageClient({ primary, fallback, primaryConfig:{baseUrl:config.imageBaseUrl,key:primaryKey,model:'gpt-image-2'}, fallbackConfig:{baseUrl:config.imageFallbackBaseUrl,key:fallbackKey,model:'gpt-image-2'} });
}
function successfulFallback(state, url, init) {
  if (url.startsWith(config.imageBaseUrl)) { state.primary++; return quota(); }
  if (url.endsWith('/uploads/images')) { state.uploads.push(init.body.get('file').name); return response({ success:true, data:{url:'https://reference.invalid/'+state.uploads.length+'.png'} }); }
  if (init.method === 'POST') { state.submissions++; state.body=JSON.parse(init.body); return response({id:'fallback-job',status:'completed',url:'https://result.invalid/output.png'}); }
  state.queries++; return response({id:'fallback-job',status:'completed',url:'https://result.invalid/output.png'});
}

test('明确余额不足才回退：多参考图按顺序上传，ToAPIs只创建一次，保存原始ID和实际供应商', async()=>{
  const state={primary:0,uploads:[],submissions:0,queries:0};const api=clients((url,init)=>successfulFallback(state,url,init));let submitted;
  const result=await api.generate({prompt:'替换商品',ratio:'9:16',resolution:'1k',referenceFiles:[file('frame.png'),file('product.png')],onSubmitted:(id,source)=>{submitted={id,...source};}});
  assert.equal(state.primary,1);assert.equal(state.submissions,1);assert.deepEqual(state.uploads,['frame.png','product.png']);assert.equal(state.body.size,'9:16');assert.deepEqual(state.body.reference_images,['https://reference.invalid/1.png','https://reference.invalid/2.png']);
  assert.equal(result.taskId,'toapis_fallback-job');assert.equal(result.upstreamTaskId,'fallback-job');assert.equal(result.imageProvider,'toapis');assert.equal(submitted.imageProvider,'toapis');assert.equal(submitted.id,result.taskId);
  const recovered=await api.waitForTask({taskId:result.taskId});assert.equal(recovered.taskId,result.taskId);assert.equal(state.queries,1);assert.equal(state.primary,1);assert.equal(state.submissions,1);assert(!JSON.stringify(api).includes(primaryKey));assert(!JSON.stringify(api).includes(fallbackKey));
});

test('Poryf成功使用主接口，主接口失败类型和大/坏错误正文都不能误触发备用计费', async()=>{
  const cases=[
    ()=>response({error:{code:'rate_limit_exceeded',message:'限流'}},429),
    ()=>response({error:{message:'insufficient_quota'}} ,402),
    ()=>quota(500),
    ()=>response({error:{code:'insufficient_quota'},id:'already-created'},429),
    ()=>response({error:{code:'insufficient_quota'},data:[{url:'https://result.invalid/image.png'}]}),
    ()=>new Response('{not-json',{status:429}),
    ()=>new Response(JSON.stringify({error:{code:'insufficient_quota',message:'x'.repeat(70000)}}),{status:429}),
    ()=>{throw new Error('ambiguous network '+primaryKey);},
  ];
  for(const failure of cases){let primary=0,secondary=0;const api=clients(async(url)=>{if(url.startsWith(config.imageBaseUrl)){primary++;return failure();}secondary++;throw new Error('不允许备用请求');});await assert.rejects(api.generate({prompt:'测试'}),error=>!String(error).includes(primaryKey));assert.equal(primary,1);assert.equal(secondary,0);}
  let calls=0;const api=clients(async()=>{calls++;return response({data:[{url:'https://result.invalid/primary.png'}]});});const output=await api.generate({prompt:'测试'});assert.equal(calls,1);assert.equal(output.imageProvider,'poryf');assert.equal(output.taskId,undefined);
});

test('明确quota代码兼容HTTP 400/402/403/429与同步错误JSON，取消或超时不切换', async()=>{
  for(const status of [400,402,403,429,200]){let secondary=0;const api=clients(async(url)=>{if(url.startsWith(config.imageBaseUrl))return response({error:{code:'insufficient_balance',message:primaryKey}},status);secondary++;return response({id:'accepted',status:'completed',url:'https://result.invalid/a.png'});});const result=await api.generate({prompt:'测试'});assert.equal(result.imageProvider,'toapis');assert.equal(secondary,1);}
  let calls=0;const slow=clients(async()=>{calls++;await delay(30);return quota();},{timeoutMs:5});await assert.rejects(slow.generate({prompt:'测试'}),{code:'TIMEOUT'});assert.equal(calls,1);
  const controller=new AbortController();let secondary=0;const cancelled=clients(async(url)=>{if(url.startsWith(config.imageBaseUrl)){controller.abort();return quota();}secondary++;throw new Error('不应执行');});await assert.rejects(cancelled.generate({prompt:'测试',signal:controller.signal}),{code:'CANCELLED'});assert.equal(secondary,0);
});

test('备用接口提交后失败携带可恢复前缀ID，恢复只做GET，不再次调用主接口或创建任务', async()=>{
  let primary=0,creates=0,reads=0;
  const api=clients(async(url,init)=>{if(url.startsWith(config.imageBaseUrl)){primary++;return quota();}if(init.method==='POST'){creates++;return response({id:'known-task',status:'queued'});}if(++reads===1)throw new Error('查询断线');return response({id:'known-task',status:'completed',url:'https://result.invalid/finished.png'});});let taskId;
  await assert.rejects(api.generate({prompt:'测试',onSubmitted:id=>{taskId=id;}}),error=>error.taskId==='toapis_known-task'&&error.code==='NETWORK_ERROR');assert.equal(taskId,'toapis_known-task');const output=await api.waitForTask({taskId});assert.equal(output.upstreamTaskId,'known-task');assert.equal(primary,1);assert.equal(creates,1);assert.equal(reads,2);
  await assert.rejects(api.waitForTask({taskId:'unscoped-id'}),{code:'INVALID_INPUT'});assert.equal(creates,1);
});

test('普通图片runner：回退checkpoint在JSON重载后只查询ToAPIs，保留实际来源与文件，备用凭证变化拒绝恢复', async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'fallback-runner-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));const state={primary:0,uploads:[],submissions:0,queries:0};let firstRead=true;
  const fetchImpl=async(url,init)=>{if(url.startsWith(config.imageBaseUrl)){state.primary++;return quota();}if(url.endsWith('/uploads/images'))return response({success:true,data:{url:'https://reference.invalid/image.png'}});if(init.method==='POST'){state.submissions++;return response({id:'known',status:'queued'});}state.queries++;if(firstRead){firstRead=false;throw new Error('只读中断');}return response({id:'known',status:'completed',url:'https://result.invalid/image.png'});};
  const asset={id:'60000000-0000-4000-8000-000000000001',kind:'product',mime:'image/png',name:'商品.png'};const store={assets:new Map([[asset.id,asset]]),async persist(){}};
  const media={async ready(){},async image(){return file('product.png');},async download(){return{bytes:png,mime:'image/png',name:crypto.randomUUID()+'.png'};}};
  const provider=new LiveProvider({dataDir,config,fetchImpl,mediaFiles:media});const runner=createCreativeTools({store,provider,dataDir,config});const task=runner.validate({tool:'image',prompt:'商品图',assetIds:[asset.id],settings:{format:'png'}});
  await assert.rejects(runner.execute(task),{code:'NETWORK_ERROR'});assert.equal(task.checkpoint.taskIds['image:0:0'],'toapis_known');assert.equal(task.checkpoint.imageProviders['image:0:0'],'toapis');assert.equal(runner.recoveryInfo(task).available,true);
  const copy=JSON.parse(JSON.stringify(task));const result=await runner.resume(copy);assert.equal(result.metadata.imageProvider,'toapis');assert.deepEqual(await readFile(join(dataDir,'assets',result.outputs[0].id)),png);assert.equal(state.primary,1);assert.equal(state.submissions,1);
  const changed=new LiveProvider({dataDir,config:{...config,imageFallbackKey:'a-different-account'},fetchImpl,mediaFiles:media});const changedRunner=createCreativeTools({store,provider:changed,dataDir,config:{...config,imageFallbackKey:'a-different-account'}});assert.equal(changedRunner.recoveryInfo(task).code,'RECOVERY_PROVIDER_CHANGED');
});

test('深度复刻分镜：Poryf配额回退ToAPIs，分阶段保存源平台，冷重载断点仅查询原ID', async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-fallback-staged-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  let primary=0,creates=0,queries=0,interrupt=true;const local=new Map();let saved;
  const fetchImpl=async(url,init)=>{if(url.startsWith(config.imageBaseUrl)){primary++;return quota();}if(url.endsWith('/uploads/images'))return response({success:true,data:{url:'https://reference.invalid/'+crypto.randomUUID()+'.png'}});if(init.method==='POST'){creates++;return response({id:'deep-known',status:'queued'});}queries++;if(interrupt){interrupt=false;throw new Error('查询中断');}return response({id:'deep-known',status:'completed',url:'https://result.invalid/deep.png'});};
  const media={async ready(){},async image(asset){return file(asset.id+'.png');},async download(){const output={bytes:png,mime:'image/png',name:crypto.randomUUID()+'.png'};output.url='/api/outputs/'+output.name;local.set(output.url,output);return output;},async readImageOutput(url){return local.get(url);}};
  const assets=[{id:'ref',kind:'reference',name:'原视频'},{id:'frame',kind:'frame',name:'分镜图'},{id:'product',kind:'product',name:'商品'}];const project={id:'project',referenceId:'ref',assetIds:['product'],instruction:'换商品',options:{removeText:true},settings:{duration:4,resolution:'480p',ratio:'9:16',audio:false},analysis:{mode:'live',scenes:[{id:'scene',start:0,end:4,title:'展示',frameId:'frame',description:'商品展示',camera:'固定',replacementPrompt:'换商品'}]},sceneOutputs:{}};
  const provider=new LiveProvider({dataDir,config,fetchImpl,mediaFiles:media});const context={project,assets,operation:{phase:'images'},signal:new AbortController().signal,onCheckpoint:async value=>{saved=JSON.parse(JSON.stringify(value));},onSceneOutput:async value=>{project.sceneOutputs[value.sceneId]=value;}};
  await assert.rejects(provider.generate(context),/连接/);assert.equal(saved.staged.imageTasks.scene,'toapis_deep-known');
  const restarted=new LiveProvider({dataDir,config,fetchImpl,mediaFiles:media});const result=await restarted.generate({...context,resume:saved});assert.equal(primary,1);assert.equal(creates,1);assert.equal(queries,2);assert.equal(result.sceneOutputs.scene.imageProvider,'toapis');assert.equal(result.sceneOutputs.scene.upstreamTaskId,'deep-known');assert.equal(result.manifest.providers.image,'toapis');
});
