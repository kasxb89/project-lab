import type {Asset,ModelDescriptor} from '../shared/types';
import type {CreativeQuote} from './account-api';
import type {CreativeTask} from './workspace-api';
export interface RegionPoint {x:number;y:number;}
export interface RegionStroke {size:number;points:RegionPoint[];}
export const REGION_LIMITS:{readonly maxSide:number;readonly maxPixels:number;readonly maxBytes:number;readonly maxPoints:number;readonly maxStrokes:number;};
export function canonicalRegionAssetUrl(asset:Asset):string;
export function validateRegionSource(asset:Asset,width:number,height:number):{width:number;height:number};
export function regionPoint(clientX:number,clientY:number,rect:Pick<DOMRect,'left'|'top'|'width'|'height'>,width:number,height:number):RegionPoint;
export function normalizeRegionStrokes(value:unknown,width:number,height:number):RegionStroke[];
export function drawRegionStrokes(context:CanvasRenderingContext2D,strokes:RegionStroke[],color:string):void;
export function regionWirePrompt(prompt:string,options?:{masked?:boolean;referenceCount?:number}):string;
export function buildRegionRequest(value:{source:Asset;sessionId?:string;prompt:string;model?:ModelDescriptor;references?:Asset[];mask?:Asset;guide?:Asset}):Record<string,any>;
export function regionRecoveryState(data:Record<string,any>):'query'|'unknown'|'editing';
export function claimRegionIntent<T extends Record<string,any>>(storage:Pick<Storage,'getItem'|'setItem'>,key:string,next:T):T;
export function safeNewRegionOperation(task:CreativeTask):boolean;
export function createRegionCheckpointStorage<T extends Record<string,any>>(options:{storage:Pick<Storage,'getItem'|'setItem'>;key:string;withLock:<R>(key:string,callback:(assertHeld?:()=>void)=>R|Promise<R>)=>Promise<R>}):{read:()=>T|null;restore:(next:T)=>Promise<T>;saveEditing:(next:T)=>Promise<T>;claim:(next:T)=>Promise<T>;patch:(operationId:string,change:Partial<Pick<T,'recordId'|'taskId'|'deliveredTaskId'>>)=>Promise<T>;startNew:(operationId:string,next:T,loadTask:(taskId:string)=>Promise<CreativeTask>)=>Promise<T>};
export function sameRegionQuote(first:CreativeQuote,second:CreativeQuote):boolean;
export class RegionQuoteChanged extends Error {quote:CreativeQuote;}
export function createRegionSubmitter(options:{quote:(request:Record<string,any>)=>Promise<CreativeQuote>;writeIntent:(request:Record<string,any>)=>Promise<void>;generate:(request:Record<string,any>)=>Promise<CreativeTask>;saveTask:(task:CreativeTask)=>Promise<void>;onUnknown?:(error:unknown)=>Promise<void>;isActive?:()=>boolean}):{readonly state:string;submit(request:Record<string,any>,acceptedQuote:CreativeQuote):Promise<CreativeTask>};
