import type { CreativeTask } from './workspace-api';
export interface CreativeTaskSnapshot {taskId:string;revision:number;task:CreativeTask;}
export function creativeTaskEventsPath(id:string):string;
export function consumeCreativeTaskEvents(input:{body:ReadableStream<Uint8Array>;taskId:string;onSnapshot:(value:CreativeTaskSnapshot)=>void;signal?:AbortSignal;maxFrameBytes?:number;maxStreamBytes?:number}):Promise<'ended'|'limit'>;
export function watchCreativeTaskEvents(input:{taskId:string;fetchImpl:(path:string,init?:RequestInit)=>Promise<Response>;onSnapshot:(value:CreativeTaskSnapshot)=>void;onDisconnect?:(error:unknown)=>void;signal?:AbortSignal;reconnectMs?:number;waitImpl?:(delay:number,signal?:AbortSignal)=>Promise<unknown>;maxFrameBytes?:number;maxStreamBytes?:number}):Promise<void>;
export function mergeCreativeTaskSnapshot<T extends CreativeTask>(previous:T|undefined,next:T):T;
