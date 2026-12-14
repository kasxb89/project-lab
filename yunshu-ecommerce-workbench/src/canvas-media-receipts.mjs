const valid=entry=>entry&&typeof entry.id==='string'&&typeof entry.canvasId==='string'&&(entry.nodeId===null||typeof entry.nodeId==='string')&&Array.isArray(entry.assetIds)&&entry.assetIds.every(id=>typeof id==='string');
function read(storage,key){
 const raw=storage.getItem(key);if(!raw)return [];
 let value;try{value=JSON.parse(raw);}catch{throw new Error('画布素材恢复记录无法读取；已上传的文件仍可在资产库中查找。');}if(value?.version!==1||!Array.isArray(value.receipts)||!value.receipts.every(valid))throw new Error('画布素材恢复记录无法读取；已上传的文件仍可在资产库中查找。');
 return value.receipts;
}
export function readCanvasMediaReceipts(storage,key,canvasId){return read(storage,key).filter(entry=>entry.canvasId===canvasId);}
export function persistCanvasMediaReceipt(storage,key,receipt){
 const receipts=read(storage,key).filter(entry=>entry.id!==receipt.id);receipts.push(receipt);
 storage.setItem(key,JSON.stringify({version:1,receipts}));
}
export function removeCanvasMediaReceipt(storage,key,id){
 const receipts=read(storage,key).filter(entry=>entry.id!==id);
 if(receipts.length)storage.setItem(key,JSON.stringify({version:1,receipts}));else storage.removeItem(key);
}
