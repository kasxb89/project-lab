import type {Asset,ModelCatalog,ModelDescriptor} from '../shared/types';
import type {CreativeTask} from './workspace-api';
export function nativeEditorModels(catalog?:ModelCatalog):ModelDescriptor[];
export function readyNativeEditor(model?:ModelDescriptor):boolean;
export function nativeEditPreparation(clip:{id:string;start:number;end:number;speed:number;volume:number},audio?:boolean):Record<string,any>;
export function nativeEditRequest(input:{model:ModelDescriptor;resolution:string;prompt:string;video:Asset;references?:Asset[]}):Record<string,any>;
export function waitForEditPreparation(id:string,options:{fetchTask:(id:string)=>Promise<CreativeTask>;isCurrent:()=>boolean;onTask?:(task:CreativeTask)=>void;delay?:(milliseconds:number)=>Promise<void>;maxPolls?:number;staleMessage?:string}):Promise<Asset>;
export function editorTaskCategory(task:Pick<CreativeTask,'tool'|'settings'|'prompt'|'skill'>):'editor'|'quality'|'subtitle'|'watermark'|'face-privacy'|null;
