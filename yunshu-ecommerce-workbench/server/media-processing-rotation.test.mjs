import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MediaFiles, findFfmpeg } from './providers/media-files.mjs';
import { executeMediaTask } from './media-processing.mjs';

const run = promisify(execFile);
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(),'yunshu-basic-rotation-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const ffmpeg = await findFfmpeg();
  const media = new MediaFiles({dataDir,ffmpegPath:ffmpeg}); await media.ready();
  await mkdir(join(dataDir,'assets'),{recursive:true});
  const original = join(dataDir,'quadrants.mp4');
  await run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-n','-f','lavfi','-i','color=0xef1414:s=160x96:r=2:d=1',
    '-vf','drawbox=x=80:y=0:w=80:h=48:c=0x14ef14:t=fill,drawbox=x=0:y=48:w=80:h=48:c=0x1414ef:t=fill,drawbox=x=80:y=48:w=80:h=48:c=0xefef14:t=fill,drawbox=x=108:y=12:w=20:h=16:c=white:t=fill',
    '-c:v','libx264','-preset','ultrafast','-crf','0','-pix_fmt','yuv420p',original],{timeout:10000});
  const store = {assets:new Map(),async persist(){}};
  const source = async angle=>{
    const asset = {id:crypto.randomUUID(),kind:'reference',mime:'video/mp4',name:`rotation-${angle}.mp4`};
    if(angle)await run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-n','-display_rotation',String(angle),'-i',original,'-c','copy','-f','mp4',media.path(asset)],{timeout:10000});
    else await copyFile(original,media.path(asset));
    store.assets.set(asset.id,asset);return asset;
  };
  const execute = input=>executeMediaTask({...input,id:crypto.randomUUID()},{dataDir,store,provider:{config:{ffmpegPath:ffmpeg}},signal:new AbortController().signal});
  const decode = async asset=>{
    const {stdout}=await run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-i',media.path(asset),'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1'],{encoding:'buffer',timeout:10000});
    return stdout;
  };
  const pixel = (data,width,x,y)=>[...data.subarray((y*width+x)*3,(y*width+x)*3+3)];
  return {media,store,source,execute,decode,pixel};
}

test('手机90度视频：归一化擦除框按显示画幅定位，导出尺寸与真实解码一致',async t=>{
  const env=await fixture(t),source=await env.source(90);
  const before=await env.decode(source);
  assert(env.pixel(before,96,20,42).every(value=>value>220));
  const result=await env.execute({tool:'erase',assetIds:[source.id],settings:{regions:[{unit:'normalized',x:10/96,y:30/160,width:22/96,height:24/160}]}});
  const output=result.outputs[0],after=await env.decode(output);
  assert.equal(output.width,96);assert.equal(output.height,160);assert.equal(after.length,96*160*3);
  const erased=env.pixel(after,96,20,42);
  assert(erased[1]>180&&erased[0]<70&&erased[2]<70,`显示位置的白色标志应恢复绿色：${erased}`);
  const outside=env.pixel(after,96,72,120);
  assert(outside[2]>180&&outside[0]<70&&outside[1]<70,`框外蓝色象限保持方向：${outside}`);
});

test('手机正负90/270度视频：剪辑original比例保留竖向显示尺寸及象限方向',async t=>{
  const env=await fixture(t);
  for(const angle of [90,-90,270,-270]) {
    const source=await env.source(angle),before=await env.decode(source);
    const result=await env.execute({tool:'editor',assetIds:[source.id],clips:[{id:source.id,start:0,end:1}],settings:{resolution:'original',ratio:'original',fps:'original',audio:false}});
    const output=result.outputs[0],after=await env.decode(output);
    assert.equal(output.width,96);assert.equal(output.height,160);assert.equal(after.length,96*160*3);
    for(const [x,y]of [[24,40],[72,40],[24,120],[72,120]]) {
      const original=env.pixel(before,96,x,y),edited=env.pixel(after,96,x,y);
      assert(original.every((channel,index)=>Math.abs(channel-edited[index])<12),`${angle}度象限不能被重排或二次旋转`);
    }
  }
});

test('非正交旋转视频在区域处理前明确拒绝，不使用猜测尺寸生成结果',async t=>{
  const env=await fixture(t),source=await env.source(45),count=env.store.assets.size;
  await assert.rejects(env.execute({tool:'erase',assetIds:[source.id],settings:{regions:[{x:.1,y:.1,width:.2,height:.2}]}}),/旋转角度/);
  assert.equal(env.store.assets.size,count);
});
