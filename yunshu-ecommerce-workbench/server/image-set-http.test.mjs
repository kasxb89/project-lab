import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { IMAGE_SET_MODULES } from './creative-tools.mjs';
import { findFfmpeg } from './providers/media-files.mjs';

const run=promisify(execFile),json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});

test('套图单张修改完整HTTP：真实UI结构、原图第一参考、一次额度回退、新旧结果与重启历史保留',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-image-set-edit-http-')),ffmpeg=await findFfmpeg();let app;
  t.after(async()=>{await app?.close();await rm(dataDir,{recursive:true,force:true});});
  const colors=['green','red','orange','blue'];
  const pictures=await Promise.all(colors.map(async color=>{const file=join(dataDir,color+'.png');await run(ffmpeg,['-v','error','-y','-f','lavfi','-i',`color=c=${color}:s=96x128`,'-frames:v','1','-c:v','png','-f','image2',file]);return readFile(file);}));
  const state={primary:0,uploads:[],creates:[],polls:[],downloads:[]};
  const fetchImpl=async(address,options={})=>{
    const url=new URL(String(address));options.signal?.throwIfAborted();
    if(url.hostname==='primary.invalid'){
      assert.equal(options.method,'POST');assert(['\/v1/images/generations','/v1/images/edits'].includes(url.pathname));assert.equal(new Headers(options.headers).get('Authorization'),'Bearer controlled-primary-key');
      state.primary++;return json({error:{code:'insufficient_balance',message:'controlled quota rejection'}},402);
    }
    if(url.hostname==='secondary.invalid'){
      assert.equal(new Headers(options.headers).get('Authorization'),'Bearer controlled-secondary-key');
      if(url.pathname==='/v1/uploads/images'&&options.method==='POST'){
        const file=options.body.get('file');const item={name:file.name,bytes:Buffer.from(await file.arrayBuffer()),url:'https://uploads.invalid/ref-'+(state.uploads.length+1)+'.png'};state.uploads.push(item);return json({success:true,data:{url:item.url}});
      }
      if(url.pathname==='/v1/images/generations'&&options.method==='POST'){state.creates.push(JSON.parse(options.body));return json({id:'image-'+state.creates.length,status:'queued'});}
      const match=/^\/v1\/images\/generations\/(image-\d+)$/.exec(url.pathname);
      if(match&&(!options.method||options.method==='GET')){state.polls.push(match[1]);return json({id:match[1],status:'completed',result:{data:[{url:'https://results.invalid/'+match[1]+'.png'}]}});}
      assert.fail('Unexpected controlled secondary request');
    }
    if(url.hostname==='results.invalid'){
      assert(!options.method||options.method==='GET');state.downloads.push(url.pathname);const index=Number(url.pathname.match(/^\/image-(\d+)\.png$/)?.[1]);assert(index>=1&&index<=3);return new Response(pictures[index],{headers:{'Content-Type':'image/png'}});
    }
    assert.fail('All upstream requests must stay inside controlled fixtures');
  };
  const settings={dataDir,providerMode:'live',providerConfig:{imageProvider:'poryf',imageBaseUrl:'https://primary.invalid/v1',imageKey:'controlled-primary-key',imageModel:'gpt-image-2',imageFallbackBaseUrl:'https://secondary.invalid/v1',imageFallbackKey:'controlled-secondary-key',imageFallbackModel:'gpt-image-2',ffmpegPath:ffmpeg,pollMs:1,timeoutMs:3000},fetchImpl};
  app=await createApp(settings);let address=await app.listen(0),base='http://127.0.0.1:'+address.port;
  const call=async(path,{method='GET',body,status=200}={})=>{const response=await fetch(base+path,{method,headers:body===undefined?undefined:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const result=await response.json();assert.equal(response.status,status,JSON.stringify(result));return result;};
  const wait=async id=>{for(let i=0;i<300;i++){const task=await call('/api/creative/jobs/'+id);if(!['queued','running'].includes(task.status))return task;await delay(10);}assert.fail('Controlled image task did not finish');};
  const form=new FormData();form.set('file',new Blob([pictures[0]],{type:'image/png'}),'真实商品.png');form.set('kind','product');form.set('metadata',JSON.stringify({width:96,height:128}));
  const upload=await fetch(base+'/api/assets',{method:'POST',body:form});assert.equal(upload.status,201);const product=await upload.json();
  const plan={productName:'测试商品',productDescription:'绿色参考商品，所有包装文字依实物',sellingPoints:['待确认：真实卖点'],audience:'电商消费者',visualStyle:'柔和自然光与统一配色',identityConstraints:'保持商品包装、形状和文字',modules:IMAGE_SET_MODULES.map(name=>({name,prompt:'依照此模块组织构图，保持真实商品'}))};
  const input={tool:'image-set',prompt:'使用已确认的实物事实',assetIds:[product.id],assetRoles:{[product.id]:'product'},settings:{ratio:'3:4',resolution:'1K',imageResolution:'1k',format:'png',language:'中文',quality:'high'},skill:'',modules:IMAGE_SET_MODULES.map((name,index)=>({name,count:index<2?1:0})),imagePlan:plan,planConfirmed:true};
  await call('/api/creative/jobs',{method:'POST',body:{...input,planConfirmed:false},status:400});assert.equal(state.creates.length,0);
  const original=await call('/api/creative/jobs',{method:'POST',body:input,status:202});const initial=await wait(original.id);assert.equal(initial.status,'succeeded',initial.error);assert.equal(initial.outputs.length,2);assert.equal(state.creates.length,2);assert.equal(state.primary,2);assert.equal(initial.metadata.imageProvider,'toapis');
  const source=initial.outputs.find(asset=>asset.moduleIndex===1&&asset.itemIndex===0);assert(source);const unchanged=initial.outputs.find(asset=>asset.moduleIndex===0);assert(unchanged);
  assert.deepEqual(await readFile(join(dataDir,'assets',source.id)),pictures[2]);
  // Matches CreationWorkspace.redo exactly: keep the previous confirmed plan,
  // counts and inputs, then identify one existing output and its edit instruction.
  const edit={tool:'image-set',prompt:initial.prompt,assetIds:[...initial.assetIds],assetRoles:{...initial.assetRoles},settings:{...initial.settings},skill:'',modules:structuredClone(initial.modules),moduleIndex:source.moduleIndex,itemIndex:source.itemIndex,imagePlan:initial.imagePlan||initial.metadata.imagePlan,planConfirmed:true,sourceImageId:source.id,editInstruction:'只把背景改成海蓝色，保留商品、构图和包装文字'};
  await call('/api/creative/jobs',{method:'POST',body:{...edit,editInstruction:' '},status:400});assert.equal(state.creates.length,2);assert.equal((await call('/api/creative/jobs')).length,1);
  const uploadStart=state.uploads.length;
  const edited=await call('/api/creative/jobs',{method:'POST',body:edit,status:202});const result=await wait(edited.id);assert.equal(result.status,'succeeded',result.error);assert.equal(result.outputs.length,1);assert.equal(state.creates.length,3);assert.equal(state.primary,3);
  assert.equal(result.moduleIndex,1);assert.equal(result.itemIndex,0);assert.equal(result.sourceImageId,source.id);assert.equal(result.editInstruction,edit.editInstruction);assert.deepEqual(result.imagePlan,initial.imagePlan);assert.equal(result.planConfirmed,true);assert.deepEqual(result.assetRoles,input.assetRoles);
  const request=state.creates[2];assert.match(request.prompt,/编辑模式/);assert(request.prompt.includes(edit.editInstruction));assert.match(request.prompt,/仅修改用户要求的部分/);assert(request.prompt.includes(plan.identityConstraints));
  const sourceUpload=state.uploads[uploadStart],productUpload=state.uploads[uploadStart+1];assert.equal(sourceUpload.name,source.id+'.png');assert.equal(productUpload.name,product.id+'.png');assert.equal(state.uploads.length-uploadStart,2);assert.deepEqual(request.reference_images,[sourceUpload.url,productUpload.url]);
  assert.equal(result.checkpoint.taskIds['image:1:0'],'toapis_image-3');assert.equal(result.checkpoint.imageProviders['image:1:0'],'toapis');assert.equal(result.metadata.imageProvider,'toapis');
  const output=result.outputs[0];assert.equal(output.moduleIndex,1);assert.equal(output.itemIndex,0);assert.notEqual(output.id,source.id);assert.equal(output.taskId,result.id);assert.deepEqual(await readFile(join(dataDir,'assets',output.id)),pictures[3]);
  assert.deepEqual(await readFile(join(dataDir,'assets',source.id)),pictures[2]);assert.deepEqual(await readFile(join(dataDir,'assets',unchanged.id)),pictures[1]);
  await app.close();app=await createApp(settings);address=await app.listen(0);base='http://127.0.0.1:'+address.port;
  const history=await call('/api/creative/jobs');assert.equal(history.length,2);const saved=history.find(task=>task.id===result.id);assert.equal(saved.sourceImageId,source.id);assert.equal(saved.editInstruction,edit.editInstruction);assert.equal(saved.outputs[0].id,output.id);assert.equal(history.find(task=>task.id===original.id).outputs.length,2);
  const file=await fetch(base+saved.outputs[0].url);assert.equal(file.status,200);assert.deepEqual(Buffer.from(await file.arrayBuffer()),pictures[3]);assert.equal(state.creates.length,3);assert.equal(state.primary,3);
});
