import { BUILTIN_EXAMPLES } from './examples-data';
import { checkedExampleDraft } from './example-transfer';
import type { ExampleDraftRecord } from './example-transfer';
export interface ExampleMedia {path:string;available:boolean;}
export interface ExampleNode {id:string;type:string;title:string;text:string;x:number;y:number;dependencies:string[];examplePreviewUrl?:string;exampleWidth?:number;exampleHeight?:number;}
export interface BuiltinExample {id:string;title:string;kind:'video'|'image'|'canvas';path:string;coverAvailable:boolean;prompt:string;ratio:string;resolution:string;duration:number;format:string;videoPath:string;referenceImages:ExampleMedia[];referenceVideos:ExampleMedia[];referenceAudio:ExampleMedia[];nodes:ExampleNode[];}
export interface ExampleMetric {id:string;likes:number;views:number;liked:boolean;}
export interface ExampleFavorite {id:string;type:string;title:string;data:{exampleId?:string;[key:string]:unknown};archived:boolean;}
export interface ApplyResult {record:ExampleDraftRecord;route:string;warnings:string[];}
export interface ExampleRequester {request<T>(path:string,options?:{method?:'GET'|'POST'|'PATCH'|'DELETE';body?:unknown}):Promise<T>;}
const uuid=/^[a-f0-9-]{36}$/;
export type MobileExample = BuiltinExample & {kind:'image'|'video'};
export function builtinExamples():MobileExample[]{return BUILTIN_EXAMPLES.filter((value):value is MobileExample=>value.kind==='image'||value.kind==='video');}
export function mobileFavorite(value:{data:Record<string,unknown>}):boolean {
  const data=value.data;
  if(data.kind==='canvas'||data.tool==='canvas'||data.canvasId||data.shareToken)return false;
  if(typeof data.exampleId==='string'&&BUILTIN_EXAMPLES.some(example=>example.id===data.exampleId&&example.kind==='canvas'))return false;
  return !['path','url','route'].some(key=>typeof data[key]==='string'&&/^\/?(?:pages\/)?canvas(?:[/?#]|$)/i.test(data[key] as string));
}
export function exampleMediaPath(value:string):string|undefined {
  return /^\/source\/[A-Za-z0-9_-]+\.(?:png|jpe?g|webp|gif|avif|mp4|mov|webm|mp3|wav|m4a|ogg|svg)$/i.test(value)?value:undefined;
}
export const exampleMediaKind=(path:string):'image'|'video'|'audio'=>/\.(mp4|mov|webm)$/i.test(path)?'video':/\.(mp3|wav|m4a|ogg)$/i.test(path)?'audio':'image';
export function filteredExamples<T extends {kind:string;title:string}>(values:T[],kind:string,search:string):T[]{const query=search.trim().toLowerCase();return values.filter(value=>(kind==='all'||value.kind===kind)&&(!query||value.title.toLowerCase().includes(query)));}
function checkedMetric(value:ExampleMetric):ExampleMetric{if(!value||!Number.isSafeInteger(value.likes)||value.likes<0||!Number.isSafeInteger(value.views)||value.views<0||typeof value.liked!=='boolean')throw new Error('案例互动记录无法确认');return value;}
function caseId(value:string):string {if(!/^case-\d{2}$/.test(value)||!builtinExamples().some(example=>example.id===value))throw new Error('案例编号无效或小程序不支持');return value;}
export function checkedApply(value:ApplyResult,example:BuiltinExample):ApplyResult {caseId(example.id);if(example.kind!=='image'&&example.kind!=='video')throw new Error('此案例请在Web端查看');if(!value||!value.record||!uuid.test(value.record.id)||value.record.data.exampleId!==example.id||!Array.isArray(value.warnings)||value.warnings.some(warning=>typeof warning!=='string'))throw new Error('案例复制结果无法确认，请核对资料库');checkedExampleDraft(value.record);if(value.record.data.tool!==example.kind)throw new Error('案例复制类型不匹配');return value;}
export class ExamplesApi {
  constructor(private readonly api:ExampleRequester){}
  async metrics():Promise<Record<string,ExampleMetric>>{const values=await this.api.request<Record<string,ExampleMetric>>('/api/examples/metrics');for(const [key,value]of Object.entries(values))if(BUILTIN_EXAMPLES.some(example=>example.id===key))checkedMetric(value);return values;}
  async view(value:string):Promise<ExampleMetric>{return checkedMetric(await this.api.request<ExampleMetric>('/api/examples/'+caseId(value)+'/view',{method:'POST',body:{}}));}
  async like(value:string,liked:boolean):Promise<ExampleMetric>{return checkedMetric(await this.api.request<ExampleMetric>('/api/examples/'+caseId(value)+'/like',{method:'POST',body:{liked}}));}
  async apply(example:BuiltinExample):Promise<ApplyResult>{return checkedApply(await this.api.request<ApplyResult>('/api/examples/'+caseId(example.id)+'/apply',{method:'POST',body:{}}),example);}
  async original(example:BuiltinExample,id:string):Promise<ApplyResult>{caseId(example.id);if(!uuid.test(id))throw new Error('案例草稿编号无效');const record=await this.api.request<ApplyResult['record']>('/api/records/draft/'+id);return checkedApply({record,route:'',warnings:Array.isArray(record.data.warnings)?record.data.warnings as string[]:[]},example);}
  favorites():Promise<ExampleFavorite[]>{return this.api.request('/api/records/favorite');}
  async favorite(example:BuiltinExample):Promise<ExampleFavorite>{caseId(example.id);const value=await this.api.request<ExampleFavorite>('/api/records/favorite',{method:'POST',body:{title:example.title,data:{exampleId:example.id,kind:example.kind,path:example.path}}});if(!value||!uuid.test(value.id)||value.type!=='favorite'||value.data.exampleId!==example.id)throw new Error('收藏记录结果无法确认');return value;}
  archiveFavorite(value:string):Promise<ExampleFavorite>{if(!uuid.test(value))throw new Error('收藏编号无效');return this.api.request('/api/records/favorite/'+value,{method:'DELETE'});}
}
