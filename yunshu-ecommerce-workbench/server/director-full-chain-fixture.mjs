// Isolated end-to-end acceptance server. All external transports are intercepted;
// only temporary loopback application HTTP and local FFmpeg are real.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {createApp} from './app.mjs';
import {MediaFiles,findFfmpeg} from './providers/media-files.mjs';
import {DIRECTOR_RUNTIME_SKILL} from './director-runtime-skill.mjs';

const run=promisify(execFile),hash=value=>createHash('sha256').update(typeof value==='string'||value instanceof Uint8Array?value:JSON.stringify(value)).digest('hex');
const usage={prompt_tokens:200,prompt_cache_hit_tokens:40,prompt_cache_miss_tokens:160,completion_tokens:100,total_tokens:300};
const upstream='https://upstream.director-fixture.invalid',artifacts='https://artifacts.director-fixture.invalid';
const colors=['d04040','30a060','4060d0','d0a030','a030c0','30b0b0','c06030','7030a0','60a030','306090','a05070','5090a0','906040','507050','705090','909030'];
const json=(value,status=200)=>Response.json(value,{status});

export async function createDirectorFullChainFixture({artifactDir,failPollOnce=false,holdPolls=false,autoFund=true}={}){
 const dataDir=await mkdtemp(join(tmpdir(),'yunshu-director-full-chain-')),ffmpeg=await findFfmpeg();
 const ownerId='director-chain-fixture',token='isolated-director-chain-workspace-token',card='DIRECTOR-CHAIN-'+randomUUID().toUpperCase();
 const state={startedAt:new Date().toISOString(),realProviderRequests:0,paidCalls:0,textPosts:[],asrPosts:[],uploads:[],estimates:[],generations:[],polls:[],downloads:[],compositions:[],costPerSecond:.01,failPollOnce,holdPolls,plannerPlan:null,directorPlanTransform:null};
 const referenceImagePath=join(dataDir,'reference-product.png'),referenceVideoPath=join(dataDir,'reference-motion.mp4');
 let app,closed=false;
 try{
 await mkdir(join(dataDir,'outputs'),{recursive:true});
 await run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=0x527e78:s=256x256','-frames:v','1',referenceImagePath],{timeout:15_000});
 await run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=0x8d6a52:s=256x256:r=24:d=3','-f','lavfi','-i','sine=frequency=440:duration=3','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-shortest',referenceVideoPath],{timeout:15_000});
 function returnedPlan(system){
  const duration=Number(/目标时长 ([\d.]+) 秒/.exec(system)?.[1]||4),silent=system.includes('成片静音；'),manifest=JSON.parse(/^实际素材清单：(.*)$/m.exec(system)?.[1]||'[]');
  const visual=manifest.filter(item=>['image','video'].includes(item.type)),images=manifest.filter(item=>item.type==='image'),audio=manifest.filter(item=>item.type==='audio');
  assert(visual.length>0,'the actual system must name owned visual assets');
  const count=duration>15?Math.ceil(duration/15):1,scenes=Array.from({length:count},(_,index)=>({start:index*15,end:Math.min(duration,(index+1)*15),title:'受控分镜'+(index+1),description:'主体在当前可见位置完成一个动作并停稳',camera:'中近景，保持轴线，轻推后停稳',prompt:'The referenced subject completes one clear action, preserves its appearance and position, then settles under consistent soft lighting.',speaker:silent?'':'旁白',dialogue:silent?'':'清晨从这一杯开始',assetIds:visual.map(item=>item.id),subjectIds:images.length?['product']:[],sound:silent?'':'安静环境底噪',music:'',beat:index===0?'hook':index===count-1?'cta':'value',purpose:'只增加当前镜头的可见动作信息',continuityIn:'主体位于画面中央，位置与上一镜一致',continuityOut:'主体保持相同身份与位置，动作停稳'}));
  return {title:'受控完整导演方案',summary:'只供本地链路验收的完整分镜；未使用真实模型',visualStyle:'一致柔光，保持实际参考身份',continuity:'保持轴线、主体外观与持物终点',constraints:'仅使用所选素材，不虚构商品事实',audioDirections:silent?'静音，不输出对白或配乐':'中文旁白，保留确认台词',audioAssetIds:audio.map(item=>item.id),subjects:images.length?[{id:'product',title:'受控参考主体',description:'身份以实际参考图片为准',assetIds:[images[0].id]}]:[],scenes,notes:['模型响应为受控桩，仅验收数据传递，不证明模型创作质量。']};
 }
 const clipCache=new Map();
 async function clipBytes(entry){
  const key=entry.duration+':'+entry.entryIndex;
  if(!clipCache.has(key))clipCache.set(key,(async()=>{const path=join(dataDir,'clip-'+entry.duration+'-'+entry.entryIndex+'.mp4');await run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=0x'+colors[entry.entryIndex%colors.length]+':s=64x36:r=2:d='+entry.duration,'-f','lavfi','-i','sine=frequency='+(300+entry.entryIndex*25)+':duration='+entry.duration,'-t',String(entry.duration),'-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-shortest',path],{timeout:20_000});return readFile(path);})());
  return clipCache.get(key);
 }
 const fetchImpl=async(address,init={})=>{
  const url=new URL(String(address));
  if(url.origin==='http://127.0.0.1:4191'&&url.pathname==='/v1/transcriptions'){
   assert.equal(init.method,'POST');const body=JSON.parse(init.body);assert.equal(Buffer.from(body.audio.data,'base64').toString('ascii',0,4),'RIFF');state.asrPosts.push({duration:body.duration,requestHash:hash(init.body)});
   return json({provider:'whisper-local',model:'controlled-asr-stub-not-real-whisper',duration:3,language:'zh',text:'这是受控的转写桩文字',segments:[{start:0,end:3,text:'这是受控的转写桩文字'}]});
  }
  if(url.origin==='https://api.deepseek.com'&&url.pathname==='/v1/chat/completions'){
   assert.equal(init.method,'POST');const body=JSON.parse(init.body),system=body.messages[0].content,planning=body.messages.some(message=>(typeof message.content==='string'?[message.content]:message.content.map(part=>part.text||'')).some(text=>text.startsWith('你是创作工作流规划器。')));
   state.textPosts.push({requestHash:hash(init.body),raw:init.body,body,kind:system.startsWith('你是商业短视频与故事短片编导。')?'director':planning?'planner':'text'});
   let content;if(system.startsWith('你是商业短视频与故事短片编导。')){const plan=returnedPlan(system);content=JSON.stringify(state.directorPlanTransform?state.directorPlanTransform(plan,body):plan);}else if(planning){assert(state.plannerPlan,'Agent test must provide its explicit controlled planner response');content=JSON.stringify(state.plannerPlan);}else content='受控文字回复，不声称已经生成媒体。';
   return json({model:'deepseek-flash',usage,choices:[{finish_reason:'stop',message:{role:'assistant',content}}]});
  }
  if(url.origin===artifacts){
   const taskId=/^\/(chain_task_\d+)\.mp4$/.exec(url.pathname)?.[1],entry=state.generations.find(item=>item.taskId===taskId);assert(entry,'only an accepted fixture task can have an artifact');state.downloads.push(taskId);const bytes=await clipBytes(entry);return new Response(bytes,{headers:{'Content-Type':'video/mp4','Content-Length':String(bytes.length)}});
  }
  assert.equal(url.origin,upstream,'all unrecognized external fetches are forbidden');
  if(url.pathname==='/v1/files'){
   assert.equal(init.method,'POST');const file=init.body.get('file');assert(file instanceof Blob);const bytes=Buffer.from(await file.arrayBuffer()),id=file.name.split('.')[0];state.uploads.push({id,mime:file.type,bytes:bytes.length,sha256:hash(bytes)});return json({url:'https://references.director-fixture.invalid/'+file.name});
  }
  if(url.pathname==='/v1/pricing-estimate'){
   assert.equal(init.method,'POST');const body=JSON.parse(init.body),seconds=Number(body.params.duration),referenceSeconds=Number(body.params.video_total_duration_sec||0),cost=Math.round((seconds+referenceSeconds)*state.costPerSecond*1e6)/1e6;
   assert.equal(body.model,'minimax-h3');state.estimates.push({body:structuredClone(body),cost});
   return json({effective_total_rmb:cost,required_freeze_rmb:cost,billing_mode:'fixed_amount',price_basis:{billing_unit:'per_second',output_duration_sec:seconds,reference_video_sec_source:'actual'},channels:[{lane:'minimax-h3@CONTROLLED:full-chain',is_delivery_head:true}]});
  }
  if(url.pathname==='/v1/videos/generations'){
   assert.equal(init.method,'POST');const body=JSON.parse(init.body),taskId='chain_task_'+(state.generations.length+1),job=[...app.store.maps.creativeJobs.values()].find(job=>job.ycapiPlan?.entries?.some(item=>item.clientRequestId===body.client_request_id)),planned=job?.ycapiPlan.entries.find(item=>item.clientRequestId===body.client_request_id);assert(planned,'accepted app request must have a durable confirmed YCAPI entry');
   state.generations.push({taskId,jobId:job.id,entryIndex:planned.index,step:planned.step,start:planned.start,end:planned.end,duration:Number(body.duration),body:structuredClone(body),cost:Math.round((Number(body.duration)+Number(body.video_total_duration_sec||0))*state.costPerSecond*1e6)/1e6});return json({task_id:taskId,status:'pending'});
  }
  const taskId=/^\/v1\/tasks\/(chain_task_\d+)$/.exec(url.pathname)?.[1];
  if(taskId){
   assert.equal(init.method,'GET');state.polls.push(taskId);const entry=state.generations.find(item=>item.taskId===taskId);assert(entry);assert([...app.store.maps.creativeJobs.values()].some(job=>Object.values(job.checkpoint?.taskIds||{}).includes(taskId)),'upstream ID must be persisted before query');
   if(state.failPollOnce){state.failPollOnce=false;return json({error:'controlled transient query interruption'},503);}
   if(state.holdPolls)return json({task_id:taskId,status:'processing',is_final:false});
   return json({task_id:taskId,status:'completed',is_final:true,output_url:artifacts+'/'+taskId+'.mp4',billing:{actual_cost_rmb:entry.cost}});
  }
  assert.fail('unrecognized controlled endpoint '+url.pathname);
 };
 const media=new MediaFiles({dataDir,ffmpegPath:ffmpeg,fetchImpl}),compose=media.composeClips.bind(media);
 media.composeClips=async(clips,settings,signal)=>{state.compositions.push({clips:clips.map(item=>({name:item.name,start:item.start,end:item.end,duration:item.duration})),settings:structuredClone(settings)});return compose(clips,settings,signal);};
 const config={textBaseUrl:'https://api.deepseek.com/v1',textKey:'controlled-director-text-key',textModel:'deepseek-flash',analysisBaseUrl:'https://api.deepseek.com/v1',analysisKey:'controlled-director-analysis-key',analysisModel:'deepseek-flash',analysisMaxOutputTokens:4096,directorMaxOutputTokens:16384,textTimeoutMs:15_000,ffmpegPath:ffmpeg,speechProvider:'local-http',speechBaseUrl:'http://127.0.0.1:4191',speechKey:'controlled-asr-stub-only',speechTimeoutMs:5000,ycapi:{enabled:true,apiKey:'controlled-ycapi-no-live-access',baseUrl:upstream,pollMs:1,timeoutMs:3000,maxWaitMs:5000},commerce:{billing:{enabled:true,creditsPerCny:1000,prices:[]},redeemCodes:[{id:'controlled-director-chain-credit',codeHash:hash(card),credits:100000,days:1}]}};
 const boot=async()=>{app=await createApp({dataDir,providerMode:'live',stepMs:0,taskConcurrency:16,providerConfig:config,fetchImpl,mediaFiles:media,ossArtifactBridge:null,sessionConfig:{tokens:[{ownerId,token}],secret:'controlled-director-chain-session-secret-at-least-32'}});await app.listen(0);};
 await boot();
 const api=async(path,{body,expected=200}={})=>{const response=await fetch('http://127.0.0.1:'+app.server.address().port+'/api'+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(20_000)});const value=await response.json();assert.equal(response.status,expected,path+': '+JSON.stringify(value));return value;};
 const upload=async({path,bytes,mime='image/png',kind='product',name}={})=>{const input=bytes||await readFile(path),form=new FormData();form.set('file',new Blob([input],{type:mime}),name||(mime.startsWith('video/')?'controlled-reference.mp4':'controlled-product.png'));form.set('kind',kind);if(mime.startsWith('video/'))form.set('metadata',JSON.stringify({duration:3,width:256,height:256,fps:24}));const response=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/assets',{method:'POST',headers:{Authorization:'Bearer '+token},body:form});const value=await response.json();assert.equal(response.status,201,JSON.stringify(value));return value;};
 const waitJob=async(id,{timeoutMs=45_000}={})=>{const end=Date.now()+timeoutMs;while(Date.now()<end){const job=await api('/creative/jobs/'+id);if(!['queued','running'].includes(job.status))return job;await delay(15);}assert.fail('controlled job timeout');};
 const waitAgent=async(id,status,{timeoutMs=45_000}={})=>{const end=Date.now()+timeoutMs;while(Date.now()<end){const session=await api('/agent/sessions/'+id),run=session.runs.at(-1);if(run.status===status)return session;if(run.status==='failed'&&status!=='failed')assert.fail(run.errorCode+': '+run.error);await delay(15);}assert.fail('controlled Agent timeout');};
 async function report(){return {startedAt:state.startedAt,modelTransport:'all intercepted; no real provider calls',paidCalls:0,source:{ref:DIRECTOR_RUNTIME_SKILL.source.ref,bodySha256:DIRECTOR_RUNTIME_SKILL.bodySha256},asr:'controlled local HTTP stub; not a real Whisper test',temporaryStore:true,counts:{text:state.textPosts.length,asr:state.asrPosts.length,uploads:state.uploads.length,estimates:state.estimates.length,generate:state.generations.length,polls:state.polls.length,download:state.downloads.length,compositions:state.compositions.length},textRequests:state.textPosts.map(({kind,requestHash})=>({kind,requestHash})),generations:state.generations.map(({body,...entry})=>({...entry,model:body.model,mode:body.mode,resolution:body.resolution,ratio:body.aspect_ratio,parameterHash:hash(body)})),compositions:state.compositions};}
 async function close(){if(closed)return;closed=true;await app?.close();const receipt=await report();await rm(dataDir,{recursive:true,force:true});if(artifactDir){await mkdir(resolve(artifactDir),{recursive:true});await writeFile(join(resolve(artifactDir),'fixture-report.json'),JSON.stringify({...receipt,temporaryStoreRemoved:true,closedAt:new Date().toISOString()},null,2));}}
 const fixture={ownerId,token,dataDir,ffmpeg,media,state,config,referenceImagePath,referenceVideoPath,get app(){return app;},get baseUrl(){return 'http://127.0.0.1:'+app.server.address().port;},api,upload,waitJob,waitAgent,report,close,fund:()=>api('/account/redeem',{body:{code:card}}),async restart(){await app.close();await boot();}};
 if(autoFund)await fixture.fund();return fixture;
 }catch(error){await app?.close().catch(()=>{});await rm(dataDir,{recursive:true,force:true});throw error;}
}
