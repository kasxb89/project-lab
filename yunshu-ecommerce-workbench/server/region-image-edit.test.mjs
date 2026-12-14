import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createCreativeTools } from './creative-tools.mjs';
import { prepareRegionImages, cleanupRegionImages, compositeRegionImage, validateRegionEdit } from './region-image-edit.mjs';
import { MediaFiles, findFfmpeg } from './providers/media-files.mjs';
import { Store } from './store.mjs';
import { withOwner } from './tenant-context.mjs';
import { createApp } from './app.mjs';
import { createHash } from 'node:crypto';

const exec = promisify(execFile), id = () => crypto.randomUUID();
function png(width, height, rgba) {
  const crc = buffer => { let value = 0xffffffff; for (const byte of buffer) { value ^= byte; for (let bit = 0; bit < 8; bit++) value = value & 1 ? value >>> 1 ^ 0xedb88320 : value >>> 1; } return (value ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const name = Buffer.from(type), size = Buffer.alloc(4), checksum = Buffer.alloc(4); size.writeUInt32BE(data.length); checksum.writeUInt32BE(crc(Buffer.concat([name,data]))); return Buffer.concat([size,name,data,checksum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height,4); header[8]=8;header[9]=6;
  const rows = []; for (let row = 0; row < height; row++) rows.push(Buffer.from([0]),Buffer.from(rgba.subarray(row*width*4,(row+1)*width*4)));
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.concat(rows))),chunk('IEND',Buffer.alloc(0))]);
}
const sourcePixels = Buffer.from([21,42,63,255, 4,5,6,255, 201,102,53,255, 7,17,27,180]);
const maskPixels = Buffer.from([0,0,0,0, 0,0,0,255, 0,0,0,128, 0,0,0,0]);
const guidePixels = Buffer.from([21,42,63,255, 180,0,0,255, 201,50,26,255, 7,17,27,180]);
const generatedPixels = Buffer.from([90,100,110,255, 90,100,110,255, 90,100,110,255, 90,100,110,255]);
const sourceBytes=png(2,2,sourcePixels), maskBytes=png(2,2,maskPixels), guideBytes=png(2,2,guidePixels), generatedBytes=png(2,2,generatedPixels);
async function pixels(path, ffmpeg) { return (await exec(ffmpeg,['-nostdin','-v','error','-i',path,'-frames:v','1','-pix_fmt','rgba','-f','rawvideo','pipe:1'],{encoding:'buffer',maxBuffer:1024*1024})).stdout; }
async function fixture(t, { toapis = false } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(),'yunshu-region-image-')); let store = new Store(dataDir); await store.init();
  t.after(async () => { await store.close(); await rm(dataDir,{recursive:true,force:true}); });
  const ffmpegPath = await findFfmpeg(), media = new MediaFiles({dataDir,ffmpegPath}); await media.ready();
  const assetIds=[];for (const [name,bytes] of [['original',sourceBytes],['mask',maskBytes],['guide',guideBytes],['extra',generatedBytes]]) {const assetId=id();assetIds.push(assetId);store.assets.set(assetId,{id:assetId,kind:'product',name:name+'.png',mime:'image/png',width:999,height:999});await writeFile(join(dataDir,'assets',assetId),bytes);}
  const state={posts:[],uploads:[],queries:0}, config={imageProvider:toapis?'toapis':'poryf',imageBaseUrl:'https://region.invalid/v1',imageKey:'fixture-region-private-key',imageModel:'gpt-image-2',ffmpegPath};
  const provider={imageProvider:config.imageProvider,media,info:()=>({mode:'live'}),image:{model:'gpt-image-2',async upload(file){state.uploads.push(file);return 'https://cdn.invalid/'+id()+'.png';},async generate(input){state.posts.push(input);await input.onSubmitted?.('region-upstream-1');return {taskId:'region-upstream-1',imageBytes:generatedBytes};},async waitForTask(){state.queries++;throw new Error('cached local result must not poll');}}};
  const runner=()=>createCreativeTools({store,provider,dataDir,config});
  const input={tool:'image',prompt:'把选区改成蓝色玻璃',assetIds,settings:{ratio:'auto',format:'png',imageResolution:'1k'},regionEdit:{sourceId:assetIds[0],maskId:assetIds[1],guideId:assetIds[2]}};
  return {dataDir,get store(){return store;},ffmpegPath,media,state,config,provider,runner,input,assetIds,async restart(){await store.close();store=new Store(dataDir);await store.init();}};
}

test('真实RGBA遮罩合成：未涂抹像素逐字节保留，涂抹区替换，半透明边缘真实混合',async t=>{
  const f=await fixture(t), prepared=await prepareRegionImages({regionEdit:f.input.regionEdit,dataDir:f.dataDir,ffmpegPath:f.ffmpegPath});
  assert.equal(prepared.width,2);assert.equal(prepared.height,2); // Ignore falsified asset dimensions.
  const result=await compositeRegionImage({prepared,generated:{bytes:png(1,1,generatedPixels.subarray(0,4))},dataDir:f.dataDir,ffmpegPath:f.ffmpegPath});const path=join(f.dataDir,'result.png');await writeFile(path,result.bytes);const actual=await pixels(path,f.ffmpegPath);
  assert.deepEqual(actual.subarray(0,4),sourcePixels.subarray(0,4));assert.deepEqual(actual.subarray(12,16),sourcePixels.subarray(12,16));assert.deepEqual(actual.subarray(4,8),generatedPixels.subarray(4,8));
  for(let channel=0;channel<4;channel++)assert.equal(actual[8+channel],Math.round(sourcePixels[8+channel]*(127/255)+generatedPixels[8+channel]*(128/255)));
  await cleanupRegionImages(prepared,f.dataDir);
});

test('收费前预检：空遮罩、尺寸不符、伪PNG、超边长、缺图均拒绝且零上传零生成',async t=>{
  const f=await fixture(t), runner=f.runner();
  for(const bytes of [png(2,2,Buffer.alloc(16)),png(1,1,Buffer.from([0,0,0,255])),Buffer.from('not a real png'),png(4097,1,Buffer.alloc(4097*4,255))]){await writeFile(join(f.dataDir,'assets',f.assetIds[1]),bytes);await assert.rejects(runner.preflight(runner.validate(f.input)));}
  await unlink(join(f.dataDir,'assets',f.assetIds[1]));await assert.rejects(runner.preflight(runner.validate(f.input)));
  assert.equal(f.state.posts.length,0);assert.equal(f.state.uploads.length,0);
  assert.throws(()=>runner.validate({...f.input,regionEdit:{...f.input.regionEdit,composited:true}}),{code:'REGION_EDIT_INVALID'});
  assert.throws(()=>runner.validate({...f.input,regionEdit:{sourceId:f.assetIds[0],maskId:f.assetIds[1]}}),{code:'REGION_EDIT_INVALID'});
});

test('真实图片工作流：原图+标注+额外参考，rawmask不上传，保存合成PNG与服务端任务关联',async t=>{
  const f=await fixture(t,{toapis:true}), runner=f.runner(), task=runner.validate(f.input);f.store.creativeJobs.set(task.id,task);
  const output=await runner.execute(task);assert.equal(f.state.posts.length,1);assert.equal(f.state.uploads.length,3);assert.equal(f.state.posts[0].referenceUrls.length,3);assert.match(f.state.posts[0].prompt,/红色只指示/);assert.equal(f.state.posts[0].ratio,'1:1');
  assert.deepEqual(f.state.uploads.map(file=>file.name),['sourceName.png','guideName.png',f.assetIds[3]+'.png']);
  assert.deepEqual(output.metadata.regionEdit,{...f.input.regionEdit,composited:true});const asset=output.outputs[0];assert.equal(asset.taskId,task.id);assert.equal(asset.mime,'image/png');assert.equal(asset.width,2);assert.equal(asset.height,2);assert.ok(!f.assetIds.includes(asset.id));
  assert.deepEqual((await pixels(join(f.dataDir,'assets',asset.id),f.ffmpegPath)).subarray(0,4),sourcePixels.subarray(0,4));
  assert.ok(task.checkpoint.results['image:0:0'].localImageUrl);assert.equal(runner.recoveryInfo(task).requiresNewSubmissions,false);
});

test('合成写盘失败后持久化重启：复用原付费字节，恢复零POST零GET，不使用已变更原图',async t=>{
  const f=await fixture(t), runner=f.runner(), task=runner.validate(f.input);f.store.creativeJobs.set(task.id,task);
  const originalPersist=f.store.persist.bind(f.store);let interrupted=false;
  f.store.persist=async()=>{await originalPersist();if(!interrupted&&task.metadata?.regionEdit&&task.checkpoint.results?.['image:0:0']?.localImageUrl){interrupted=true;throw new Error('fixture local storage interruption before asset write');}};
  await assert.rejects(runner.execute(task),/fixture local storage interruption/);assert.equal(f.state.posts.length,1);assert.equal(task.outputs.length,0);
  f.store.persist=originalPersist;await f.restart();const persisted=f.store.creativeJobs.get(task.id);assert.ok(persisted.checkpoint.regionEditPrepared);await writeFile(join(f.dataDir,'assets',f.assetIds[0]),generatedBytes);
  const recovered=await f.runner().resume(persisted);assert.equal(f.state.posts.length,1);assert.equal(f.state.queries,0);assert.equal(recovered.outputs.length,1);
  assert.deepEqual((await pixels(join(f.dataDir,'assets',recovered.outputs[0].id),f.ffmpegPath)).subarray(0,4),sourcePixels.subarray(0,4));
  const changed=structuredClone(persisted);changed.regionEdit.sourceId=f.assetIds[3];assert.equal(f.runner().recoveryInfo(changed).code,'RECOVERY_INPUT_CHANGED');
});

test('真实FFmpeg合成失败仍持久保留付费原图，修复本地快照后恢复而不查询或重新生成',async t=>{
  const f=await fixture(t),runner=f.runner(),task=runner.validate(f.input);let maskSnapshot;
  await assert.rejects(runner.execute(task,{onProgress:async(value)=>{if(value===90){const path=join(f.dataDir,'outputs',task.checkpoint.regionEditPrepared.maskName);maskSnapshot=await readFile(path);await writeFile(path,Buffer.from('fixture damaged mask snapshot'));}}}),{code:'REGION_MEDIA_ERROR'});
  assert.equal(task.metadata?.regionEdit,undefined);assert.equal(task.outputs.length,0);assert.ok(task.checkpoint.results['image:0:0'].localImageUrl);assert.equal(f.state.posts.length,1);
  await writeFile(join(f.dataDir,'outputs',task.checkpoint.regionEditPrepared.maskName),maskSnapshot);const result=await f.runner().resume(task);assert.equal(result.outputs.length,1);assert.equal(result.metadata.regionEdit.composited,true);assert.equal(f.state.posts.length,1);assert.equal(f.state.queries,0);
});

test('无mask全图精修：真实I2I与可信wholeImage标识，session仅允许本会话附件或成功输出闭包',async t=>{
  const f=await fixture(t), sessionId=id(), runId=id(), record={id:sessionId,type:'agent-session',data:{runs:[{id:runId,assetIds:[f.assetIds[0]],steps:[]}]}};f.store.records.set(sessionId,record);
  const input={...f.input,assetIds:[f.assetIds[0]],regionEdit:{sourceId:f.assetIds[0],sessionId}}, task=f.runner().validate(input);f.store.creativeJobs.set(task.id,task);const output=await f.runner().execute(task);Object.assign(task,output,{status:'succeeded'});
  assert.deepEqual(output.metadata.regionEdit,{sourceId:f.assetIds[0],sessionId,composited:false,wholeImage:true});assert.equal(f.state.posts[0].referenceFiles.length,1);
  const next={sourceId:output.outputs[0].id,sessionId};assert.deepEqual(validateRegionEdit(next,{store:f.store,assetIds:[next.sourceId],tool:'image'}),next);
  const invalid={sourceId:f.assetIds[3],sessionId};assert.throws(()=>validateRegionEdit(invalid,{store:f.store,assetIds:[invalid.sourceId],tool:'image'}),{code:'REGION_SESSION_SOURCE_MISMATCH'});
  withOwner('bob',()=>assert.throws(()=>validateRegionEdit(input.regionEdit,{store:f.store,assetIds:input.assetIds,tool:'image'})));
  task.status='failed';assert.throws(()=>validateRegionEdit(next,{store:f.store,assetIds:[next.sourceId],tool:'image'}),{code:'REGION_SESSION_SOURCE_MISMATCH'});
});

test('精修未知提交永不盲重发；已知taskID只查询原任务，raw结果入缓存后只做本地合成',async t=>{
  const f=await fixture(t), runner=f.runner();f.provider.image.generate=async input=>{f.state.posts.push(input);throw new Error('connection lost after POST');};const unknown=runner.validate(f.input);await assert.rejects(runner.execute(unknown));assert.equal(runner.recoveryInfo(unknown).code,'AMBIGUOUS_UPSTREAM_SUBMISSION');await assert.rejects(runner.resume(unknown));assert.equal(f.state.posts.length,1);
  f.provider.image.generate=async input=>{f.state.posts.push(input);await input.onSubmitted('known-original-task');throw new Error('original poll disconnected');};const known=runner.validate(f.input);await assert.rejects(runner.execute(known));
  f.provider.image.waitForTask=async ({taskId})=>{f.state.queries++;assert.equal(taskId,'known-original-task');return {taskId,imageBytes:generatedBytes};};const done=await f.runner().resume(known);assert.equal(done.outputs.length,1);assert.equal(f.state.posts.length,2);assert.equal(f.state.queries,1);
});

test('HTTP精修报价实际预检、fingerprint绑定遮罩、owner隔离且不触发文字/图片POST',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-region-http-'));let posts=0;const app=await createApp({dataDir,providerMode:'live',providerConfig:{imageProvider:'toapis',imageBaseUrl:'https://region.invalid/v1/gpt-image-2',imageKey:'fixture-private-region-key',imageModel:'gpt-image-2',commerce:{billing:{enabled:true,prices:[{tool:'image',unit:'task',credits:2}]},redeemCodes:[{id:'region-test-credit',codeHash:createHash('sha256').update('region-test-card').digest('hex'),credits:10,days:30}]}},fetchImpl:async()=>{posts++;throw new Error('quote must never call upstream');},sessionConfig:{secret:'region-session-secret-at-least-32-characters',tokens:['alice','bob'].map(ownerId=>({ownerId,token:`region-${ownerId}-token-at-least-24-characters`}))}});const base='http://127.0.0.1:'+(await app.listen(0)).port;
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  const call=async(body,status=200,owner='alice')=>{const response=await fetch(base+'/api/creative/quote',{method:'POST',headers:{Authorization:`Bearer region-${owner}-token-at-least-24-characters`,'Content-Type':'application/json'},body:JSON.stringify(body)});const value=await response.json();assert.equal(response.status,status,JSON.stringify(value));return value;};
  const ids=[];for(const bytes of [sourceBytes,maskBytes,guideBytes]){const form=new FormData();form.append('kind','product');form.append('file',new Blob([bytes],{type:'image/png'}),'fixture.png');const response=await fetch(base+'/api/assets',{method:'POST',headers:{Authorization:'Bearer region-alice-token-at-least-24-characters'},body:form});assert.equal(response.status,201);ids.push((await response.json()).id);}
  const input={tool:'image',prompt:'蓝色玻璃',assetIds:ids,settings:{ratio:'auto',format:'png',imageResolution:'1k'},regionEdit:{sourceId:ids[0],maskId:ids[1],guideId:ids[2]}};
  const quote=await call(input);assert.equal(quote.chargeable,true);assert.equal(quote.credits,2);assert.equal(posts,0);await call(input,400,'bob');
  const whole=await call({...input,regionEdit:{sourceId:ids[0]}});assert.notEqual(quote.fingerprint,whole.fingerprint);
  const wrong=await fetch(base+'/api/creative/jobs',{method:'POST',headers:{Authorization:'Bearer region-alice-token-at-least-24-characters','Content-Type':'application/json'},body:JSON.stringify({...input,quoteFingerprint:whole.fingerprint})});assert.equal(wrong.status,409);assert.equal((await wrong.json()).code,'CREDIT_QUOTE_CHANGED');assert.equal(app.store.maps.creativeJobs.size,0);assert.equal(posts,0);
  await writeFile(join(dataDir,'assets',ids[1]),png(2,2,Buffer.alloc(16)));await call(input,400);assert.equal(posts,0);
});

test('真实Agent HTTP成功生图→精修报价：使用实际task/step结构认证会话产物，其他会话不可借用',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-region-agent-')), calls=[];
  const plan={summary:'创建一张图片',steps:[{id:'picture',title:'生成杯子图',tool:'image',prompt:'白色背景的杯子',assetIds:[],dependsOn:[],settings:{modelId:'toapis-image',ratio:'1:1',imageResolution:'1k'}}]};
  const fetchImpl=async(address,options={})=>{const url=new URL(String(address));calls.push({host:url.hostname,path:url.pathname,method:options.method||'GET'});if(url.hostname==='api.deepseek.com'&&url.pathname==='/chat/completions')return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(plan)},finish_reason:'stop'}]}));if(url.hostname==='region.invalid'&&url.pathname.endsWith('/images/generations')&&options.method==='POST')return new Response(JSON.stringify({id:'agent-real-image-task',status:'completed',url:'https://cdn.invalid/result.png'}));if(url.hostname==='cdn.invalid')return new Response(generatedBytes,{headers:{'Content-Type':'image/png'}});assert.fail('Unexpected fake upstream route '+url.hostname+url.pathname);};
  const app=await createApp({dataDir,providerMode:'live',providerConfig:{textBaseUrl:'https://api.deepseek.com',textKey:'fixture-text-private',textModel:'deepseek-flash',imageProvider:'toapis',imageBaseUrl:'https://region.invalid/v1/gpt-image-2',imageKey:'fixture-image-private',imageModel:'gpt-image-2'},fetchImpl}),base='http://127.0.0.1:'+(await app.listen(0)).port;
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  const request=async(path,{method='GET',body,status=200}={})=>{const response=await fetch(base+'/api'+path,{method,headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const value=await response.json();assert.equal(response.status,status,JSON.stringify(value));return value;};
  const created=await request('/agent/sessions',{method:'POST',body:{prompt:'创建一个杯子图',approvalMode:'auto',approvalScope:'tools'},status:201});let session;
  for(let attempt=0;attempt<300;attempt++){session=await request('/agent/sessions/'+created.id);if(['succeeded','failed'].includes(session.runs[0].status))break;await delay(20);}
  assert.equal(session.runs[0].status,'succeeded',session.runs[0].error);const run=session.runs[0],step=run.steps[0];assert.equal(step.status,undefined);assert.equal(step.task.status,'succeeded');const sourceId=step.task.outputs[0].id;
  const input={tool:'image',prompt:'精修杯子材质',assetIds:[sourceId],settings:{ratio:'auto',format:'png',imageResolution:'1k'},regionEdit:{sourceId,sessionId:session.id}};
  const before=calls.length;await request('/creative/quote',{method:'POST',body:input});assert.equal(calls.length,before);
  const unrelated=await request('/agent/sessions',{method:'POST',body:{prompt:'另一个会话'},status:201});const failure=await request('/creative/quote',{method:'POST',body:{...input,regionEdit:{sourceId,sessionId:unrelated.id}},status:409});assert.equal(failure.code,'REGION_SESSION_SOURCE_MISMATCH');assert.equal(calls.length,before);
});
