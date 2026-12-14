import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, copyFile, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createApp } from './app.mjs';
import { createCreativeTools } from './creative-tools.mjs';
import { MediaFiles, findFfmpeg } from './providers/media-files.mjs';
import { copyVideoFile, inspectVideoFile, MAX_VIDEO_SEGMENT_BYTES } from './streamed-video.mjs';

const run=promisify(execFile),mp4=Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypisom'),Buffer.alloc(24)]);
async function fixture(t,knobs={}) {
  const dataDir=await mkdtemp(join(tmpdir(),'h3-long-')),created=[],queries=[],compositions=[],tags=new Map();let active=0,maximum=0;
  const file=async tag=>{const name=crypto.randomUUID()+'.mp4';await mkdir(join(dataDir,'outputs'),{recursive:true});await writeFile(join(dataDir,'outputs',name),mp4);tags.set(name,tag);return{name,url:'/api/outputs/'+name};};
  const media={ready:async()=>{},download:async url=>file(Number(new URL(url).pathname.match(/part-(\d+)/)?.[1])),normalizeClip:async(output,settings)=>{if(knobs.failNormalizeAt===tags.get(output.name)){delete knobs.failNormalizeAt;throw new Error('受控片段转码中断');}return{...output,duration:settings.duration};},composeClips:async(clips,settings)=>{compositions.push(clips.map(clip=>({tag:tags.get(clip.name),start:clip.start,end:clip.end,duration:clip.duration})));return{...await file('final'),duration:settings.duration};}};
  const fetchImpl=async(address,options={})=>{
    const url=new URL(String(address));assert.equal(url.hostname,'h3.invalid');
    if(options.method==='POST'){
      assert.equal(url.pathname,'/v2/video_generation');created.push(JSON.parse(options.body));const index=created.length;maximum=Math.max(maximum,++active);
      if(knobs.unknownAt===index){active--;throw new TypeError('受控未知提交');}
      return Response.json({task_id:'part-'+index});
    }
    const id=url.pathname.split('/').at(-1);queries.push(id);await delay((17-Number(id.split('-')[1]))%17*2);active=Math.max(0,active-1);
    return Response.json({task:{status:'Success',content:{url:'https://media.invalid/'+id+'.mp4'}}});
  };
  const app=await createApp({dataDir,providerMode:'live',providerConfig:{videoBaseUrl:'https://h3.invalid',videoKey:'synthetic-h3',videoModel:'MiniMax-H3',pollMs:0,timeoutMs:2000},fetchImpl,mediaFiles:media});
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});const{port}=await app.listen(0),base='http://127.0.0.1:'+port;
  const call=async(path,body)=>{const response=await fetch(base+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return{status:response.status,value:await response.json()};};
  const wait=async id=>{for(let n=0;n<500;n++){const task=(await call('/api/creative/jobs/'+id)).value;if(!['queued','running'].includes(task.status))return task;await delay(5);}throw new Error('受控任务未完成');};
  const create=async(duration=240,resolution='2K')=>call('/api/creative/jobs',{tool:'video',prompt:'保持白杯一致，四分钟分段广告',assetIds:[],settings:{modelId:'minimax-h3',ratio:'1:1',resolution,duration,audio:false}});
  return{dataDir,created,queries,compositions,call,wait,create,get maximum(){return maximum;}};
}

test('真实App受控H3：240秒2K由16段15秒并行产生，乱序完成按时间轴拼接',async t=>{
  const env=await fixture(t),response=await env.create();assert.equal(response.status,202);const task=await env.wait(response.value.id);
  assert.equal(task.status,'succeeded',task.error);assert.equal(env.created.length,16);assert.equal(env.maximum,16);assert(env.created.every(input=>input.duration===15));
  assert.equal(task.outputs[0].outputRole,'final');assert.equal(task.outputs[0].duration,240);assert.equal(task.metadata.segmentCount,16);
  assert.deepEqual(env.compositions[0].map(clip=>clip.tag),Array.from({length:16},(_,i)=>i+1));
  assert.deepEqual(env.compositions[0].map(clip=>[clip.start,clip.end]),Array.from({length:16},(_,i)=>[i*15,(i+1)*15]));
  assert.deepEqual(task.metadata.segmentOutputIds,task.outputs.slice(1).map(asset=>asset.id));
  assert.equal((await env.create(241)).status,400);
});
test('H3低分辨率240秒按30秒单次能力分8段，16是并发上限而非硬凑段数',async t=>{
  const env=await fixture(t),response=await env.create(240,'1080p'),task=await env.wait(response.value.id);
  assert.equal(task.status,'succeeded',task.error);assert.equal(env.created.length,8);assert.equal(env.maximum,8);assert(env.created.every(input=>input.duration===30));
});
test('并发部分本地保存失败：保留全部已接受ID，恢复只查询原任务不重发16次生成',async t=>{
  const env=await fixture(t,{failNormalizeAt:7}),response=await env.create(),failed=await env.wait(response.value.id);
  assert.equal(failed.status,'failed');assert.equal(env.created.length,16);assert.equal(failed.recovery.available,true);assert.equal(failed.recovery.requiresNewSubmissions,false);
  const resumed=await env.call('/api/creative/jobs/'+failed.id+'/resume',{allowNewSubmissions:false});assert.equal(resumed.status,202);const task=await env.wait(failed.id);
  assert.equal(task.status,'succeeded',task.error);assert.equal(env.created.length,16);assert.equal(task.outputs[0].duration,240);assert.equal(env.compositions.at(-1).length,16);
});
test('并发未知提交没有ID仍阻止恢复或重新POST，其余在途结果先完成记录',async t=>{
  const env=await fixture(t,{unknownAt:1}),response=await env.create(),failed=await env.wait(response.value.id),before=env.created.length;
  assert.equal(failed.status,'failed');assert.equal(failed.recovery.available,false);assert.equal(failed.recovery.code,'AMBIGUOUS_UPSTREAM_SUBMISSION');assert(before>=1&&before<=16);
  const resumed=await env.call('/api/creative/jobs/'+failed.id+'/resume',{allowNewSubmissions:true});assert.equal(resumed.status,409);assert.equal(env.created.length,before);
});

test('有界文件复制：MP4完整写入、取消/超限/非MP4/符号链接拒绝，不把长成片readFile进内存',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'video-stream-'));t.after(()=>rm(folder,{recursive:true,force:true}));const source=join(folder,'source.mp4');await writeFile(source,mp4);
  assert.equal(await copyVideoFile(source,join(folder,'copy.mp4')),mp4.length);assert.deepEqual(await readFile(join(folder,'copy.mp4')),mp4);
  await assert.rejects(copyVideoFile(source,join(folder,'too-big'),16),/上限/);
  const controller=new AbortController();controller.abort();await assert.rejects(copyVideoFile(source,join(folder,'cancel'),MAX_VIDEO_SEGMENT_BYTES,controller.signal),{name:'AbortError'});
  await writeFile(join(folder,'bad'),'not a video with sufficient bytes');await assert.rejects(inspectVideoFile(join(folder,'bad')),/MP4/);
  await symlink(source,join(folder,'linked.mp4'));await assert.rejects(inspectVideoFile(join(folder,'linked.mp4')));
});

test('240秒正式导演稿动态输出预算进真实请求，显式小预算零POST；短稿身份不变且恢复仅解析原稿',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'long-director-budget-'));t.after(()=>rm(folder,{recursive:true,force:true}));
  const asset={id:crypto.randomUUID(),kind:'product',mime:'image/png',name:'受控白杯.png'},store={assets:new Map([[asset.id,asset]]),records:new Map(),persist:async()=>{}},requests=[];
  const config={textKey:'synthetic-text',textBaseUrl:'https://text.invalid/v1',textModel:'text-model',analysisKey:'synthetic-vision',analysisBaseUrl:'https://vision.invalid/v1',analysisModel:'vision-model',analysisMaxOutputTokens:4096};
  const plan={title:'完整四分钟方案',summary:'保持同一白杯',audioAssetIds:[],notes:[],scenes:Array.from({length:16},(_,i)=>({start:i*15,end:(i+1)*15,title:'镜头'+(i+1),description:'白杯产品展示',camera:'固定',prompt:'A white ceramic cup in soft light.',dialogue:'',assetIds:[asset.id]}))};
  const runner=createCreativeTools({store,provider:{info:()=>({mode:'live'})},dataDir:folder,config,prepareMessages:async()=>({content:[],metadata:{notes:[]}}),fetchImpl:async(url,options)=>{assert.equal(new URL(url).hostname,'vision.invalid');requests.push(JSON.parse(options.body));return Response.json({choices:[{message:{content:JSON.stringify(plan)},finish_reason:'stop'}]});}});
  const input=duration=>({tool:'director',prompt:'白杯分镜',assetIds:[asset.id],settings:{duration,audio:false,ratio:'1:1'}});
  const short=runner.validate(input(25)).modelBinding,task=runner.validate(input(240)),result=await runner.execute(task);
  assert.equal(requests[0].max_tokens,12700);assert.equal(result.metadata.director.scenes.at(-1).end,240);Object.assign(task,result,{status:'failed'});
  config.directorMaxOutputTokens=32768;assert.equal(runner.validate(input(25)).modelBinding,short);const recovered=await runner.resume(task);assert.equal(requests.length,1);assert.equal(recovered.metadata.director.scenes.at(-1).end,240);
  config.directorMaxOutputTokens=4096;assert.throws(()=>runner.validate(input(240)),{code:'DIRECTOR_OUTPUT_BUDGET'});assert.equal(requests.length,1);
});

test('真实FFmpeg：16个15秒镜头合成240秒，统一音轨、尺寸、帧率并完整解码', {timeout:180000}, async t=>{
  const ffmpeg=await findFfmpeg();await run(ffmpeg,['-version']);
  const folder=await mkdtemp(join(tmpdir(),'h3-real-concat-'));t.after(()=>rm(folder,{recursive:true,force:true}));const media=new MediaFiles({dataDir:folder,ffmpegPath:ffmpeg});await media.ready();
  const bases=[];
  for(const color of ['red','blue']){const name=crypto.randomUUID()+'.mp4';await media.command(['-f','lavfi','-i',`color=c=${color}:s=64x64:r=2`,'-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','15','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac',join(folder,'outputs',name)]);bases.push(name);}
  const clips=[];for(let i=0;i<16;i++){const name=crypto.randomUUID()+'.mp4';await copyFile(join(folder,'outputs',bases[i%2]),join(folder,'outputs',name));clips.push({url:'/api/outputs/'+name,duration:15,start:i*15,end:(i+1)*15});}
  const result=await media.composeClips(clips,{duration:240,ratio:'1:1',resolution:'480p',audio:true}),probe=await media.probeOutput(result);
  assert(Math.abs(probe.duration-240)<.12);assert.equal(probe.audio,true);
  await run(ffmpeg,['-v','error','-i',join(folder,'outputs',result.name),'-f','null','-'],{timeout:60000});
  for(const [at,blue]of[[.5,false],[15.5,true],[225.5,true]]){const{stdout}=await run(ffmpeg,['-v','error','-ss',String(at),'-i',join(folder,'outputs',result.name),'-frames:v','1','-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{encoding:'buffer'});assert(blue?stdout[2]>stdout[0]:stdout[0]>stdout[2]);}
});

test('真实FFmpeg：15秒音轨不能掩盖仅1秒的视频轨，标准化和拼接均拒绝且不补帧',async t=>{
  const ffmpeg=await findFfmpeg(),folder=await mkdtemp(join(tmpdir(),'h3-audio-tail-'));t.after(()=>rm(folder,{recursive:true,force:true}));const media=new MediaFiles({dataDir:folder,ffmpegPath:ffmpeg});await media.ready();
  const name=crypto.randomUUID()+'.mp4',output={name,url:'/api/outputs/'+name};
  await media.command(['-f','lavfi','-i','color=c=red:s=64x64:r=30:d=1','-f','lavfi','-i','sine=frequency=440:duration=15','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',join(folder,'outputs',name)]);
  const container=await media.probeOutput(output),picture=await media.probeVideoTrack(output);assert(container.duration>=15);assert(Math.abs(picture.duration-1)<.001);assert.equal(picture.packets,30);
  const settings={duration:15,ratio:'1:1',resolution:'480p',audio:true};await assert.rejects(media.normalizeClip(output,settings),/实际画面只有1.00秒/);await assert.rejects(media.composeClips([{...output,duration:15,start:0,end:15}],settings),/实际画面只有1.00秒/);
});
