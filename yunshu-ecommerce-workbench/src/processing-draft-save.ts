export interface ProcessingDraftBody { title:string;data:Record<string,unknown>; }
export interface ProcessingDraftSession {
  token:string;
  scope:string;
  recordId:string;
  ready:boolean;
  version:number;
  savedVersion:number;
  value?:ProcessingDraftBody;
  savedSignature?:string;
  timer?:ReturnType<typeof setTimeout>;
  operation?:Promise<unknown>;
}
interface DraftSaverOptions<T extends {id:string}> {
  create:(value:ProcessingDraftBody)=>Promise<T>;
  save:(id:string,value:ProcessingDraftBody)=>Promise<T>;
  onChange?:(session:ProcessingDraftSession,reason:'staged'|'saved')=>void;
  onSaved?:(session:ProcessingDraftSession,record:T,version:number)=>void;
  onError?:(session:ProcessingDraftSession,error:unknown)=>void;
  delay?:number;
  later?:typeof setTimeout;
  cancel?:typeof clearTimeout;
}

// SPA navigation can unmount one workspace before its last request completes.
const pendingByScope=new Map<string,Promise<unknown>>();

// A queued write owns its snapshot and its record ID, even after another page opens.
export function createProcessingDraftSaver<T extends {id:string}>(options:DraftSaverOptions<T>) {
  let queue:Promise<unknown>=Promise.resolve();
  const later=options.later||setTimeout,cancel=options.cancel||clearTimeout;
  const open=(scope:string,recordId=''):ProcessingDraftSession=>({token:crypto.randomUUID(),scope,recordId,ready:false,version:0,savedVersion:0});
  const clear=(session:ProcessingDraftSession)=>{if(session.timer!==undefined){cancel(session.timer);session.timer=undefined;}};
  const stage=(session:ProcessingDraftSession,value:ProcessingDraftBody)=>{
    clear(session);
    session.value=structuredClone(value);session.version++;
    options.onChange?.(session,'staged');
  };
  const flush=(session:ProcessingDraftSession,value?:ProcessingDraftBody):Promise<unknown>=>{
    if(!session.ready)return Promise.resolve();
    if(value)stage(session,value);else clear(session);
    if(!session.value)return session.operation||Promise.resolve();
    const snapshot=structuredClone(session.value),version=session.version,signature=JSON.stringify(snapshot);
    const previous=pendingByScope.get(session.scope);
    const operation=Promise.all([queue.catch(()=>{}),previous?.catch(()=>{})]).then(async()=>{
      if(session.savedSignature===signature){session.savedVersion=Math.max(session.savedVersion,version);options.onChange?.(session,'saved');return;}
      const record=session.recordId?await options.save(session.recordId,snapshot):await options.create(snapshot);
      session.recordId=record.id;session.savedVersion=version;session.savedSignature=signature;
      options.onChange?.(session,'saved');options.onSaved?.(session,record,version);
      return record;
    });
    queue=operation;session.operation=operation;pendingByScope.set(session.scope,operation);
    const settled=()=>{if(pendingByScope.get(session.scope)===operation)pendingByScope.delete(session.scope);};
    void operation.then(settled,settled);
    return operation;
  };
  const schedule=(session:ProcessingDraftSession,value:ProcessingDraftBody)=>{
    if(!session.ready)return;
    stage(session,value);
    session.timer=later(()=>{session.timer=undefined;void flush(session).catch(error=>options.onError?.(session,error));},options.delay??700);
  };
  return {open,schedule,flush,idle:(scope?:string)=>Promise.all([queue,scope?pendingByScope.get(scope):undefined])};
}
