import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createProvider } from './providers/index.mjs';
import { createWorkspaceRoutes } from './workspace-routes.mjs';
import { createWorkbenchTextInput } from './workbench-text-input.mjs';
import { OwnedMap, withOwner } from './tenant-context.mjs';
import { TaskQueue } from './task-queue.mjs';
import { ownedTestScratch } from './testing/owned-task-scratch.mjs';
import { findFfmpeg } from './providers/media-files.mjs';

const run = promisify(execFile), asrKey = 'synthetic-only-private-asr-credential', cloudKey = 'synthetic-only-cloud-tts-credential';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
async function readJson(request) { const parts=[];for await(const part of request)parts.push(part);return JSON.parse(Buffer.concat(parts).toString()); }
function json(response,body,status=200){response.writeHead(status,{'Content-Type':'application/json'});response.end(JSON.stringify(body));}
async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port;}
async function close(server){server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));}
async function eventually(work){for(let i=0;i<200;i++){const result=await work();if(result)return result;await new Promise(resolve=>setTimeout(resolve,20));}assert.fail('ASR analysis HTTP contract did not finish');}

test('director, Agent planner and workbench-analysis HTTP inputs retain private Whisper when TTS is Qwen cloud',async t=>{
 const scratch=await ownedTestScratch('speech-analysis-http-'),dataDir=scratch.path,ids={audio:crypto.randomUUID(),video:crypto.randomUUID(),frame:crypto.randomUUID()},queue=new TaskQueue({concurrency:1});
 const maps=Object.fromEntries(['assets','records','creativeJobs','projects','jobs'].map(name=>[name,new Map()])),store={maps,persist:async()=>{}};for(const [name,map]of Object.entries(maps))store[name]=new OwnedMap(map);
 let upstream,server,routes;
 t.after(async()=>{await routes?.close();await queue.close();if(server)await close(server);if(upstream)await close(upstream);const snapshots=[...maps.records.values()].filter(record=>record.type==='text-input-snapshot').map(record=>'text-inputs/'+record.id+'.json');await scratch.dispose([...Object.values(ids).map(id=>'assets/'+id),...snapshots],['assets','outputs','text-inputs']);});
 await mkdir(join(dataDir,'assets'));await mkdir(join(dataDir,'outputs'));const ffmpeg=await findFfmpeg();
 await run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i','sine=frequency=440:sample_rate=16000:duration=1','-c:a','pcm_s16le','-f','wav',join(dataDir,'assets',ids.audio)]);
 await run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=green:s=64x64:r=8:d=1','-f','lavfi','-i','sine=frequency=440:sample_rate=16000:duration=1','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest','-f','mp4',join(dataDir,'assets',ids.video)]);
 await writeFile(join(dataDir,'assets',ids.frame),png);
 withOwner('alice',()=>{store.assets.set(ids.audio,{id:ids.audio,kind:'audio',mime:'audio/wav',name:'synthetic.wav',duration:1});store.assets.set(ids.video,{id:ids.video,kind:'reference',mime:'video/mp4',name:'synthetic.mp4',duration:1});store.assets.set(ids.frame,{id:ids.frame,kind:'frame',mime:'image/png',name:'synthetic-frame.png',timestamp:0.5});});
 const state={asr:0,text:0,provider:'whisper-local'};
 upstream=createServer(async(request,response)=>{try{assert.equal(request.url,'/v1/transcriptions');assert.equal(request.headers.authorization,'Bearer '+asrKey);assert.notEqual(request.headers.authorization,'Bearer '+cloudKey);const body=await readJson(request),audio=Buffer.from(body.audio.data,'base64');assert.equal(audio.toString('ascii',0,4),'RIFF');assert.equal(audio.readUInt32LE(24),16000);state.asr++;json(response,{provider:state.provider,model:'synthetic-whisper-small',duration:1,text:'原音轨受控对白',language:'zh',segments:[{start:0,end:1,text:'原音轨受控对白'}]});}catch(error){json(response,{error:error.message},500);}});
 const asrBase=await listen(upstream);
 const config={speechProvider:'qwen-tts',speechBaseUrl:'https://maas.qianwenaiapi.com/api/v1',speechModel:'qwen3-tts-flash',speechKey:cloudKey,asrEnabled:true,asrBaseUrl:asrBase,asrKey,asrTimeoutMs:5000,analysisProvider:'openai-compatible',analysisBaseUrl:'https://api.deepseek.com/v1',analysisKey:'synthetic-analysis-key',analysisModel:'deepseek-flash',analysisMaxOutputTokens:512,textBaseUrl:'https://api.deepseek.com/v1',textKey:'synthetic-text-key',textModel:'deepseek-flash',ffmpegPath:ffmpeg,commerce:{billing:{enabled:false}}};
 const fetchImpl=async(address,options)=>{
  const url=new URL(address);if(url.origin===asrBase)return fetch(address,options);
  assert.equal(url.href,'https://api.deepseek.com/v1/chat/completions','No TTS or uncontrolled external request is allowed');state.text++;
  const body=JSON.parse(options.body),raw=JSON.stringify(body);assert.match(raw,/原音轨受控对白/);
  let content='已读取真实音轨对白。';
  if(raw.includes('工具白名单'))content=JSON.stringify({summary:'按真实原声整理文案',steps:[{id:'write',title:'整理原声',tool:'text',prompt:'根据原声整理文案',assetIds:[ids.audio],dependsOn:[],settings:{}}]});
  else if(raw.includes('分镜')&&raw.includes('scenes'))content=JSON.stringify({title:'声音编导测试',summary:'根据原声策划',audioAssetIds:[ids.audio],scenes:[{start:0,end:4,title:'原声展示',description:'使用素材原声',camera:'固定镜头',prompt:'Use the provided authorized references.',dialogue:'原音轨受控对白',assetIds:[]}],notes:[]});
  return Response.json({model:'deepseek-flash',usage:{prompt_tokens:20,completion_tokens:10,total_tokens:30,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:20},choices:[{finish_reason:'stop',message:{content}}]});
 };
 const provider=createProvider({mode:'live',dataDir,config,fetchImpl});
 routes=createWorkspaceRoutes({store,provider,dataDir,config,fetchImpl,readJson,json,queue});
 const textInputs=createWorkbenchTextInput({store,provider,dataDir});
 const project={id:crypto.randomUUID(),referenceId:ids.video,frameIds:[ids.frame],assetIds:[],settings:{duration:4,audio:false,ratio:'1:1',resolution:'480p'},options:{preserveDialogue:true,preserveCamera:true,preserveMotion:true,removeText:true},instruction:'仅作合成契约验证'};
 let workbenchJob;
 server=createServer((request,response)=>withOwner('alice',async()=>{try{const url=new URL(request.url,'http://localhost');if(url.pathname==='/api/test/workbench-analysis/quote'&&request.method==='POST'){await readJson(request);workbenchJob={id:crypto.randomUUID(),tool:'workbench-analysis',mode:'live',snapshot:project,analysisIdentity:await provider.analysisIdentity()};const frozen=await textInputs.quoteCost(workbenchJob);json(response,{tool:workbenchJob.tool,hasTranscript:frozen.requestBody.includes('原音轨受控对白'),modelId:frozen.modelId});return;}if(!await routes.handle(request,response,url.pathname,request.method,url))json(response,{error:'not found'},404);}catch(error){json(response,{error:error.message,code:error.code},error.status||500);}}));
 const base=await listen(server),call=async(path,body)=>{const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});const value=await response.json();assert.equal(response.status<300,true,JSON.stringify(value));return value;};
 const director=await call('/api/creative/jobs',{tool:'director',prompt:'根据音轨策划四秒脚本',assetIds:[ids.audio],settings:{duration:4,audio:true}});
 const done=await eventually(async()=>{const task=await call('/api/creative/jobs/'+director.id);return ['succeeded','failed'].includes(task.status)&&task;});assert.equal(done.status,'succeeded',done.error);assert.equal(done.metadata.audioTranscribed,true);
 const agent=await call('/api/agent/sessions',{prompt:'读取音轨并制定文案计划',assetIds:[ids.audio],approvalMode:'request'});await call('/api/agent/sessions/'+agent.id+'/approve',{runId:agent.runs[0].id,stage:'plan'});
 const planned=await eventually(async()=>{const value=await call('/api/agent/sessions/'+agent.id);return !['planning','awaiting_plan_approval'].includes(value.runs[0].status)&&value;});assert.notEqual(planned.runs[0].status,'failed',planned.runs[0].error);assert.equal(planned.runs[0].planner.status,'succeeded');
 const workbench=await call('/api/test/workbench-analysis/quote',{});assert.equal(workbench.hasTranscript,true);assert.equal(workbench.modelId,'deepseek-flash');assert.equal(state.asr,3);assert.equal(state.text,2);
 const before=await provider.analysisIdentity(),cloudChanged=createProvider({mode:'live',dataDir,config:{...config,speechKey:cloudKey+'-changed'},fetchImpl}),asrChanged=createProvider({mode:'live',dataDir,config:{...config,asrKey:asrKey+'-changed'},fetchImpl});
 assert.deepEqual(await cloudChanged.analysisIdentity(),before);assert.notDeepEqual(await asrChanged.analysisIdentity(),before);
 const withoutTts=createProvider({mode:'live',dataDir,config:{...config,speechChannelRequired:true,speechProvider:'local-http',speechBaseUrl:'http://127.0.0.1:1',speechKey:'must-not-use-stale-cloud-key'},fetchImpl});
 const freeTranscript=await withoutTts.speech.transcribe({audio:{bytes:await readFile(join(dataDir,'assets',ids.audio)),mime:'audio/wav'},language:'zh'});assert.equal(freeTranscript.provider,'whisper-local');assert.equal(state.asr,4);
 state.provider='cloud-asr';
 const invalid=await fetch(base+'/api/creative/jobs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({tool:'chat',prompt:'拒绝假来源',assetIds:[ids.audio],settings:{}})});assert.equal(invalid.status,202);const invalidTask=await invalid.json();const rejected=await eventually(async()=>{const task=await call('/api/creative/jobs/'+invalidTask.id);return task.status==='failed'&&task;});assert.equal(rejected.status,'failed');assert.equal(state.text,2);
});
