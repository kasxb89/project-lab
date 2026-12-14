import type { Asset, CreativeInput, CreativeTask, Quote } from './business';
import type { LocalStorage } from './creation';

export const ROLE_CATEGORIES = ['年轻女性','年轻男性','成熟女性','成熟男性','银发女性','银发男性','运动女性','运动男性'];
export const SPEECH_LANGUAGES = ['Chinese','English','Japanese','Korean','German','French','Russian','Portuguese','Spanish','Italian'];
export const SPEECH_LANGUAGE_NAMES = ['中文','英文','日语','韩语','德语','法语','俄语','葡萄牙语','西班牙语','意大利语'];
export interface RoleVoice { id:string;provider:string;model:string;referenceText:string;referenceAudioId?:string;createdAt?:string; }
export interface RoleRegistration { id:string;roleId:string;clientRequestId:string;status:'registering'|'processing'|'ready'|'failed'|'submission_unknown';waiting:boolean;canResume:boolean;provider:string;createdAt:string;updatedAt:string;generationBinding?:'images-only'|'native-reference';supportedProtocols?:string[];error?:string; }
export interface RoleData extends Record<string,unknown> { imageIds:(string|null)[];authorized:boolean;storageMode?:string;creationMethod?:'image'|'video'|'camera';audioId?:string;sourceVideoId?:string;category?:string;voice?:RoleVoice;registration?:Partial<RoleRegistration>;synthetic?:boolean;presetId?:string; }
export interface RoleRecord { id:string;type:'role';title:string;data:RoleData;archived:boolean;createdAt:string;updatedAt:string; }
export interface RolePreset { id:string;category:string;title:string;available:boolean;description?:string;reason?:string; }
export interface RegistrationConfig { configured:boolean;provider:string;protocol:string;billingEnabled:boolean;capabilities:{maxImages:number;creationMethods:string[];audioOptional:boolean;videoSeconds?:{min:number;max:number};audioSeconds?:{min:number;max:number}}; }
export interface SpeechHealth { available:boolean;configured?:boolean;provider?:string;error?:string;tts?:{installed?:boolean|null;loaded?:boolean|null;model?:string};limits?:{cloneMinSeconds?:number;cloneMaxSeconds?:number;maxTextCharacters?:number};capabilities?:{transcribe?:boolean};asr?:{supported?:boolean}; }
export interface RequestApi { request<T>(path:string,options?:{method?:'GET'|'POST'|'PATCH'|'DELETE';body?:unknown;query?:Record<string,string|number|boolean>}):Promise<T>; }
const uuid = /^[a-f0-9-]{36}$/;
export const isResourceId = (value:unknown):value is string => typeof value==='string'&&uuid.test(value);
const id = (value:string):string => { if(!uuid.test(value))throw new Error('资源编号无效');return value; };
const object = (value:unknown):value is Record<string,unknown> => !!value&&typeof value==='object'&&!Array.isArray(value);
const clone = <T>(value:T):T => JSON.parse(JSON.stringify(value)) as T;
export function newRequestId():string { return 'mp_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,14)+'_'+Math.random().toString(36).slice(2,10); }
export class RolesApi {
  constructor(private readonly api:RequestApi){}
  list(includeArchived=false):Promise<RoleRecord[]>{return this.api.request('/api/records/role',includeArchived?{query:{archived:'1'}}:{});}
  role(value:string):Promise<RoleRecord>{return this.api.request('/api/records/role/'+id(value));}
  save(value:{title:string;data:RoleData},roleId=''):Promise<RoleRecord>{return this.api.request('/api/records/role'+(roleId?'/'+id(roleId):''),{method:roleId?'PATCH':'POST',body:value});}
  archive(value:string):Promise<RoleRecord>{return this.api.request('/api/records/role/'+id(value),{method:'DELETE'});}
  restore(value:string):Promise<RoleRecord>{return this.api.request('/api/records/role/'+id(value),{method:'PATCH',body:{archived:false}});}
  presets():Promise<RolePreset[]>{return this.api.request('/api/role-presets');}
  usePreset(value:string):Promise<{role:RoleRecord;asset:Asset;reused:boolean}>{if(!/^[a-z-]{1,60}$/.test(value))throw new Error('人物类别无效');return this.api.request('/api/role-presets/'+value+'/use',{method:'POST',body:{}});}
  registrationConfig():Promise<RegistrationConfig>{return this.api.request('/api/role-registration/config');}
  registrations():Promise<RoleRegistration[]>{return this.api.request('/api/role-registrations');}
  async registration(value:string):Promise<RoleRegistration|null>{try{return await this.api.request('/api/roles/'+id(value)+'/registration');}catch(error){if(object(error)&&error.status===404)return null;throw error;}}
  registrationQuote(value:string):Promise<Quote>{return this.api.request('/api/roles/'+id(value)+'/registration/quote',{method:'POST',body:{}});}
  register(value:string,clientRequestId:string,quoteFingerprint:string):Promise<RoleRegistration>{return this.api.request('/api/roles/'+id(value)+'/registration',{method:'POST',body:{clientRequestId,quoteFingerprint}});}
  registrationAction(value:string,action:'cancel'|'resume'):Promise<RoleRegistration>{return this.api.request('/api/roles/'+id(value)+'/registration/'+action,{method:'POST',body:{}});}
  health():Promise<SpeechHealth>{return this.api.request('/api/speech/health');}
  inspectAudio(value:string):Promise<Asset>{return this.api.request('/api/assets/'+id(value)+'/inspect-audio',{method:'POST',body:{}});}
  voiceQuote(value:string,input:{referenceText:string;language:string;authorizationConfirmed:true}):Promise<Quote>{return this.api.request('/api/roles/'+id(value)+'/voice/quote',{method:'POST',body:input});}
  createVoice(value:string,input:{referenceText:string;language:string;authorizationConfirmed:true;quoteFingerprint:string}):Promise<RoleRecord>{return this.api.request('/api/roles/'+id(value)+'/voice',{method:'POST',body:input});}
  deleteVoice(value:string):Promise<RoleRecord>{return this.api.request('/api/roles/'+id(value)+'/voice',{method:'DELETE'});}
  speechQuote(value:string,input:{text:string;language:string}):Promise<Quote>{return this.api.request('/api/roles/'+id(value)+'/speech/quote',{method:'POST',body:input});}
  speech(value:string,input:{text:string;language:string;quoteFingerprint:string}):Promise<CreativeTask>{return this.api.request('/api/roles/'+id(value)+'/speech',{method:'POST',body:input});}
}
export interface RoleDraft { localId:string;id:string;title:string;imageIds:(string|null)[];audioId:string;sourceVideoId:string;creationMethod:'image'|'video'|'camera';authorized:boolean;category:string; }
export function blankRole():RoleDraft{return {localId:newRequestId(),id:'',title:'',imageIds:[null,null,null,null,null,null],audioId:'',sourceVideoId:'',creationMethod:'image',authorized:false,category:''};}
export function roleDraft(value:RoleRecord):RoleDraft {return {...blankRole(),id:value.id,title:value.title,imageIds:Array.from({length:6},(_,index)=>isResourceId(value.data.imageIds?.[index])?value.data.imageIds[index]:null),audioId:value.data.audioId||'',sourceVideoId:value.data.sourceVideoId||'',creationMethod:value.data.creationMethod||'image',authorized:value.data.authorized===true,category:value.data.category||''};}
export function normalizeRoleDraft(value:unknown):RoleDraft {
  const draft=blankRole();if(!object(value))return draft;
  if(typeof value.localId==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(value.localId))draft.localId=value.localId;
  if(isResourceId(value.id))draft.id=value.id;
  for(const field of ['title','category'] as const)if(typeof value[field]==='string')draft[field]=value[field];
  for(const field of ['audioId','sourceVideoId'] as const)if(isResourceId(value[field]))draft[field]=value[field];
  if(['image','video','camera'].includes(value.creationMethod as string))draft.creationMethod=value.creationMethod as RoleDraft['creationMethod'];
  draft.authorized=value.authorized===true;
  const imageIds=value.imageIds;if(Array.isArray(imageIds))draft.imageIds=Array.from({length:6},(_,index)=>isResourceId(imageIds[index])?imageIds[index]:null);
  return draft;
}
export function roleMaterialLocked(role:RoleRecord|null):boolean{return !!role?.data.registration&&['registering','processing','ready','submission_unknown'].includes(role.data.registration.status||'');}
export function roleWrite(draft:RoleDraft,assets:Asset[],previous:RoleRecord|null):{title:string;data:RoleData} {
  if(!draft.authorized)throw new Error('请主动确认对角色形象、视频与声音素材拥有使用授权');
  const images=draft.imageIds.filter((value):value is string=>!!value);
  if(!draft.imageIds[0]||draft.imageIds.length!==6||new Set(images).size!==images.length)throw new Error('请选择正脸图，最多六个不重复图片槽');
  const find=(value:string,kind:string)=>{const asset=assets.find(item=>item.id===value&&!item.archived&&item.mime.startsWith(kind+'/'));if(!asset)throw new Error('角色素材已失效、归档或类型不符，请重新选择');return asset;};
  images.forEach(value=>find(value,'image'));
  if(draft.audioId){const audio=find(draft.audioId,'audio');if(!Number.isFinite(audio.duration)||audio.duration!<3||audio.duration!>30)throw new Error('角色参考录音需为3–30秒，时长未知时请重新上传');}
  if(draft.sourceVideoId){const video=find(draft.sourceVideoId,'video');if(!Number.isFinite(video.duration)||video.duration!<2||video.duration!>300)throw new Error('角色原视频需为2–300秒');}
  if(draft.creationMethod!=='image'&&!draft.sourceVideoId)throw new Error('视频或拍摄创建需要保留原始视频');
  if(previous?.data.voice?.id&&previous.data.audioId!==draft.audioId)throw new Error('请先在声音页明确解绑原音色，再替换参考录音');
  const data:RoleData={...(previous?.data||{}),imageIds:[...draft.imageIds],authorized:true,storageMode:'local-reference',creationMethod:draft.creationMethod,
    ...(draft.audioId?{audioId:draft.audioId}:{}),...(draft.sourceVideoId?{sourceVideoId:draft.sourceVideoId}:{}),category:draft.category};
  if(!draft.audioId)delete data.audioId;if(!draft.sourceVideoId)delete data.sourceVideoId;
  if(roleMaterialLocked(previous)){
    const original=roleDraft(previous!);
    if(['imageIds','authorized','audioId','sourceVideoId','creationMethod'].some(field=>JSON.stringify(draft[field as keyof RoleDraft])!==JSON.stringify(original[field as keyof RoleDraft])))throw new Error('已绑定的云端角色素材不可替换，请新建角色档案');
    for(const field of ['imageIds','authorized','audioId','sourceVideoId','creationMethod'] as const){if(previous!.data[field]===undefined)delete data[field];else (data as Record<string,unknown>)[field]=clone(previous!.data[field]);}
  }
  const fallback=find(draft.imageIds[0],'image').name.replace(/\.[^.]+$/,'');
  const title=draft.title.trim()||fallback||'未命名角色';if(title.length>200||draft.category.length>200)throw new Error('角色名称或分类过长');
  return {title,data};
}
export function speechReady(health:SpeechHealth|null):boolean{return !!health?.available&&health.configured!==false&&(!health.tts||health.tts.installed!==false||health.tts.loaded===true);}
export function voiceInput(role:RoleRecord,assets:Asset[],referenceText:string,confirmed:boolean,health:SpeechHealth|null):{referenceText:string;language:string;authorizationConfirmed:true} {
  if(role.archived||role.data.authorized!==true||!confirmed)throw new Error('请确认此角色及参考录音均已获得使用授权');
  if(!speechReady(health))throw new Error('声音服务尚未就绪，请先检查服务状态');
  const reference=assets.find(asset=>asset.id===role.data.audioId&&!asset.archived&&asset.mime.startsWith('audio/'));
  const minimum=health?.limits?.cloneMinSeconds||(health?.provider==='minimax'?10:3),maximum=Math.min(30,health?.limits?.cloneMaxSeconds||30);
  if(!reference||!Number.isFinite(reference.duration)||reference.duration!<minimum||reference.duration!>maximum)throw new Error(`请为角色保存${minimum}–${maximum}秒的参考录音`);
  const text=referenceText.trim();if(!text||referenceText.length>2000)throw new Error('请填写与参考录音一致的逐字稿，最多2000字');
  return {referenceText:text,language:'Chinese',authorizationConfirmed:true};
}
export function speechInput(role:RoleRecord,text:string,language:string,health:SpeechHealth|null):{text:string;language:string} {
  if(role.archived||role.data.authorized!==true||!role.data.voice?.id)throw new Error('请选择已授权并建立音色的角色');
  if(!speechReady(health))throw new Error('声音服务尚未就绪');
  const maximum=Math.min(1000,health?.limits?.maxTextCharacters||1000);
  if(!text.trim()||text.length>maximum||!SPEECH_LANGUAGES.includes(language))throw new Error(`请填写1–${maximum}字口播并选择支持的配音语言`);
  return {text:text.trim(),language};
}
export interface ConversionDraft {sourceId:string;referenceAudioId:string;referenceText:string;sourceText:string;language:string;authorizationConfirmed:boolean;}
export function blankConversion():ConversionDraft{return {sourceId:'',referenceAudioId:'',referenceText:'',sourceText:'',language:'Chinese',authorizationConfirmed:false};}
export function conversionInput(draft:ConversionDraft,assets:Asset[],health:SpeechHealth|null):CreativeInput {
  if(!speechReady(health))throw new Error('换音色需要已配置并可用的声音服务');
  if(!draft.authorizationConfirmed)throw new Error('请主动确认有权使用原声音与参考录音');
  const source=assets.find(asset=>asset.id===draft.sourceId&&!asset.archived&&/^(audio|video)\//.test(asset.mime)),reference=assets.find(asset=>asset.id===draft.referenceAudioId&&!asset.archived&&asset.mime.startsWith('audio/'));
  if(!source||!reference||source.id===reference.id)throw new Error('请选择不同的原音视频与参考录音');
  if(!Number.isFinite(source.duration)||source.duration!<=0||source.duration!>120)throw new Error('原音视频需为不超过120秒的有效素材');
  if(!Number.isFinite(reference.duration)||reference.duration!<3||reference.duration!>30)throw new Error('换音色参考录音需为3–30秒');
  if(draft.referenceText.length>2000||draft.sourceText.length>1000||!['Chinese','English','Auto'].includes(draft.language))throw new Error('逐字稿过长或换音色语言无效');
  if((health?.capabilities?.transcribe===false||health?.asr?.supported===false||health?.provider==='minimax')&&(!draft.referenceText.trim()||!draft.sourceText.trim()))throw new Error('当前声音服务不支持自动转写，请完整填写参考录音逐字稿与原台词');
  return {tool:'voice-convert',prompt:'',assetIds:[source.id,reference.id],settings:{...draft,referenceText:draft.referenceText.trim(),sourceText:draft.sourceText.trim(),authorizationConfirmed:true}};
}
export interface RoleIntent {state:'submitting'|'unknown'|'known';nonce:string;signature:string;startedAt:number;receiptId?:string;requestId?:string;}
export class RoleLocalStore {
  constructor(private readonly storage:LocalStorage,private readonly base:string){}
  private key(owner:string,name:string):string{if(!/^[A-Za-z0-9_-]{1,100}$/.test(owner)||owner==='anonymous'||!this.base||!/^[A-Za-z0-9:_-]{1,200}$/.test(name))throw new Error('本机账号或操作标识无效');return 'yunshu.mp.roles.v1:'+encodeURIComponent(this.base)+':'+owner+':'+name;}
  draft<T>(owner:string,name:string):T|undefined {const value=this.storage.getStorageSync(this.key(owner,'draft:'+name));if(value===undefined||value===null||value==='')return undefined;if(!object(value))throw new Error('本机角色或声音草稿无法读取，请先核对');return clone(value) as T;}
  saveDraft(owner:string,name:string,value:unknown):void{const encoded=JSON.stringify(value);if(!encoded||encoded.length>100000)throw new Error('本机草稿超过容量，已保留原稿');this.storage.setStorageSync(this.key(owner,'draft:'+name),JSON.parse(encoded));}
  read(owner:string,scope:string):RoleIntent|undefined {
    const value=this.storage.getStorageSync(this.key(owner,'intent:'+scope));if(value===undefined||value===null||value==='')return undefined;
    if(!object(value)||!['submitting','unknown','known'].includes(value.state as string)||typeof value.nonce!=='string'||typeof value.signature!=='string'||typeof value.startedAt!=='number'||!Number.isFinite(value.startedAt)||value.state==='known'&&!isResourceId(value.receiptId)||value.requestId!==undefined&&(typeof value.requestId!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(value.requestId)))throw new Error('本机操作记录无法确认，请先核对原角色或任务，勿重复提交');
    return clone(value) as unknown as RoleIntent;
  }
  clear(owner:string,scope:string):void{this.storage.removeStorageSync(this.key(owner,'intent:'+scope));}
  settle(owner:string,scope:string,nonce:string,receiptId:string):void {const value=this.read(owner,scope);if(value?.nonce===nonce&&isResourceId(receiptId))this.storage.setStorageSync(this.key(owner,'intent:'+scope),{...value,state:'known',receiptId});}
  async run<T>(owner:string,scope:string,signature:string,post:()=>Promise<T>,receipt:(result:T)=>string,requestId?:string):Promise<T>{
    if(this.read(owner,scope))throw new Error('此操作已有提交记录，请先核对，不会自动重复提交');
    const value:RoleIntent={state:'submitting',nonce:newRequestId(),signature,startedAt:Date.now(),...(requestId?{requestId}:{})};
    this.storage.setStorageSync(this.key(owner,'intent:'+scope),value);
    const write=(patch:Partial<RoleIntent>)=>{try{if(this.read(owner,scope)?.nonce===value.nonce)this.storage.setStorageSync(this.key(owner,'intent:'+scope),{...value,...patch});}catch{/* Keep pre-POST reservation. */}};
    try{const result=await post(),receiptId=receipt(result);if(!isResourceId(receiptId))throw new Error('后台结果编号未确认，请先核对原记录');write({state:'known',receiptId});return result;}
    catch(error){write({state:'unknown'});throw error;}
  }
}
