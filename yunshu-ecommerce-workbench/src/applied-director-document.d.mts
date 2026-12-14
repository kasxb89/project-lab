import type { Asset } from '../shared/types';
export type DirectorDocument={blocks:{type:'heading'|'paragraph';text:string}[];references:{id:string;label:string;name:string}[];text:string};
export function appliedDirectorDocument(plan:Record<string,any>,assets:Asset[],selected?:string[],assetRoles?:Record<string,string>):DirectorDocument;
export function editVisibleVideoPrompt(prompt:string):{prompt:string;directorPlan:undefined;autoDirector:false};
