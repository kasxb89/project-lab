import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findFfmpeg } from './providers/media-files.mjs';
import { validateVoiceConversion, executeVoiceConversion } from './providers/voice-convert.mjs';
const run=promisify(execFile);
async function decodedAudio(ffmpeg,path){const{stdout}=await run(ffmpeg,['-v','error','-i',path,'-map','0:a:0','-f','f32le','-ac','1','-ar','24000','pipe:1'],{encoding:'buffer',maxBuffer:8*1024*1024});return stdout;}
function rms(bytes,start,end){const first=Math.round(start*24000),last=Math.round(end*24000);assert.ok(last*4<=bytes.length,'PCM必须覆盖完整预期区间');let sum=0;for(let i=first;i<last;i++)sum+=bytes.readFloatLE(i*4)**2;return Math.sqrt(sum/(last-first));}
test('换音色校验：视频自动识别、纯音频明确源和参考、确认授权，错误不会调用模型',()=>{
 const source={id:crypto.randomUUID(),mime:'video/mp4'},reference={id:crypto.randomUUID(),mime:'audio/wav'},store={assets:new Map([[source.id,source],[reference.id,reference]])};
 const input={tool:'voice-convert',assetIds:[reference.id,source.id],settings:{authorizationConfirmed:true}};
 assert.equal(validateVoiceConversion(input,store).settings.sourceId,source.id);
 assert.throws(()=>validateVoiceConversion({...input,settings:{}},store),/确认/);
 source.mime='audio/wav';assert.throws(()=>validateVoiceConversion(input,store),/请选择/);
 assert.equal(validateVoiceConversion({...input,settings:{authorizationConfirmed:true,sourceId:source.id,referenceAudioId:reference.id}},store).settings.referenceAudioId,reference.id);
 assert.throws(()=>validateVoiceConversion({...input,assetIds:[source.id,source.id]},store));
});
test('真实FFmpeg换音色：受控ASR/TTS、时序合成、保持画面时长、替换原音轨与删除临时音色',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'yunshu-voice-convert-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));await mkdir(join(dataDir,'assets'));await mkdir(join(dataDir,'outputs'));
 const ffmpeg=await findFfmpeg(),source={id:crypto.randomUUID(),mime:'video/mp4',kind:'reference',name:'原片'},reference={id:crypto.randomUUID(),mime:'audio/wav',kind:'audio',name:'参考'};
 await run(ffmpeg,['-y','-f','lavfi','-i','testsrc2=size=64x48:rate=4:duration=4','-f','lavfi','-i','sine=frequency=220:duration=4','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-f','mp4',join(dataDir,'assets',source.id)]);
 await run(ffmpeg,['-y','-f','lavfi','-i','sine=frequency=440:duration=4','-f','wav',join(dataDir,'assets',reference.id)]);
 const generated=join(dataDir,'generated.wav');await run(ffmpeg,['-y','-f','lavfi','-i','sine=frequency=880:duration=2','-f','wav',generated]);const bytes=await readFile(generated),calls=[];
 const provider={speech:{info:()=>({configured:true}),transcribe:async({audio})=>{assert.equal(audio.mime,'audio/wav');calls.push('transcribe');return {text:'原片台词',segments:[{start:1,end:3,text:'原片台词'}]};},createVoice:async input=>{assert.equal(input.authorizationConfirmed,true);calls.push('create');return {id:crypto.randomUUID()};},generate:async input=>{assert.equal(input.text,'原片台词');calls.push('generate');return {bytes,duration:2};},deleteVoice:async()=>{calls.push('delete');}}};
 const store={assets:new Map([[source.id,source],[reference.id,reference]]),persist:async()=>{}},task={id:crypto.randomUUID(),tool:'voice-convert',assetIds:[reference.id,source.id],settings:{authorizationConfirmed:true,referenceText:'清晰参考逐字稿'}};
 const result=await executeVoiceConversion(task,{store,provider,dataDir,config:{ffmpegPath:ffmpeg}});assert.deepEqual(calls,['transcribe','create','generate','delete']);
 assert.equal(result.outputs.length,1);assert.equal(result.outputs[0].mime,'video/mp4');assert.equal(result.metadata.backgroundMusicPreserved,false);assert.equal(result.metadata.lipSync,false);assert.ok(Math.abs(result.outputs[0].duration-4)<.1);
 assert.equal(result.metadata.sourceTextProvided,false);assert.equal(result.metadata.generations[0].duration,2);assert.equal(result.metadata.generations[0].tempoRate,1);
 const original=await readFile(join(dataDir,'assets',source.id)),output=await readFile(join(dataDir,'assets',result.outputs[0].id));assert.notDeepEqual(output,original);assert.equal(result.outputs[0].width,64);assert.equal(result.outputs[0].height,48);assert.equal((await readdir(join(dataDir,'outputs'))).length,0);
 const pcm=await decodedAudio(ffmpeg,join(dataDir,'assets',result.outputs[0].id));assert.ok(Math.abs(pcm.length/(4*24000)-4)<.05);assert.ok(rms(pcm,.2,.8)<.001,'开头保留原来的一秒无对白间隔');assert.ok(rms(pcm,1.25,2.75)>.04,'新配音出现在1–3秒的原台词位置');assert.ok(rms(pcm,3.25,3.75)<.001,'末尾无对白区间保持静音');
});

async function audioFixture(t) {
 const dataDir=await mkdtemp(join(tmpdir(),'yunshu-voice-convert-errors-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));await mkdir(join(dataDir,'assets'));await mkdir(join(dataDir,'outputs'));
 const ffmpeg=await findFfmpeg(),source={id:crypto.randomUUID(),mime:'audio/wav',kind:'audio'},reference={id:crypto.randomUUID(),mime:'audio/wav',kind:'audio'};
 for(const [asset,frequency] of [[source,220],[reference,440]])await run(ffmpeg,['-y','-f','lavfi','-i',`sine=frequency=${frequency}:duration=4`,'-f','wav',join(dataDir,'assets',asset.id)]);
 const bytes=await readFile(join(dataDir,'assets',reference.id)),calls=[];
 const speech={info:()=>({configured:true,provider:'test-injected',model:'controlled-wave'}),transcribe:async()=>{throw Error('手填台词不能调用ASR');},createVoice:async()=>{calls.push('create');return{id:crypto.randomUUID()};},generate:async()=>({bytes,duration:4,provider:'test-injected',model:'controlled-wave'}),deleteVoice:async()=>{calls.push('delete');}};
 const store={assets:new Map([[source.id,source],[reference.id,reference]]),persist:async()=>{}},task={id:crypto.randomUUID(),tool:'voice-convert',assetIds:[reference.id,source.id],settings:{sourceId:source.id,referenceAudioId:reference.id,authorizationConfirmed:true,referenceText:'参考录音台词',sourceText:'明确输入的新台词'}};
 return{dataDir,ffmpeg,source,reference,bytes,calls,speech,store,task};
}

test('手填台词跳过ASR：按真实音频时长生成可下载的四秒音轨',async t=>{
 const f=await audioFixture(t),result=await executeVoiceConversion(f.task,{store:f.store,provider:{speech:f.speech},dataDir:f.dataDir,config:{ffmpegPath:f.ffmpeg}});
 assert.equal(result.outputs[0].mime,'audio/wav');assert.equal(result.metadata.sourceTextProvided,true);assert.equal(result.metadata.sourceTranscript,undefined);assert.deepEqual(result.metadata.segments,[{start:0,end:4,text:'明确输入的新台词'}]);assert.equal(result.metadata.generations[0].model,'controlled-wave');assert.deepEqual(f.calls,['create','delete']);
});

test('真实PCM时序：两段配音分别二倍和半倍速，保留开头、中间与结尾空白',async t=>{
 const f=await audioFixture(t),fast=join(f.dataDir,'fast.wav'),slow=join(f.dataDir,'slow.wav');
 await run(f.ffmpeg,['-v','error','-y','-f','lavfi','-i','sine=frequency=880:duration=2',fast]);await run(f.ffmpeg,['-v','error','-y','-f','lavfi','-i','sine=frequency=1320:duration=0.5',slow]);
 const fastBytes=await readFile(fast),slowBytes=await readFile(slow);f.task.settings.sourceText='';
 f.speech.transcribe=async()=>({text:'第一句，第二句',segments:[{start:.5,end:1.5,text:'第一句'},{start:2.5,end:3.5,text:'第二句'}]});
 f.speech.generate=async({text})=>text==='第一句'?{bytes:fastBytes,duration:2}:{bytes:slowBytes,duration:.5};
 const result=await executeVoiceConversion(f.task,{store:f.store,provider:{speech:f.speech},dataDir:f.dataDir,config:{ffmpegPath:f.ffmpeg}}),pcm=await decodedAudio(f.ffmpeg,join(f.dataDir,'assets',result.outputs[0].id));
 assert.deepEqual(result.metadata.generations.map(item=>item.tempoRate),[2,.5]);assert.equal(pcm.length,4*24000*4,'总轨保持四秒，不能被atrim缩成延迟长度');
 for(const[start,end]of [[.1,.35],[1.7,2.3],[3.7,3.95]])assert.ok(rms(pcm,start,end)<.0001,`${start}–${end}秒必须保留静音`);
 for(const[start,end]of [[.7,1.3],[2.7,3.3]])assert.ok(rms(pcm,start,end)>.04,`${start}–${end}秒必须有已对齐的新配音`);
 assert.deepEqual(f.calls,['create','delete']);assert.deepEqual(await readdir(join(f.dataDir,'outputs')),[]);
});

test('换音色发布失败或发布时取消：回滚素材、输出文件与临时音色',async t=>{
 const f=await audioFixture(t);
 for(const cancelled of [false,true]){
   const controller=new AbortController();let emitted;
   await assert.rejects(executeVoiceConversion(f.task,{store:f.store,provider:{speech:f.speech},dataDir:f.dataDir,signal:controller.signal,config:{ffmpegPath:f.ffmpeg},onOutput:async asset=>{emitted=asset;if(cancelled)controller.abort();else throw Error('输出回调故障');}}));
   assert.ok(emitted);assert.equal(f.store.assets.size,2);assert.equal(f.store.assets.has(emitted.id),false);assert.deepEqual((await readdir(join(f.dataDir,'assets'))).sort(),[f.source.id,f.reference.id].sort());assert.deepEqual(await readdir(join(f.dataDir,'outputs')),[]);
 }
 assert.deepEqual(f.calls,['create','delete','create','delete']);
});

test('不信任TTS声明时长：实际文件不一致或变速超过四倍均拒绝并删除临时音色',async t=>{
 const f=await audioFixture(t);
 f.speech.generate=async()=>({bytes:f.bytes,duration:.1});
 await assert.rejects(executeVoiceConversion(f.task,{store:f.store,provider:{speech:f.speech},dataDir:f.dataDir,config:{ffmpegPath:f.ffmpeg}}),error=>error.code==='INVALID_VOICE_OUTPUT');
 const short=join(f.dataDir,'short.wav');await run(f.ffmpeg,['-y','-f','lavfi','-i','sine=frequency=880:duration=0.1',short]);const shortBytes=await readFile(short);f.speech.generate=async()=>({bytes:shortBytes,duration:.1});
 await assert.rejects(executeVoiceConversion(f.task,{store:f.store,provider:{speech:f.speech},dataDir:f.dataDir,config:{ffmpegPath:f.ffmpeg}}),error=>error.code==='INVALID_VOICE_CONVERSION'&&/时长相差/.test(error.message));
 assert.equal(f.store.assets.size,2);assert.deepEqual(await readdir(join(f.dataDir,'outputs')),[]);assert.deepEqual(f.calls,['create','delete','create','delete']);
});
