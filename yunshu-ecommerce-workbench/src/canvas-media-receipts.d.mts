export interface CanvasMediaReceipt {id:string;canvasId:string;nodeId:string|null;assetIds:string[];}
type ReceiptStorage=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
export function readCanvasMediaReceipts(storage:ReceiptStorage,key:string,canvasId:string):CanvasMediaReceipt[];
export function persistCanvasMediaReceipt(storage:ReceiptStorage,key:string,receipt:CanvasMediaReceipt):void;
export function removeCanvasMediaReceipt(storage:ReceiptStorage,key:string,id:string):void;
