import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';

// This file tests HTTP orchestration, not model quality or FFmpeg. Media bytes
// and all model calls are injected; no real remote POST is possible.
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=','base64');
const mp4=Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypisom'),Buffer.alloc(180,1)]);
const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
async function eventually(check){for(let index=0;index<300;index++){const value=await check();if(value)return value;await delay(10);}assert.fail('HTTP staged任务未在测试期限内完成');}
async function setup(t,knobs={}){
  const dataDir=await mkdtemp(join(tmpdir(),'reframe-staged-http-'));
  const state={imageCreates:[],imagePolls:[],videoCreates:[],videoPolls:[],references:[],normalizations:[],compositions:[],releases:[]};
  const fetchImpl=async(address,request={})=>{
    const url=new URL(String(address)),method=request.method||'GET';request.signal?.throwIfAborted();
    assert(['image.invalid','video.invalid'].includes(url.hostname),'所有远端请求必须被假上游拦截');
    assert.equal(new Headers(request.headers).get('Authorization'),`Bearer ${url.hostname==='image.invalid'?'fake-image-key':'fake-video-key'}`);
    if(url.hostname==='image.invalid'&&url.pathname==='/v1/uploads/images'&&method==='POST')return json({success:true,data:{url:`https://uploads.invalid/${request.body.get('file').name}`}});
    if(url.hostname==='image.invalid'&&url.pathname==='/v1/images/generations'&&method==='POST'){
      state.imageCreates.push(JSON.parse(request.body));if(knobs.ambiguousImage)throw new Error('已接受图片但响应丢失（测试）');return json({id:`image-${state.imageCreates.length}`,status:'queued'});
    }
    const image=/^\/v1\/images\/generations\/(image-\d+)$/.exec(url.pathname);
    if(image&&method==='GET'){
      state.imagePolls.push(image[1]);if(knobs.failImagePollOnce){knobs.failImagePollOnce=false;throw new Error('图片查询连接中断（测试）');}
      const result=json({id:image[1],status:'completed',result:{data:[{url:`https://results.invalid/${image[1]}.png`}]}});
      if(knobs.holdImage===image[1])return new Promise(resolve=>state.releases.push(()=>resolve(result)));
      return result;
    }
    if(url.hostname==='video.invalid'&&url.pathname==='/api/minimax/v1/files/upload'&&method==='POST')return json({base_resp:{status_code:0},file:{file_id:crypto.randomUUID()}});
    if(url.hostname==='video.invalid'&&url.pathname==='/api/minimax/v2/video_generation'&&method==='POST'){
      state.videoCreates.push(JSON.parse(request.body));if(knobs.ambiguousVideo)throw new Error('已接受视频但响应丢失（测试）');return json({base_resp:{status_code:0},task_id:`video-${state.videoCreates.length}`});
    }
    const video=/^\/api\/minimax\/v2\/query\/video_generation\/(video-\d+)$/.exec(url.pathname);
    if(video&&method==='GET'){state.videoPolls.push(video[1]);return json({task:{status:'completed',content:{url:`https://results.invalid/${video[1]}.mp4`}}});}
    assert.fail(`未实现的假上游请求 ${method} ${url.pathname}`);
  };
  const output=async kind=>{const name=`${crypto.randomUUID()}.${kind==='image'?'png':'mp4'}`,bytes=kind==='image'?png:mp4;await writeFile(join(dataDir,'outputs',name),bytes);return{name,bytes,mime:kind==='image'?'image/png':'video/mp4',url:`/api/outputs/${name}`};};
  const cached=async(url,kind,signal)=>{signal?.throwIfAborted();assert.match(url,kind==='image'?/^\/api\/outputs\/[a-f0-9-]{36}\.png$/:/^\/api\/outputs\/[a-f0-9-]{36}\.mp4$/);return{bytes:await readFile(join(dataDir,'outputs',url.split('/').at(-1))),name:url.split('/').at(-1),mime:kind==='image'?'image/png':'video/mp4',url};};
  const mediaFiles={
    async ready(signal){signal?.throwIfAborted();await mkdir(join(dataDir,'outputs'),{recursive:true});},
    async duration(){return 20;},
    async image(asset,signal){signal?.throwIfAborted();return{name:`${asset.id}.png`,bytes:await readFile(join(dataDir,'assets',asset.id)),mime:'image/png'};},
    async referenceClip(asset,range,signal){signal?.throwIfAborted();state.references.push(range);return{name:`${asset.id}.mp4`,bytes:mp4,mime:'video/mp4',duration:range.end-range.start};},
    async download(address,kind,signal){signal?.throwIfAborted();assert.equal(new URL(address).hostname,'results.invalid');return output(kind);},
    readImageOutput:(url,signal)=>cached(url,'image',signal),readVideoOutput:(url,signal)=>cached(url,'video',signal),
    async normalizeClip(raw,settings,signal){signal?.throwIfAborted();state.normalizations.push(settings);return output('video');},
    async composeClips(clips,settings,signal){signal?.throwIfAborted();for(const clip of clips)await cached(clip.url,'video',signal);state.compositions.push({clips,settings});return output('video');},
  };
  let config={imageProvider:'toapis',imageKey:'fake-image-key',videoKey:'fake-video-key',imageBaseUrl:'https://image.invalid/v1',videoBaseUrl:'https://video.invalid/api/minimax',pollMs:1,timeoutMs:1500,...knobs.config};
  const makeApp=()=>createApp({dataDir,providerMode:'live',providerConfig:config,fetchImpl,mediaFiles});
  let app=await makeApp(),address=await app.listen(0),base=`http://127.0.0.1:${address.port}`;
  t.after(async()=>{state.releases.forEach(release=>release());await app.close();await rm(dataDir,{recursive:true,force:true});});
  const call=async(path,{method='GET',body,status=200}={})=>{const response=await fetch(base+'/api'+path,{method,headers:body!==undefined?{'Content-Type':'application/json'}:undefined,body:body!==undefined?JSON.stringify(body):undefined});const value=await response.json();assert.equal(response.status,status,`${method} ${path}: ${JSON.stringify(value)}`);return value;};
  const upload=async(kind,name)=>{const bytes=kind==='reference'?mp4:png,mime=kind==='reference'?'video/mp4':'image/png',form=new FormData();form.append('file',new Blob([bytes],{type:mime}),name);form.append('kind',kind);form.append('metadata',JSON.stringify(kind==='reference'?{duration:20}:{}));const response=await fetch(base+'/api/assets',{method:'POST',body:form});assert.equal(response.status,201);return response.json();};
  const wait=id=>eventually(async()=>{const job=await call(`/jobs/${id}`);return['queued','running'].includes(job.status)?undefined:job;});
  const reference=await upload('reference','source.mp4'),first=await upload('product','first.png'),second=await upload('product','second.png'),frameA=await upload('frame','frame-a.png'),frameB=await upload('frame','frame-b.png');
  const project=await call('/projects',{method:'POST',body:{referenceId:reference.id,assetIds:[first.id,second.id],frameIds:[frameA.id,frameB.id],settings:{duration:4,audio:false,ratio:'1:1',resolution:'480p'}},status:201});
  const ready={analysis:{summary:'用户提供的受控人工分镜',notes:[],scenes:[frameA,frameB].map((frame,index)=>({id:crypto.randomUUID(),title:`人工镜头${index+1}`,frameId:frame.id,start:index*2,end:(index+1)*2,sourceStart:index*10,sourceEnd:(index+1)*10,description:'人工确认的商品画面',camera:'缓慢推镜',dialogue:'',replacementPrompt:'使用所选商品素材',assetIds:[index===0?first.id:second.id]}))}};
  app.store.projects.get(project.id).analysis={...structuredClone(ready.analysis),mode:'manual'};await app.store.persist();
  await call(`/projects/${project.id}`,{method:'PATCH',body:{analysis:ready.analysis}});
  return{state,project,call,wait,get base(){return base;},knobs,first,second,async generate(phase,sceneId){const job=await call(`/projects/${project.id}/generate`,{method:'POST',body:{phase,...(sceneId?{sceneId}:{})},status:202});return wait(job.id);},async restart(overrides={}){await app.close();config={...config,...overrides};app=await makeApp();address=await app.listen(0);base=`http://127.0.0.1:${address.port}`;}};
}

test('staged HTTP：images仅图片密钥、videos仅视频密钥、compose无密钥，产物/清单持久化',async t=>{
  const env=await setup(t,{config:{videoKey:undefined}}),path=`/projects/${env.project.id}`;
  await env.call(path+'/generate',{method:'POST',body:{phase:'videos'},status:503});await env.call(path+'/generate',{method:'POST',body:{phase:'all'},status:503});
  const images=await env.generate('images');assert.equal(images.status,'succeeded',images.error);assert.equal(env.state.imageCreates.length,2);assert.equal(env.state.videoCreates.length,0);assert.equal(images.result,undefined);
  let project=await env.call(path);assert.equal(project.status,'review');assert.equal(Object.keys(project.sceneOutputs).length,2);
  await env.restart({imageKey:undefined,videoKey:'fake-video-key'});await env.call(path+'/generate',{method:'POST',body:{phase:'images'},status:503});
  const videos=await env.generate('videos');assert.equal(videos.status,'succeeded',videos.error);assert.equal(env.state.imageCreates.length,2);assert.equal(env.state.videoCreates.length,2);assert.equal(videos.result,undefined);
  assert.deepEqual(env.state.videoCreates.map(request=>request.duration),[4,4]);assert.deepEqual(env.state.normalizations.map(settings=>settings.duration),[2,2]);assert.deepEqual(env.state.references,[{start:0,end:10},{start:10,end:20}]);
  await env.restart({videoKey:undefined});const result=await env.generate('compose');assert.equal(result.status,'succeeded',result.error);assert.equal(result.operation.phase,'compose');assert.equal(result.result.mode,'live');assert.equal(env.state.compositions.length,1);
  assert.equal(env.state.imageCreates.length,2);assert.equal(env.state.videoCreates.length,2);
  const response=await fetch(env.base+result.manifestUrl);assert.equal(response.status,200);const manifest=await response.json();assert.equal(manifest.workflow,'staged');assert.equal(manifest.storyboard.length,2);assert.equal(manifest.postProcessing.sequentialConcat,true);
  await env.restart();project=await env.call(path);assert.equal(project.status,'completed');assert.equal(project.result.videoUrl,result.result.videoUrl);assert.equal((await env.call(`/jobs/${result.id}`)).operation.phase,'compose');
});

test('staged HTTP：阶段及sceneId合法验证，videos/compose不能补生图片，错误请求零创建',async t=>{
  const env=await setup(t),path=`/projects/${env.project.id}`,project=await env.call(path),scene=project.analysis.scenes[0];
  for(const body of [{phase:''},{sceneId:scene.id},{phase:'invalid'},{phase:'images',sceneId:'unknown'},{phase:'images',sceneId:7},{phase:'all',sceneId:scene.id},{phase:'compose',sceneId:scene.id}])await env.call(path+'/generate',{method:'POST',body,status:400});
  await env.call(path+'/generate',{method:'POST',body:{phase:'videos'},status:400});await env.call(path+'/generate',{method:'POST',body:{phase:'compose'},status:400});assert.equal(env.state.imageCreates.length,0);assert.equal(env.state.videoCreates.length,0);
  const image=await env.generate('images',scene.id);assert.equal(image.status,'succeeded',image.error);assert.equal(env.state.imageCreates.length,1);assert.deepEqual(Object.keys((await env.call(path)).sceneOutputs),[scene.id]);
  const video=await env.generate('videos',scene.id);assert.equal(video.status,'succeeded',video.error);assert.equal(env.state.videoCreates.length,1);await env.call(path+'/generate',{method:'POST',body:{phase:'compose'},status:400});
  const invalid=structuredClone(project.analysis);invalid.scenes[0].assetIds=[crypto.randomUUID()];await env.call(path,{method:'PATCH',body:{analysis:invalid},status:400});
  invalid.scenes[0].assetIds=[env.first.id];invalid.scenes[0].sourceStart=19;invalid.scenes[0].sourceEnd=21;await env.call(path,{method:'PATCH',body:{analysis:invalid},status:400});
});

test('staged HTTP：单镜强重生清旧成片，编辑仅淘汰对应镜头，标题改动保留产物',async t=>{
  const env=await setup(t),path=`/projects/${env.project.id}`;assert.equal((await env.generate('all')).status,'succeeded');
  let project=await env.call(path),[sceneA,sceneB]=project.analysis.scenes;const originalB=structuredClone(project.sceneOutputs[sceneB.id]);
  project=await env.call(path,{method:'PATCH',body:{title:'只改名称'}});assert.ok(project.result);assert.equal(Object.keys(project.sceneOutputs).length,2);
  assert.equal((await env.generate('images',sceneA.id)).status,'succeeded');project=await env.call(path);assert.equal(project.result,undefined);assert.equal(project.sceneOutputs[sceneA.id].videoUrl,undefined);assert.deepEqual(project.sceneOutputs[sceneB.id],originalB);
  await env.generate('videos',sceneA.id);await env.generate('compose');project=await env.call(path);project.analysis.scenes[0].replacementPrompt='现在改为深绿色包装';
  project=await env.call(path,{method:'PATCH',body:{analysis:project.analysis}});assert.equal(project.result,undefined);assert.deepEqual(Object.keys(project.sceneOutputs),[sceneB.id]);
  await env.call(path+'/generate',{method:'POST',body:{phase:'videos',sceneId:sceneA.id},status:400});await env.generate('images',sceneA.id);assert.equal((await env.call(path)).sceneOutputs[sceneA.id].videoUrl,undefined);
  project=await env.call(path,{method:'PATCH',body:{instruction:'更换全局要求'}});assert.deepEqual(project.sceneOutputs,{});
});

test('staged HTTP：图片未知提交持久化，跨重启resume409且无重复POST',async t=>{
  const env=await setup(t,{ambiguousImage:true}),path=`/projects/${env.project.id}`,scene=(await env.call(path)).analysis.scenes[0];
  const failed=await env.generate('images',scene.id);assert.equal(failed.status,'failed');assert.deepEqual(failed.checkpoint.staged.imagePending,[scene.id]);assert.equal(env.state.imageCreates.length,1);
  await env.restart();const rejected=await env.call(`/jobs/${failed.id}/resume`,{method:'POST',status:409});assert.equal(rejected.code,'AMBIGUOUS_UPSTREAM_SUBMISSION');assert.equal(env.state.imageCreates.length,1);
  const quoteRejected=await env.call(`/jobs/${failed.id}/quote`,{method:'POST',body:{action:'resume'},status:409});assert.equal(quoteRejected.code,'AMBIGUOUS_UPSTREAM_SUBMISSION');assert.equal(env.state.imageCreates.length,1);
});

test('staged HTTP：视频未知提交resume409，已有图片保留且不会偷重新生图',async t=>{
  const env=await setup(t,{ambiguousVideo:true}),path=`/projects/${env.project.id}`;await env.generate('images');const project=await env.call(path),scene=project.analysis.scenes[0];
  const failed=await env.generate('videos',scene.id);assert.equal(failed.status,'failed');assert.deepEqual(failed.checkpoint.staged.videoPending,[scene.id]);assert.equal(env.state.videoCreates.length,1);
  const rejected=await env.call(`/jobs/${failed.id}/resume`,{method:'POST',status:409});assert.equal(rejected.code,'AMBIGUOUS_UPSTREAM_SUBMISSION');assert.equal(env.state.imageCreates.length,2);assert.equal(env.state.videoCreates.length,1);assert.equal(Object.keys((await env.call(path)).sceneOutputs).length,2);
});

test('staged HTTP：确认taskId后中断可恢复，修改快照先409，恢复原值后只查询原任务',async t=>{
  const env=await setup(t,{failImagePollOnce:true}),path=`/projects/${env.project.id}`,project=await env.call(path),scene=project.analysis.scenes[0];
  const failed=await env.generate('images',scene.id);assert.equal(failed.status,'failed');assert.equal(failed.checkpoint.staged.imageTasks[scene.id],'image-1');
  await env.call(path,{method:'PATCH',body:{instruction:'变更'}});const stale=await env.call(`/jobs/${failed.id}/resume`,{method:'POST',status:409});assert.equal(stale.code,'STALE_GENERATION_SNAPSHOT');
  await env.call(path,{method:'PATCH',body:{instruction:project.instruction}});await env.restart();
  const quote=await env.call(`/jobs/${failed.id}/quote`,{method:'POST',body:{action:'resume'}});assert.equal(quote.requiresNewSubmissions,false);
  const continued=await env.call(`/jobs/${failed.id}/resume`,{method:'POST',body:{quoteFingerprint:quote.fingerprint,confirmationFingerprint:quote.confirmationFingerprint,allowNewSubmissions:false},status:202});assert.equal(continued.id,failed.id);const succeeded=await env.wait(failed.id);assert.equal(succeeded.status,'succeeded',succeeded.error);assert.equal(env.state.imageCreates.length,1);assert.deepEqual(env.state.imagePolls,['image-1','image-1']);
});

test('staged HTTP：执行中编辑第二镜，第一镜增量保留而过期第二镜仅存任务历史',async t=>{
  const env=await setup(t,{holdImage:'image-2'}),path=`/projects/${env.project.id}`;
  const job=await env.call(path+'/generate',{method:'POST',body:{phase:'images'},status:202});await eventually(()=>env.state.releases.length);
  let project=await env.call(path),[sceneA,sceneB]=project.analysis.scenes;
  // Holding B no longer implies A has finished: the two are now independent
  // parallel workers. Wait for A's actual persisted receipt before editing B.
  await eventually(async()=>{project=await env.call(path);return project.sceneOutputs[sceneA.id]?.imageUrl;});
  assert.ok(project.sceneOutputs[sceneA.id]?.imageUrl);project.analysis.scenes[1].replacementPrompt='等待期间编辑第二镜';
  await env.call(path,{method:'PATCH',body:{analysis:project.analysis}});env.state.releases.forEach(release=>release());const completed=await env.wait(job.id);assert.equal(completed.status,'succeeded',completed.error);
  project=await env.call(path);assert.ok(project.sceneOutputs[sceneA.id]?.imageUrl);assert.equal(project.sceneOutputs[sceneB.id],undefined);assert.ok(completed.sceneOutputs[sceneB.id].imageUrl);assert.match(completed.stage,/历史/);
});
