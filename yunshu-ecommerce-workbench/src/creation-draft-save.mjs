// A storage object represents one browser page. Scopes include the verified
// owner and tool; sessions distinguish new/explicit drafts within that scope.
const registries=new WeakMap();
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const clone=value=>structuredClone(value);
const signature=value=>JSON.stringify(value);
const validId=value=>typeof value==='string'&&value.length<=160&&!/[\x00-\x1f\x7f]/.test(value);

export function createCreationDraftSaver({storage,create,save,now=Date.now}){
 if(!storage||typeof storage.getItem!=='function'||typeof storage.setItem!=='function'||typeof create!=='function'||typeof save!=='function')throw new Error('草稿保存服务不可用');
 let scopes=registries.get(storage);if(!scopes){scopes=new Map();registries.set(storage,scopes);}
 const scopeState=scope=>{if(typeof scope!=='string'||!scope)throw new Error('草稿作用域无效');let state=scopes.get(scope);if(!state){state={sessions:new Map(),active:'',queue:Promise.resolve(),sequence:0};scopes.set(scope,state);}return state;};
 const raw=scope=>{try{const value=JSON.parse(storage.getItem(scope)||'null');return object(value)&&object(value.data)&&validId(value.id??'')?value:undefined;}catch{return undefined;}};
 const view=session=>({schema:2,sessionId:session.sessionId,id:session.id,data:clone(session.data),version:session.version,savedVersion:session.savedVersion,dirty:session.dirty,updatedAt:new Date(now()).toISOString()});
 const persist=(session,activate=false)=>{
  const state=scopeState(session.scope),current=raw(session.scope);
  if(state.active!==session.sessionId||!activate&&current?.sessionId&&current.sessionId!==session.sessionId)return false;
  storage.setItem(session.scope,JSON.stringify(view(session)));return true;
 };
 const read=(scope,requestedId='')=>{
  const state=scopeState(scope),cached=raw(scope);
  if(cached&&(!requestedId||cached.id===requestedId)){
   const pending=state.sessions.get(cached.sessionId);
   if(pending&&(!cached.id||!pending.id||cached.id===pending.id))return view(pending);
   return{...cached,...(pending?{sessionId:undefined}:{}),id:cached.id||'',dirty:cached.dirty!==false};
  }
  if(!cached&&!requestedId){const active=state.sessions.get(state.active);if(active)return view(active);}
  if(requestedId){
   const session=[...state.sessions.values()].filter(value=>value.id===requestedId).sort((a,b)=>b.sequence-a.sequence)[0];
   if(session)return view(session);
  }
  return undefined;
 };
 const open=(scope,{id='',data,fresh=false})=>{
  if(!validId(id)||!object(data))throw new Error('草稿内容无效');
  const state=scopeState(scope),cached=fresh?undefined:read(scope,id);
  let session=cached?.sessionId&&state.sessions.get(cached.sessionId);
  if(!session){
   const value=cached?.data||data;
   session={scope,sessionId:cached?.sessionId||crypto.randomUUID(),id:cached?.id||id,data:clone(value),version:Number.isSafeInteger(cached?.version)?cached.version:0,savedVersion:Number.isSafeInteger(cached?.savedVersion)?cached.savedVersion:0,savedSignature:cached?.dirty===false?signature(value):undefined,dirty:cached?.dirty!==false,sequence:++state.sequence};
   state.sessions.set(session.sessionId,session);
  }
  if(signature(session.data)!==signature(data)){session.data=clone(data);session.version++;}
  session.dirty=session.savedSignature!==signature(session.data);state.active=session.sessionId;
  // A later stage/flush reports storage failures through the existing UI path.
  try{persist(session,true);}catch{/* Keep the in-memory draft available. */}
  return session;
 };
 const stage=(session,data)=>{
  if(!object(data)||scopeState(session.scope).sessions.get(session.sessionId)!==session)throw new Error('草稿会话无效');
  if(signature(session.data)!==signature(data)){session.data=clone(data);session.version++;}
  session.dirty=session.savedSignature!==signature(session.data);persist(session);
 };
 const flush=async(session,body)=>{
  stage(session,body.data);
  const snapshot={title:body.title,data:clone(body.data)},savedSignature=signature(snapshot.data),version=session.version,state=scopeState(session.scope);
  // Enqueue synchronously. An unmounted page's last write cannot overtake a
  // newer page's snapshot, including when the original POST has no ID yet.
  const operation=state.queue.then(async()=>{
   if(session.id&&session.savedSignature===savedSignature)return;
   const previousId=session.id,record=previousId?await save(previousId,snapshot):await create(snapshot);
   if(!record||!validId(record.id)||!record.id||previousId&&record.id!==previousId)throw new Error('草稿保存回执无效');
   session.id=record.id;session.savedVersion=version;session.savedSignature=savedSignature;session.dirty=session.savedSignature!==signature(session.data);
   // Persist the latest staged data and new ID, never the old request body.
   persist(session);return record;
  });
  state.queue=operation.then(()=>undefined,()=>undefined);
  return operation;
 };
 return{read,open,stage,flush,idle:session=>scopeState(session.scope).queue};
}
