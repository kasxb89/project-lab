import type { ModelDescriptor } from '../shared/types';
export function preserveDirectorModelSettings<T extends Record<string,any>>(previous:T,next:T,model:ModelDescriptor|undefined,options?:{planning?:boolean;plan?:Record<string,any>;taskDuration?:number;taskSettings?:Record<string,any>}):T;
export function directorModelDurationIssue(plan:Record<string,any>|undefined,settings:Record<string,any>):string;
