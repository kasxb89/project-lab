import type {Asset} from '../shared/types';
export function canvasEditorImport(query:URLSearchParams,assets:Asset[],newId?:()=>string):{sourceId:string;clips:{uid:string;id:string;start:number;end:number;speed:number;volume:number}[]}|null;
