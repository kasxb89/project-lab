import type { RoleRecord } from './roles';
import type { Asset, CreativeInput, CreativeTask, ImageSetPlan, ModelDescriptor } from './business';
import { config } from '../config';
import { blankCreation, creationInput, materialRole, normalizeCreation } from './creation';
import type { CreationDraft, LocalStorage } from './creation';

export const IMAGE_SET_MODULES = ['首图 / 主视觉','场景图 / 使用','卖点图 / 功效','细节图 / 材质','包装图 / 到手','收尾图 / CTA','成分图 / 配料','结构图 / 功能','对比图 / 痛点'];
export interface ImageSetDraft {
  creation: CreationDraft; counts: number[]; plan?: ImageSetPlan; planConfirmed: boolean;
  analysisFingerprint: string; appliedPlanTaskId: string;
}
export type ImageSetScope = 'analysis' | 'generate' | `edit:${string}`;
export interface ImageSetIntent { state:'submitting'|'unknown'|'known'; startedAt:number; nonce:string; taskId?:string; }
interface LedgerRecord { version:1; ownerId:string; apiBaseUrl:string; intents:Record<string,ImageSetIntent>; latestTaskId:string; }
const idValid = (value:unknown):value is string => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const object = (value:unknown):value is Record<string,unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function draftBudget(value:unknown):void {if(JSON.stringify(value).length>240000)throw new Error('套图稿超过本机保存上限，请精简后再保存；原稿未替换');}
function key(owner:string,kind:string,base=config.apiBaseUrl):string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(owner) || owner==='anonymous' || !base) throw new Error('请先登录商详创作账号');
  return 'yunshu.mp.image-set.v1:' + encodeURIComponent(base) + ':' + owner + ':' + kind;
}
export function blankImageSet():ImageSetDraft {
  return { creation:{...blankCreation('image'),ratio:'3:4'}, counts:[2,2,1,1,0,0,0,0,0],planConfirmed:false,analysisFingerprint:'',appliedPlanTaskId:'' };
}
export function imageSetFingerprint(draft:ImageSetDraft):string {
  const value=draft.creation;
  return JSON.stringify({...value,assetRoles:Object.fromEntries(value.assetIds.map(id=>[id,value.assetRoles[id]||''])),counts:draft.counts});
}
export function imageSetCounts(counts:number[]):{name:string;count:number}[] {
  if (counts.length !== 9 || counts.some(count=>!Number.isInteger(count)||count<0||count>8)) throw new Error('九类模块每类须为0–8张的整数');
  const total=counts.reduce((sum,count)=>sum+count,0);
  if (total<1 || total>20) throw new Error('套图总数量须为1–20张');
  return counts.map((count,index)=>({name:IMAGE_SET_MODULES[index],count}));
}
function checkedText(value:unknown,maximum:number,label:string,empty=false):string {
  if (typeof value!=='string' || value.length>maximum || !empty&&!value.trim()) throw new Error('请补全'+label);
  return value.trim();
}
export function checkedImageSetPlan(value:unknown,counts:number[]):ImageSetPlan {
  imageSetCounts(counts);
  if (!object(value) || !Array.isArray(value.modules) || value.modules.length!==9 || !Array.isArray(value.sellingPoints) || value.sellingPoints.length<1 || value.sellingPoints.length>12) throw new Error('商品分析未返回完整的九模块方案，请核对原任务');
  return {productName:checkedText(value.productName,200,'商品名称'),productDescription:checkedText(value.productDescription,3000,'商品事实与外观'),
    audience:checkedText(value.audience,1000,'目标人群'),visualStyle:checkedText(value.visualStyle,3000,'统一视觉风格'),identityConstraints:checkedText(value.identityConstraints,3000,'一致性要求'),
    sellingPoints:value.sellingPoints.map(item=>checkedText(item,1000,'商品卖点')),
    modules:value.modules.map((module,index)=>{
      if (!object(module)||module.name!==IMAGE_SET_MODULES[index]) throw new Error('套图模块名称或顺序无效，请核对商品分析任务');
      return {name:IMAGE_SET_MODULES[index],prompt:checkedText(module.prompt,4000,IMAGE_SET_MODULES[index]+'方案',counts[index]===0)};
    })};
}
export function normalizeImageSet(value:unknown):ImageSetDraft {
  const base=blankImageSet(); if(!object(value))return base;
  draftBudget(value);
  base.creation=normalizeCreation(value.creation,'image');base.creation.skill='';
  if(Array.isArray(value.counts)&&value.counts.length===9)base.counts=value.counts.map(count=>typeof count==='number'&&Number.isInteger(count)&&count>=0&&count<=8?count:0);
  if(typeof value.analysisFingerprint==='string')base.analysisFingerprint=value.analysisFingerprint;
  if(idValid(value.appliedPlanTaskId))base.appliedPlanTaskId=value.appliedPlanTaskId;
  const plan=value.plan;
  if(object(plan)&&Array.isArray(plan.modules)&&plan.modules.length===9&&plan.modules.every((module,index)=>object(module)&&module.name===IMAGE_SET_MODULES[index]&&typeof module.prompt==='string')&&Array.isArray(plan.sellingPoints)&&plan.sellingPoints.every(item=>typeof item==='string')){
    base.plan={productName:typeof plan.productName==='string'?plan.productName.slice(0,200):'',productDescription:typeof plan.productDescription==='string'?plan.productDescription.slice(0,3000):'',audience:typeof plan.audience==='string'?plan.audience.slice(0,1000):'',visualStyle:typeof plan.visualStyle==='string'?plan.visualStyle.slice(0,3000):'',identityConstraints:typeof plan.identityConstraints==='string'?plan.identityConstraints.slice(0,3000):'',sellingPoints:plan.sellingPoints.slice(0,12).map(item=>(item as string).slice(0,1000)),modules:plan.modules.map((module,index)=>({name:IMAGE_SET_MODULES[index],prompt:(module as {prompt:string}).prompt.slice(0,4000)}))};
  }
  try{base.planConfirmed=value.planConfirmed===true&&base.analysisFingerprint===imageSetFingerprint(base)&&!!checkedImageSetPlan(base.plan,base.counts);}catch{/* Editable incomplete drafts remain available but unconfirmed. */}
  return base;
}
export function loadImageSet(storage:LocalStorage,owner:string):ImageSetDraft { return normalizeImageSet(storage.getStorageSync(key(owner,'draft'))); }
export function saveImageSet(storage:LocalStorage,owner:string,draft:ImageSetDraft):void {draftBudget(draft);storage.setStorageSync(key(owner,'draft'),draft); }
export function reviseImageSet(draft:ImageSetDraft,creation:CreationDraft,counts=draft.counts):ImageSetDraft {
  const next={...draft,creation:{...creation,skill:''},counts:[...counts]};
  if(imageSetFingerprint(next)!==imageSetFingerprint(draft))return {...next,plan:undefined,planConfirmed:false,analysisFingerprint:'',appliedPlanTaskId:''};
  return next;
}
export function imageSetInput(draft:ImageSetDraft,model:ModelDescriptor|undefined,assets:Asset[],analysis=false,roles:RoleRecord[]=[]):CreativeInput {
  const modules=imageSetCounts(draft.counts);
  const prompt=draft.creation.prompt.trim()||'根据真实商品参考图分析商品事实，规划商详套图；未经核实的信息标为待确认。';
  const input=creationInput({...draft.creation,prompt,skill:''},model,assets,[],roles);
  const selected=draft.creation.assetIds.map(id=>assets.find(asset=>asset.id===id&&!asset.archived));
  if(!selected.some(asset=>asset?.mime.startsWith('image/')&&materialRole(asset,draft.creation.assetRoles)==='product'))throw new Error('请添加至少一张用途为“商品”的真实商品参考图');
  if(analysis)return {...input,tool:'image-plan',modules};
  if(!draft.planConfirmed || draft.analysisFingerprint!==imageSetFingerprint(draft))throw new Error('请先分析商品，并明确确认商品事实与九模块方案');
  return {...input,tool:'image-set',modules,imagePlan:checkedImageSetPlan(draft.plan,draft.counts),planConfirmed:true};
}
export function planFromTask(task:CreativeTask,counts:number[]):ImageSetPlan {
  if(task.tool!=='image-plan'||task.status!=='succeeded')throw new Error('商品分析尚未完成');
  let value:unknown=task.imagePlan||task.metadata?.imagePlan;
  if(!value && task.text){try{value=JSON.parse(task.text);}catch{throw new Error('商品分析返回的方案无法解析，请核对原任务');}}
  return checkedImageSetPlan(value,counts);
}
function taskCreation(task:CreativeTask):CreationDraft {
  if(['低','low'].includes(String(task.settings.quality||'')))throw new Error('原任务的低画质设置暂不能在本页编辑，请新建套图后选择画质');
  const quality=typeof task.settings.quality==='string'?({'标准':'standard','高':'high','超高':'ultra'} as Record<string,string>)[task.settings.quality]||task.settings.quality:undefined;
  return {...normalizeCreation({...task.settings,quality,prompt:task.prompt,modelId:task.settings.modelId,roleIds:task.roleIds,assetIds:task.assetIds,assetRoles:task.assetRoles},'image'),resolution:typeof task.settings.imageResolution==='string'?task.settings.imageResolution:String(task.settings.resolution||'1k')};
}
export function imageSetFromTask(task:CreativeTask,models:ModelDescriptor[],assets:Asset[],roles:RoleRecord[]=[]):ImageSetDraft {
  if(!['image-plan','image-set'].includes(task.tool)||!task.modules||task.modules.length!==9||task.modules.some((module,index)=>module.name!==IMAGE_SET_MODULES[index]))throw new Error('此任务缺少有效的九模块输入，不能恢复套图编辑');
  const counts=task.modules.map(module=>module.count);imageSetCounts(counts);
  const model=models.find(item=>item.id===task.settings.modelId);
  const creation=taskCreation(task);
  const draft:ImageSetDraft={creation,counts,planConfirmed:false,analysisFingerprint:'',appliedPlanTaskId:''};
  imageSetInput(draft,model,assets,true,roles); // Validate original model, parameters and owned, unarchived references without silently clamping them.
  draft.analysisFingerprint=imageSetFingerprint(draft);
  if(task.tool==='image-plan'&&task.status==='succeeded'){
    draft.plan=planFromTask(task,counts);draft.appliedPlanTaskId=task.id;
  }else if(task.tool==='image-set'){
    draft.plan=checkedImageSetPlan(task.imagePlan||task.metadata?.imagePlan,counts);
    draft.planConfirmed=task.planConfirmed===true;
  }
  return draft;
}
export function editImageSetInput(task:CreativeTask,output:Asset,instruction:string,models:ModelDescriptor[],assets:Asset[],roles:RoleRecord[]=[]):CreativeInput {
  if(task.tool!=='image-set'||!task.modules||task.modules.length!==9||task.modules.some((module,index)=>module.name!==IMAGE_SET_MODULES[index]))throw new Error('原任务缺少有效模块设置，不能逐图修改');
  if(!task.outputs.some(asset=>asset.id===output.id)||!output.mime.startsWith('image/')||!Number.isInteger(output.moduleIndex)||!Number.isInteger(output.itemIndex))throw new Error('请选择此套图任务中有模块编号的图片');
  if(output.archived||assets.some(asset=>asset.id===output.id&&asset.archived))throw new Error('原图已归档，请核对原任务');
  const counts=task.modules.map(module=>module.count),moduleIndex=output.moduleIndex!,itemIndex=output.itemIndex!;
  imageSetCounts(counts);
  if(moduleIndex<0||moduleIndex>8||itemIndex<0||itemIndex>=counts[moduleIndex])throw new Error('原图模块和图片序号无效');
  const editInstruction=checkedText(instruction,4000,'此图修改要求');
  const model=models.find(item=>item.id===task.settings.modelId);
  if(!model||model.executionMode==='unavailable')throw new Error('原任务模型当前不可用，暂不能逐图修改');
  const creation=taskCreation(task);
  const draft:ImageSetDraft={creation,counts,plan:checkedImageSetPlan(task.imagePlan||task.metadata?.imagePlan,counts),planConfirmed:true,analysisFingerprint:'',appliedPlanTaskId:''};
  draft.analysisFingerprint=imageSetFingerprint(draft);
  const input=imageSetInput(draft,model,assets,false,roles);
  if(new Set([...input.assetIds,output.id]).size>model.capabilities.maxImages)throw new Error('原图加商品参考超过模型图片上限，请使用可支持更多参考的原任务');
  return {...input,moduleIndex,itemIndex,sourceImageId:output.id,editInstruction};
}
export class ImageSetLedger {
  constructor(private readonly storage:LocalStorage,private readonly base=config.apiBaseUrl){}
  private record(owner:string):LedgerRecord {
    const value=this.storage.getStorageSync(key(owner,'submissions',this.base));
    if(value===undefined||value===null||value==='')return {version:1,ownerId:owner,apiBaseUrl:this.base,intents:{},latestTaskId:''};
    if(!object(value)||value.version!==1||value.ownerId!==owner||value.apiBaseUrl!==this.base||!object(value.intents)||typeof value.latestTaskId!=='string'||value.latestTaskId&&!idValid(value.latestTaskId))throw new Error('本机套图提交记录无法确认，请先核对任务中心');
    const intents:Record<string,ImageSetIntent>={};
    for(const [scope,raw] of Object.entries(value.intents)){
      if(!/^(analysis|generate|edit:[a-f0-9-]{36})$/.test(scope)||!object(raw)||!['submitting','unknown','known'].includes(raw.state as string)||typeof raw.startedAt!=='number'||!Number.isFinite(raw.startedAt)||typeof raw.nonce!=='string'||!/^[a-z0-9-]{8,100}$/.test(raw.nonce)||raw.state==='known'&&!idValid(raw.taskId))throw new Error('本机套图提交记录无法确认，请先核对任务中心');
      intents[scope]={state:raw.state as ImageSetIntent['state'],startedAt:raw.startedAt,nonce:raw.nonce,...(idValid(raw.taskId)?{taskId:raw.taskId}:{})};
    }
    return {version:1,ownerId:owner,apiBaseUrl:this.base,intents,latestTaskId:value.latestTaskId};
  }
  read(owner:string,scope:ImageSetScope):ImageSetIntent|undefined{return this.record(owner).intents[scope];}
  latest(owner:string):string{return this.record(owner).latestTaskId;}
  clear(owner:string,scope:ImageSetScope):void{const record=this.record(owner);delete record.intents[scope];this.storage.setStorageSync(key(owner,'submissions',this.base),record);}
  reset(owner:string):void{this.storage.removeStorageSync(key(owner,'submissions',this.base));}
  async submit(owner:string,scope:ImageSetScope,post:()=>Promise<CreativeTask>):Promise<CreativeTask>{
    const record=this.record(owner);
    if(record.intents[scope])throw new Error('此操作已有提交记录，请先核对原任务，勿重复提交');
    if(!/^(analysis|generate|edit:[a-f0-9-]{36})$/.test(scope)||Object.keys(record.intents).length>=200)throw new Error('本套图操作记录已满，请核对任务后新建套图');
    const intent:ImageSetIntent={state:'submitting',startedAt:Date.now(),nonce:Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)};
    record.intents[scope]=intent;
    this.storage.setStorageSync(key(owner,'submissions',this.base),record);
    let task:CreativeTask;
    try{task=await post();if(!task||!idValid(task.id))throw new Error('任务编号未确认，请核对任务中心');}
    catch(error){try{const next=this.record(owner);if(next.intents[scope]?.nonce===intent.nonce){next.intents[scope]={...intent,state:'unknown'};this.storage.setStorageSync(key(owner,'submissions',this.base),next);}}catch{/* Durable reservation remains. */}throw error;}
    try{const next=this.record(owner);if(next.intents[scope]?.nonce===intent.nonce){next.intents[scope]={...intent,state:'known',taskId:task.id};next.latestTaskId=task.id;this.storage.setStorageSync(key(owner,'submissions',this.base),next);}}catch{/* Keep submitting reservation and return known task for immediate navigation. */}
    return task;
  }
}
