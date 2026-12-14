import type { Asset } from '../shared/types';
import type { CreativeQuote } from './account-api';
import { workspaceFetch, workspaceStorageKey } from './workspace-client.mjs';
import { createTaskBalanceObserver } from './task-balance-events.mjs';
import { productionResponse } from './production-response.mjs';
const observeTaskBalance=createTaskBalanceObserver(()=>{if(typeof window!=='undefined')window.dispatchEvent(new Event('account:balance-changed'));});
export interface WorkspaceRecord { id: string; type: string; title: string; data: Record<string, any>; archived: boolean; createdAt: string; updatedAt: string; }
export interface CreativeTask { id:string; tool:string; prompt:string; assetIds:string[]; skill?:string; settings:Record<string, any>; modules?:any[]; status:'queued'|'running'|'succeeded'|'failed'|'cancelled'; progress:number|null; stage:string; outputs:Asset[]; text?:string; partialText?:string; error?:string; mode:'mock'|'live'|'local'; metadata?:Record<string,any>; recovery?:{available:boolean;requiresNewSubmissions:boolean;unsubmittedSteps:string[];reason?:string;code?:string;directorReferenceRepair?:{fingerprint:string;missingAssetIds:string[];scenes:{id:string;title:string;start:number;end:number}[]}}; createdAt:string; updatedAt:string; events?:{time:string;message:string;progress:number|null}[]; }
export interface SpeechCapabilities { synthesis?:boolean;generate?:boolean;voiceCloning?:boolean;clone?:boolean;presetVoices?:boolean;transcribe?:boolean; }
export interface SpeechPresetVoice { id:string;name:string;description?:string; }
export interface SpeechConfig { configured:boolean;provider?:string;model?:string;capabilities:SpeechCapabilities;voices:SpeechPresetVoice[];limits?:{cloneMinSeconds?:number;cloneMaxSeconds?:number;maxTextCharacters?:number;concurrency?:number};error?:string; }
export interface PresetSpeechInput { text:string;presetVoiceId:string;language?:string;quoteFingerprint?:string; }
export interface SpeechHealth { available:boolean; configured?:boolean; provider?:string; status?:string; error?:string; verified?:boolean;capabilities?:SpeechCapabilities;tts?:{model?:string;installed?:boolean|null;loaded?:boolean|null;supported?:boolean;verified?:boolean;voiceCloning?:boolean;error?:string|null}; limits?:SpeechConfig['limits']; }
export class WorkspaceRequestError extends Error {
  status:number;code?:string;
  constructor(status:number,result:Record<string,unknown>){super(typeof result.error==='string'?result.error:'请求失败');this.status=status;this.code=typeof result.code==='string'?result.code:undefined;}
}
const preAdmissionUnavailableCodes=new Set(['MODEL_CHANNEL_DISABLED','WORKBENCH_CONTROL_UNAVAILABLE','CHANNEL_CONFIGURATION_PENDING','MODEL_AVAILABILITY_UNAVAILABLE','SPEECH_NOT_CONFIGURED','SPEECH_PRESETS_UNAVAILABLE','CREDIT_PRICE_NOT_CONFIGURED','SALE_PRICE_UNAVAILABLE']);
/** Only explicit server rejections prove no model submission was admitted.
 * Wallet/network failures and unrecognised 5xx responses remain uncertain. */
export function isKnownSubmissionRejection(error:unknown):boolean {
  return error instanceof WorkspaceRequestError&&(error.status>=400&&error.status<500||error.status===503&&preAdmissionUnavailableCodes.has(error.code||''));
}
export async function workspaceRequest<T>(path:string, init:RequestInit={}):Promise<T> {
  const response=await workspaceFetch(path,{...init,headers:{...(init.body?{'Content-Type':'application/json'}:{}),...init.headers}});
  const result=await response.json();if(!response.ok)throw new WorkspaceRequestError(response.status,result);const verified=productionResponse(path,result);observeTaskBalance(verified,workspaceStorageKey('creative.balance.events'));return verified;
}
const body=(value:unknown)=>({method:'POST',body:JSON.stringify(value)});
export const workspaceApi={
  applyExample:(id:string)=>workspaceRequest<{record:WorkspaceRecord;route:string;warnings:string[]}>('/api/examples/'+id+'/apply',body({})),
  records:(type:string)=>workspaceRequest<WorkspaceRecord[]>('/api/records/'+type),
  record:(type:string,id:string)=>workspaceRequest<WorkspaceRecord>('/api/records/'+type+'/'+id),
  create:(type:string,value:{title:string;data:Record<string,any>})=>workspaceRequest<WorkspaceRecord>('/api/records/'+type,body(value)),
  save:(type:string,id:string,value:Partial<WorkspaceRecord> & {expectedUpdatedAt?:string})=>workspaceRequest<WorkspaceRecord>('/api/records/'+type+'/'+id,{method:'PATCH',body:JSON.stringify(value)}),
  archive:(type:string,id:string)=>workspaceRequest<WorkspaceRecord>('/api/records/'+type+'/'+id,{method:'DELETE'}),
  tasks:()=>workspaceRequest<CreativeTask[]>('/api/creative/jobs'),
  task:(id:string)=>workspaceRequest<CreativeTask>('/api/creative/jobs/'+id),
  generate:(value:Record<string,any>)=>workspaceRequest<CreativeTask>('/api/creative/jobs',body(value)),
  cancel:(id:string)=>workspaceRequest<CreativeTask>('/api/creative/jobs/'+id+'/cancel',body({})),
  retry:(id:string)=>workspaceRequest<CreativeTask>('/api/creative/jobs/'+id+'/retry',body({})),
  resume:(id:string,allowNewSubmissions=false)=>workspaceRequest<CreativeTask>('/api/creative/jobs/'+id+'/resume',body(allowNewSubmissions?{allowNewSubmissions:true}:{})),
  asset:(id:string,value:Partial<Asset>)=>workspaceRequest<Asset>('/api/assets/'+id,{method:'PATCH',body:JSON.stringify(value)}),
  speechHealth:()=>workspaceRequest<SpeechHealth>('/api/speech/health'),
  speechConfig:()=>workspaceRequest<SpeechConfig>('/api/speech/config'),
  quotePresetSpeech:(value:PresetSpeechInput)=>workspaceRequest<CreativeQuote>('/api/speech/presets/quote',body(value)),
  presetSpeech:(value:PresetSpeechInput)=>workspaceRequest<CreativeTask>('/api/speech/presets',body(value)),
  selectRoleVoice:(id:string,value:{presetVoiceId:string;language?:string;expectedUpdatedAt?:string})=>workspaceRequest<WorkspaceRecord>('/api/roles/'+id+'/voice',body(value)),
  quoteRoleVoice:(id:string,value:{referenceText:string;language?:string;authorizationConfirmed:boolean;expectedUpdatedAt?:string})=>workspaceRequest<CreativeQuote>('/api/roles/'+id+'/voice/quote',body(value)),
  createRoleVoice:(id:string,value:{referenceText:string;language?:string;authorizationConfirmed:boolean;quoteFingerprint?:string;expectedUpdatedAt?:string})=>workspaceRequest<WorkspaceRecord>('/api/roles/'+id+'/voice',body(value)),
  deleteRoleVoice:(id:string)=>workspaceRequest<WorkspaceRecord>('/api/roles/'+id+'/voice',{method:'DELETE'}),
  quoteRoleSpeech:(id:string,value:{text:string;language?:string})=>workspaceRequest<CreativeQuote>('/api/roles/'+id+'/speech/quote',body(value)),
  roleSpeech:(id:string,value:{text:string;language?:string;quoteFingerprint?:string})=>workspaceRequest<CreativeTask>('/api/roles/'+id+'/speech',body(value)),
  quoteProjectSpeech:(id:string,value:{language?:string;expectedUpdatedAt?:string}={})=>workspaceRequest<CreativeQuote>('/api/projects/'+id+'/speech/quote',body(value)),
  projectSpeech:(id:string,value:{language?:string;quoteFingerprint?:string;expectedUpdatedAt?:string}={})=>workspaceRequest<CreativeTask>('/api/projects/'+id+'/speech',body(value)),
};
