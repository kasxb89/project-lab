import type { CreativeInput } from './business';
import type { LocalStorage } from './creation';

export interface CanvasTransfer {
  version:1;ownerId:string;apiBaseUrl:string;canvasId:string;nodeId:string;nonce:string;sourceSignature:string;
  input:CreativeInput;result?:{taskId:string;input:CreativeInput};
}
const uuid=/^[a-f0-9-]{36}$/;
const identifier=/^[A-Za-z0-9_-]{1,100}$/;
const tools=['quality','erase','face-privacy','frames','extract-audio','editor','action-reference'];
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
function checkedInput(input:unknown):input is CreativeInput {
  return object(input)&&tools.includes(String(input.tool))&&typeof input.prompt==='string'&&input.prompt.length<=16000&&Array.isArray(input.assetIds)&&input.assetIds.length<=50&&input.assetIds.every(id=>typeof id==='string'&&uuid.test(id))&&object(input.settings)&&JSON.stringify(input).length<=120000;
}
/** A transfer is local, scoped to one owner, and never starts any processing. */
export class CanvasTransferStore {
  constructor(private readonly storage:LocalStorage,private readonly base:string){}
  private key(owner:string,canvasId:string,nodeId:string):string {
    if(!identifier.test(owner)||owner==='anonymous'||!identifier.test(canvasId)||!identifier.test(nodeId)||!this.base)throw new Error('画布处理目标无效');
    return 'yunshu.mp.canvas.transfer.v1:'+encodeURIComponent(this.base)+':'+owner+':'+canvasId+':'+nodeId;
  }
  prepare(owner:string,canvasId:string,nodeId:string,sourceSignature:string,input:CreativeInput):CanvasTransfer {
    if(!sourceSignature||sourceSignature.length>64000||!checkedInput(input))throw new Error('画布节点尚不能交给处理工具');
    const transfer:CanvasTransfer={version:1,ownerId:owner,apiBaseUrl:this.base,canvasId,nodeId,sourceSignature,nonce:Date.now()+'-'+Math.random().toString(36).slice(2),input:copy(input)};
    this.storage.setStorageSync(this.key(owner,canvasId,nodeId),transfer);return transfer;
  }
  read(owner:string,canvasId:string,nodeId:string,nonce?:string):CanvasTransfer|undefined {
    const raw=this.storage.getStorageSync(this.key(owner,canvasId,nodeId));if(raw===undefined||raw===null||raw==='')return undefined;
    if(!object(raw)||raw.version!==1||raw.ownerId!==owner||raw.apiBaseUrl!==this.base||raw.canvasId!==canvasId||raw.nodeId!==nodeId||typeof raw.nonce!=='string'||typeof raw.sourceSignature!=='string'||raw.sourceSignature.length>64000||!checkedInput(raw.input))throw new Error('画布处理记录无法核对，请从原节点重新打开');
    if(nonce!==undefined&&raw.nonce!==nonce)throw new Error('画布节点已有较新的处理配置，请从原节点重新打开');
    if(raw.result!==undefined&&(!object(raw.result)||typeof raw.result.taskId!=='string'||!uuid.test(raw.result.taskId)||!checkedInput(raw.result.input)))throw new Error('画布处理回执无效');
    return copy(raw) as unknown as CanvasTransfer;
  }
  complete(owner:string,canvasId:string,nodeId:string,nonce:string,taskId:string,input:CreativeInput):void {
    const transfer=this.read(owner,canvasId,nodeId,nonce);
    if(!transfer||!uuid.test(taskId)||!checkedInput(input)||input.tool!==transfer.input.tool)throw new Error('处理结果与原画布节点不匹配');
    this.storage.setStorageSync(this.key(owner,canvasId,nodeId),{...transfer,result:{taskId,input:copy(input)}});
  }
  result(owner:string,canvasId:string,nodeId:string,nonce:string,sourceSignature:string):CanvasTransfer['result'] {
    const transfer=this.read(owner,canvasId,nodeId,nonce);
    if(!transfer?.result)return undefined;
    if(transfer.sourceSignature!==sourceSignature)throw new Error('画布节点已编辑，处理结果保留在任务中心；请明确选择后再应用');
    return copy(transfer.result);
  }
  clear(owner:string,canvasId:string,nodeId:string,nonce:string):void {
    if(this.read(owner,canvasId,nodeId,nonce))this.storage.removeStorageSync(this.key(owner,canvasId,nodeId));
  }
}
