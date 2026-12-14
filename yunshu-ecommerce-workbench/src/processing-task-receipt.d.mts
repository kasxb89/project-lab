export function processingDraftSignature(draft:Record<string,any>):string;
export interface ProcessingTaskPending {taskId:string;clipUid:string;sourceId:string;snapshot:string;scope:string;replacement:'prepared-clip';}
export interface ProcessingReceiptContext {scope:string;recordId:string;draft:Record<string,any>;}
export function createProcessingTaskReceipt(task:{id:string;tool?:string;settings?:Record<string,any>;skill?:string},context:ProcessingReceiptContext&{editorPending?:Omit<ProcessingTaskPending,'taskId'>}):{version:number;scope:string;recordId:string;taskId:string;signature:string;taskKind?:'native-quality';editorPending?:Omit<ProcessingTaskPending,'taskId'>};
export function readProcessingTaskReceipt(raw:string|null,context:{scope:string;recordId:string;draft:Record<string,any>}):string;
export function readProcessingTaskPending(raw:string|null,context:ProcessingReceiptContext):ProcessingTaskPending|null;
