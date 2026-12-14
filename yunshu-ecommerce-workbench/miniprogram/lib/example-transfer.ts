import type { LocalStorage } from './creation';
export interface ExampleDraftRecord {id:string;type:'draft';title:string;data:Record<string,unknown>&{tool:'image'|'video';prompt:string;selected:string[];assetRoles:Record<string,string>;settings:Record<string,unknown>};archived:boolean;createdAt:string;updatedAt:string;}
export interface ExampleTransfer {version:1;ownerId:string;apiBaseUrl:string;nonce:string;record:ExampleDraftRecord;warnings:string[];}
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const uuid=/^[a-f0-9-]{36}$/;
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
export function checkedExampleDraft(value:ExampleDraftRecord):ExampleDraftRecord {
  if(!value||!uuid.test(value.id)||value.type!=='draft'||value.archived||!object(value.data)||!['image','video'].includes(String(value.data.tool))||typeof value.data.prompt!=='string'||!Array.isArray(value.data.selected)||value.data.selected.some(id=>typeof id!=='string'||!uuid.test(id))||!object(value.data.settings)||!object(value.data.assetRoles))throw new Error('案例草稿回执不完整，请到资料库核对原记录');
  return value;
}
/** Raw server drafts cross the tab boundary without model fallback or truncation. */
export class ExampleTransferStore {
  constructor(private readonly storage:LocalStorage,private readonly base:string){}
  private key(owner:string):string{if(!this.base||!/^[A-Za-z0-9_-]{1,100}$/.test(owner)||owner==='anonymous')throw new Error('请先登录案例账号');return 'yunshu.mp.example-transfer.v1:'+encodeURIComponent(this.base)+':'+owner;}
  prepare(owner:string,record:ExampleDraftRecord,warnings:string[]):ExampleTransfer {checkedExampleDraft(record);if(!Array.isArray(warnings)||warnings.some(value=>typeof value!=='string'))throw new Error('案例素材警告无法确认');const transfer:ExampleTransfer={version:1,ownerId:owner,apiBaseUrl:this.base,nonce:Date.now()+'-'+Math.random().toString(36).slice(2),record:copy(record),warnings:[...warnings]};if(JSON.stringify(transfer).length>240000)throw new Error('案例草稿超出本机容量，后台原稿仍保留，请到Web查看');this.storage.setStorageSync(this.key(owner),transfer);return transfer;}
  read(owner:string):ExampleTransfer|undefined {const raw=this.storage.getStorageSync(this.key(owner));if(raw===undefined||raw===null||raw==='')return undefined;if(!object(raw)||raw.version!==1||raw.ownerId!==owner||raw.apiBaseUrl!==this.base||typeof raw.nonce!=='string'||!object(raw.record)||!Array.isArray(raw.warnings)||raw.warnings.some(value=>typeof value!=='string')||JSON.stringify(raw).length>240000)throw new Error('案例交接草稿无法确认，未覆盖原创作稿');checkedExampleDraft(raw.record as unknown as ExampleDraftRecord);return copy(raw) as unknown as ExampleTransfer;}
  clear(owner:string,nonce:string):boolean {if(this.read(owner)?.nonce!==nonce)return false;this.storage.removeStorageSync(this.key(owner));return true;}
}
