import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,readFile,writeFile,rm,readdir,truncate } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getVisionMediaInfo,executeVisionMediaTask,VISION_MODELS } from './providers/vision-media.mjs';
import { findFfmpeg } from './providers/media-files.mjs';
const run=promisify(execFile),python=resolve('.venv-vision/bin/python');

async function fixture(t) {
  if(!getVisionMediaInfo().configured||!existsSync('.models/vision/fixtures/pose.jpg')||!existsSync('.models/vision/fixtures/portrait.jpg')){t.skip('本地视觉模型或官方测试图片尚未安装');return;}
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-vision-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));await mkdir(join(dataDir,'assets'));const ffmpeg=await findFfmpeg();
  const store={assets:new Map(),async persist(){}};
  const image={id:crypto.randomUUID(),kind:'person',mime:'image/jpeg',name:'official-portrait.jpg'};await writeFile(join(dataDir,'assets',image.id),await readFile('.models/vision/fixtures/portrait.jpg'));store.assets.set(image.id,image);
  const source={id:crypto.randomUUID(),kind:'reference',mime:'video/mp4',name:'official-pose.mp4'};
  await run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-n','-loop','1','-framerate','2','-i',resolve('.models/vision/fixtures/pose.jpg'),'-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=1','-t','1','-vf','scale=400:266','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-f','mp4',join(dataDir,'assets',source.id)],{timeout:20000});store.assets.set(source.id,source);
  const task=(operation,asset=source,settings={})=>({id:crypto.randomUUID(),tool:operation==='face-privacy'?'face-privacy':'action-reference',assetIds:[asset.id],settings:{style:operation,autoDetectFaces:operation==='face-privacy',audio:true,...settings}});
  const execute=(input,options={})=>executeVisionMediaTask(input,{store,dataDir,config:{ffmpegPath:ffmpeg},...options});
  return {dataDir,store,ffmpeg,image,source,task,execute};
}

test('视觉能力清楚报告真实模型与缺失状态，固定隐私矩形不冒充自动检测',()=>{
  const info=getVisionMediaInfo({modelDir:'/missing/vision-models'});assert.equal(info.configured,false);assert.equal(info.models.pose.ready,false);assert.equal(info.models.depth.license,'Apache-2.0');assert.match(info.limitations.depth,/相对深度/);
});

test('真实MediaPipe33点姿态：骨架像素源自人物，所有帧和真实音轨保存',async t=>{
  const env=await fixture(t);if(!env)return;const result=await env.execute(env.task('pose'));
  assert.equal(result.metadata.landmarksPerPose,33);assert.equal(result.metadata.frames,2);assert.equal(result.metadata.audio,true);assert(result.metadata.detectedFrames>0);assert.equal(result.metadata.landmarkSample[0].poses[0].length,33);
  assert.equal(result.metadata.model,VISION_MODELS.pose.name);assert.equal(result.outputs[0].processing.method,'mediapipe-local');assert(Math.abs(result.outputs[0].duration-1)<.05);
  const {stdout}=await run(env.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-i',join(env.dataDir,'assets',result.outputs[0].id),'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1'],{encoding:'buffer',maxBuffer:2*1024*1024});
  let nonblack=0;for(const byte of stdout)if(byte>20)nonblack++;assert(nonblack>1000);assert(nonblack<stdout.length*.3,'输出是模型骨架，不能返回原视频或灰度原片');assert.deepEqual(await readdir(join(env.dataDir,'outputs')),[]);
});

test('真实DepthAnything ONNX：深度来自神经推理且不是原画灰度，结果可作视频参考',async t=>{
  const env=await fixture(t);if(!env)return;const result=await env.execute(env.task('depth',env.source,{audio:false}));
  assert.equal(result.metadata.frames,2);assert.equal(result.metadata.audio,false);assert.equal(result.metadata.depthUnits,'relative');assert(result.metadata.depthMaximum>result.metadata.depthMinimum);assert.equal(result.outputs[0].processing.method,'onnx-local');
  const frame=async path=>(await run(env.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-i',path,'-frames:v','1','-vf','format=gray','-f','rawvideo','-pix_fmt','gray','pipe:1'],{encoding:'buffer',maxBuffer:2*1024*1024})).stdout;
  const original=await frame(join(env.dataDir,'assets',env.source.id)),depth=await frame(join(env.dataDir,'assets',result.outputs[0].id));let difference=0;for(let i=0;i<depth.length;i++)difference+=Math.abs(original[i]-depth[i]);assert(difference/depth.length>15,'深度像素不能等同输入灰度');assert.deepEqual(await readdir(join(env.dataDir,'outputs')),[]);
});

test('真实BlazeFace自动隐私：无手工选区识别并模糊人脸，框外原像素保留',async t=>{
  const env=await fixture(t);if(!env)return;const result=await env.execute(env.task('face-privacy',env.image));
  assert.equal(result.metadata.frames,1);assert(result.metadata.detections>0);assert.equal(result.metadata.fixedRegions,0);assert.match(result.metadata.tracking,/per-frame/);
  const script=`import sys,json,numpy as np\nfrom PIL import Image\na=np.array(Image.open(sys.argv[1]).convert('RGB'));b=np.array(Image.open(sys.argv[2]).convert('RGB'));d=np.abs(a.astype(float)-b.astype(float));print(json.dumps({'changed':int(np.any(d>0,axis=2).sum()),'equalRatio':float(np.all(d==0,axis=2).mean()),'corner':bool(np.array_equal(a[:20,:20],b[:20,:20]))}))`;
  const metric=JSON.parse((await run(python,['-c',script,join(env.dataDir,'assets',env.image.id),join(env.dataDir,'assets',result.outputs[0].id)])).stdout);
  assert(metric.changed>10000);assert(metric.equalRatio>.4);assert(metric.corner);assert.deepEqual(await readdir(join(env.dataDir,'outputs')),[]);
});

test('自动人脸逐帧跟随移动：实际人脸视频全部处理，保留原音轨与时长',async t=>{
  const env=await fixture(t);if(!env)return;
  const video={id:crypto.randomUUID(),kind:'reference',mime:'video/mp4',name:'moving-portrait.mp4'};
  await run(env.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-n','-loop','1','-framerate','4','-i',join(env.dataDir,'assets',env.image.id),'-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=1','-t','1','-vf','scale=320:400,pad=400:400:40:0,rotate=0.025*sin(t*3):c=black','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-f','mp4',join(env.dataDir,'assets',video.id)],{timeout:20000});env.store.assets.set(video.id,video);
  const result=await env.execute(env.task('face-privacy',video));assert.equal(result.metadata.frames,4);assert.equal(result.metadata.audio,true);assert(result.metadata.detectedFrames>=2);assert(Math.abs(result.outputs[0].duration-1)<.05);
});

test('视觉缺失/取消/篡改/空场景明确失败，不创建伪骨架或伪隐私结果',async t=>{
  const env=await fixture(t);if(!env)return;const initial=env.store.assets.size;
  await assert.rejects(env.execute(env.task('pose'),{config:{modelDir:env.dataDir}}),error=>error.code==='MODEL_NOT_READY');
  const controller=new AbortController();await assert.rejects(env.execute(env.task('pose'),{signal:controller.signal,onProgress:async progress=>{if(progress===5)controller.abort();}}),error=>error.code==='CANCELLED');
  const dir=join(env.dataDir,'tampered');await mkdir(dir);await writeFile(join(dir,VISION_MODELS.pose.file),'bad');await truncate(join(dir,VISION_MODELS.pose.file),VISION_MODELS.pose.bytes);
  await assert.rejects(env.execute(env.task('pose'),{config:{modelDir:dir,ffmpegPath:env.ffmpeg}}),error=>error.code==='MODEL_INTEGRITY_FAILED');
  const blank={id:crypto.randomUUID(),kind:'reference',mime:'video/mp4',name:'no-person.mp4'};await run(env.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-n','-f','lavfi','-i','color=c=red:s=160x120:r=2:d=1','-c:v','libx264','-f','mp4',join(env.dataDir,'assets',blank.id)]);env.store.assets.set(blank.id,blank);
  await assert.rejects(env.execute(env.task('pose',blank)),error=>error.code==='NO_DETECTIONS');assert.equal(env.store.assets.size,initial+1);assert.deepEqual(await readdir(join(env.dataDir,'outputs')),[]);
});
