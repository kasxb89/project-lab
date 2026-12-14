import type {Asset} from '../shared/types';
import type {CreativeTask} from './workspace-api';
import type {ProcessingInputInfo} from './processing-tool-inputs.mjs';
interface ProcessingClip {id:string;start:number;end:number;speed:number;volume:number}
export function prepareEditorProcessingInput(input:{clip:ProcessingClip;asset:Asset;tool:'quality'|'erase';settings:Record<string,any>;info?:ProcessingInputInfo|null;audio?:boolean},dependencies:{generate:(request:Record<string,any>)=>Promise<CreativeTask>;fetchTask:(id:string)=>Promise<CreativeTask>;prepareVideo:(id:string,options:{profile:'erase'})=>Promise<Asset>;isCurrent:()=>boolean;onTask?:(task:CreativeTask)=>void;onAsset?:(asset:Asset)=>void;onPreparation?:(id:string)=>void;delay?:(milliseconds:number)=>Promise<void>}):Promise<Asset>;
export function processedClipReplacement<T extends ProcessingClip>(clip:T,output:Asset):T;
