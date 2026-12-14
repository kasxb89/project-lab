import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, unlink, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { readStoreSnapshot } from './store.mjs';
import { prepareCreativeMessages } from './creative-analysis.mjs';
import { withOwner } from './tenant-context.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findFfmpeg } from './providers/media-files.mjs';

const token='prompt-asr-owner-a-session-token-000',other='prompt-asr-owner-b-session-token-000',workerToken='private-whisper-token-never-return-this';
const sessionConfig={tokens:[{ownerId:'alice',token},{ownerId:'bob',token:other}],secret:'prompt-asr-test-session-secret-00000000000'};
function wav(seconds=2){const size=Math.round(seconds*24000)*2,bytes=Buffer.alloc(44+size);bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVE',8);bytes.write('fmt ',12);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(24000,24);bytes.writeUInt32LE(48000,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(size,40);for(let i=0;i<size/2;i++)bytes.writeInt16LE(Math.round(Math.sin(i*2*Math.PI*220/24000)*3000),44+i*2);return bytes;}
async function until(check){for(let i=0;i<200;i++){if(await check())return;await delay(10);}assert.fail('转写测试未在期限内达到目标状态');}
async function setup(t,{configured=true}={}){
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-prompt-asr-'));
  const state={calls:[],aborted:0,hold:false,fail:false,duration:2,modelSecret:false};
  const fetchImpl=async(url,options)=>{
    assert.equal(new URL(url).pathname,'/v1/transcriptions');assert.equal(options.headers.Authorization,'Bearer '+workerToken);
    const body=JSON.parse(options.body);state.calls.push(body);
    assert.equal(body.audio.mime,'audio/wav');const normalized=Buffer.from(body.audio.data,'base64');assert.equal(normalized.toString('ascii',0,4),'RIFF');assert.equal(normalized.toString('ascii',8,12),'WAVE');assert(normalized.length<1024*1024);
    if(state.hold)await new Promise((resolve,reject)=>{if(options.signal.aborted){state.aborted++;reject(options.signal.reason);return;}options.signal.addEventListener('abort',()=>{state.aborted++;reject(options.signal.reason);},{once:true});});
    if(state.fail)throw new Error('Bearer '+workerToken+' /private/worker-path');
    return Response.json({provider:'whisper-local',model:state.modelSecret?workerToken:'test-whisper',text:state.silent?'':'这是一段测试语音。',language:'zh',duration:state.duration,segments:state.silent?[]:[{start:0,end:1,text:'这是一段测试语音。'}],internalToken:workerToken,endpoint:'http://private-worker'});
  };
  const app=await createApp({dataDir,stepMs:1,sessionConfig,providerConfig:{speechProvider:'local-http',speechKey:configured?workerToken:undefined},fetchImpl});
  const base='http://127.0.0.1:'+(await app.listen(0)).port;let closed=false;
  const close=async()=>{if(!closed){closed=true;await app.close();}};
  t.after(async()=>{await close();await rm(dataDir,{recursive:true,force:true});});
  const call=async(body,{auth=token,status=200,headers={},signal}={})=>{
    const response=await fetch(base+'/api/speech/transcriptions',{method:'POST',headers:{...(auth?{Authorization:'Bearer '+auth}:{}),'Content-Type':'application/json',...headers},body:JSON.stringify(body),signal});
    const result=await response.json();assert.equal(response.status,status,JSON.stringify(result));return result;
  };
  const upload=async({bytes=wav(),duration=2,auth=token,mime='audio/wav',kind='audio'}={})=>{
    const form=new FormData();form.append('kind',kind);form.append('file',new Blob([bytes],{type:mime}),'input.wav');form.append('metadata',JSON.stringify({duration}));
    const response=await fetch(base+'/api/assets',{method:'POST',headers:{Authorization:'Bearer '+auth},body:form});assert.equal(response.status,201);return response.json();
  };
  return {app,base,state,dataDir,call,upload,close};
}

test('语音输入 HTTP：登录/固定 owner/音频归属校验在 ASR 前拒绝，不能转写其他账号录音',async t=>{
  const env=await setup(t),asset=await env.upload();
  await env.call({assetId:asset.id},{auth:null,status:401});
  await env.call({assetId:asset.id},{auth:other,status:404});
  await env.call({assetId:asset.id},{headers:{'X-Workspace-Owner':'bob'},status:409});
  await env.call({assetId:'../../private'},{status:400});
  await env.call({assetId:asset.id,language:'invalid-language'},{status:400});
  assert.equal(env.state.calls.length,0);
});

test('语音输入 HTTP：真实 FFmpeg 探测及 16kHz WAV 转换，不信浏览器 duration，不透传内部模型或凭据',async t=>{
  const env=await setup(t),asset=await env.upload({duration:999});env.state.modelSecret=true;
  const result=await env.call({assetId:asset.id});
  assert.deepEqual(result,{status:'transcribed',text:'这是一段测试语音。',duration:2,language:'zh',provider:'whisper-local'});
  assert.equal(env.state.calls.length,1);assert.equal(env.state.calls[0].language,'zh');
  const bytes=Buffer.from(env.state.calls[0].audio.data,'base64');assert.equal(bytes.readUInt32LE(24),16000);assert.equal(bytes.readUInt16LE(22),1);
  assert.doesNotMatch(JSON.stringify(result),/private|token|endpoint|model/);
  assert.equal(readStoreSnapshot(env.dataDir).assets.find(item=>item.id===asset.id).duration,2);
  const refreshed=await (await fetch(env.base+'/api/assets',{headers:{Authorization:'Bearer '+token}})).json();assert.equal(refreshed.find(item=>item.id===asset.id).duration,2);
  assert.equal((await readdir(join(env.dataDir,'assets'))).length,1);assert.deepEqual(await readdir(join(env.dataDir,'outputs')),[]);
});

test('语音输入 HTTP：实际超过 30 秒、伪造 WAV 和非音频素材在上游前失败',async t=>{
  const env=await setup(t),long=await env.upload({bytes:wav(31),duration:1});
  const result=await env.call({assetId:long.id},{status:400});assert.equal(result.code,'ASR_DURATION_LIMIT');
  const invalid=await env.upload({bytes:Buffer.concat([wav(0),Buffer.from('not decodable')]),duration:1});
  await env.call({assetId:invalid.id},{status:400});
  assert.equal(env.state.calls.length,0);
  await (await import('./tenant-context.mjs')).withOwner('alice',()=>{env.app.store.assets.get(invalid.id).kind='reference';});
  const wrong=await env.call({assetId:invalid.id},{status:400});assert.equal(wrong.code,'INVALID_ASR_INPUT');assert.equal(env.state.calls.length,0);
});

test('语音输入 HTTP：源码符号链接与缺失文件不能读取或泄漏本机内容',async t=>{
  const env=await setup(t),asset=await env.upload(),secret=join(env.dataDir,'secret.txt');await writeFile(secret,workerToken);
  await unlink(join(env.dataDir,'assets',asset.id));await symlink(secret,join(env.dataDir,'assets',asset.id));
  const result=await env.call({assetId:asset.id},{status:503});assert.doesNotMatch(JSON.stringify(result),new RegExp(workerToken+'|secret.txt|private'));
  await unlink(join(env.dataDir,'assets',asset.id));await env.call({assetId:asset.id},{status:503});assert.equal(env.state.calls.length,0);
});

test('语音输入 HTTP：取消断开会终止上游并清理快照，原 owner 可再发新转写，不自动重发',async t=>{
  const env=await setup(t),asset=await env.upload(),controller=new AbortController();env.state.hold=true;
  const pending=env.call({assetId:asset.id},{signal:controller.signal});
  await until(()=>env.state.calls.length===1);
  await env.call({assetId:asset.id},{status:409});assert.equal(env.state.calls.length,1);
  controller.abort();await assert.rejects(pending,error=>error.name==='AbortError');
  await until(async()=>env.state.aborted===1&&(await readdir(join(env.dataDir,'assets'))).length===1);
  env.state.hold=false;await env.call({assetId:asset.id});assert.equal(env.state.calls.length,2);
  assert.equal(env.app.store.maps.creativeJobs.size,0);
});

test('语音输入 HTTP：上游故障固定去敏错误；结果时长不符不当作成功转写',async t=>{
  const env=await setup(t),asset=await env.upload();env.state.fail=true;
  const result=await env.call({assetId:asset.id},{status:503});assert.equal(result.code,'ASR_TRANSCRIPTION_FAILED');assert.doesNotMatch(JSON.stringify(result),/private|Bearer|token|worker-path/);
  env.state.fail=false;env.state.duration=31;
  await env.call({assetId:asset.id},{status:503});assert.equal(env.state.calls.length,2);
});

test('语音输入 HTTP：服务关闭取消本地 ASR 等待并清理临时文件',async t=>{
  const env=await setup(t),asset=await env.upload();env.state.hold=true;
  const pending=env.call({assetId:asset.id},{status:499}).catch(error=>error);await until(()=>env.state.calls.length===1);
  await env.close();await pending;assert.equal(env.state.aborted,1);assert.equal((await readdir(join(env.dataDir,'assets'))).length,1);
});


test('语音输入 HTTP：浏览器无容器时长 WebM 通过真实解码测量，超过上限不会截短后发送',async t=>{
  const env=await setup(t),ffmpeg=await findFfmpeg();
  const create=async seconds=>(await promisify(execFile)(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i',`sine=frequency=220:duration=${seconds}`,'-c:a','libopus','-f','webm','pipe:1'],{encoding:'buffer',maxBuffer:5*1024*1024})).stdout;
  const short=await env.upload({bytes:await create(2),duration:undefined,mime:'audio/webm'});
  // Remove the optional browser hint to mirror MediaRecorder uploads.
  const shortRecord=env.app.store.maps.assets.get(short.id);delete shortRecord.duration;await env.app.store.persist();
  const result=await env.call({assetId:short.id});assert(result.duration>=2&&result.duration<2.1);assert.equal(env.state.calls.length,1);
  const durable=readStoreSnapshot(env.dataDir).assets.find(item=>item.id===short.id);assert.equal(durable.duration,result.duration);assert.equal(durable.ownerId,'alice');
  const refreshed=await (await fetch(env.base+'/api/assets',{headers:{Authorization:'Bearer '+token}})).json();assert.equal(refreshed.find(item=>item.id===short.id).duration,result.duration);
  // This is the real helper/Canvas/Agent media preparation: N/A WebM must now
  // reuse the durable measured duration rather than reject or trust a UI hint.
  const reused=await withOwner('alice',()=>prepareCreativeMessages({task:{settings:{}},assets:[refreshed.find(item=>item.id===short.id)],store:env.app.store,dataDir:env.dataDir,provider:{speech:{info:()=>({provider:'qwen-local',configured:true,asr:{provider:'whisper-local',protocol:'private-whisper-http',configured:true}}),async transcribe({audio}){assert.equal(audio.mime,'audio/wav');return {provider:'whisper-local',segments:[{start:0,end:1,text:'复用已有录音'}]};}}}}));
  assert.equal(reused.metadata.audioTranscribed,true);assert.equal(reused.metadata.transcripts[0].assetId,short.id);assert(reused.content.some(item=>item.text?.includes('复用已有录音')));
  const long=await env.upload({bytes:await create(31),duration:1,mime:'audio/webm'});
  await env.call({assetId:long.id},{status:400});assert.equal(env.state.calls.length,1);
});

test('语音输入 HTTP：没有内部服务凭据时明确失败，不伪造文字，也不调用模型',async t=>{
  const env=await setup(t,{configured:false}),asset=await env.upload();
  const result=await env.call({assetId:asset.id},{status:503});assert.equal(result.code,'ASR_TRANSCRIPTION_FAILED');assert.equal(env.state.calls.length,0);assert.equal(result.text,undefined);
});

test('语音输入 HTTP：真实转写的空文本保留 silent 状态，不自动填充提示词',async t=>{
  const env=await setup(t),asset=await env.upload();env.state.silent=true;
  const result=await env.call({assetId:asset.id});assert.equal(result.status,'silent');assert.equal(result.text,'');assert.equal(env.state.calls.length,1);
});


test('语音输入 HTTP：时长元数据落盘失败不返回成功，不删除素材，后续显式重试保存真实值',async t=>{
  const env=await setup(t),asset=await env.upload({duration:999});
  const persist=env.app.store.persist.bind(env.app.store);let once=false;
  env.app.store.persist=()=>{if(!once&&env.app.store.maps.assets.get(asset.id)?.duration===2){once=true;return Promise.reject(new Error('private persistence detail '+workerToken));}return persist();};
  const rejected=await env.call({assetId:asset.id},{status:503});assert.equal(rejected.code,'ASR_PERSIST_FAILED');assert.equal(rejected.text,undefined);assert.doesNotMatch(JSON.stringify(rejected),/private|token|detail/);
  assert.equal(env.app.store.maps.assets.get(asset.id).duration,999);assert.equal(readStoreSnapshot(env.dataDir).assets.find(item=>item.id===asset.id).duration,999);assert.equal((await readdir(join(env.dataDir,'assets'))).length,1);
  const done=await env.call({assetId:asset.id});assert.equal(done.duration,2);assert.equal(readStoreSnapshot(env.dataDir).assets.find(item=>item.id===asset.id).duration,2);assert.equal(env.state.calls.length,2);
});
