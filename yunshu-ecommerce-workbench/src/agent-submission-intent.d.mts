import type {AgentPreferences} from '../shared/agent-preferences.mjs';
export type AgentSubmissionClientSource='web'|'miniapp'|'unknown';
export interface AgentSubmissionIntent {version:2;id:string;clientSource:AgentSubmissionClientSource;sessionId:string;status:'pending'|'unknown';createdAt:number;request:{prompt:string;assetIds:string[];roleIds:string[];approvalMode:'request'|'auto';approvalScope:'tools';preferences:AgentPreferences};}
export interface AgentSubmissionState {current:()=>AgentSubmissionIntent|null;begin:(input:{sessionId?:string;request:AgentSubmissionIntent['request']})=>AgentSubmissionIntent;unknown:(id:string)=>AgentSubmissionIntent;retry:(id:string)=>AgentSubmissionIntent;clear:(id:string)=>void;}
export function readAgentSubmissionIntent(raw:string|null):AgentSubmissionIntent|null;
export function agentSubmissionIdentity(status:unknown,ownerKey:string):{ownerId:string;clientSource:AgentSubmissionClientSource;key:string};
export function agentSubmissionBody(intent:AgentSubmissionIntent):AgentSubmissionIntent['request']&{clientRequestId:string};
export function acceptedAgentSubmission(intent:AgentSubmissionIntent,result:unknown,settings?:{query?:boolean}):{session:any;runId:string;archived:boolean};
export function createAgentSubmissionState(input:{storage:{getItem:(key:string)=>string|null;setItem:(key:string,value:string)=>void;removeItem:(key:string)=>void};key:string;clientSource:AgentSubmissionClientSource;newId?:()=>string;now?:()=>number}):AgentSubmissionState;
