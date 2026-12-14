export interface AgentSessionSnapshot {sessionId:string;revision:number;session:any;}
export function agentSessionEventsPath(sessionId:string):string;
export function consumeAgentSessionEvents(input:{body:ReadableStream<Uint8Array>;sessionId:string;onSnapshot:(value:AgentSessionSnapshot)=>void;signal?:AbortSignal;maxFrameBytes?:number;maxStreamBytes?:number}):Promise<'ended'|'limit'>;
export function watchAgentSessionEvents(input:{sessionId:string;fetchImpl:(path:string,init?:RequestInit)=>Promise<Response>;onSnapshot:(value:AgentSessionSnapshot)=>void;onDisconnect?:(error:unknown)=>void;signal?:AbortSignal;reconnectMs?:number;waitImpl?:(delay:number,signal?:AbortSignal)=>Promise<unknown>;maxFrameBytes?:number;maxStreamBytes?:number}):Promise<void>;
