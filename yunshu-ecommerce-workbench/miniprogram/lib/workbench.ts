import type { Asset, Quote, CreativeTask } from './business';
import type { RoleRecord } from './roles';
import type { LocalStorage } from './creation';
import { textQuotePrice } from './creation';
import { WorkspaceApi } from './workspace';

export interface WorkScene {
  id:string;start:number;end:number;title:string;description:string;dialogue:string;camera:string;replacementPrompt:string;
  frameId?:string;sourceStart?:number;sourceEnd?:number;assetIds?:string[];
  shotSize?:string;action?:string;expression?:string;props?:string;sound?:string;marketingRole?:string;dialogueStatus?:string;
}
export interface WorkAnalysis {summary:string;scenes:WorkScene[];notes:string[];mode:'mock'|'live';[key:string]:unknown;}
export interface WorkSettings {ratio:string;resolution:string;duration:number;audio:boolean;videoModel:string;imageModel:string;}
export interface WorkProject {
  id:string;title:string;createdAt:string;updatedAt:string;status:string;referenceId?:string;assetIds:string[];frameIds:string[];
  instruction:string;settings:WorkSettings;options:{preserveCamera:boolean;preserveMotion:boolean;preserveDialogue:boolean;removeText:boolean};
  assetRoles?:Record<string,string>;roleIds?:string[];analysis?:WorkAnalysis;
  speech?:{enabled:boolean;roleId:string;replaceAudio:boolean};
  voiceovers?:Record<string,{assetId:string;roleId:string;voiceId:string;[key:string]:unknown}>;
  sceneOutputs?:Record<string,{sceneId:string;imageUrl?:string;videoUrl?:string;mode:'mock'|'live';duration?:number;updatedAt:string}>;
  result?:{videoUrl:string;mode:'mock'|'live';label:string;prompt:string;manifestUrl?:string;completedAt:string};
}
export type WorkPhase='images'|'videos'|'compose'|'all';
export interface WorkOperation {phase:WorkPhase;sceneId?:string;}
export interface WorkJob {
  id:string;projectId:string;kind:'analysis'|'generation';mode:'mock'|'live';status:string;progress:number;stage:string;
  createdAt:string;updatedAt:string;error?:string;events:{time:string;message:string;progress:number}[];
  snapshot:WorkProject;operation?:WorkOperation;result?:WorkProject['result'];sceneOutputs?:WorkProject['sceneOutputs'];manifestUrl?:string;
}
export interface WorkQuote extends Quote {confirmationFingerprint:string;requiresNewSubmissions:boolean;mode:'mock'|'live';projectId:string;}
export interface WorkRuntime {
  mode:'mock'|'live';configured:boolean;imageModel:string;videoModel:string;analysisMode?:'mock'|'live';analysisConfigured?:boolean;
  limits?:{maxDuration:number;maxReferenceDuration:number;maxScenes:number;highResolutionMaxDuration:number};
  stagedLimits?:{maxDuration:number;maxReferenceDuration:number;maxScenes:number;maxSceneDuration:number;highResolutionMaxSceneDuration:number};
}
const uuid=/^[a-f0-9-]{36}$/;
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
export const workId=(id:string):string=>{if(!uuid.test(id))throw new Error('项目或任务编号无效');return id;};
export const workActive=(status:string):boolean=>['queued','running','analyzing','generating'].includes(status);
export function workFrameSource(frame:Asset,referenceId:string|undefined):'matching'|'unknown'|'other' {
  const sources=frame.processing?.sourceAssetIds;
  if(frame.processing?.tool!=='frames'||!Array.isArray(sources)||!sources.length)return 'unknown';
  return sources.every(id=>id===referenceId)?'matching':'other';
}
export function newWorkProject(info?:WorkRuntime):WorkProject {
  return {id:'',title:'未命名分镜项目',createdAt:'',updatedAt:'',status:'draft',assetIds:[],frameIds:[],instruction:'',
    settings:{ratio:'9:16',resolution:'480p',duration:12,audio:true,imageModel:info?.imageModel||'gpt-image-2',videoModel:info?.videoModel||'MiniMax-H3'},
    options:{preserveCamera:true,preserveMotion:true,preserveDialogue:true,removeText:true}};
}
/** Only user-editable fields are sent; generation results cannot be injected. */
export function workPayload(project:WorkProject):Record<string,unknown> {
  const value:Record<string,unknown>={title:project.title,referenceId:project.referenceId||null,assetIds:[...project.assetIds],frameIds:[...project.frameIds],instruction:project.instruction,
    settings:copy(project.settings),options:copy(project.options),assetRoles:copy(project.assetRoles||{}),roleIds:[...(project.roleIds||[])]};
  if(project.analysis)value.analysis=copy(project.analysis);
  if(project.speech)value.speech=copy(project.speech);
  return value;
}
export function validateWorkInputs(project:WorkProject,assets:Asset[]):void {
  const reference=assets.find(asset=>asset.id===project.referenceId&&!asset.archived&&asset.mime.startsWith('video/'));
  if(!reference)throw new Error('请选择有效的原参考视频');
  if(project.title.length>120||project.instruction.length>12000||!Number.isFinite(project.settings.duration)||project.settings.duration<4||project.settings.duration>240)throw new Error('项目名称、说明或目标时长无效');
  if(new Set(project.assetIds).size!==project.assetIds.length||new Set(project.frameIds).size!==project.frameIds.length)throw new Error('项目素材不能重复');
  if(project.assetIds.length>18||project.frameIds.length>120)throw new Error('替换素材最多18项，关键帧最多120项');
  for(const id of project.assetIds){const asset=assets.find(item=>item.id===id&&!item.archived);if(!asset||!['product','person','background','audio'].includes(asset.kind)&&!(['image','frame'].includes(asset.kind)&&asset.mime.startsWith('image/')&&['product','person','background'].includes(project.assetRoles?.[id]||'')))throw new Error('替换素材已失效或用途不适用；普通图片请明确选择商品、人物或背景用途');}
  for(const id of project.frameIds){const frame=assets.find(item=>item.id===id&&!item.archived&&item.kind==='frame');if(!frame||!Number.isFinite(frame.timestamp))throw new Error('请选择带真实时间戳的抽帧素材');if(workFrameSource(frame,project.referenceId)==='other')throw new Error('关键帧来自另一段视频，请选择当前参考视频的帧');}
}
export function validateWorkTimeline(project:WorkProject):void {
  const scenes=project.analysis?.scenes;if(!scenes?.length||scenes.length>60)throw new Error('请先分析视频，再确认1至60个分镜');
  if(new Set(scenes.map(scene=>scene.id)).size!==scenes.length)throw new Error('镜头编号不能重复');
  let end=0;
  for(const [index,scene] of scenes.entries()){
    if(!Number.isFinite(scene.start)||!Number.isFinite(scene.end)||Math.abs(scene.start-end)>0.005||scene.end<=scene.start)throw new Error('第'+(index+1)+'镜需与上一镜连续，且时长大于0');
    if(!scene.description.trim()||!scene.replacementPrompt.trim())throw new Error('每镜需要画面描述和替换提示词');
    if(scene.assetIds?.some(id=>!project.assetIds.includes(id)))throw new Error('逐镜素材只能绑定本项目已选的替换素材');
    if(scene.frameId&&!project.frameIds.includes(scene.frameId))throw new Error('逐镜关键帧不在本项目所选帧中');
    end=scene.end;
  }
  if(Math.abs(end-project.settings.duration)>0.05)throw new Error('分镜须连续覆盖目标'+project.settings.duration+'秒');
}
export function bindWorkRole(project:WorkProject,role:RoleRecord,assets:Asset[]):WorkProject {
  if(role.archived||role.data.authorized!==true)throw new Error('请选择已授权的有效角色');
  const images=(role.data.imageIds||[]).filter((id):id is string=>!!id);
  if(!images.length||images.some(id=>!assets.some(asset=>asset.id===id&&!asset.archived&&asset.mime.startsWith('image/')&&['image','product','person','background','frame'].includes(asset.kind))))throw new Error('角色图片已失效或不适用于工作台，请先编辑角色档案');
  const assetIds=[...new Set([...project.assetIds,...images])];if(assetIds.length>18)throw new Error('带入角色后超过18项素材，请先移除部分素材');
  if(new Set([...(project.roleIds||[]),role.id]).size>10)throw new Error('工作台最多绑定10个角色');
  return {...project,assetIds,assetRoles:{...project.assetRoles,...Object.fromEntries(images.map(id=>[id,'person']))},roleIds:[...new Set([...(project.roleIds||[]),role.id])]};
}
const freshSceneId=()=> 'scene-'+Date.now()+'-'+Math.random().toString(36).slice(2,10);
export function splitWorkScene(scenes:WorkScene[],index:number):WorkScene[] {
  const scene=scenes[index];if(!scene||scenes.length>=60||scene.end-scene.start<0.2)throw new Error('当前镜头无法继续拆分');
  const middle=(scene.start+scene.end)/2,sourceStart=scene.sourceStart??scene.start,sourceEnd=scene.sourceEnd??scene.end,sourceMiddle=(sourceStart+sourceEnd)/2;
  const next=copy(scenes);next.splice(index,1,{...scene,end:middle,sourceStart,sourceEnd:sourceMiddle},{...scene,id:freshSceneId(),start:middle,sourceStart:sourceMiddle,sourceEnd,dialogue:'',title:scene.title+' · 后半'});return next;
}
export function reflowWorkScenes(scenes:WorkScene[],target?:number):WorkScene[] {
  const total=scenes.reduce((sum,scene)=>sum+scene.end-scene.start,0);if(!total||target!==undefined&&(!Number.isFinite(target)||target<4||target>240))throw new Error('分镜时长无效');
  let start=0;return scenes.map((scene,index)=>{const length=(scene.end-scene.start)*(target===undefined?1:target/total),end=index===scenes.length-1&&target!==undefined?target:start+length;
    const result={...scene,sourceStart:scene.sourceStart??scene.start,sourceEnd:scene.sourceEnd??scene.end,start,end};start=end;return result;});
}
export function moveWorkScene(scenes:WorkScene[],index:number,offset:number):WorkScene[] {
  const next=copy(scenes),to=index+offset;if(!next[index]||!next[to])return next;[next[index],next[to]]=[next[to],next[index]];return reflowWorkScenes(next);
}
export function mergeWorkScene(scenes:WorkScene[],index:number):WorkScene[] {
  const a=scenes[index],b=scenes[index+1];if(!a||!b)throw new Error('请选择可与下一镜合并的镜头');
  const next=copy(scenes);next.splice(index,2,{...a,end:b.end,title:(a.title+' / '+b.title).slice(0,200),description:a.description+'\n'+b.description,dialogue:[a.dialogue,b.dialogue].filter(Boolean).join('\n'),camera:[a.camera,b.camera].filter(Boolean).join('\n'),replacementPrompt:a.replacementPrompt+'\n'+b.replacementPrompt,sourceStart:Math.min(a.sourceStart??a.start,b.sourceStart??b.start),sourceEnd:Math.max(a.sourceEnd??a.end,b.sourceEnd??b.end),assetIds:[...new Set([...(a.assetIds||[]),...(b.assetIds||[])])]});return next;
}
export function workQuoteText(quote:WorkQuote):string {
  if(!quote||typeof quote.enabled!=='boolean'||typeof quote.chargeable!=='boolean'||typeof quote.sufficientBalance!=='boolean'||!Number.isFinite(quote.credits)||quote.credits<0||!Number.isFinite(quote.availableCredits)||quote.availableCredits<0||!/^[a-f0-9]{64}$/.test(quote.fingerprint)||!/^[a-f0-9]{64}$/.test(quote.confirmationFingerprint)||!['mock','live'].includes(quote.mode))throw new Error('工作台报价未完整确认，请重新查询');
  if(quote.enabled&&quote.chargeable&&!quote.sufficientBalance)throw new Error('可用积分不足');
  if(quote.mode==='mock')return '本次为模拟流程，可能生成参考裁剪与示例分镜，未执行AI替换。';
  return textQuotePrice(quote)??(quote.enabled?'本次预计 '+quote.credits+' 积分。':'本次未启用积分扣费，真实模型调用仍可能产生费用。');
}
export class WorkbenchApi {
  constructor(private readonly api:WorkspaceApi){}
  info():Promise<WorkRuntime>{return this.api.request('/api/providers');}
  projects():Promise<WorkProject[]>{return this.api.request('/api/projects');}
  project(id:string):Promise<WorkProject>{return this.api.request('/api/projects/'+workId(id));}
  create(project:WorkProject):Promise<WorkProject>{const body=workPayload(project);delete body.analysis;return this.api.request('/api/projects',{method:'POST',body});}
  save(project:WorkProject):Promise<WorkProject>{return this.api.request('/api/projects/'+workId(project.id),{method:'PATCH',body:workPayload(project)});}
  jobs():Promise<WorkJob[]>{return this.api.request('/api/jobs');}
  job(id:string):Promise<WorkJob>{return this.api.request('/api/jobs/'+workId(id));}
  quote(id:string,kind:'analysis'|'generation',operation?:WorkOperation):Promise<WorkQuote>{return this.api.request('/api/projects/'+workId(id)+'/quote',{method:'POST',body:{kind,...operation}});}
  jobQuote(id:string,action:'retry'|'resume'):Promise<WorkQuote>{return this.api.request('/api/jobs/'+workId(id)+'/quote',{method:'POST',body:{action}});}
  start(id:string,kind:'analysis'|'generation',quote:WorkQuote,operation?:WorkOperation):Promise<WorkJob>{return this.api.request('/api/projects/'+workId(id)+(kind==='analysis'?'/analyze':'/generate'),{method:'POST',body:{...operation,quoteFingerprint:quote.fingerprint,confirmationFingerprint:quote.confirmationFingerprint}});}
  action(id:string,action:'cancel'|'retry'|'resume',quote?:WorkQuote):Promise<WorkJob>{return this.api.request('/api/jobs/'+workId(id)+'/'+action,{method:'POST',body:quote?{quoteFingerprint:quote.fingerprint,confirmationFingerprint:quote.confirmationFingerprint,allowNewSubmissions:quote.requiresNewSubmissions}:{}});}
  speechQuote(id:string):Promise<Quote>{return this.api.request('/api/projects/'+workId(id)+'/speech/quote',{method:'POST',body:{language:'Chinese'}});}
  speech(id:string,quote:Quote):Promise<CreativeTask>{return this.api.request('/api/projects/'+workId(id)+'/speech',{method:'POST',body:{language:'Chinese',quoteFingerprint:quote.fingerprint}});}
}
export interface WorkIntent {state:'submitting'|'unknown'|'known';nonce:string;startedAt:number;resultId?:string;}
export class WorkbenchStore {
  constructor(private readonly storage:LocalStorage,private readonly base:string){}
  private key(owner:string,suffix:string):string {if(!/^[A-Za-z0-9_-]{1,100}$/.test(owner)||owner==='anonymous'||!this.base)throw new Error('请先登录分镜工作台');return 'yunshu.mp.workbench.v1:'+encodeURIComponent(this.base)+':'+owner+':'+suffix;}
  draft(owner:string):WorkProject|undefined {const raw=this.storage.getStorageSync(this.key(owner,'draft'));if(!raw)return undefined;if(!object(raw)||!object(raw.settings)||!Array.isArray(raw.assetIds)||!Array.isArray(raw.frameIds))throw new Error('分镜草稿无法读取，请先从项目列表核对');return copy(raw) as unknown as WorkProject;}
  save(owner:string,value:WorkProject):void{if(JSON.stringify(value).length>240000)throw new Error('分镜稿过长，请精简后再保存；原草稿仍保留');this.storage.setStorageSync(this.key(owner,'draft'),copy(value));}
  read(owner:string,scope:string):WorkIntent|undefined {const raw=this.storage.getStorageSync(this.key(owner,'op:'+scope));if(!raw)return undefined;if(!object(raw)||!['submitting','unknown','known'].includes(String(raw.state))||typeof raw.nonce!=='string'||typeof raw.startedAt!=='number'||raw.state==='known'&&(typeof raw.resultId!=='string'||!uuid.test(raw.resultId)))return{state:'unknown',nonce:'corrupt',startedAt:0};return copy(raw) as unknown as WorkIntent;}
  clear(owner:string,scope:string):void{this.storage.removeStorageSync(this.key(owner,'op:'+scope));}
  async mutate<T extends {id:string}>(owner:string,scope:string,post:()=>Promise<T>):Promise<T>{
    if(this.read(owner,scope))throw new Error('此操作已有提交记录，请先核对原结果');
    const intent:WorkIntent={state:'submitting',nonce:Date.now()+':'+Math.random(),startedAt:Date.now()};this.storage.setStorageSync(this.key(owner,'op:'+scope),intent);
    const mark=(state:WorkIntent['state'],resultId?:string)=>{try{if(this.read(owner,scope)?.nonce===intent.nonce)this.storage.setStorageSync(this.key(owner,'op:'+scope),{...intent,state,...(resultId?{resultId}:{})});}catch{/* Keep the pre-POST marker. */}};
    try{const result=await post();if(!result||!uuid.test(result.id))throw new Error('操作结果无法确认，请先核对项目与任务列表');mark('known',result.id);return result;}catch(error){mark('unknown');throw error;}
  }
}
