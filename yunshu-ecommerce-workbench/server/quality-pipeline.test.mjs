import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,rm,stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findFfmpeg } from './providers/media-files.mjs';
import { executeQualityPipeline } from './providers/quality-pipeline.mjs';
import { validateMediaTask } from './media-processing.mjs';
const run=promisify(execFile);
test('专业插帧组合先按原画幅RIFE再神经增强，最终成品排首位，保存完整来源',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'yunshu-quality-pipeline-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));await mkdir(join(dataDir,'assets'));const ffmpeg=await findFfmpeg();
 const id=crypto.randomUUID(),source={id,kind:'reference',mime:'video/mp4',name:'原片.mp4',duration:1};
 await run(ffmpeg,['-y','-f','lavfi','-i','testsrc2=size=64x48:rate=3:duration=1','-f','lavfi','-i','sine=duration=1','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-f','mp4',join(dataDir,'assets',id)]);
 const store={assets:new Map([[id,source]]),persist:async()=>{}},task={id:crypto.randomUUID(),tool:'quality',assetIds:[id],settings:{version:'professional',processingMethod:'ai',neuralFrameInterpolation:true,fps:30,resolution:'original',ratio:'original',audio:true,category:'AIGC'}};
 assert.equal(validateMediaTask(task,store).settings.neuralFrameInterpolation,true);const result=await executeQualityPipeline(task,{store,dataDir,config:{ffmpegPath:ffmpeg}});
 assert.equal(result.outputs.length,2);assert.equal(result.outputs[0].processing.method,'onnx-local');assert.equal(result.outputs[1].processing.method,'rife-ncnn-vulkan');assert.equal(result.metadata.neuralFrameInterpolation,true);assert.equal(result.metadata.interpolation.targetFps,30);assert.equal(result.metadata.interpolation.audio,true);assert.deepEqual(result.metadata.sourceAssetIds,[id]);assert.equal(result.metadata.intermediateAssetId,result.outputs[1].id);assert.ok((await stat(join(dataDir,'assets',result.outputs[0].id))).size>0);assert.equal(result.outputs[0].duration,1);
});
