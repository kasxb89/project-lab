import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MediaFiles, findFfmpeg } from './providers/media-files.mjs';
import { projectVoiceovers } from './providers/speech-compose.mjs';
import { voiceoverFingerprint } from './scene-state.mjs';
const run=promisify(execFile);

test('配音成片：真实延迟混音，0秒/2秒音轨按时间落位且保留原视频帧',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'speech-mix-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));await mkdir(join(dataDir,'assets'));
 const ffmpeg=await findFfmpeg();const media=new MediaFiles({dataDir,ffmpegPath:ffmpeg});await media.ready();
 const source={name:crypto.randomUUID()+'.mp4'};source.url='/api/outputs/'+source.name;
 await run(ffmpeg,['-y','-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i','color=red:size=64x64:rate=30','-f','lavfi','-i','sine=frequency=200:sample_rate=48000','-t','4','-c:v','libx264','-c:a','aac',media.outputPath(source)]);
 const entries=[];
 for(const [start,frequency] of [[0,440],[2,880]]){const asset={id:crypto.randomUUID(),mime:'audio/wav'};await run(ffmpeg,['-y','-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i',`sine=frequency=${frequency}:sample_rate=24000`,'-t','1','-c:a','pcm_s16le','-f','wav',media.path(asset)]);entries.push({asset,start,end:start+1});}
 const result=await media.mixVoiceovers(source,entries,{duration:4,replaceAudio:true});assert.equal((await media.probeOutput(result)).audio,true);
 const {stdout}=await run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-i',media.outputPath(result),'-ac','1','-ar','24000','-f','f32le','pipe:1'],{encoding:'buffer',maxBuffer:1024*1024});
 const samples=new Float32Array(stdout.buffer,stdout.byteOffset,Math.floor(stdout.length/4));
 const energy=(a,b)=>{let sum=0;for(let i=Math.round(a*24000);i<Math.round(b*24000);i++)sum+=samples[i]**2;return Math.sqrt(sum/((b-a)*24000));};
 assert(energy(.2,.7)>.02);assert(energy(2.2,2.7)>.02);assert(energy(1.3,1.7)<.001);assert(energy(3.3,3.7)<.001,'旧音轨应已替换，留空时间无原音');
 const decodeVideo=async output=>(await run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-i',media.outputPath(output),'-map','0:v:0','-f','framemd5','pipe:1'])).stdout.split('\n').filter(line=>line&&!line.startsWith('#')).map(line=>line.split(',').at(-1));
 assert.deepEqual(await decodeVideo(result),await decodeVideo(source),'混音不能重绘或改变原视频帧');
 await assert.rejects(media.mixVoiceovers(source,[{...entries[0],end:.5}],{duration:4,replaceAudio:true}),/长于对应镜头/);
 assert((await readFile(media.outputPath(source))).length>0);
});

test('配音缓存：编辑文本/时间、角色改变、归档素材均不可沿用旧对白',()=>{
 const scene={id:'scene',title:'镜头1',start:0,end:4,dialogue:'欢迎选购'};const asset={id:'audio',roleId:'role',mime:'audio/wav',duration:2};
 const project={speech:{enabled:true,roleId:'role',replaceAudio:true},settings:{audio:true},analysis:{scenes:[scene]},voiceovers:{scene:{assetId:'audio',roleId:'role',voiceId:'voice',text:scene.dialogue,fingerprint:voiceoverFingerprint(scene,'role','voice')}}};
 assert.equal(projectVoiceovers(project,[asset]).length,1);
 for(const patch of [{dialogue:'新的对白'},{end:5}])assert.throws(()=>projectVoiceovers({...project,analysis:{scenes:[{...scene,...patch}]}},[asset]),/缺少当前对白/);
 assert.throws(()=>projectVoiceovers({...project,speech:{...project.speech,roleId:'other'}},[asset]),/缺少当前对白/);
 assert.throws(()=>projectVoiceovers(project,[{...asset,archived:true}]),/缺少当前对白/);
});
