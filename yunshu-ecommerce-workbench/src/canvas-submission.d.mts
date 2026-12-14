import type {WorkspaceRecord,CreativeTask} from './workspace-api';
export interface CanvasSubmission {id:string;canvasId:string;kind:'node'|'chat';targetId:string;state:'pending'|'bound'|'rejected';createdAt:string;inputSignature?:string;userText?:string;assetIds?:string[];taskId?:string;}
export interface CanvasSubmissionReceipt {operationId:string;task?:Pick<CreativeTask,'id'|'status'>;state?:string;}
export function pendingCanvasSubmission(record:WorkspaceRecord|null,kind:'node'|'chat',targetId:string):CanvasSubmission|undefined;
export function beginCanvasSubmission(record:WorkspaceRecord,operation:CanvasSubmission):WorkspaceRecord;
export function bindCanvasSubmission(record:WorkspaceRecord,receipt:CanvasSubmissionReceipt):WorkspaceRecord;
