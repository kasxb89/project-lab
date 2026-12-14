export interface CloneMode {readonly value:string;readonly name:string;readonly description:string;readonly icon:string;readonly available:boolean;readonly unavailableReason?:string;}
export const CLONE_MODES:readonly CloneMode[];
export function cloneMode(skill?:string):CloneMode;
export function cloneModeIssue(skill?:string):string|undefined;
export function cloneModeChange(value:string):{skill:string;director:false;autoDirector:false;directorPlan:undefined;directorTaskId:undefined}|undefined;
export function cloneRequestPrompt(skill?:string,prompt?:string):string;
export interface ClonePromptBudget {limit:number;inputMaxLength:number;overhead:number;compiledLength:number;remaining:number;excess:number;error?:string;}
export function clonePromptBudget(skill:string|undefined,limit:number,prompt?:string):ClonePromptBudget;
