import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { prepareCreativeMessages } from './creative-analysis.mjs';
import { findFfmpeg } from './providers/media-files.mjs';
const run=promisify(execFile);
async function fixture(t){const dataDir=await mkdtemp(join(tmpdir(),'yunshu-vision-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));await mkdir(join(dataDir,'assets'));await mkdir(join(dataDir,'outputs'));return {dataDir,ffmpeg:await findFfmpeg()};}
test('creative analysis sends decoded image bytes and timed video samples plus actual ASR segments',async t=>{
  const {dataDir,ffmpeg}=await fixture(t),image={id:crypto.randomUUID(),name:'product.png',kind:'product',mime:'image/png'},video={id:crypto.randomUUID(),name:'reference.mp4',kind:'reference',mime:'video/mp4',duration:1};
  await run(ffmpeg,['-nostdin','-loglevel','error','-f','lavfi','-i','color=c=blue:s=64x64','-frames:v','1','-f','image2',join(dataDir,'assets',image.id)]);
  await run(ffmpeg,['-nostdin','-loglevel','error','-f','lavfi','-i','color=c=green:s=64x64:r=12:d=1','-f','lavfi','-i','sine=frequency=440:duration=1','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-f','mp4','-shortest',join(dataDir,'assets',video.id)]);
  let transcribed=false;
  const result=await prepareCreativeMessages({task:{assetRoles:{[image.id]:'product'}},assets:[image,video],dataDir,config:{ffmpegPath:ffmpeg},provider:{speech:{info:()=>({provider:'qwen-local',configured:true,asr:{provider:'whisper-local',protocol:'private-whisper-http',configured:true}}),transcribe:async({audio})=>{assert.equal(audio.bytes.toString('ascii',0,4),'RIFF');transcribed=true;return {provider:'whisper-local',segments:[{start:0,end:1,text:'原片口播'}]};}}}});
  assert.equal(transcribed,true);assert.equal(result.metadata.images,1);assert.equal(result.metadata.videos,1);assert.equal(result.metadata.audioTranscribed,true);
  const parts=result.content.filter(part=>part.type==='image_url');assert.equal(parts.length,2);assert.match(parts[0].image_url.url,/^data:image\/jpeg;base64,/);assert.match(result.content.filter(part=>part.type==='text').map(part=>part.text).join('\n'),/原片口播/);
  assert.deepEqual(await readdir(join(dataDir,'outputs')),[]);
});
test('analysis rejects symlink input and does not pretend to understand missing media',async t=>{
  const {dataDir}=await fixture(t),id=crypto.randomUUID();const outside=join(dataDir,'outside.png');await writeFile(outside,'not an image');await symlink(outside,join(dataDir,'assets',id));
  await assert.rejects(prepareCreativeMessages({assets:[{id,kind:'product',name:'x',mime:'image/png'}],dataDir}),/ELOOP|symbolic|symlink/i);
  assert.deepEqual(await readdir(join(dataDir,'outputs')),[]);
});
test('empty input remains text-only without artificial analysis claims',async()=>{
  const result=await prepareCreativeMessages({assets:[],dataDir:'/unused'});assert.equal(result.metadata.analysisMethod,'text-only');assert.deepEqual(result.content,[]);
});
