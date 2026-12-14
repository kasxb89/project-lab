// Explicit operator stages only. The upload-fix stage is a one-time operator
// decision after the recorded free upload failed before any paid image POST.
// Rerunning a stage queries its recorded job, including failed jobs; unknown local
// POST outcomes require manual reconciliation and never issue another create.
import { mkdir, readFile, writeFile, rename, open, unlink } from 'node:fs/promises';
import { unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute=promisify(execFile),stage=process.argv[2],base='http://127.0.0.1:4199';
const stages=['i2i','i2i-after-upload-fix','chat','director'];
if (!['status',...stages].includes(stage)) throw new Error('请选择显式阶段：status、i2i、i2i-after-upload-fix、chat 或 director。');
const directory=resolve('.data/live-i2i-deepseek-2026-10-21'),evidence=resolve('verification/live-i2i-deepseek-2026-10-21');
const source=resolve('verification/live-mainflow-2026-10-21/generated-mug.png'),controlPath=join(directory,'acceptance-control.json');
const session=JSON.parse(await readFile(join(directory,'acceptance-session.json'),'utf8'));
if(session.ownerId!=='i2i-acceptance'||!/^[a-f0-9]{64}$/.test(session.token))throw new Error('请先由操作者启动专用验收服务器。');
await mkdir(evidence,{recursive:true,mode:0o700});
// Serialize operator drivers as well as the server's network reservations.
if(stage!=='status'){
 const lockPath=controlPath+'.lock';let lock;
 try{lock=await open(lockPath,'wx',0o600);}catch(error){if(error.code!=='EEXIST')throw error;let stale=false;try{const previous=JSON.parse(await readFile(lockPath,'utf8'));process.kill(previous.pid,0);}catch(probe){if(probe.code==='ESRCH')stale=true;}if(!stale)throw new Error('另一个验收driver仍在执行或锁无法确认；不会并发提交。');await unlink(lockPath);lock=await open(lockPath,'wx',0o600);}
 await lock.writeFile(JSON.stringify({pid:process.pid,at:new Date().toISOString()}));await lock.close();process.on('exit',()=>{try{unlinkSync(lockPath);}catch{}});
}
let control;
try {control=JSON.parse(await readFile(controlPath,'utf8'));} catch(error){if(error.code!=='ENOENT')throw new Error('验收控制记录无法读取，不会重置。');control={version:1,ownerId:session.ownerId,stages:{}};if(stage!=='status'){try{await writeFile(controlPath+'.initialized','i2i-driver-2026-10-21\n',{mode:0o600,flag:'wx'});await writeFile(controlPath,JSON.stringify(control,null,2)+'\n',{mode:0o600,flag:'wx'});}catch{throw new Error('已初始化的driver控制记录缺失或无法写入；禁止重置。');}}}
if(control.version!==1||control.ownerId!==session.ownerId||!control.stages||typeof control.stages!=='object'||Array.isArray(control.stages)||Object.entries(control.stages).some(([key,entry])=>!stages.includes(key)||!entry||typeof entry!=='object'||entry.intent!==true||entry.jobId!==undefined&&!/^[a-f0-9-]{36}$/.test(entry.jobId)))throw new Error('验收控制记录无效。');
if(stage==='i2i-after-upload-fix'&&!control.stages[stage]){
 const original=control.stages.i2i,ledger=JSON.parse(await readFile(join(directory,'i2i-request-ledger.json'),'utf8'));
 if(!original?.jobId||ledger.attempts.some(item=>item.kind==='image')||!ledger.uploadGrants?.length)throw new Error('仅允许已记录免费上传失败、尚无生图请求且操作者已追加上传额度时进行一次新建。');
 const previous=await api('/api/creative/jobs/'+original.jobId);
 if(previous.status!=='failed'||previous.metadata?.recovery?.code==='UNKNOWN_SUBMISSION')throw new Error('原图生图任务未确认失败；禁止新建。');
}
async function saveControl(){const temporary=controlPath+'.'+randomUUID()+'.tmp';await writeFile(temporary,JSON.stringify(control,null,2)+'\n',{mode:0o600,flag:'wx'});await rename(temporary,controlPath);}
async function api(path,body,form=false){
 const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+session.token,'X-Workspace-Owner':session.ownerId,...(body===undefined||form?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:form?body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 let value;try{value=await response.json();}catch{throw new Error('本地验收接口未返回JSON；请查询既有记录，不要重新提交。');}
 if(!response.ok)throw Object.assign(new Error(typeof value.error==='string'?value.error:'本地验收请求失败'),{code:value.code,status:response.status});return value;
}
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function probe(file){const ffprobe='/opt/homebrew/bin/ffprobe';const {stdout}=await execute(ffprobe,['-v','error','-select_streams','v:0','-show_entries','stream=width,height,codec_name','-of','json',file]);const details=JSON.parse(stdout).streams?.[0];if(!details?.width||!details.height)throw new Error('图片不能解码或尺寸无效。');return details;}
async function inputAsset(){
 const bytes=await readFile(source),sha256=digest(bytes);
 if(control.input){if(control.input.sha256!==sha256)throw new Error('自产参考图已变化；不能继续使用旧验收绑定。');if(control.input.assetId){const assets=await api('/api/assets');const asset=assets.find(item=>item.id===control.input.assetId);if(!asset||asset.archived)throw new Error('已有参考图缺失；禁止静默重新导入。');return asset;}throw new Error('之前本地导入结果未知，需先人工核对素材记录。');}
 const dimensions=await probe(source);control.input={intent:true,sha256,bytes:bytes.length,dimensions,at:new Date().toISOString()};await saveControl();
 const form=new FormData();form.append('kind','product');form.append('file',new Blob([bytes],{type:'image/png'}),'synthetic-white-mug.png');form.append('metadata',JSON.stringify({width:dimensions.width,height:dimensions.height}));
 const asset=await api('/api/assets',form,true);control.input.assetId=asset.id;await saveControl();await writeFile(join(evidence,'input.json'),JSON.stringify({source,sha256,bytes:bytes.length,dimensions,assetId:asset.id},null,2));return asset;
}
function stable(task){return Object.fromEntries(['id','tool','mode','status','stage','progress','prompt','settings','assetIds','assetRoles','skill','outputs','text','metadata','error','createdAt','updatedAt'].filter(key=>task[key]!==undefined).map(key=>[key,task[key]]));}
async function waitJob(id){
 let previous='';for(let i=0;i<600;i++){const task=await api('/api/creative/jobs/'+id),state=task.status+':'+task.stage;if(state!==previous||i%30===0){console.log(JSON.stringify({stage,jobId:id,status:task.status,progress:task.progress,step:task.stage}));previous=state;}
 if(!['queued','running'].includes(task.status)){await writeFile(join(evidence,stage+'-job.json'),JSON.stringify(stable(task),null,2));if(task.status!=='succeeded')throw new Error(task.error||'原任务未成功；不会重新提交。');if(task.mode!=='live')throw new Error('验收必须是真实模型执行。');return task;}await delay(2000);}throw new Error('等待结束；仅查询原任务，不自动resume/retry。');
}
async function createJob(request){
 const existing=control.stages[stage];if(existing?.jobId)return waitJob(existing.jobId);if(existing?.intent)throw new Error('之前本地创建结果未知；禁止再发创建请求。');
 const quote=await api('/api/creative/quote',request);await writeFile(join(evidence,stage+'-quote.json'),JSON.stringify(quote,null,2));
 const entry=control.stages[stage]={intent:true,requestHash:digest(JSON.stringify(request)),at:new Date().toISOString()};await saveControl();
 const task=await api('/api/creative/jobs',{...request,quoteFingerprint:quote.fingerprint});entry.jobId=task.id;await saveControl();return waitJob(task.id);
}
if(stage==='status'){
 let ledger;try{const saved=JSON.parse(await readFile(join(directory,'i2i-request-ledger.json'),'utf8'));ledger={limits:saved.limits,counts:Object.fromEntries(Object.keys(saved.limits).map(kind=>[kind,saved.attempts.filter(item=>item.kind===kind).length])),tasks:saved.tasks.map(item=>item.id)};}catch{throw new Error('验收账本不可读取。');}
 console.log(JSON.stringify({ownerId:session.ownerId,stages:control.stages,ledger,models:await api('/api/models')},null,2));
}else if(stage==='chat'){
 const task=await createJob({tool:'chat',prompt:'请用中文写一句不超过40字的白色陶瓷杯产品展示文案。这里只提供文字信息，请勿声称看过图片，不要编造容量、品牌、价格或功效。',assetIds:[],settings:{}});await writeFile(join(evidence,'chat.txt'),task.text||'');console.log(JSON.stringify({stage,jobId:task.id,model:task.metadata?.textModel,characters:task.text?.length,mediaCreated:task.outputs.length}));
}else{
 const asset=await inputAsset(),common={assetIds:[asset.id],assetRoles:{[asset.id]:stage.startsWith('i2i')?'reference':'product'}};
 if(stage==='director'){
  const task=await createJob({...common,tool:'director',skill:'商品展示',prompt:'根据实际参考图，只为同一白色陶瓷杯编写4秒竖屏商品展示分镜。保留杯形、手柄和可见外观。只用一个缓慢靠近的连续镜头；不要人物、字幕、台词、音轨、品牌或功效。返回完整可编辑JSON导演稿，不创建任何媒体。',settings:{ratio:'9:16',duration:4,resolution:'480p',audio:false}});
  if(!task.metadata?.director||task.metadata?.textModel!=='deepseek-flash')throw new Error('未得到官方DeepSeek实际视觉输入的完整导演稿。');await writeFile(join(evidence,'director-plan.json'),JSON.stringify(task.metadata.director,null,2));console.log(JSON.stringify({stage,jobId:task.id,model:task.metadata.textModel,scenes:task.metadata.director.scenes.length,mediaCreated:task.outputs.length}));
 }else{
  const task=await createJob({...common,tool:'image',prompt:'基于这张真实参考图片，仅将背景和底座改为柔和赤陶橙色（terracotta orange）。严格保留同一只白色陶瓷杯的杯口、杯身、单个圆弧手柄、摆放角度、构图、材质与柔和侧光；杯子保持白色。不要新增物体、文字、标志、标签、水印或人物。只生成一张竖幅成品图。',settings:{modelId:'toapis-image',ratio:'9:16',imageResolution:'1k',format:'png',language:'无文案'}});
  const asset=task.outputs.find(item=>item.mime?.startsWith('image/'));if(!asset||task.outputs.length!==1)throw new Error('未返回单张真实成图。');
  const response=await fetch(base+asset.url,{headers:{Authorization:'Bearer '+session.token,'X-Workspace-Owner':session.ownerId},signal:AbortSignal.timeout(60000)});if(!response.ok)throw new Error('下载已保存本地成图失败。');const bytes=Buffer.from(await response.arrayBuffer()),file=join(evidence,'terracotta-mug.png');await writeFile(file,bytes,{mode:0o600});
  const dimensions=await probe(file);await execute('/opt/homebrew/bin/ffmpeg',['-nostdin','-v','error','-i',file,'-f','null','-']);
  const pixels=dimensions.width*dimensions.height,relativeRatioError=Math.abs((dimensions.width/dimensions.height)/(9/16)-1),outputSha256=digest(bytes),validationErrors=[];
  if(dimensions.width<512||dimensions.height<512||pixels>=4000000)validationErrors.push('实际宽高须至少512像素且总像素小于4M');
  if(relativeRatioError>.02)validationErrors.push('实际宽高比超出9:16约2%的容差');
  if(outputSha256===control.input.sha256)validationErrors.push('输出与输入字节完全相同');
  await writeFile(join(evidence,'i2i-result.json'),JSON.stringify({jobId:task.id,assetId:asset.id,inputSha256:control.input.sha256,outputSha256,bytes:bytes.length,dimensions,pixels,requestedResolution:'1k',requestedRatio:'9:16',exactTierDimensionsGuaranteed:false,relativeRatioError,ratioTolerance:.02,validationErrors,model:task.metadata?.imageModel,provider:task.metadata?.imageProvider,completeDecode:true,visualApproval:'pending-human-review',file},null,2));
  if(validationErrors.length)throw new Error(validationErrors.join('；')+'。已保存实际结果，请人工核对，不会重试。');
  console.log(JSON.stringify({stage,file,jobId:task.id,...dimensions,requestedResolution:'1k',exactTierDimensionsGuaranteed:false,visualApproval:'pending-human-review'}));
 }
}
