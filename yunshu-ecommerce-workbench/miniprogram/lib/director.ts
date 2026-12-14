import type { Asset, CreativeInput, CreativeTask, DirectorPlan, DirectorScene, ModelDescriptor, Quote } from './business';
import type { LocalStorage } from './creation';
import { materialRole, materialType, textQuotePrice } from './creation';
import { applyParameters,parameterInput,parameterSchema,updateParameter,validateSchemaMaterials } from './model-parameters';
import type { ParameterSettings } from './model-parameters';
import { directorReferenceGroups } from './director-reference-groups';

export const DIRECTOR_SKILLS = [
  ['ecommerce-spoken-selling','电商带货','口播带货'], ['ecommerce-promotion-conversion','电商带货','促销转化'],
  ['ecommerce-scene-seeding','电商带货','场景种草'], ['ecommerce-pain-point-solution','电商带货','痛点解决'],
  ['ecommerce-function-demo','电商带货','功能演示'], ['local-store-discovery','同城到店','门店发现'],
  ['local-store-visit-record','同城到店','到店实录'], ['local-store-signature-experience','同城到店','招牌体验'],
  ['local-store-group-buy-conversion','同城到店','同城团购'], ['advertising-brand-proposition','品牌广告','品牌主张'],
  ['advertising-brand-story','品牌广告','品牌故事'], ['advertising-lifestyle','品牌广告','生活方式'],
  ['advertising-creative-concept','品牌广告','创意概念'], ['short-drama-dialogue','剧情短片','对话短剧'],
  ['short-drama-reversal','剧情短片','反转短剧'], ['short-drama-suspense','剧情短片','悬念短剧'],
  ['short-drama-emotional','剧情短片','情绪短片'], ['short-drama-product-placement','剧情短片','产品植入'],
].map(([id,category,name])=>({id,category,name}));
export type EditableScene = DirectorScene & { id?:string; subjectIds?:string[]; supportingAssetIds?:string[]; speaker?:string; sound?:string; music?:string; beat?:string; purpose?:string; continuityIn?:string; continuityOut?:string };
export type EditablePlan = DirectorPlan & { scenes:EditableScene[]; audioAssetIds?:string[]; subjects?:{id:string;title:string;description:string;assetIds:string[]}[]; visualStyle?:string; continuity?:string; constraints?:string; audioDirections?:string; audience?:string; storyGoal?:string; cta?:string };
export interface DirectorDraft {
  prompt:string; skill:string; modelId:string; ratio:string; resolution:string; duration:number; audio:boolean; language:string;
  assetIds:string[]; assetRoles:Record<string,string>; plan:EditablePlan|null; binding:string; confirmed:string; appliedTaskId:string;
  roleIds?:string[];
  requireModelSelection?:boolean;
  providerParams?:Record<string,unknown>;parameterModelId?:string;generationDuration?:number;
}
const uuid=/^[a-f0-9-]{36}$/;
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
// The full serialized draft includes the plan and its confirmation receipt.
// A UTF-16 character costs at most three UTF-8 bytes, keeping this below the
// native single-storage-key budget even for Chinese text and JSON escaping.
export const DIRECTOR_DRAFT_CHARACTER_BUDGET=240000;
function draftBudget(value:unknown):void {
  let serialized:string;try{serialized=JSON.stringify(value);}catch{throw new Error('导演稿无法保存，请检查稿件格式；原稿未修改');}
  if(serialized.length>DIRECTOR_DRAFT_CHARACTER_BUDGET)throw new Error('导演稿超过本机保存上限，请缩短镜头文字后再保存；原稿未修改');
}
export function blankDirector():DirectorDraft { return {prompt:'',skill:DIRECTOR_SKILLS[0].id,modelId:'',ratio:'9:16',resolution:'480p',duration:25,audio:true,language:'中文',assetIds:[],assetRoles:{},plan:null,binding:'',confirmed:'',appliedTaskId:''}; }
export function directorBinding(draft:DirectorDraft):string { return JSON.stringify([draft.prompt,draft.skill,draft.assetIds,draft.assetIds.map(id=>draft.assetRoles[id]||''),draft.duration,draft.ratio,draft.language,draft.audio,...(draft.roleIds?.length?[draft.roleIds]:[])]); }
export function changeDirector(draft:DirectorDraft,patch:Partial<DirectorDraft>):DirectorDraft {
  const next={...draft,...patch};
  if(directorBinding(next)!==directorBinding(draft))return {...next,plan:null,binding:'',confirmed:'',appliedTaskId:''};
  return next;
}
export function normalizeDirector(value:unknown):DirectorDraft {
  const draft=blankDirector();if(!object(value))return draft;
  draftBudget(value);
  for(const key of ['prompt','skill','modelId','ratio','resolution','language','binding','confirmed','appliedTaskId'] as const)if(typeof value[key]==='string')draft[key]=value[key].slice(0,key==='binding'||key==='confirmed'?300000:key==='prompt'?16000:200);
  if(draft.skill&&!DIRECTOR_SKILLS.some(skill=>skill.id===draft.skill))throw new Error('原导演策略已不受支持，原稿未替换，请在Web核对策略');
  if(typeof value.duration==='number'&&Number.isFinite(value.duration))draft.duration=value.duration;
  if(typeof value.audio==='boolean')draft.audio=value.audio;
  if(typeof value.requireModelSelection==='boolean')draft.requireModelSelection=value.requireModelSelection;
  if(value.providerParams!==undefined){if(!object(value.providerParams))throw new Error('原出片模型参数无效，原稿未替换');draft.providerParams=copy(value.providerParams);}
  if(typeof value.parameterModelId==='string')draft.parameterModelId=value.parameterModelId.slice(0,200);
  if(typeof value.generationDuration==='number'&&Number.isFinite(value.generationDuration))draft.generationDuration=value.generationDuration;
  draft.assetIds=Array.isArray(value.assetIds)?[...new Set(value.assetIds.filter((id):id is string=>typeof id==='string'&&uuid.test(id)))].slice(0,50):[];
  if(value.roleIds!==undefined){if(!Array.isArray(value.roleIds)||value.roleIds.length>10||new Set(value.roleIds).size!==value.roleIds.length||value.roleIds.some(id=>typeof id!=='string'||!uuid.test(id)))throw new Error('原导演稿的角色绑定记录无效，未替换草稿');draft.roleIds=[...value.roleIds] as string[];}
  if(object(value.assetRoles))for(const id of draft.assetIds)if(typeof value.assetRoles[id]==='string')draft.assetRoles[id]=value.assetRoles[id] as string;
  if(object(value.plan)&&Array.isArray(value.plan.scenes))draft.plan=copy(value.plan) as unknown as EditablePlan;
  if(draft.binding!==directorBinding(draft)){draft.plan=null;draft.binding='';draft.confirmed='';draft.appliedTaskId='';}
  if(!draft.plan||draft.confirmed!==JSON.stringify(draft.plan))draft.confirmed='';
  return draft;
}
export function directorModel(draft:DirectorDraft,model:ModelDescriptor):DirectorDraft {
  const caps=model.capabilities,resolution=caps.resolutions.find(item=>item.toLowerCase()===draft.resolution.toLowerCase())||caps.resolutions[0]||'';
  const staged=model.protocol==='ycapi'?caps.staged:undefined,schema=parameterSchema(model);
  const duration=staged?Math.min(staged.maxSegmentDuration,draft.duration):draft.duration;
  let rendering=applyParameters({modelId:draft.modelId,ratio:draft.ratio,resolution,duration,audio:draft.audio,language:draft.language,...(staged?{targetDuration:draft.duration}:{})},model);
  const modes=schema.mode?.enum||schema.mode?.options?.map(option=>option.value)||[],references=new Set(draft.plan?.scenes.flatMap(scene=>scene.assetIds)||draft.assetIds);
  if(modes.includes('reference')&&(references.size>1||model.id==='ycapi-minimax-h3')){rendering=updateParameter(rendering,model,'mode','reference');rendering=applyParameters(rendering,model);}
  // Apply may adapt renderer-only defaults. Authoring constraints remain exact,
  // including unsupported values, so incompatibility is explicit before quoting.
  for(const [key,value]of Object.entries({aspect_ratio:draft.ratio,resolution,audio:draft.audio,generate_audio:draft.audio,duration:staged?rendering.duration:draft.duration}))if(schema[key])rendering=updateParameter(rendering,model,key,value);
  if(schema.size?.enum?.some(value=>/^\d+:\d+$/.test(String(value))))rendering=updateParameter(rendering,model,'size',draft.ratio);
  return {...draft,modelId:model.id,requireModelSelection:false,resolution,providerParams:rendering.providerParams,parameterModelId:model.id,generationDuration:typeof rendering.duration==='number'?rendering.duration:duration};
}
/** Project rendering parameters without changing the author's target timeline. */
export function directorRenderSettings(draft:DirectorDraft,model:ModelDescriptor):ParameterSettings {
  return {modelId:model.id,parameterModelId:draft.parameterModelId,ratio:draft.ratio,resolution:draft.resolution,duration:model.protocol==='ycapi'&&model.capabilities.staged?draft.generationDuration??Math.min(draft.duration,model.capabilities.staged.maxSegmentDuration):draft.duration,audio:draft.audio,language:draft.language,...(draft.providerParams?{providerParams:copy(draft.providerParams)}:{}),...(model.protocol==='ycapi'&&model.capabilities.staged?{targetDuration:draft.duration}:{})};
}
export function directorRenderIssue(draft:DirectorDraft,model:ModelDescriptor|undefined,assets:Asset[]):string {
  try{directorRenderingInput(draft,model,assets);return '';}catch(error){return error instanceof Error?error.message:'当前出片参数不可用，原导演稿已保留';}
}
function directorRenderingInput(draft:DirectorDraft,model:ModelDescriptor|undefined,assets:Asset[]):Record<string,unknown> {
  if(!model||model.id!==draft.modelId||model.kind!=='video'||model.executionMode==='unavailable'||draft.requireModelSelection)throw new Error('请选择可用视频模型；原导演稿与目标已保留');
  const caps=model.capabilities,staged=model.protocol==='ycapi'?caps.staged:undefined;
  if(!caps.ratios.includes(draft.ratio)||!caps.resolutions.includes(draft.resolution))throw new Error('原比例或当前清晰度参数不受所选模型支持；原导演稿已保留，请选择兼容模型');
  if(staged? !Number.isInteger(draft.duration)||draft.duration<staged.minSegmentDuration||draft.duration>staged.maxTargetDuration:!caps.durations.includes(draft.duration))throw new Error('原导演稿'+draft.duration+'秒的目标时长参数不受所选模型支持；不会自动改时长或重新编导');
  const materials=selected(draft,assets),scoped=model.protocol==='ycapi'&&(model.upstreamModelId==='minimax-h3'||model.id==='ycapi-minimax-h3')&&!!draft.plan;
  const groups=scoped?directorReferenceGroups(validateDirectorPlan(draft.plan,draft,assets),draft,materials):[materials];
  for(const group of groups){const counts={image:0,video:0,audio:0};group.forEach(asset=>counts[materialType(asset)]++);if(counts.image>caps.maxImages||counts.video>caps.maxVideos||counts.audio>caps.maxAudio)throw new Error(scoped?'原导演稿单段素材数量超过视频模型限制；全部素材与原稿已保留，请核对分镜绑定或选择兼容模型':'全部原素材数量超过视频模型限制；原导演稿与素材已保留，请选择兼容模型');}
  const rendering=directorRenderSettings(draft,model),parameters=parameterInput(model,rendering);
  if(parameters.ratio!==undefined&&parameters.ratio!==draft.ratio||parameters.audio!==undefined&&parameters.audio!==draft.audio||parameters.duration!==undefined&&parameters.duration!==rendering.duration)throw new Error('模型渲染参数与原导演稿目标不一致，请应用当前模型参数；原稿已保留');
  for(const group of groups)validateSchemaMaterials(model,rendering,group);
  return {...parameters,modelId:model.id,ratio:draft.ratio,resolution:draft.resolution,duration:rendering.duration,audio:draft.audio,language:draft.language,...(staged?{targetDuration:draft.duration}:{})};
}
function selected(draft:DirectorDraft,assets:Asset[]):Asset[] {
  if(!draft.assetIds.length||draft.assetIds.length>50||new Set(draft.assetIds).size!==draft.assetIds.length)throw new Error('请添加1至50项不重复的素材');
  return draft.assetIds.map(id=>{const asset=assets.find(item=>item.id===id&&!item.archived);if(!asset)throw new Error('参考素材已失效，请重新选择');return asset;});
}
export function directorInput(draft:DirectorDraft,assets:Asset[]):CreativeInput {
  const materials=selected(draft,assets);
  if(!materials.some(asset=>materialType(asset)!=='audio'))throw new Error('编导需要至少一张图片或一段视频');
  if(!Number.isFinite(draft.duration)||draft.duration<4||draft.duration>240)throw new Error('目标时长须为4至240秒');
  if(draft.prompt.length>16000)throw new Error('创作要求超过16000字');
  return {tool:'director',prompt:draft.prompt,assetIds:[...draft.assetIds],...(draft.roleIds?.length?{roleIds:[...draft.roleIds]}:{}),assetRoles:Object.fromEntries(materials.map(asset=>[asset.id,materialRole(asset,draft.assetRoles)])),skill:draft.skill,
    settings:{duration:draft.duration,ratio:draft.ratio,resolution:draft.resolution,language:draft.language,audio:draft.audio,...(draft.modelId?{modelId:draft.modelId}:{})}};
}
function text(value:unknown,label:string,maximum:number,empty=false):void { if(typeof value!=='string'||value.length>maximum||!empty&&!value.trim()||typeof value==='string'&&/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))throw new Error(label+'格式不完整或过长'); }
/** Validate edits without reconstructing the plan: optional global/subject/shot fields survive. */
export function validateDirectorPlan(value:unknown,draft:DirectorDraft,assets:Asset[]):EditablePlan {
  const materials=selected(draft,assets),byId=new Map(materials.map(asset=>[asset.id,asset]));
  if(!object(value)||!Array.isArray(value.scenes)||!value.scenes.length||value.scenes.length>48)throw new Error('导演稿须有1至48个镜头');
  text(value.title,'全片标题',200);text(value.summary,'全片概述',8000);
  const checkIds=(value:unknown,label:string,type?:'image'|'audio'):string[]=>{
    if(!Array.isArray(value)||value.length>50||new Set(value).size!==value.length||value.some(id=>typeof id!=='string'||!byId.has(id)||type&&materialType(byId.get(id)!)!==type))throw new Error(label+'只能绑定本次已选的对应素材');return value as string[];
  };
  const covered=new Set(checkIds(value.audioAssetIds??[],'全局声音','audio')),subjects=new Map<string,string[]>();
  if(value.subjects!==undefined){
    if(!Array.isArray(value.subjects)||value.subjects.length>30)throw new Error('稳定主体格式无效');
    for(const subject of value.subjects){if(!object(subject)||typeof subject.id!=='string'||!subject.id||subjects.has(subject.id))throw new Error('稳定主体编号无效');const ids=checkIds(subject.assetIds,'主体参考','image');if(!ids.length)throw new Error('稳定主体需要参考图片');text(subject.title,'主体名称',200);text(subject.description,'主体描述',4000);subjects.set(subject.id,ids);}
  }
  let end=0;const sceneIds=new Set<string>();
  for(const [index,item] of value.scenes.entries()){
    const label='镜头'+(index+1);
    if(!object(item)||typeof item.start!=='number'||typeof item.end!=='number'||!Number.isFinite(item.start)||!Number.isFinite(item.end)||Math.abs(item.start-end)>0.000001||item.end-item.start<1/30-0.000001||item.end>draft.duration+0.000001)throw new Error(label+'时段须从0连续覆盖全片，每镜至少一帧');
    if(item.id!==undefined){if(typeof item.id!=='string'||!item.id||sceneIds.has(item.id))throw new Error('镜头编号无效或重复');sceneIds.add(item.id);}
    for(const [key,max] of [['title',200],['description',8000],['dialogue',8000],['camera',2000],['prompt',12000]] as const)text(item[key],label+key,max,key==='dialogue');
    if(draft.audio&&item.end-item.start>15.000001&&item.dialogue)throw new Error(label+'带对白超过15秒，请拆分镜头');
    const ids=checkIds(item.assetIds,label+'参考');ids.forEach(id=>covered.add(id));
    const supporting=checkIds(item.supportingAssetIds??[],label+'辅助参考','image');if(supporting.some(id=>!ids.includes(id)))throw new Error(label+'辅助参考必须同时绑定到本镜');
    if(item.subjectIds!==undefined){if(!Array.isArray(item.subjectIds)||new Set(item.subjectIds).size!==item.subjectIds.length||item.subjectIds.some(id=>typeof id!=='string'||!subjects.has(id)||!subjects.get(id)!.some(assetId=>ids.includes(assetId))))throw new Error(label+'稳定主体须绑定其参考图');if(item.subjectIds.some(id=>subjects.get(id as string)!.some(assetId=>supporting.includes(assetId))))throw new Error(label+'不能把出镜主体的身份参考改为辅助图片');}
    end=item.end;
  }
  if(Math.abs(end-draft.duration)>0.000001)throw new Error('镜头时间线须完整覆盖'+draft.duration+'秒');
  if(materials.some(asset=>!covered.has(asset.id)))throw new Error('导演稿遗漏了已选素材，请绑定到镜头或全局声音');
  const plan=copy(value) as unknown as EditablePlan;plan.scenes=plan.scenes.map(scene=>({...scene,duration:scene.end-scene.start}));return plan;
}
export function acceptDirectorPlan(draft:DirectorDraft,task:CreativeTask,assets:Asset[]):DirectorDraft {
  if(task.tool!=='director'||task.status!=='succeeded'||task.mode!=='live'||!task.metadata?.director)throw new Error(task.mode==='mock'?'模拟任务未调用AI，没有生成可编辑导演稿；请查看任务说明。':'此任务尚无可用导演稿');
  const plan=validateDirectorPlan(task.metadata.director,draft,assets);return {...draft,plan,binding:directorBinding(draft),confirmed:'',appliedTaskId:task.id};
}
export function editDirectorPlan(draft:DirectorDraft,plan:EditablePlan):DirectorDraft { const next={...draft,plan:copy(plan),confirmed:''};draftBudget(next);return next; }
export function setDirectorSupportingAssets(draft:DirectorDraft,index:number,ids:string[],assets:Asset[]):DirectorDraft {
  const plan=draft.plan,scene=plan?.scenes[index];if(!plan||!Number.isInteger(index)||!scene)throw new Error('请选择原稿中的有效镜头');
  const scenes=plan.scenes.map((item,i)=>i===index?{...item,supportingAssetIds:[...ids]}:item);
  return editDirectorPlan(draft,validateDirectorPlan({...plan,scenes},draft,assets));
}
export function confirmDirectorPlan(draft:DirectorDraft,assets:Asset[]):DirectorDraft {
  if(draft.binding!==directorBinding(draft))throw new Error('素材或目标已改变，请重新编导');
  const plan=validateDirectorPlan(draft.plan,draft,assets);return {...draft,plan,confirmed:JSON.stringify(plan)};
}
export function directorVideoInput(draft:DirectorDraft,model:ModelDescriptor|undefined,assets:Asset[]):CreativeInput {
  const settings=directorRenderingInput(draft,model,assets);
  const plan=validateDirectorPlan(draft.plan,draft,assets);
  if(draft.binding!==directorBinding(draft)||draft.confirmed!==JSON.stringify(plan))throw new Error('请先检查并确认当前导演稿');
  return {...directorInput(draft,assets),tool:'video',directorPlan:plan,settings};
}
export function directorQuoteText(quote:Quote):string {
  if(!quote||typeof quote.enabled!=='boolean'||typeof quote.chargeable!=='boolean'||typeof quote.sufficientBalance!=='boolean'||!Number.isFinite(quote.credits)||quote.credits<0||!Number.isFinite(quote.availableCredits)||quote.availableCredits<0||typeof quote.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(quote.fingerprint))throw new Error('报价尚未确认，请重新查询');
  if(quote.enabled&&quote.chargeable&&!quote.sufficientBalance)throw new Error('可用积分不足，请先核对余额');
  const textPrice=textQuotePrice(quote);if(textPrice!==undefined)return textPrice;
  return quote.enabled?'本次预计 '+quote.credits+' 积分。':'本次未启用积分计费，真实模型调用仍可能产生费用。';
}
export type DirectorPhase='planning'|'video';
export interface DirectorIntent {state:'submitting'|'unknown'|'known';nonce:string;createdAt:number;signature:string;taskId?:string;}
export class DirectorStore {
  constructor(private readonly storage:LocalStorage,private readonly baseUrl:string){}
  private key(owner:string,suffix:string):string {if(!owner||!this.baseUrl||!/^[A-Za-z0-9_-]{1,100}$/.test(owner)||owner==='anonymous')throw new Error('请先登录创作账号');return 'yunshu.mp.director.v1:'+encodeURIComponent(this.baseUrl)+':'+owner+':'+suffix;}
  load(owner:string):DirectorDraft{return normalizeDirector(this.storage.getStorageSync(this.key(owner,'draft')));}
  save(owner:string,draft:DirectorDraft):void{draftBudget(draft);this.storage.setStorageSync(this.key(owner,'draft'),copy(draft));}
  read(owner:string,phase:DirectorPhase):DirectorIntent|undefined {
    const raw=this.storage.getStorageSync(this.key(owner,phase));if(raw===undefined||raw===null||raw==='')return undefined;
    if(!object(raw)||!['submitting','unknown','known'].includes(raw.state as string)||typeof raw.nonce!=='string'||typeof raw.signature!=='string'||typeof raw.createdAt!=='number'||raw.state==='known'&&(typeof raw.taskId!=='string'||!uuid.test(raw.taskId)))return {state:'unknown',nonce:'corrupt',signature:'',createdAt:0};
    return copy(raw) as unknown as DirectorIntent;
  }
  clear(owner:string,phase:DirectorPhase):void{this.storage.removeStorageSync(this.key(owner,phase));}
  async submit(owner:string,phase:DirectorPhase,signature:string,post:()=>Promise<CreativeTask>):Promise<CreativeTask>{
    if(this.read(owner,phase))throw new Error('已有提交记录，请先核对任务；不会重复提交');
    const intent:DirectorIntent={state:'submitting',nonce:Date.now()+':'+Math.random(),createdAt:Date.now(),signature};
    this.storage.setStorageSync(this.key(owner,phase),intent);
    const write=(patch:Partial<DirectorIntent>)=>{try{if(this.read(owner,phase)?.nonce===intent.nonce)this.storage.setStorageSync(this.key(owner,phase),{...intent,...patch});}catch{/* Keep the durable pre-POST lock. */}};
    try{const task=await post();if(!task||!uuid.test(task.id)||task.tool!==(phase==='planning'?'director':'video'))throw new Error('任务编号无法确认，请核对任务中心');write({state:'known',taskId:task.id});return task;}
    catch(error){write({state:'unknown'});throw error;}
  }
}
