import { existsSync,statSync } from 'node:fs';
import { chmod,copyFile,mkdir,mkdtemp,open,readFile,readdir,rm,stat,statfs,writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { findFfmpeg } from './media-files.mjs';
import { HttpError } from '../validation.mjs';
import { runLocalMedia } from '../media-concurrency.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const failure=(message,code='INTERPOLATION_FAILED',status=503)=>new HttpError(status,message,code);
const check=signal=>{if(signal?.aborted)throw failure('神经插帧已停止','CANCELLED',499);};
const regular=path=>{try{return statSync(path).isFile();}catch{return false;}};
const configFor=(config={})=>({binaryPath:resolve(config.binaryPath||join(root,'.models/interpolation/rife-ncnn-vulkan')),modelDir:resolve(config.modelDir||join(root,'.models/interpolation/rife-v4.6')),manifestPath:resolve(config.manifestPath||join(root,'.models/interpolation/install.json')),ffmpegPath:config.ffmpegPath,gpu:String(config.gpu??'0'),threads:config.threads||'1:1:1',timeoutMs:config.timeoutMs||30*60*1000,maxDuration:config.maxDuration||30,maxSourceFrames:config.maxSourceFrames||300,maxPixels:config.maxPixels||1280*720,maxTempBytes:config.maxTempBytes||1024*1024*1024,minFreeBytes:config.minFreeBytes??512*1024*1024});
export function neuralInterpolationInfo(config={}) {
  const selected=configFor(config),ready=regular(selected.binaryPath)&&existsSync(selected.modelDir)&&regular(selected.manifestPath);
  return {configured:ready,provider:'rife-ncnn-vulkan',model:'RIFE v4.6',neuralFrameInterpolation:true,limits:{maxDuration:selected.maxDuration,maxSourceFrames:selected.maxSourceFrames,maxPixels:selected.maxPixels,maxTempBytes:selected.maxTempBytes},missing:ready?[]:['rife-model-installation']};
}
function command(binary,args,options={}) { return runLocalMedia(()=>rawCommand(binary,args,options),{signal:options.signal}); }
async function rawCommand(binary,args,{signal,timeout=600000,acceptNonzero=false}={}) {
  check(signal);return await new Promise((resolveCommand,reject)=>{const child=spawn(binary,args,{stdio:['ignore','ignore','pipe'],detached:process.platform!=='win32'});let stderr='',settled=false,timer,killTimer;
    const kill=()=>{const send=name=>{try{process.platform==='win32'?child.kill(name):process.kill(-child.pid,name);}catch{}};send('SIGTERM');killTimer=setTimeout(()=>send('SIGKILL'),750);killTimer.unref();};
    const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);clearTimeout(killTimer);signal?.removeEventListener('abort',abort);error?reject(error):resolveCommand(result);};
    const abort=()=>{kill();};signal?.addEventListener('abort',abort,{once:true});timer=setTimeout(()=>{kill();},timeout);timer.unref();
    child.stderr.setEncoding('utf8');child.stderr.on('data',chunk=>{if(stderr.length<2*1024*1024)stderr+=chunk;});child.once('error',()=>finish(failure('神经插帧执行环境不可用，请完成模型安装','INTERPOLATION_RUNTIME_MISSING')));child.once('close',code=>{if(signal?.aborted){finish(failure('神经插帧已停止','CANCELLED',499));return;}if(code!==0&&!acceptNonzero){finish(failure('神经插帧或编码执行失败，未返回滤镜或模拟替代结果'));return;}finish(null,{code,stderr});});
  });
}
async function verifyInstallation(selected) {
  if(!neuralInterpolationInfo(selected).configured)throw failure('RIFE神经插帧模型尚未安装，请运行插帧模型安装程序','INTERPOLATION_NOT_INSTALLED');
  let manifest;try{manifest=JSON.parse(await readFile(selected.manifestPath,'utf8'));}catch{throw failure('RIFE安装清单不可读取，请重新安装','INTERPOLATION_INTEGRITY');}
  if(manifest.model!=='RIFE v4.6'||!Array.isArray(manifest.files)||!manifest.files.length)throw failure('RIFE安装清单不正确，请重新安装','INTERPOLATION_INTEGRITY');
  for(const file of manifest.files){if(typeof file.relativePath!=='string'||!/^rife-ncnn-vulkan$|^rife-v4\.6\/[a-z0-9_.-]+$/.test(file.relativePath)||!/^[a-f0-9]{64}$/.test(file.sha256))throw failure('RIFE安装清单不正确','INTERPOLATION_INTEGRITY');const base=dirname(selected.manifestPath),path=join(base,file.relativePath),bytes=await readFile(path).catch(()=>{throw failure('RIFE模型文件缺失','INTERPOLATION_INTEGRITY');});if(createHash('sha256').update(bytes).digest('hex')!==file.sha256)throw failure('RIFE模型文件校验失败，请重新安装','INTERPOLATION_INTEGRITY');}
}
export async function probeInterpolationVideo(path,{ffmpegPath,signal}={}) {
  const ffmpeg=await findFfmpeg(ffmpegPath),{stderr}=await command(ffmpeg,['-nostdin','-hide_banner','-i',path],{signal,timeout:10000,acceptNonzero:true});
  const dimensions=/Video:[^\n]*?(?:,\s*|\s)(\d{1,5})x(\d{1,5})(?=[,\s]|$)/.exec(stderr),time=/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr),fps=Number(/([\d.]+) fps/.exec(stderr)?.[1]);
  if(!dimensions||!time||!Number.isFinite(fps)||fps<=0)throw failure('素材不是可解码的视频','INTERPOLATION_INVALID_SOURCE',400);
  return {width:Number(dimensions[1]),height:Number(dimensions[2]),duration:Number(time[1])*3600+Number(time[2])*60+Number(time[3]),fps,audio:/Audio:/.test(stderr)};
}
export function interpolationPlan(source,targetFps,limits={}) {
  const selected=configFor(limits),fps=targetFps===undefined||targetFps==='original'?source.fps*2:Number(targetFps);
  if(![30,60,source.fps*2].includes(fps)||!Number.isFinite(fps)||fps>120||fps<=source.fps)throw failure('目标帧率需高于原帧率；请选择30或60帧','INTERPOLATION_INVALID_FPS',400);
  if(!Number.isFinite(source.duration)||source.duration<=0||source.duration>selected.maxDuration||source.width*source.height>selected.maxPixels)throw failure('神经插帧支持30秒以内、最高1280×720像素；请先裁剪或缩小','INTERPOLATION_SOURCE_TOO_LARGE',400);
  const sourceFrames=Math.ceil(source.duration*source.fps),outputFrames=Math.round(source.duration*fps),tempBytes=source.width*source.height*4*(sourceFrames+outputFrames)+32*1024*1024;
  if(sourceFrames>selected.maxSourceFrames||tempBytes>selected.maxTempBytes)throw failure('插帧片段超过帧数或临时空间上限，请先缩短片段','INTERPOLATION_DISK_BUDGET',400);
  return {sourceFrames,outputFrames,sourceFps:source.fps,targetFps:fps,tempBytes};
}
/** RIFE creates every intermediate frame. No FFmpeg motion/filter fallback. */
export async function executeNeuralInterpolation(task,{store,dataDir,signal,onProgress=async()=>{},onOutput=async()=>{},config={}}) {
  if(!task||!['quality','interpolate'].includes(task.tool)||!Array.isArray(task.assetIds)||task.assetIds.length!==1)throw failure('神经插帧需提供一个视频素材','INTERPOLATION_INPUT',400);
  const id=task.assetIds[0],source=store.assets.get(id);if(!/^[a-f0-9-]{36}$/.test(id)||!source||source.archived||!source.mime?.startsWith('video/')||source.kind==='audio')throw failure('源视频不存在或已归档','INTERPOLATION_INPUT',400);
  check(signal);const selected=configFor(config);await verifyInstallation(selected);check(signal);
  const sourcePath=join(resolve(dataDir),'assets',id),handle=await open(sourcePath,constants.O_RDONLY|(constants.O_NOFOLLOW||0)).catch(()=>{throw failure('源视频无法读取','INTERPOLATION_INVALID_SOURCE',400);});
  try{const actual=await handle.stat();if(!actual.isFile()||actual.size>200*1024*1024||!actual.size)throw failure('源视频文件超过200MB或无效','INTERPOLATION_INVALID_SOURCE',400);}finally{await handle.close();}
  const ffmpeg=await findFfmpeg(selected.ffmpegPath),sourceInfo=await probeInterpolationVideo(sourcePath,{ffmpegPath:ffmpeg,signal}),plan=interpolationPlan(sourceInfo,task.settings?.fps,selected);
  const outputRoot=join(resolve(dataDir),'outputs');await mkdir(outputRoot,{recursive:true});const free=await statfs(outputRoot);if(Number(free.bavail)*Number(free.bsize)<plan.tempBytes+selected.minFreeBytes)throw failure('磁盘可用空间不足，未开始插帧，请清理空间或缩短片段','INTERPOLATION_DISK_SPACE',400);
  const directory=await mkdtemp(join(outputRoot,'rife-'));await chmod(directory,0o700);let publishedId,publishedPath;const started=Date.now();
  try {
    const input=join(directory,'input'),output=join(directory,'output');await mkdir(input);await mkdir(output);
    await onProgress(5,'从原视频解码真实画面');await command(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-i',sourcePath,'-map','0:v:0','-vf',`fps=${sourceInfo.fps}`,'-fps_mode','passthrough',join(input,'%08d.png')],{signal,timeout:selected.timeoutMs});
    const sourceFrames=(await readdir(input)).filter(name=>/^\d{8}\.png$/.test(name)).length;if(sourceFrames<2||sourceFrames>selected.maxSourceFrames)throw failure('实际解码帧数不在支持范围内','INTERPOLATION_SOURCE_TOO_LARGE',400);
    await onProgress(20,'RIFE v4.6正在推理中间画面');await command(selected.binaryPath,['-i',input,'-o',output,'-n',String(plan.outputFrames),'-m',selected.modelDir,'-g',selected.gpu,'-j',selected.threads,'-f','%08d.png'],{signal,timeout:selected.timeoutMs});
    const outputFrames=(await readdir(output)).filter(name=>/^\d{8}\.png$/.test(name)).length;if(outputFrames!==plan.outputFrames)throw failure('RIFE未返回完整目标帧数，未保存结果','INTERPOLATION_INVALID_OUTPUT');
    await onProgress(85,'编码插帧视频并恢复原音轨');const files=(await readdir(output)).filter(name=>/^\d{8}\.png$/.test(name)).sort(),startNumber=Number(files[0].slice(0,8)),temporary=join(directory,'result.mp4');
    await command(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-framerate',String(plan.targetFps),'-start_number',String(startNumber),'-i',join(output,'%08d.png'),'-i',sourcePath,'-map','0:v:0',...(sourceInfo.audio&&task.settings?.audio!==false?['-map','1:a:0','-c:a','aac','-b:a','192k']:['-an']),'-c:v','libx264','-pix_fmt','yuv420p','-crf','18','-t',String(sourceInfo.duration),'-movflags','+faststart',temporary],{signal,timeout:selected.timeoutMs});
    const result=await probeInterpolationVideo(temporary,{ffmpegPath:ffmpeg,signal}),audio=sourceInfo.audio&&task.settings?.audio!==false;if(result.width!==sourceInfo.width||result.height!==sourceInfo.height||Math.abs(result.duration-sourceInfo.duration)>.11||Math.abs(result.fps-plan.targetFps)>.1||result.audio!==audio)throw failure('插帧结果的时长、帧率、画幅或音轨验证失败','INTERPOLATION_INVALID_OUTPUT');
    const size=(await stat(temporary)).size;if(!size||size>200*1024*1024)throw failure('插帧输出文件无效或过大','INTERPOLATION_INVALID_OUTPUT');check(signal);publishedId=crypto.randomUUID();publishedPath=join(resolve(dataDir),'assets',publishedId);await copyFile(temporary,publishedPath,constants.COPYFILE_EXCL);await chmod(publishedPath,0o600);
    const asset={id:publishedId,kind:'reference',mime:'video/mp4',name:'RIFE插帧-'+source.name.replace(/\.[^.]+$/,'')+'.mp4',size,url:`/api/assets/${publishedId}/file`,width:result.width,height:result.height,duration:result.duration,createdAt:new Date().toISOString(),source:'generated',tool:'interpolate',taskId:task.id,processing:{tool:'interpolate',method:'rife-ncnn-vulkan',model:'RIFE v4.6',sourceAssetIds:[source.id],label:'RIFE神经网络插帧，保留原视频画面与原音轨'}};
    store.assets.set(asset.id,asset);await store.persist();await onOutput(asset);await onProgress(98,'RIFE神经插帧完成并保存');
    return {outputs:[asset],mode:'local',executionMode:'local',summary:'RIFE v4.6真实神经插帧',label:'RIFE v4.6真实神经插帧',metadata:{provider:'rife-ncnn-vulkan',model:'RIFE v4.6',neural:true,neuralFrameInterpolation:true,sourceFps:sourceInfo.fps,targetFps:result.fps,sourceFrames,outputFrames,audio,duration:result.duration,sourceDuration:sourceInfo.duration,width:result.width,height:result.height,elapsedSeconds:(Date.now()-started)/1000,sourceAssetIds:[id]}};
  } catch(error) {if(publishedId){store.assets.delete(publishedId);await store.persist().catch(()=>{});}if(publishedPath)await rm(publishedPath,{force:true});check(signal);throw error;} finally {await rm(directory,{recursive:true,force:true});}
}
