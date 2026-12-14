export interface CreationDraftSession<T extends Record<string,any>=Record<string,any>> {scope:string;sessionId:string;id:string;data:T;version:number;savedVersion:number;dirty:boolean;}
export interface CreationDraftCache<T extends Record<string,any>=Record<string,any>> {sessionId?:string;id:string;data:T;version?:number;savedVersion?:number;dirty:boolean;updatedAt?:string;}
export interface CreationDraftBody<T extends Record<string,any>> {title:string;data:T;}
export function createCreationDraftSaver<T extends Record<string,any>,R extends {id:string}>(options:{storage:Pick<Storage,'getItem'|'setItem'>;create:(body:CreationDraftBody<T>)=>Promise<R>;save:(id:string,body:CreationDraftBody<T>)=>Promise<R>;now?:()=>number}):{
 read:(scope:string,requestedId?:string)=>CreationDraftCache<T>|undefined;
 open:(scope:string,options:{id?:string;data:T;fresh?:boolean})=>CreationDraftSession<T>;
 stage:(session:CreationDraftSession<T>,data:T)=>void;
 flush:(session:CreationDraftSession<T>,body:CreationDraftBody<T>)=>Promise<R|undefined>;
 idle:(session:CreationDraftSession<T>)=>Promise<void>;
};
