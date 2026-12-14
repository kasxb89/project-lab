import type { Asset, CreativeTask, ModelCatalog } from './business';
import type { LocalStorage } from './creation';
import { textQuotePrice } from './creation';
import type { QuotePricing } from './business';

export type AgentStatus='awaiting_plan_approval'|'planning'|'awaiting_approval'|'awaiting_tool_approval'|'running'|'succeeded'|'failed'|'cancelled'|'interrupted';
export interface AgentPreferences {image?:{modelIds?:string[];ratio?:string;imageResolution?:string;quality?:string;format?:string};video?:{modelIds?:string[];ratio?:string;resolution?:string;duration?:number};}
export interface AgentPending {stepId:string;title:string;tool:string;modelId:string;modelName:string;settings:Record<string,unknown>;count:number;referenceCount?:number;costNote:string;sourceKind?:string;quoteFingerprint:string;quote:{enabled:boolean;chargeable:boolean;credits:number;availableCredits:number;sufficientBalance:boolean;components:{unit:string;quantity:number;unitPrice:number;credits:number}[];pricing?:QuotePricing};}
export interface AgentStep {id:string;title:string;tool:string;prompt:string;assetIds:string[];roleIds?:string[];dependsOn:string[];taskId?:string;task?:CreativeTask;notExecutedReason?:string;}
export interface AgentRun {id:string;prompt:string;assetIds:string[];roleIds?:string[];status:AgentStatus;mode:string;approvalMode:'request'|'auto';approvalScope?:'all'|'tools';preferences?:AgentPreferences;plan?:{summary:string};planner?:CreativeTask;steps:AgentStep[];pendingToolApproval?:AgentPending;toolRejected?:{stepId:string;at:string};errorCode?:string;error?:string;submitting?:string;createdAt?:string;completedAt?:string;}
export interface AgentSession {id:string;title:string;runs:AgentRun[];createdAt?:string;updatedAt:string;}
export interface AgentSummary {id:string;title:string;status:AgentStatus;updatedAt:string;}
export interface WorkspaceRecord {id:string;type:string;title:string;data:Record<string,unknown>;archived:boolean;createdAt:string;updatedAt:string;}
export interface AgentComposer {prompt:string;assetIds:string[];roleIds:string[];approvalMode:'request'|'auto';preferences:AgentPreferences;}
export interface Requester {request<T>(path:string,options?:{method?:'GET'|'POST'|'PATCH'|'DELETE';body?:unknown}):Promise<T>;}
const uuid=/^[a-f0-9-]{36}$/;
export const recordObject=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
const validId=(value:string)=>{if(!uuid.test(value))throw new Error('记录编号无效，请重新打开');return value;};
export const agentActive=(run?:AgentRun):boolean=>!!run&&!['succeeded','failed','cancelled','interrupted'].includes(run.status);
export const agentStatus=(status:string):string=>({awaiting_plan_approval:'等待规划批准',planning:'正在规划',awaiting_approval:'等待执行批准',awaiting_tool_approval:'等待工具批准',running:'正在执行',succeeded:'已完成',failed:'执行中断',cancelled:'已停止',interrupted:'等待恢复'}[status]||'状态待核对');
export function checkedSession(value:AgentSession,id?:string):AgentSession {if(!value||!uuid.test(value.id)||id&&value.id!==id||!Array.isArray(value.runs)||!value.runs.length||value.runs.length>20||value.runs.some(run=>!uuid.test(run.id)||!Array.isArray(run.steps)))throw new Error('会话数据无法确认，请重新读取');return value;}
export class AgentApi {
  constructor(private readonly api:Requester){}
  list():Promise<AgentSummary[]>{return this.api.request('/api/agent/sessions');}
  async get(id:string):Promise<AgentSession>{return checkedSession(await this.api.request<AgentSession>('/api/agent/sessions/'+validId(id)),id);}
  async send(id:string,input:AgentComposer):Promise<AgentSession>{return checkedSession(await this.api.request<AgentSession>('/api/agent/sessions'+(id?'/'+validId(id)+'/messages':''),{method:'POST',body:{...input,approvalScope:'tools'}}),id||undefined);}
  async action(id:string,action:'approve'|'reject'|'cancel'|'resume',body:unknown):Promise<AgentSession>{return checkedSession(await this.api.request<AgentSession>('/api/agent/sessions/'+validId(id)+'/'+action,{method:'POST',body}),id);}
  async rename(id:string,title:string):Promise<AgentSession>{if(!title.trim()||title.trim().length>60)throw new Error('会话标题须为1至60个字符');return checkedSession(await this.api.request<AgentSession>('/api/agent/sessions/'+validId(id),{method:'PATCH',body:{title:title.trim()}}),id);}
  async archive(id:string):Promise<{archived:boolean}>{const value=await this.api.request<{archived:boolean}>('/api/agent/sessions/'+validId(id),{method:'DELETE'});if(value?.archived!==true)throw new Error('归档结果无法确认，请核对会话列表');return value;}
}
export type LibraryType='prompt'|'draft'|'favorite';
export class LibraryApi {
  constructor(private readonly api:Requester){}
  private path(type:LibraryType,id?:string):string {if(!['prompt','draft','favorite'].includes(type))throw new Error('资料类型无效');return '/api/records/'+type+(id?'/'+validId(id):'');}
  list(type:LibraryType):Promise<WorkspaceRecord[]>{return this.api.request(this.path(type));}
  async get(type:LibraryType,id:string):Promise<WorkspaceRecord>{return this.checked(await this.api.request<WorkspaceRecord>(this.path(type,id)),type,id);}
  private checked(value:WorkspaceRecord,type:LibraryType,id?:string):WorkspaceRecord{if(!value||!uuid.test(value.id)||id&&value.id!==id||value.type!==type||!recordObject(value.data))throw new Error('资料保存结果无法确认，请先刷新核对');return value;}
  async createPrompt(title:string,prompt:string):Promise<WorkspaceRecord>{if(!prompt.trim()||prompt.length>16000)throw new Error('提示词须为1至16000字');return this.checked(await this.api.request<WorkspaceRecord>(this.path('prompt'),{method:'POST',body:{title:title.trim().slice(0,200)||prompt.trim().slice(0,24),data:{prompt,tool:'agent',skill:''}}}),'prompt');}
  async updatePrompt(record:WorkspaceRecord,title:string,prompt:string):Promise<WorkspaceRecord>{if(record.type!=='prompt'||!prompt.trim()||prompt.length>16000)throw new Error('提示词内容无效');return this.checked(await this.api.request<WorkspaceRecord>(this.path('prompt',record.id),{method:'PATCH',body:{title:title.trim().slice(0,200)||'未命名提示词',data:{...record.data,...(typeof record.data.text==='string'?{text:prompt}:{}),prompt}}}),'prompt',record.id);}
  async archive(type:LibraryType,id:string):Promise<WorkspaceRecord>{const value=this.checked(await this.api.request<WorkspaceRecord>(this.path(type,id),{method:'DELETE'}),type,id);if(value.archived!==true)throw new Error('归档结果无法确认，请先刷新核对');return value;}
}
export const promptText=(record:WorkspaceRecord):string=>typeof record.data.text==='string'&&record.data.text.trim()?record.data.text:typeof record.data.prompt==='string'?record.data.prompt:'';
export function blankAgentComposer():AgentComposer{return {prompt:'',assetIds:[],roleIds:[],approvalMode:'request',preferences:{}};}
export function validatePreferences(preferences:AgentPreferences,catalog:ModelCatalog):AgentPreferences {
  if(!recordObject(preferences)||Object.keys(preferences).some(key=>!['image','video'].includes(key)))throw new Error('模型偏好格式无效');
  for(const kind of ['image','video'] as const){
    const value=preferences[kind] as (NonNullable<AgentPreferences['image']>&NonNullable<AgentPreferences['video']>)|undefined;if(!value)continue;
    const models=kind==='image'?catalog.images:catalog.videos,ids=value.modelIds||[];
    const allowed=kind==='image'?['modelIds','ratio','imageResolution','quality','format']:['modelIds','ratio','resolution','duration'];
    if(!recordObject(value)||Object.keys(value).some(key=>!allowed.includes(key))||!Array.isArray(ids)||ids.length>8||new Set(ids).size!==ids.length)throw new Error('每类最多选择8个不同模型');
    const candidates=(ids.length?ids.map(id=>models.find(model=>model.id===id)):models).filter((model):model is NonNullable<typeof model>=>!!model&&model.executionMode!=='unavailable');
    if(ids.length&&candidates.length!==ids.length)throw new Error('原偏好模型已不可用，请明确重新选择；不会自动替换');
    if(kind==='image'){
      const settings=value as NonNullable<AgentPreferences['image']>;
      if(settings.quality&&!['low','medium','standard','high','ultra'].includes(settings.quality)||settings.format&&!['png','jpeg','webp'].includes(settings.format))throw new Error('图片画质或格式偏好无效');
    }
    const resolution=kind==='image'?(value as NonNullable<AgentPreferences['image']>).imageResolution:(value as NonNullable<AgentPreferences['video']>).resolution;
    const duration=kind==='video'?(value as NonNullable<AgentPreferences['video']>).duration:undefined;
    if(duration!==undefined&&(!Number.isInteger(duration)||duration<4||duration>240))throw new Error('视频偏好时长须为4至240秒');
    if((value.ratio||resolution||duration!==undefined)&&!candidates.some(model=>(!value.ratio||model.capabilities.ratios.includes(value.ratio))&&(!resolution||model.capabilities.resolutions.includes(resolution))&&(duration===undefined||model.capabilities.durations.includes(duration))))throw new Error('当前模型不支持原偏好参数，请明确调整后发送');
  }
  return clone(preferences);
}
export function agentInput(composer:AgentComposer,assets:Asset[],roles:WorkspaceRecord[],catalog:ModelCatalog):AgentComposer {
  if(!composer.prompt.trim()||composer.prompt.length>12000)throw new Error('请输入1至12000字的想法');
  if(composer.assetIds.length>12||new Set(composer.assetIds).size!==composer.assetIds.length||composer.assetIds.some(id=>!uuid.test(id)||!assets.some(asset=>asset.id===id&&!asset.archived)))throw new Error('最多选择12项有效素材，请重新核对附件');
  if(composer.roleIds.length>10||new Set(composer.roleIds).size!==composer.roleIds.length)throw new Error('参考角色最多10个且不能重复');
  for(const id of composer.roleIds){const role=roles.find(role=>role.id===id&&!role.archived&&role.type==='role'&&role.data.authorized===true),images=role?.data.imageIds;if(!Array.isArray(images)||!images.filter(Boolean).length||images.filter(Boolean).some(imageId=>typeof imageId!=='string'||!composer.assetIds.includes(imageId)))throw new Error('角色素材或授权已改变，请重新选择完整角色图片');}
  if(!['request','auto'].includes(composer.approvalMode))throw new Error('批准方式无效');
  return {...clone(composer),prompt:composer.prompt.trim(),preferences:validatePreferences(composer.preferences,catalog)};
}
export function pendingToolText(pending:AgentPending):string {
  const quote=pending?.quote;
  if(!pending||!['image','video','quality','erase'].includes(pending.tool)||!pending.stepId||!pending.modelName||!Number.isInteger(pending.count)||pending.count<1||!recordObject(pending.settings)||!/^[a-f0-9]{64}$/i.test(pending.quoteFingerprint)||!quote||typeof quote.enabled!=='boolean'||typeof quote.chargeable!=='boolean'||typeof quote.sufficientBalance!=='boolean'||!Number.isFinite(quote.credits)||quote.credits<0||!Number.isFinite(quote.availableCredits)||quote.availableCredits<0||!Array.isArray(quote.components)||quote.components.some(item=>!['task','image','second'].includes(item.unit)||[item.quantity,item.unitPrice,item.credits].some(n=>!Number.isFinite(n)||n<0)))throw new Error('工具报价尚未确认，请刷新原会话');
  const textPrice=textQuotePrice(quote);if(textPrice!==undefined)return textPrice;
  if(quote.pricing){const p=quote.pricing;if(p.currency!=='CNY'||!Number.isFinite(p.totalRmb)||!Number.isFinite(p.reservedRmb)||p.totalRmb<0||p.reservedRmb<p.totalRmb)throw new Error('人民币售价无法确认，请刷新原请求');return (p.estimated?'预估售价':'本次售价')+' ¥'+p.totalRmb+'，最高预占 ¥'+p.reservedRmb+'。'+(quote.enabled?'预计预占 '+quote.credits+' 积分，可用 '+quote.availableCredits+' 积分。':'');}
  return quote.enabled?'预计 '+quote.credits+' 积分，可用 '+quote.availableCredits+' 积分。':quote.chargeable?'费用待确认；上游按实际用量计费。':'本站积分计费未启用；请核对成本说明及实际服务用量。';
}
export function agentDecision(run:AgentRun,decision:'approve'|'reject'):Record<string,string>{const pending=run.pendingToolApproval;if(run.status!=='awaiting_tool_approval'||!pending)throw new Error('工具请求已改变，请刷新');pendingToolText(pending);if(decision==='approve'&&pending.quote.enabled&&pending.quote.chargeable&&!pending.quote.sufficientBalance)throw new Error('可用积分不足，不能批准此工具');return {runId:run.id,...(decision==='approve'?{stage:'tool'}:{}),stepId:pending.stepId,quoteFingerprint:pending.quoteFingerprint};}
export function agentRecovery(run:AgentRun):{available:boolean;requiresNew:boolean;reason:string}{
  if(!['failed','interrupted','cancelled'].includes(run.status)||run.toolRejected||run.errorCode==='AGENT_TOOL_REJECTED'||run.submitting)return {available:false,requiresNew:false,reason:run.toolRejected?'已拒绝的工具不能通过恢复重提':run.submitting?'原提交尚未确认，请核对任务':'当前轮次不能恢复'};
  const tasks=[run.planner,...run.steps.map(step=>step.task)].filter((task):task is CreativeTask=>!!task),failed=tasks.filter(task=>['failed','cancelled'].includes(task.status));
  if(run.mode!=='mock'&&(!run.plan&&!run.planner||failed.some(task=>!task.recovery?.available)))return {available:false,requiresNew:false,reason:'原任务没有可安全恢复的提交记录'};
  return {available:true,requiresNew:!!run.plan&&run.steps.some(step=>!step.taskId)||!run.plan&&run.planner?.status==='succeeded'||failed.some(task=>task.recovery?.requiresNewSubmissions),reason:''};
}
export interface MutationIntent {nonce:string;state:'submitting'|'unknown'|'known';createdAt:number;action:string;resultId?:string;}
export class AgentStorage {
  constructor(private readonly storage:LocalStorage,private readonly base:string){}
  private key(owner:string,suffix:string):string{if(!this.base||!/^[A-Za-z0-9_-]{1,100}$/.test(owner)||owner==='anonymous')throw new Error('请先登录当前账号');return 'yunshu.mp.agent.v1:'+encodeURIComponent(this.base)+':'+owner+':'+suffix;}
  load(owner:string,id=''):AgentComposer {const value=this.storage.getStorageSync(this.key(owner,'draft:'+id));if(!recordObject(value))return blankAgentComposer();return {prompt:typeof value.prompt==='string'?value.prompt.slice(0,12000):'',assetIds:Array.isArray(value.assetIds)?value.assetIds.filter((id):id is string=>typeof id==='string'&&uuid.test(id)).slice(0,12):[],roleIds:Array.isArray(value.roleIds)?value.roleIds.filter((id):id is string=>typeof id==='string'&&uuid.test(id)).slice(0,10):[],approvalMode:value.approvalMode==='auto'?'auto':'request',preferences:recordObject(value.preferences)?clone(value.preferences) as AgentPreferences:{}};}
  save(owner:string,id:string,draft:AgentComposer):void{if(JSON.stringify(draft).length>60000)throw new Error('对话草稿过长，请缩短后保存');this.storage.setStorageSync(this.key(owner,'draft:'+id),clone(draft));}
  active(owner:string):string{const value=this.storage.getStorageSync(this.key(owner,'active'));return typeof value==='string'&&uuid.test(value)?value:'';}
  setActive(owner:string,id:string):void{if(id)this.storage.setStorageSync(this.key(owner,'active'),validId(id));else this.storage.removeStorageSync(this.key(owner,'active'));}
  read(owner:string,scope:string):MutationIntent|undefined {const value=this.storage.getStorageSync(this.key(owner,'intent:'+scope));if(value===undefined||value===null||value==='')return undefined;if(!recordObject(value)||!['submitting','unknown','known'].includes(value.state as string)||typeof value.nonce!=='string'||typeof value.action!=='string'||typeof value.createdAt!=='number')throw new Error('本机操作记录无法确认，请先核对原会话');return clone(value) as unknown as MutationIntent;}
  clear(owner:string,scope:string):void{this.storage.removeStorageSync(this.key(owner,'intent:'+scope));}
  async mutate<T>(owner:string,scope:string,action:string,post:()=>Promise<T>,resultId:(value:T)=>string=()=>'' ):Promise<T>{
    if(this.read(owner,scope))throw new Error('此操作已有提交记录，请先核对；不会自动重复提交');
    const intent:MutationIntent={state:'submitting',createdAt:Date.now(),nonce:Date.now()+':'+Math.random(),action};this.storage.setStorageSync(this.key(owner,'intent:'+scope),intent);
    const write=(patch:Partial<MutationIntent>)=>{try{if(this.read(owner,scope)?.nonce===intent.nonce)this.storage.setStorageSync(this.key(owner,'intent:'+scope),{...intent,...patch});}catch{/* Keep the pre-request reservation. */}};
    try{const value=await post();write({state:'known',resultId:resultId(value)});return value;}catch(error){write({state:'unknown'});throw error;}
  }
  handoff(owner:string,text:string):void{if(!text.trim()||text.length>12000)throw new Error('Agent输入须为1至12000字，请缩短后应用；资料原文仍保留');this.storage.setStorageSync(this.key(owner,'handoff'),text);}
  takeHandoff(owner:string):string{const value=this.storage.getStorageSync(this.key(owner,'handoff'));if(typeof value!=='string'||!value.trim())return '';if(value.length>12000)throw new Error('待应用提示词超过Agent上限，请返回资料页缩短后应用');this.storage.removeStorageSync(this.key(owner,'handoff'));return value;}
}
