// Explicit artifact verification; ordinary tests do not write into the project.
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MediaFiles, findFfmpeg } from '../server/providers/media-files.mjs';

const run=promisify(execFile),destination=resolve(process.argv[2]||'verification/h3-canvas-round8-2026-10-26'),folder=await mkdtemp(join(tmpdir(),'verify-h3-concat-')),started=Date.now();
try {
  const ffmpeg=await findFfmpeg(),media=new MediaFiles({dataDir:folder,ffmpegPath:ffmpeg});await media.ready();const bases=[];
  for(const color of ['red','blue']) {
    const name=crypto.randomUUID()+'.mp4';
    await media.command(['-f','lavfi','-i',`color=c=${color}:s=64x64:r=2`,'-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','15','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac',join(folder,'outputs',name)]);bases.push(name);
  }
  const clips=[];
  for(let i=0;i<16;i++){const name=crypto.randomUUID()+'.mp4';await copyFile(join(folder,'outputs',bases[i%2]),join(folder,'outputs',name));clips.push({url:'/api/outputs/'+name,duration:15,start:i*15,end:(i+1)*15});}
  const result=await media.composeClips(clips,{duration:240,ratio:'1:1',resolution:'480p',audio:true}),container=await media.probeOutput(result),picture=await media.probeVideoTrack(result),source=join(folder,'outputs',result.name);
  const {stdout:decoded}=await run(ffmpeg,['-v','error','-i',source,'-f','null','-','-progress','pipe:1','-nostats'],{timeout:60000});
  const decodedFrames=Number([...decoded.matchAll(/^frame=(\d+)$/mg)].at(-1)?.[1]);
  const colors=[];
  for(const [time,expected]of[[.5,'red'],[15.5,'blue'],[225.5,'blue']]){const{stdout}=await run(ffmpeg,['-v','error','-ss',String(time),'-i',source,'-frames:v','1','-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{encoding:'buffer'});const actual=stdout[0]>stdout[2]?'red':'blue';if(actual!==expected)throw new Error('拼接颜色顺序错误');colors.push({time,expected,actual,rgb:[...stdout.subarray(0,3)]});}
  let details='';try{({stderr:details}=await run(ffmpeg,['-hide_banner','-i',source]));}catch(error){details=error.stderr;}
  const dimensions=/Video:[^\n]*?[, ](\d{2,5})x(\d{2,5})(?:[, ]|$)/.exec(details),audioCodec=/Audio:\s*([^\s,(]+)/.exec(details)?.[1];
  if(Math.abs(container.duration-240)>.12||Math.abs(picture.duration-240)>1/30+.001||decodedFrames!==7200||audioCodec!=='aac'||Number(dimensions?.[1])!==480||Number(dimensions?.[2])!==480)throw new Error('拼接时长、解码帧数、尺寸或音轨验收失败');
  await mkdir(destination,{recursive:true});await copyFile(source,join(destination,'concat-240s.mp4'));
  const proof={date:new Date().toISOString(),result:'passed',description:'真实本地FFmpeg 16×15秒拼接；未请求任何上游生成模型，不代表再次生成4分钟H3视频',upstreamGenerationCalls:0,sourceSegments:16,segmentDuration:15,targetDuration:240,containerDuration:container.duration,videoTrackDuration:picture.duration,packetFrames:picture.packets,decodedFrames,width:Number(dimensions[1]),height:Number(dimensions[2]),fps:30,audioCodec,audio:container.audio,colors,elapsedMs:Date.now()-started,file:'concat-240s.mp4'};
  await writeFile(join(destination,'concat-240s-proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify(proof));
} finally {await rm(folder,{recursive:true,force:true});}
