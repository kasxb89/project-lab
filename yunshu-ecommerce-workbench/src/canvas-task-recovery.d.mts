import type { CreativeTask } from './workspace-api';
export function canvasTaskRecoveryState(task?: CreativeTask):'new'|'unknown'|'active'|'succeeded'|'approval'|'resume';
export function recoverCanvasTask(node:{taskId?:string},options:{api:{task:(id:string)=>Promise<CreativeTask>;resume:(id:string,allowNewSubmissions?:boolean)=>Promise<CreativeTask>};inputChanged?:boolean;allowNewSubmissions?:boolean;newTask?:boolean}):Promise<CreativeTask|null>;
