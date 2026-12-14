import type { Asset,CreativeInput,CreativeTask,ModelDescriptor } from './business';
import type { LocalStorage } from './creation';
export const REGION_LIMITS={maxSide:4096,maxPixels:16777216,maxBytes:20*1024*1024,maxPoints:20000,maxStrokes:300};
export interface RegionStroke {size:number;points:{x:number;y:number}[];}
export type RegionRequest=CreativeInput&{regionEdit:{sourceId:string;sessionId?:string;maskId?:string;guideId?:string};regionOperationId:string};
export type RegionTask=CreativeTask&{regionEdit?:RegionRequest['regionEdit'];regionOperationId?:string;billingSubmission?:string;checkpoint?:Record<string,Record<string,unknown>>};
export interface RegionDraft {tool:'region-edit';sourceId:string;sessionId?:string;operationId:string;prompt:string;modelId:string;referenceIds:string[];strokes:RegionStroke[];width:number;height:number;submissionIntent?:boolean;request?:RegionRequest;taskId?:string;updatedAt:string;}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
export function regionUuid():string{return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=Math.floor(Math.random()*16);return (c==='x'?n:n&3|8).toString(16);});}
export function validateRegionSource(asset:Asset,width:number,height:number):void {
  if(!uuid.test(asset.id)||asset.archived||!asset.mime.startsWith('image/'))throw new Error('只能编辑自己素材库中的有效图片');
  if(![width,height].every(value=>Number.isInteger(value)&&value>0&&value<=REGION_LIMITS.maxSide)||width*height>REGION_LIMITS.maxPixels)throw new Error('原图每边最多4096像素，总像素最多16777216');
  if(!Number.isFinite(asset.size)||asset.size<=0||asset.size>REGION_LIMITS.maxBytes)throw new Error('原图需为不超过20MB的有效文件');
}
export function regionStrokes(value:unknown,width:number,height:number):RegionStroke[]{
  if(!Array.isArray(value)||value.length>REGION_LIMITS.maxStrokes)throw new Error('涂抹记录无效或笔画过多');let points=0;
  for(const stroke of value){if(!stroke||!Number.isFinite(stroke.size)||stroke.size<=0||stroke.size>Math.max(width,height)*2||!Array.isArray(stroke.points)||!stroke.points.length)throw new Error('涂抹记录无法恢复');points+=stroke.points.length;if(points>REGION_LIMITS.maxPoints||stroke.points.some((p:{x:number;y:number})=>!p||![p.x,p.y].every(Number.isFinite)||p.x<0||p.y<0||p.x>width||p.y>height))throw new Error('涂抹坐标无效或超过容量');}
  return clone(value) as RegionStroke[];
}
/** Preview, transparent mask and red guide use this exact source-pixel geometry. */
export function drawRegion(context:RegionCanvasContext,strokes:RegionStroke[],color:string,scale:number):void {
  context.save();context.setFillStyle(color);context.setStrokeStyle(color);context.setLineCap('round');context.setLineJoin('round');
  for(const stroke of strokes){const first=stroke.points[0];if(!first)continue;context.setLineWidth(stroke.size*scale);context.beginPath();context.arc(first.x*scale,first.y*scale,stroke.size*scale/2,0,Math.PI*2);context.fill();if(stroke.points.length>1){context.beginPath();context.moveTo(first.x*scale,first.y*scale);for(const p of stroke.points.slice(1))context.lineTo(p.x*scale,p.y*scale);context.stroke();}}
  context.restore();
}
export function regionInput(draft:RegionDraft,source:Asset,model:ModelDescriptor|undefined,references:Asset[],mask?:Asset,guide?:Asset):RegionRequest {
  validateRegionSource(source,draft.width,draft.height);if(!draft.prompt.trim()||draft.prompt.length>16000)throw new Error('请填写1–16000字修改说明');
  if(!model||model.kind!=='image'||model.protocol==='ycapi'||model.executionMode!=='live'||!model.capabilities.resolutions.some(r=>r.toLowerCase()==='1k'))throw new Error('请选择已连接且支持1K精修的图片模型');
  if(!!mask!==!!guide||draft.strokes.length>0&&!mask)throw new Error('请先导出配套透明蒙版和标注图');
  const images=[source,...(guide?[guide]:[]),...references];if(new Set(images.map(a=>a.id)).size!==images.length||mask&&images.some(a=>a.id===mask.id))throw new Error('精修图片不能重复');
  if(images.length>Math.min(14,model.capabilities.maxImages))throw new Error('实际参考图片超出当前模型容量');
  for(const asset of [...images,...(mask?[mask]:[])])if(asset.archived||!uuid.test(asset.id)||!asset.mime.startsWith('image/'))throw new Error('所选图片已失效');
  if(mask&&mask.mime!=='image/png')throw new Error('蒙版必须是透明PNG');
  const prompt=draft.prompt.trim().replace(/@图片([1-9]\d*)(?!\d)/g,(_token,digits)=>{const index=Number(digits);if(!Number.isSafeInteger(index)||index>references.length+1)throw new Error('图片引用不存在，请按列表编号填写');return '@图片'+(mask&&index>=2?index+1:index);});
  return {tool:'image',prompt,assetIds:[source.id,...(mask&&guide?[mask.id,guide.id]:[]),...references.map(a=>a.id)],settings:{modelId:model.id,ratio:'auto',imageResolution:'1k',resolution:'1K',format:'png',count:1},regionEdit:{sourceId:source.id,...(draft.sessionId?{sessionId:draft.sessionId}:{}),...(mask&&guide?{maskId:mask.id,guideId:guide.id}:{})},regionOperationId:draft.operationId};
}
export function regionTaskMatches(draft:RegionDraft,task:RegionTask):boolean{return uuid.test(task.id)&&task.tool==='image'&&task.regionOperationId===draft.operationId&&task.regionEdit?.sourceId===draft.sourceId&&(task.regionEdit.sessionId||'')===(draft.sessionId||'');}
export function safeNewRegion(task:RegionTask):boolean{return task.status==='succeeded'||['failed','cancelled'].includes(task.status)&&task.billingSubmission==='none'&&task.recovery?.code!=='AMBIGUOUS_UPSTREAM_SUBMISSION'&&!task.outputs.length&&!Object.values(task.checkpoint||{}).some(value=>Object.values(value||{}).some(Boolean));}
export class RegionStore {
  constructor(private readonly storage:LocalStorage,private readonly base:string){}
  private key(owner:string,source:string,session=''){if(!/^[A-Za-z0-9_-]{1,100}$/.test(owner)||owner==='anonymous'||!uuid.test(source)||session&&!uuid.test(session)||!this.base)throw new Error('图片编辑身份或来源无效');return 'yunshu.mp.region.v1:'+encodeURIComponent(this.base)+':'+owner+':'+source+':'+session;}
  read(owner:string,source:string,session=''):RegionDraft|undefined{const raw=this.storage.getStorageSync(this.key(owner,source,session));if(raw===undefined||raw===null||raw==='')return undefined;const value=raw as RegionDraft;if(!value||value.tool!=='region-edit'||value.sourceId!==source||(value.sessionId||'')!==session||!uuid.test(value.operationId)||!Array.isArray(value.referenceIds)||value.referenceIds.some(id=>!uuid.test(id))||typeof value.prompt!=='string'||typeof value.modelId!=='string'||value.taskId&&!uuid.test(value.taskId)||value.submissionIntent&&(!value.request||value.request.regionOperationId!==value.operationId))throw new Error('原编辑记录无法确认，请先核对任务中心');regionStrokes(value.strokes,value.width,value.height);return clone(value);}
  private put(owner:string,draft:RegionDraft){if(JSON.stringify(draft).length>700000)throw new Error('编辑记录超出容量，未覆盖原记录');this.storage.setStorageSync(this.key(owner,draft.sourceId,draft.sessionId),clone(draft));}
  save(owner:string,draft:RegionDraft):void{const old=this.read(owner,draft.sourceId,draft.sessionId);if(old&&(old.operationId!==draft.operationId||old.submissionIntent||old.taskId))throw new Error('原操作已提交或由另一页面更新，请只读核对');this.put(owner,draft);}
  claim(owner:string,draft:RegionDraft,request:RegionRequest):void{const old=this.read(owner,draft.sourceId,draft.sessionId);if(!old||old.operationId!==draft.operationId||old.submissionIntent||old.taskId)throw new Error('已有提交记录，未再次发送');if(JSON.stringify(old)!==JSON.stringify(draft))throw new Error('编辑稿已由另一页面修改，请重新读取后再确认');this.put(owner,{...draft,submissionIntent:true,request,updatedAt:new Date().toISOString()});}
  settle(owner:string,draft:RegionDraft,task:RegionTask):RegionDraft{const old=this.read(owner,draft.sourceId,draft.sessionId);if(!old||old.operationId!==draft.operationId||!old.submissionIntent||!regionTaskMatches(old,task)||old.taskId&&old.taskId!==task.id)throw new Error('原任务与编辑操作不符');const next={...old,taskId:task.id};this.put(owner,next);return next;}
  newOperation(owner:string,draft:RegionDraft,task:RegionTask):RegionDraft{const old=this.read(owner,draft.sourceId,draft.sessionId);if(!old||old.operationId!==draft.operationId||old.taskId!==task.id||!regionTaskMatches(old,task)||!safeNewRegion(task))throw new Error('原任务仍未安全核对，请先查询或恢复');const next={...old,operationId:regionUuid(),submissionIntent:undefined,request:undefined,taskId:undefined,strokes:[],updatedAt:new Date().toISOString()};this.put(owner,next);return next;}
}
