import type { Asset } from './business';
import type { LocalStorage,CreationDraft } from './creation';
import { clearSubmission,normalizeCreation,saveCreation } from './creation';
import { mapWebCreationDraft,creationToDirectorDraft } from './creation-handoff';
import { CLONE_LANGUAGES,blankClone,normalizeClone,saveClone } from './clone';
import type { CloneDraft } from './clone';
import { DirectorStore,directorBinding,normalizeDirector } from './director';
import type { DirectorDraft,EditablePlan } from './director';
import { IMAGE_SET_MODULES,ImageSetLedger,blankImageSet,checkedImageSetPlan,imageSetCounts,imageSetFingerprint,normalizeImageSet,saveImageSet } from './image-set';
import type { ImageSetDraft } from './image-set';
import { ExampleTransferStore,checkedExampleDraft } from './example-transfer';
import type { ExampleDraftRecord } from './example-transfer';
import type { RoleRecord } from './roles';
import { validateRoleBindings } from './role-references';
export interface WebDraftRecord {id:string;type:string;title:string;data:Record<string,unknown>;archived:boolean;createdAt:string;updatedAt:string;}
export type WebDraftMapping={kind:'creation';record:ExampleDraftRecord;creation:CreationDraft;warnings:string[]}|{kind:'clone';draft:CloneDraft;warnings:string[]}|{kind:'director';draft:DirectorDraft;creation?:CreationDraft;warnings:string[]}|{kind:'image-set';draft:ImageSetDraft;warnings:string[]};
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const uuid=/^[a-f0-9-]{36}$/;
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
function stable(value:unknown):string{return JSON.stringify(value,(_key,item)=>object(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);}
function same(a:unknown,b:unknown):boolean{return stable(a)===stable(b);}
function fail(field:string):never{throw new Error(field+'不能完整转入此原生页面；本机与后台原稿均未替换，请在Web继续编辑');}
function boundedText(value:unknown,field:string,max=200,empty=true):string {if(typeof value!=='string'||value.length>max||!empty&&!value)fail(field);return value as string;}
function ids(value:unknown,field:string,maximum:number):string[]{if(!Array.isArray(value)||value.length>maximum||new Set(value).size!==value.length||value.some(id=>typeof id!=='string'||!uuid.test(id)))fail(field);return [...value] as string[];}
function common(value:Record<string,unknown>):{prompt:string;assetIds:string[];assetRoles:Record<string,string>;roleIds:string[];settings:Record<string,unknown>;warnings:string[]}{
  const prompt=boundedText(value.prompt,'完整提示词',16000),selected=value.selected??value.assetIds,assetIds=ids(selected,'完整素材引用',50);if(value.selected!==undefined&&value.assetIds!==undefined&&!same(value.selected,value.assetIds))fail('两份不一致的素材引用');if(!object(value.assetRoles)||!object(value.settings))fail('素材用途或完整设置');
  const assetRoles=value.assetRoles as Record<string,string>;for(const[id,role]of Object.entries(assetRoles))if(!assetIds.includes(id)||typeof role!=='string'||!['product','person','background','reference','audio'].includes(role))fail('素材用途');
  const roleIds=ids(value.roleIds??[],'角色身份',10),warnings=value.warnings??[];if(!Array.isArray(warnings)||warnings.some(value=>typeof value!=='string'))fail('草稿提示记录');return {prompt,assetIds,assetRoles:copy(assetRoles),roleIds,settings:copy(value.settings) as Record<string,unknown>,warnings:[...warnings] as string[]};
}
function baseSettings(settings:Record<string,unknown>):{modelId:string;requireModelSelection:boolean;ratio:string;resolution:string;duration:number;audio:boolean;language:string}{
  const modelId=settings.modelId===undefined?'':boundedText(settings.modelId,'原模型'),ratio=boundedText(settings.ratio,'原比例',200,false),resolution=boundedText(settings.resolution,'原清晰度',200,false),language=boundedText(settings.language,'原语言',200,false);if(!CLONE_LANGUAGES.includes(language))fail('原语言');if(typeof settings.duration!=='number'||!Number.isFinite(settings.duration)||typeof settings.audio!=='boolean')fail('原时长或声音');return {modelId,requireModelSelection:!modelId,ratio,resolution,duration:settings.duration as number,audio:settings.audio as boolean,language};
}
/** Specialized screens do not submit arbitrary provider/native fields. Reject meaningful variants. */
function specializedSettings(settings:Record<string,unknown>):ReturnType<typeof baseSettings>{
  const fields=['modelId','ratio','resolution','duration','audio','language','format','quality','imageResolution','count','targetDuration','providerParams','native'];if(Object.keys(settings).some(key=>!fields.includes(key)))fail('专用流程高级设置');const base=baseSettings(settings);
  if(settings.format!==undefined&&settings.format!=='png'||settings.quality!==undefined&&settings.quality!=='high'||settings.imageResolution!==undefined&&String(settings.imageResolution).toLowerCase()!=='1k'||settings.count!==undefined&&settings.count!==1||settings.targetDuration!==undefined&&settings.targetDuration!==base.duration)fail('专用流程未支持的画质、格式、数量或分段参数');
  if(settings.native!==undefined&&(!object(settings.native)||Object.keys(settings.native).length))fail('原生高级视频设置');
  if(settings.providerParams!==undefined){if(!object(settings.providerParams))fail('模型参数');const aliases:Record<string,unknown>={aspect_ratio:base.ratio,resolution:base.resolution,duration:base.duration,generate_audio:base.audio,output_format:'png',quality:'high',count:1};for(const[key,value]of Object.entries(settings.providerParams as Record<string,unknown>)){const expected=aliases[key],equal=['duration','count'].includes(key)?Number(value)===expected:typeof expected==='string'&&typeof value==='string'?expected.toLowerCase()===value.toLowerCase():value===expected;if(expected===undefined||!equal)fail('专用流程模型参数 '+key);}}
  return base;
}
function sourceTask(value:unknown,field:string):string {if(value===undefined||value==='')return '';if(typeof value!=='string'||!uuid.test(value))fail(field);return value as string;}
export function webDraftKind(value:Record<string,unknown>):WebDraftMapping['kind']{
  if(value.tool==='director'||value.tool==='video'&&(value.director===true||value.autoDirector===true||value.directorPlan!==undefined&&value.directorPlan!==null))return 'director';
  if(value.tool==='image-set'||value.imagePlan!==undefined&&value.imagePlan!==null||value.planConfirmed===true)return 'image-set';
  if(value.tool==='clone')return 'clone';if(value.tool==='image'||value.tool==='video')return 'creation';return fail('此类型的Web草稿');
}
export function mapWebDraft(record:WebDraftRecord,assets:Asset[],roles:RoleRecord[]=[]):WebDraftMapping {
  if(!record||record.type!=='draft'||record.archived||!uuid.test(record.id)||!object(record.data)||JSON.stringify(record).length>240000)fail('跨端完整稿格式或容量');const data=copy(record.data),kind=webDraftKind(data),input=common(data);
  const hasDirector=data.director===true||data.autoDirector===true||data.directorPlan!==undefined&&data.directorPlan!==null,hasImageSet=data.imagePlan!==undefined&&data.imagePlan!==null||data.planConfirmed===true;
  if(hasDirector&&kind!=='director'||hasImageSet&&kind!=='image-set')fail('原稿中不匹配的导演稿或套图工作流');
  if(data.regionEdit!==undefined||data.regionOperationId!==undefined||data.clips!==undefined)fail('精修或剪辑工作流');
  if(input.assetIds.some(id=>!assets.some(asset=>asset.id===id&&!asset.archived)))fail('缺失或归档素材');if(input.roleIds.length)validateRoleBindings(input.roleIds,input.assetIds,input.assetRoles,roles,assets);
  if(kind==='creation'){
    const normalized:Record<string,unknown>={...data,selected:input.assetIds,assetRoles:input.assetRoles,roleIds:input.roleIds};const creation=mapWebCreationDraft(normalized),raw={...record,type:'draft' as const,data:normalized as ExampleDraftRecord['data']};checkedExampleDraft(raw);return {kind,record:raw,creation,warnings:input.warnings};
  }
  if(kind==='clone'){
    if(data.skill!==undefined&&data.skill!=='')fail('复刻技能');const draft:CloneDraft={...blankClone(),...specializedSettings(input.settings),prompt:input.prompt,assetIds:input.assetIds,assetRoles:input.assetRoles,roleIds:input.roleIds};if(!same(normalizeClone(draft),draft))fail('复刻原稿规范化差异');return {kind,draft,warnings:input.warnings};
  }
  if(kind==='director'){
    const creation=mapWebCreationDraft({...data,tool:'video',director:false,autoDirector:false,selected:input.assetIds,assetRoles:input.assetRoles,roleIds:input.roleIds});
    creation.webDraft=copy(data);const draft=creationToDirectorDraft(creation);
    if(data.directorPlan!==undefined&&data.directorPlan!==null){const plan=data.directorPlan;if(!object(plan)||!Array.isArray(plan.scenes)||plan.scenes.length>48||typeof plan.title!=='string'||typeof plan.summary!=='string'||!Array.isArray(plan.notes)||plan.notes.some(value=>typeof value!=='string'))fail('导演稿结构');for(const scene of plan.scenes){if(!object(scene)||typeof scene.start!=='number'||!Number.isFinite(scene.start)||typeof scene.end!=='number'||!Number.isFinite(scene.end)||['title','description','dialogue','camera','prompt'].some(key=>typeof scene[key]!=='string'))fail('导演稿镜头');const selected=ids(scene.assetIds,'逐镜素材绑定',50),supporting=ids(scene.supportingAssetIds??[],'辅助素材绑定',50);if(selected.some(id=>!input.assetIds.includes(id))||supporting.some(id=>!selected.includes(id)))fail('逐镜素材归属');}draft.plan=copy(plan) as unknown as EditablePlan;draft.binding=directorBinding(draft);}if(!same(normalizeDirector(draft),draft))fail('导演稿绑定或规范化差异');return {kind,draft,creation,warnings:[...input.warnings,...(draft.plan?['完整导演稿与素材绑定已恢复，请在小程序核对并明确确认后出片。']:[])]};
  }
  if(data.tool!=='image-set'&&data.tool!=='image')fail('套图流程类型');if(data.skill!==undefined&&data.skill!=='')fail('套图技能');
  let counts:unknown=data.counts;if(counts===undefined&&Array.isArray(data.modules)){if(data.modules.length!==9||data.modules.some((value,index)=>!object(value)||value.name!==IMAGE_SET_MODULES[index]))fail('套图模块');counts=data.modules.map(value=>(value as Record<string,unknown>).count);}if(!Array.isArray(counts))fail('套图九模块数量');imageSetCounts(counts as number[]);
  const normalized:Record<string,unknown>={...data,tool:'image',selected:input.assetIds,assetRoles:input.assetRoles,roleIds:input.roleIds,skill:'',director:false,autoDirector:false,imagePlan:undefined,planConfirmed:undefined};const mappedCreation=mapWebCreationDraft(normalized);mappedCreation.webDraft=copy(data);const creation=normalizeCreation(mappedCreation,'image');if(!same(creation,mappedCreation))fail('套图原始输入规范化差异');const draft:ImageSetDraft={...blankImageSet(),creation,counts:[...counts] as number[],planConfirmed:false,analysisFingerprint:'',appliedPlanTaskId:sourceTask(data.planTaskId,'原套图方案任务')};
  if(data.imagePlan!==undefined&&data.imagePlan!==null){if(data.planConfirmed===true)checkedImageSetPlan(data.imagePlan,draft.counts);draft.plan=copy(data.imagePlan) as ImageSetDraft['plan'];draft.analysisFingerprint=imageSetFingerprint(draft);draft.planConfirmed=data.planConfirmed===true;}
  if(JSON.stringify(draft).length>240000||!same(normalizeImageSet(draft),draft))fail('套图完整方案、确认绑定或本机容量');return {kind,draft,warnings:input.warnings};
}
/** Called only after an explicit overwrite confirmation and current-owner check. */
export function restoreWebDraft(storage:LocalStorage,base:string,owner:string,mapping:WebDraftMapping):string {
  if(mapping.kind==='creation'){new ExampleTransferStore(storage,base).prepare(owner,mapping.record,mapping.warnings);return '/pages/create/create';}
  if(mapping.kind==='clone'){saveClone(storage,owner,mapping.draft);clearSubmission(storage,owner,'clone');return '/pages/clone/clone';}
  if(mapping.kind==='director'){if(mapping.creation)saveCreation(storage,owner,mapping.creation);const store=new DirectorStore(storage,base);store.save(owner,mapping.draft);store.clear(owner,'planning');store.clear(owner,'video');return '/pages/director/director';}
  saveImageSet(storage,owner,mapping.draft);new ImageSetLedger(storage,base).reset(owner);return '/pages/image-set/image-set';
}
