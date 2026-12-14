const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const REGION_LIMITS = Object.freeze({ maxSide:4096, maxPixels:16_777_216, maxBytes:20*1024*1024, maxPoints:20_000, maxStrokes:300 });
export function canonicalRegionAssetUrl(asset) {
  if (!UUID.test(asset?.id || '') || !asset?.mime?.startsWith('image/')) throw new Error('只能编辑当前工作区中已保存的图片');
  return `/api/assets/${asset.id}/file`;
}
export function validateRegionSource(asset,width,height) {
  canonicalRegionAssetUrl(asset);
  if (![width,height].every(value=>Number.isInteger(value)&&value>0&&value<=REGION_LIMITS.maxSide) || width*height>REGION_LIMITS.maxPixels) throw new Error('图片最长边不能超过 4096 像素，且总像素不能超过 16,777,216');
  if (!Number.isFinite(asset.size) || asset.size<=0 || asset.size>REGION_LIMITS.maxBytes) throw new Error('原图文件不能超过 20 MB');
  return {width,height};
}
export function regionPoint(clientX,clientY,rect,width,height) {
  if (![clientX,clientY,rect?.left,rect?.top,rect?.width,rect?.height,width,height].every(Number.isFinite) || rect.width<=0 || rect.height<=0) throw new Error('画布尺寸无效');
  return {x:Math.max(0,Math.min(width,(clientX-rect.left)*width/rect.width)),y:Math.max(0,Math.min(height,(clientY-rect.top)*height/rect.height))};
}
export function normalizeRegionStrokes(value,width,height) {
  if (!Array.isArray(value) || value.length>REGION_LIMITS.maxStrokes) return [];
  let count=0;
  const strokes=[];
  for (const stroke of value) {
    if (!stroke || !Number.isFinite(stroke.size) || stroke.size<=0 || stroke.size>Math.max(width,height)*2 || !Array.isArray(stroke.points) || !stroke.points.length) return [];
    count+=stroke.points.length;if(count>REGION_LIMITS.maxPoints)return [];
    if(!stroke.points.every(point=>point&&Number.isFinite(point.x)&&Number.isFinite(point.y)&&point.x>=0&&point.x<=width&&point.y>=0&&point.y<=height))return [];
    strokes.push({size:stroke.size,points:stroke.points.map(({x,y})=>({x,y}))});
  }
  return strokes;
}
// The same native-pixel path draws the blue preview, transparent mask and red guide.
// A click is a filled circle; round caps keep strokes continuous between events.
export function drawRegionStrokes(context,strokes,color) {
  context.save();context.globalCompositeOperation='source-over';context.fillStyle=color;context.strokeStyle=color;context.lineCap='round';context.lineJoin='round';
  for(const stroke of strokes){
    if(!stroke.points.length)continue;
    context.lineWidth=stroke.size;context.beginPath();context.arc(stroke.points[0].x,stroke.points[0].y,stroke.size/2,0,Math.PI*2);context.fill();
    if(stroke.points.length>1){context.beginPath();context.moveTo(stroke.points[0].x,stroke.points[0].y);for(const point of stroke.points.slice(1))context.lineTo(point.x,point.y);context.stroke();}
  }
  context.restore();
}
export function regionWirePrompt(prompt,{masked=false,referenceCount=0}={}) {
  // UI numbering never changes when strokes are added or removed. Convert only
  // explicit mention tokens, once, when constructing an immutable wire request.
  return prompt.replace(/@图片([1-9]\d*)(?!\d)/g,(token,digits)=>{
    const index=Number(digits);if(!Number.isSafeInteger(index)||index>referenceCount+1)throw new Error(`引用的${token}不存在，请重新选择参考素材`);
    return '@图片'+(masked&&index>=2?index+1:index);
  });
}
export function buildRegionRequest({source,sessionId,prompt,model,references=[],mask,guide}) {
  canonicalRegionAssetUrl(source);
  if(!prompt?.trim())throw new Error('请描述希望如何修改图片');
  if(!model || model.kind!=='image' || model.executionMode!=='live')throw new Error('当前没有可执行的真实图片模型，请先配置模型');
  if(!model.capabilities?.resolutions?.some(value=>value.toLowerCase()==='1k'))throw new Error('当前模型不支持 1K 图片');
  if(Boolean(mask)!==Boolean(guide))throw new Error('蒙版和标注图必须同时提供');
  for(const asset of [...references,...(mask?[mask,guide]:[])])canonicalRegionAssetUrl(asset);
  const providerRefs=[source,...(guide?[guide]:[]),...references];
  if(new Set(providerRefs.map(asset=>asset.id)).size!==providerRefs.length || (mask&&providerRefs.some(asset=>asset.id===mask.id)))throw new Error('原图、蒙版、标注图和参考图不能重复');
  if(providerRefs.length>model.capabilities.maxImages)throw new Error(`当前模型最多支持 ${model.capabilities.maxImages} 张实际参考图，请减少参考素材`);
  return {tool:'image',prompt:regionWirePrompt(prompt.trim(),{masked:Boolean(mask),referenceCount:references.length}),assetIds:[source.id,...(mask?[mask.id,guide.id]:[]),...references.map(asset=>asset.id)],settings:{modelId:model.id,ratio:'auto',imageResolution:'1k',resolution:'1K',format:'png',count:1},regionEdit:{sourceId:source.id,...(sessionId?{sessionId}:{}),...(mask?{maskId:mask.id,guideId:guide.id}:{})}};
}
export function regionRecoveryState(data) {
  if(data?.taskId&&UUID.test(data.taskId))return 'query';
  if(data?.submissionIntent)return 'unknown';
  return 'editing';
}
export function claimRegionIntent(storage,key,next) {
  if(next?.submissionIntent!==true||!UUID.test(next?.operationId||''))throw new Error('无效的编辑提交意图');
  const previous=storage.getItem(key);
  if(previous){
    let value;try{value=JSON.parse(previous);}catch{throw new Error('编辑记录无法读取，请先核对任务队列，未重复发送');}
    if(value?.operationId===next.operationId&&(value.submissionIntent||value.taskId))throw new Error('本次操作已经保存创建意图，请查询原任务');
    if(value?.operationId&&value.operationId!==next.operationId)throw new Error('另一窗口已更新编辑操作，请关闭后重新打开');
  }
  storage.setItem(key,JSON.stringify(next));return next;
}
export function safeNewRegionOperation(task) {
  if(!UUID.test(task?.id||''))return false;
  if(task.status==='succeeded')return true;
  if(!['failed','cancelled'].includes(task.status)||task.billingSubmission!=='none'||task.recovery?.code==='AMBIGUOUS_UPSTREAM_SUBMISSION')return false;
  const checkpoint=task.checkpoint||{};
  return !['pending','taskIds','completed','results','outputs'].some(key=>Object.values(checkpoint[key]||{}).some(Boolean))&&!task.outputs?.length;
}
// Every write to this key, including autosave and result delivery, runs through
// the same cross-tab lock. No caller can read an old draft and write it back
// after a submission claim. Network waits needed for a new operation keep the
// lock until a fresh, safely terminal task has actually been checked.
export function createRegionCheckpointStorage({storage,key,withLock}) {
  const read=()=>{const raw=storage.getItem(key);if(!raw)return null;try{return JSON.parse(raw);}catch{throw new Error('编辑记录无法读取，请先核对任务队列，未重复发送');}};
  const put=value=>{storage.setItem(key,JSON.stringify(value));return value;};
  const match=(value,operationId)=>{if(!value||value.operationId!==operationId)throw new Error('另一窗口已更新编辑操作，请关闭后重新打开');};
  return {read,
    restore:next=>withLock(key,()=>{
      const previous=read();if(!previous)return put(next);match(previous,next.operationId);
      if(previous.submissionIntent&&!next.submissionIntent)return previous;
      for(const field of ['taskId','recordId'])if(previous[field]&&next[field]&&previous[field]!==next[field])throw new Error('已保存的任务记录不一致，请先核对原任务');
      return put({...previous,...next,...(previous.submissionIntent?{submissionIntent:true,request:previous.request||next.request}:{}),...Object.fromEntries(['taskId','recordId','deliveredTaskId'].filter(field=>previous[field]).map(field=>[field,previous[field]]))});
    }),
    saveEditing:next=>withLock(key,()=>{
      const previous=read();if(previous)match(previous,next.operationId);
      if(previous?.submissionIntent||previous?.taskId)throw new Error('本次操作已经保存创建意图，请查询原任务');
      if(next.submissionIntent||next.taskId)throw new Error('提交标记只能由安全提交流程写入');
      return put(next);
    }),
    claim:next=>withLock(key,()=>claimRegionIntent(storage,key,next)),
    patch:(operationId,change)=>withLock(key,()=>{
      const previous=read();match(previous,operationId);
      if(Object.keys(change).some(key=>!['recordId','taskId','deliveredTaskId'].includes(key)))throw new Error('提交记录不能被普通草稿覆盖');
      for(const field of ['recordId','taskId','deliveredTaskId'])if(change[field]!==undefined&&(!UUID.test(change[field])||previous[field]&&previous[field]!==change[field]))throw new Error('已保存的任务记录不能替换');
      if(change.deliveredTaskId&&change.deliveredTaskId!==(previous.taskId||change.taskId))throw new Error('交付结果必须属于已保存的任务');
      return put({...previous,...change,updatedAt:new Date().toISOString()});
    }),
    startNew:(operationId,next,loadTask)=>withLock(key,async(assertHeld=()=>{})=>{
      const previous=read();match(previous,operationId);
      if(!previous.taskId)throw new Error('原提交结果尚未确认，请先查询原任务');
      const task=await loadTask(previous.taskId);
      assertHeld();
      if(task?.id!==previous.taskId||!safeNewRegionOperation(task))throw new Error('原任务仍有未核对的上游提交，请先恢复或查询原任务');
      if(next.operationId===operationId||next.submissionIntent||next.taskId||next.sourceId!==previous.sourceId||(next.sessionId||'')!==(previous.sessionId||''))throw new Error('新的编辑操作与原图或会话不匹配');
      return put(next);
    })
  };
}
export function sameRegionQuote(first,second) {
  return Boolean(first&&second&&typeof second.fingerprint==='string'&&second.fingerprint&&first.fingerprint===second.fingerprint&&first.credits===second.credits&&second.sufficientBalance&&Number.isFinite(second.credits)&&second.credits>=0);
}
export class RegionQuoteChanged extends Error {constructor(quote){super('报价已变化，请重新确认后再发送');this.quote=quote;}}
// One controller belongs to one explicit editing operation. Once intent is durable,
// even a rejected/lost POST response cannot return this operation to submit-ready.
export function createRegionSubmitter({quote,writeIntent,generate,saveTask,onUnknown=async()=>{},isActive=()=>true}) {
  let state='idle';
  return {get state(){return state;},async submit(request,acceptedQuote){
    if(state!=='idle')throw new Error('本次操作已有创建意图，请查询已保存任务，不要重复发送');
    state='checking';let intent=false;
    try{
      const current=await quote(request);if(!sameRegionQuote(acceptedQuote,current))throw new RegionQuoteChanged(current);
      if(!isActive())throw new Error('编辑器已关闭，未提交生成');
      await writeIntent({...request,quoteFingerprint:current.fingerprint});intent=true;state='submitted';
      if(!isActive())throw new Error('创建意图已保存，但编辑器已关闭；请核对任务记录');
      const task=await generate({...request,quoteFingerprint:current.fingerprint});
      if(!UUID.test(task?.id||''))throw new Error('生成服务没有返回有效任务 ID，请核对任务记录');
      state='known';await saveTask(task);return task;
    }catch(error){
      if(intent){state=state==='known'?'known':'unknown';await onUnknown(error).catch(()=>{});}
      else state='idle';
      throw error;
    }
  }};
}
