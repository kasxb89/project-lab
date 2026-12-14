import { constants, existsSync, statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { validateMediaTask } from '../media-processing.mjs';
import { findFfmpeg } from './media-files.mjs';
import { HttpError } from '../validation.mjs';
import { runLocalMedia } from '../media-concurrency.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const worker=join(root,'media-ai-service/vision.py');
export const VISION_MODELS=Object.freeze({
  pose:{file:'pose_landmarker_lite.task',bytes:5777746,sha256:'59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a',name:'MediaPipe Pose Landmarker Lite',license:'Apache-2.0',method:'mediapipe-local'},
  depth:{file:'depth-anything-v2-small.onnx',bytes:99060839,sha256:'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c',name:'Depth Anything V2 Small',license:'Apache-2.0',method:'onnx-local'},
  'face-privacy':{file:'blaze_face_short_range.tflite',bytes:229746,sha256:'b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f',name:'MediaPipe BlazeFace Short Range',license:'Apache-2.0',method:'mediapipe-local'},
});
const descriptions={
  pose:'MediaPipe 逐帧提取人物 33 点姿态并生成骨架动作参考；不能保证遮挡、背面或小人物均被识别。',
  depth:'Depth Anything V2 逐帧估计相对深度参考；非米制距离，可能出现时序亮度变化。',
  'face-privacy':'BlazeFace 逐帧检测人脸，短暂漏检时使用光流跟随，并模糊手选固定区域；请检查侧脸、遮挡和快速运动。',
};
const messages={MODEL_NOT_READY:'本地视觉模型尚未安装。',MODEL_INTEGRITY_FAILED:'本地视觉模型校验失败，请重新安装。',INVALID_SOURCE:'源图片或视频无法解码。',SOURCE_TOO_LONG:'视觉处理支持不超过 5 分钟的视频。',SOURCE_TOO_LARGE:'源画面超过本地视觉像素上限，请先缩小。',TOO_MANY_FRAMES:'实际帧数超过视觉处理上限。',NO_DETECTIONS:'没有识别到可用的人体或人脸，请换清晰素材或手动框选隐私区域。',INVALID_MODEL_OUTPUT:'视觉模型输出异常，未保存结果。',INVALID_REGIONS:'手动隐私区域越界或过小。',ENCODING_FAILED:'视觉参考视频编码失败。',INVALID_ENCODED_OUTPUT:'视觉参考视频的时长或音轨不一致，未保存结果。',INFERENCE_FAILED:'本地视觉模型运行失败，未返回模拟或灰度替代结果。',CANCELLED:'视觉处理已取消。'};
const fail=code=>new HttpError(['INVALID_SOURCE','SOURCE_TOO_LONG','SOURCE_TOO_LARGE','TOO_MANY_FRAMES','NO_DETECTIONS','INVALID_REGIONS'].includes(code)?400:code==='CANCELLED'?499:503,messages[code]||messages.INFERENCE_FAILED,Object.hasOwn(messages,code)?code:'INFERENCE_FAILED');
function selected(config={}) {
  const bounded=(value,fallback,min,max)=>Number.isFinite(value)&&value>=min&&value<=max?value:fallback;
  return {pythonPath:resolve(config.pythonPath||join(root,'.venv-vision/bin/python')),modelDir:resolve(config.modelDir||join(root,'.models/vision')),ffmpegPath:config.ffmpegPath,
    timeoutMs:bounded(config.timeoutMs,7200000,1000,86400000),threads:Math.round(bounded(config.threads,2,1,4)),
    limits:{maxDuration:bounded(config.maxDuration,300,.05,300),maxFrames:Math.round(bounded(config.maxFrames,18000,1,36000)),maxSourcePixels:Math.round(bounded(config.maxSourcePixels,1920*1080,16,3840*2160)),maxBytes:200*1024*1024}};
}
const regular=(path,bytes)=>{try{const info=statSync(path);return info.isFile()&&(bytes===undefined||info.size===bytes);}catch{return false;}};
export function getVisionMediaInfo(config={}) {
  const value=selected(config),runtime=regular(value.pythonPath)&&existsSync(worker);
  return {provider:'local-vision',configured:runtime&&Object.values(VISION_MODELS).every(model=>regular(join(value.modelDir,model.file),model.bytes)),models:Object.fromEntries(Object.entries(VISION_MODELS).map(([key,model])=>[key,{name:model.name,license:model.license,ready:runtime&&regular(join(value.modelDir,model.file),model.bytes)}])),limits:value.limits,limitations:descriptions};
}

async function runWorker(payload,config,signal,onProgress) {
  signal?.throwIfAborted();let child;let error,result,buffer='',received=0,closed=false,lastProgress=0,updates=Promise.resolve();
  try{child=spawn(config.pythonPath,[worker],{cwd:root,stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',OMP_NUM_THREADS:String(config.threads),TF_CPP_MIN_LOG_LEVEL:'3',MPLBACKEND:'Agg'}});}catch{throw fail('INFERENCE_FAILED');}
  let killTimer;
  const kill=()=>{if(closed)return;closed=true;const send=signalName=>{try{if(child.pid)process.platform==='win32'?child.kill(signalName):process.kill(-child.pid,signalName);}catch{}};send('SIGTERM');killTimer=setTimeout(()=>send('SIGKILL'),1000);killTimer.unref();};
  const abort=()=>{error=fail('CANCELLED');kill();};signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(()=>{error=new HttpError(504,'视觉处理超时，请缩短或缩小素材后重试。','VISION_TIMEOUT');kill();},config.timeoutMs);timer.unref();
  child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{received+=Buffer.byteLength(chunk);if(received>1024*1024){error||=fail('INVALID_MODEL_OUTPUT');kill();return;}buffer+=chunk;
    while(buffer.includes('\n')){const split=buffer.indexOf('\n'),line=buffer.slice(0,split);buffer=buffer.slice(split+1);if(!line)continue;let value;try{value=JSON.parse(line);}catch{error||=fail('INVALID_MODEL_OUTPUT');kill();return;}
      if(value.type==='progress'&&Number.isFinite(value.progress)&&value.progress>=lastProgress&&value.progress<=95&&typeof value.message==='string'&&value.message.length<=200){lastProgress=value.progress;updates=updates.then(()=>onProgress(value.progress,value.message)).catch(reason=>{error||=reason;kill();});}
      else if(value.type==='result'&&!result&&value.result&&typeof value.result==='object')result=value.result;
      else if(value.type==='error')error||=fail(value.code);
      else{error||=fail('INVALID_MODEL_OUTPUT');kill();}
    }
  });child.stderr.resume();
  try{const finished=new Promise(resolveDone=>{child.once('error',()=>resolveDone(null));child.once('close',code=>resolveDone(code));});child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(payload));const code=await finished;await updates;if(signal?.aborted)throw fail('CANCELLED');if(error)throw error;if(code!==0||!result||buffer.trim())throw fail('INFERENCE_FAILED');return result;}
  finally{clearTimeout(timer);clearTimeout(killTimer);signal?.removeEventListener('abort',abort);}
}

/** Supports both a single context object and the standard (task, context) form. */
export async function executeVisionMediaTask(taskOrContext,options) {
  const context=options||taskOrContext;const task=options?taskOrContext:context.task;
  const {store,dataDir,signal,onProgress=async()=>{},onOutput=async()=>{},config={},runImpl=runWorker}=context;
  signal?.throwIfAborted();const input=validateMediaTask(task,store),operation=input.tool==='action-reference'?input.settings.style:input.tool;
  if(!Object.hasOwn(VISION_MODELS,operation)||(operation==='face-privacy'&&!input.settings.autoDetectFaces))throw new HttpError(400,'视觉工具仅支持姿态、深度或自动人脸保护。','VISION_INPUT');
  const settings=selected(config),model=VISION_MODELS[operation];if(!getVisionMediaInfo(config).models[operation].ready)throw fail('MODEL_NOT_READY');
  const source=store.assets.get(input.assetIds[0]),sourcePath=join(resolve(dataDir),'assets',source.id),isVideo=source.mime.startsWith('video/');let handle;
  try{handle=await open(sourcePath,constants.O_RDONLY|(constants.O_NOFOLLOW||0));const actual=await handle.stat();if(!actual.isFile()||!actual.size||actual.size>settings.limits.maxBytes)throw fail('INVALID_SOURCE');}
  catch(reason){if(reason instanceof HttpError)throw reason;throw fail('INVALID_SOURCE');}finally{await handle?.close();}
  const outputRoot=join(resolve(dataDir),'outputs');await mkdir(outputRoot,{recursive:true});const directory=await mkdtemp(join(outputRoot,'vision-'));await chmod(directory,0o700);
  const suffix=isVideo?'mp4':'png',path=join(directory,'result.'+suffix);let publishedId,publishedPath;
  try{
    await onProgress(2,'校验本地视觉模型和真实素材');
    const raw=await runLocalMedia(async()=>runImpl({operation,mediaType:isVideo?'video':'image',inputPath:sourcePath,outputPath:path,modelDir:settings.modelDir,ffmpegPath:isVideo?await findFfmpeg(settings.ffmpegPath):settings.ffmpegPath,settings:input.settings,threads:settings.threads,limits:settings.limits},settings,signal,onProgress),{signal});
    if(raw.model!==model.name||raw.modelSha256!==model.sha256||raw.method!==model.method||raw.license!==model.license||!Number.isInteger(raw.width)||!Number.isInteger(raw.height)||raw.width<1||raw.height<1||raw.width*raw.height>settings.limits.maxSourcePixels||!Number.isInteger(raw.frames)||raw.frames<1||raw.frames>settings.limits.maxFrames||typeof raw.audio!=='boolean'||!Number.isFinite(raw.elapsedSeconds)||raw.elapsedSeconds<0||(isVideo? !Number.isFinite(raw.duration)||raw.duration<=0||raw.duration>settings.limits.maxDuration+.1||!Number.isFinite(raw.fps)||raw.fps<=0:raw.frames!==1||raw.duration!==null||raw.audio))throw fail('INVALID_MODEL_OUTPUT');
    signal?.throwIfAborted();const file=await stat(path);if(!file.isFile()||!file.size||file.size>settings.limits.maxBytes)throw fail('INVALID_MODEL_OUTPUT');const bytes=await readFile(path,{signal});
    if(isVideo?bytes.length<12||bytes.toString('ascii',4,8)!=='ftyp':bytes.length<24||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes.readUInt32BE(16)!==raw.width||bytes.readUInt32BE(20)!==raw.height)throw fail('INVALID_MODEL_OUTPUT');
    const id=crypto.randomUUID(),kind=isVideo?'reference':source.kind;
    const number=1+Math.max(0,...[...store.assets.values()].filter(asset=>asset.kind===kind).map(asset=>Number(asset.alias?.match(/(\d+)$/)?.[1])||0));
    const output={id,kind,name:`${operation}-${source.name.replace(/\.[^.]+$/,'')}.${suffix}`,mime:isVideo?'video/mp4':'image/png',size:bytes.length,createdAt:new Date().toISOString(),url:`/api/assets/${id}/file`,source:'generated',alias:`@${isVideo?'参考视频':'图片'}${number}`,width:raw.width,height:raw.height,...(isVideo?{duration:raw.duration}:{}),processing:{tool:input.tool,taskId:task.id,method:model.method,sourceAssetIds:input.assetIds,label:descriptions[operation],model:model.name,modelSha256:model.sha256}};
    publishedPath=join(resolve(dataDir),'assets',id);await writeFile(publishedPath,bytes,{mode:0o600,flag:'wx'});signal?.throwIfAborted();store.assets.set(id,output);publishedId=id;await store.persist();await onOutput(output);await onProgress(98,'视觉处理已保存真实结果');
    return {outputs:[output],mode:'local',executionMode:'local',label:descriptions[operation],summary:descriptions[operation],metadata:{provider:'local-vision',neural:true,operation,...raw,sourceAssetIds:input.assetIds,limitations:descriptions[operation]}};
  }catch(reason){if(publishedId){store.assets.delete(publishedId);await store.persist().catch(()=>{});}if(publishedPath)await rm(publishedPath,{force:true}).catch(()=>{});if(signal?.aborted)throw fail('CANCELLED');throw reason;}
  finally{await rm(directory,{recursive:true,force:true});}
}
