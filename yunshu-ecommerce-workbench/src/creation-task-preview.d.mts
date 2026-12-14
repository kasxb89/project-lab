import type {Asset} from '../shared/types';
import type {CreativeTask} from './workspace-api';
export type PreviewOutput=Asset & {outputRole?:'final'|'segment';segmentIndex?:number;start?:number;end?:number};
export function creationTaskOutputs(task:CreativeTask|undefined,assets?:Asset[]):PreviewOutput[];
export function creationTaskCover(task:CreativeTask|undefined,assets?:Asset[]):PreviewOutput|undefined;
export function creationPreviewTask(tasks:CreativeTask[],draft?:{selectedTaskId?:string;generationTaskId?:string;restoreVideo?:boolean;selected?:string[];skill?:string},assets?:Asset[]):CreativeTask|undefined;
export function relatedCreationVideoTask(tasks:CreativeTask[],draft:{selected?:string[];skill?:string},assets?:Asset[]):CreativeTask|undefined;
export function creationVideoToolPath(tool:'editor'|'quality'|'subtitle'|'watermark',asset:Asset):string;
export function creationVideoInfo(asset:Asset,metadata?:{width?:number;height?:number}):{width?:number;height?:number;ratio:string;resolution:string;format:string;size:string};
