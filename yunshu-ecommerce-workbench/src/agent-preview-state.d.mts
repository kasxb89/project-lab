import type { Asset } from '../shared/types';
import type { CreativeTask } from './workspace-api';
export type AgentPreviewFile = {id:string;name:string;mime:string;source:'attachment'|'output'} & ({kind:'asset';asset:Asset}|{kind:'text';text:string;taskId:string});
export interface AgentPreviewSession {id:string;runs:{assetIds?:string[];steps?:{title?:string;task?:{id:string;status:string;mode:string;outputs?:Asset[];text?:string}}[]}[]}
export interface AgentPreviewTabs {tabs:{id:string;fileId:string|null}[];activeId:string}
export type AgentPreviewTabAction = {type:'new'|'select'|'close';id:string}|{type:'open';fileId:string}|{type:'list'};
export function collectAgentPreviewFiles(session:AgentPreviewSession|null,assets?:Asset[],editTasks?:CreativeTask[]):AgentPreviewFile[];
export function linkedAgentEditTasks(session:AgentPreviewSession|null,assets?:Asset[],tasks?:CreativeTask[]):CreativeTask[];
export function initialAgentPreviewTabs(id?:string):AgentPreviewTabs;
export function updateAgentPreviewTabs(state:AgentPreviewTabs,action:AgentPreviewTabAction):AgentPreviewTabs;
export function clampAgentPreviewWidth(value:number):number;
export function agentPreviewWidthFromPointer(rect:{right:number;width:number},clientX:number):number;
export function agentPreviewWidthFromKey(value:number,key:string,shift?:boolean):number|null;
