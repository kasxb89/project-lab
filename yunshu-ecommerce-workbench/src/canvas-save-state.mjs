import {beginCanvasSubmission,bindCanvasSubmission} from './canvas-submission.mjs';
// Every route owns its record, revision and backup. A queued write never consults
// a mutable "current record" after navigation. The map also covers SPA remounts.
const pendingByScope = new Map();
const clone = value => structuredClone(value);
const sameValue = (a,b) => a?.title === b?.title && JSON.stringify(a?.data) === JSON.stringify(b?.data);
const conflict = () => Object.assign(new Error('此画布已在其他页面修改。本地草稿已保留，请导出草稿或保存为新画布后再载入服务器版本。'),{code:'CANVAS_VERSION_CONFLICT',status:409});
export function canvasDraftWriter(storage,scope) {
  const key=scope+'.canvas.writer';
  try { const old=storage.getItem(key);if(/^[a-zA-Z0-9_-]{1,100}$/.test(old||''))return old;const id=crypto.randomUUID();storage.setItem(key,id);return id; }
  catch { return crypto.randomUUID(); }
}
export function createCanvasSaveState(options) {
  const {scope,writerId,storage,save,read}=options;
  const later=options.later||setTimeout,cancel=options.cancel||clearTimeout;
  let selected=null,epoch=0;
  const key=entry=>scope+'.canvas.draft.'+encodeURIComponent(entry.id)+'.'+writerId;
  const scopeKey=entry=>scope+':canvas:'+entry.id;
  const current=entry=>entry===selected;
  const receiptKey=id=>scope+'.canvas.submission-receipts.'+encodeURIComponent(id)+'.'+writerId;
  const receipts=id=>{try{const value=JSON.parse(storage.getItem(receiptKey(id))||'{}');return value&&typeof value==='object'&&!Array.isArray(value)?value:{};}catch{return {};}};
  const storeReceipt=(entry,receipt)=>{storage.setItem(receiptKey(entry.id),JSON.stringify({...receipts(entry.id),[receipt.operationId]:receipt}));};
  const emit=(entry,state)=>{entry.state=state;if(current(entry))options.onState?.(state,entry);};
  const notify=entry=>{if(current(entry))options.onRecord?.(entry.record,entry);};
  const clearTimer=entry=>{if(entry.timer!==undefined){cancel(entry.timer);entry.timer=undefined;}};
  const backup=entry=>{
    if(!entry.record||entry.readonly||!entry.dirty)return;
    try{
      const old=JSON.parse(storage.getItem(key(entry))||'null');
      // Another live instance in this same tab has already claimed newer edits.
      if(old&&old.token!==entry.token&&!entry.claimBackup)return;
      storage.setItem(key(entry),JSON.stringify({version:1,scope,writerId,id:entry.id,token:entry.token,revision:entry.revision,baseUpdatedAt:entry.baseUpdatedAt,title:entry.record.title,data:entry.record.data,pendingWrite:entry.pendingWrite||null}));
      entry.backedUp=true;entry.claimBackup=false;
    }catch{entry.backedUp=false;if(current(entry))options.onBackupError?.(new Error('浏览器无法保存画布草稿，请保持此页打开，等待服务器保存成功。'));}
  };
  const clearBackup=entry=>{
    try{const old=JSON.parse(storage.getItem(key(entry))||'null');if(old?.token===entry.token||entry.restoredToken&&old?.token===entry.restoredToken)storage.removeItem(key(entry));}catch{}
    entry.backedUp=false;
  };
  const acceptSave=(entry,saved,version)=>{
    entry.baseUpdatedAt=saved.updatedAt;entry.pendingWrite=null;entry.savedRevision=Math.max(entry.savedRevision,version);
    if(entry.revision===version){entry.record=clone(saved);entry.dirty=false;clearBackup(entry);emit(entry,'saved');notify(entry);}
    else{entry.record={...entry.record,updatedAt:saved.updatedAt};backup(entry);emit(entry,'pending');}
    if(current(entry))options.onSaved?.(clone(saved),entry);
    return saved;
  };
  const api={
    open(routeKey,id='',readonly=false){
      if(selected?.routeKey===routeKey)return selected;
      selected={routeKey,id,readonly,epoch:++epoch,token:crypto.randomUUID(),revision:0,savedRevision:0,record:null,baseUpdatedAt:'',dirty:false,backedUp:false,blocked:false,state:'saved',timer:undefined,operation:null,pendingWrite:null};return selected;
    },
    current:()=>selected,isCurrent:current,
    beginRead:entry=>({entry,revision:entry.revision}),
    acceptRead:token=>current(token.entry)&&token.revision===token.entry.revision,
    wait:entry=>pendingByScope.get(scopeKey(entry))?.catch(()=>{})||Promise.resolve(),
    adopt(entry,server,token){
      if(!current(entry)||token&&!api.acceptRead(token))return false;
      if(!entry.readonly&&server.id!==entry.id)return false;
      entry.record=clone(server);entry.baseUpdatedAt=server.updatedAt;entry.revision++;entry.dirty=false;entry.blocked=false;entry.pendingWrite=null;
      let restored=false;
      if(!entry.readonly){
        let draft;
        try{draft=JSON.parse(storage.getItem(key(entry))||'null');}catch{}
        if(draft?.version===1&&draft.scope===scope&&draft.writerId===writerId&&draft.id===entry.id&&typeof draft.title==='string'&&draft.data&&typeof draft.data==='object'&&!Array.isArray(draft.data)&&typeof draft.baseUpdatedAt==='string'){
          entry.restoredToken=draft.token;
          if(sameValue(draft,server))clearBackup(entry);
          else{
            entry.record={...server,title:draft.title,data:clone(draft.data)};entry.dirty=true;entry.claimBackup=true;restored=true;
            const pending=draft.pendingWrite,validRevision=value=>Number.isSafeInteger(value)&&value>=0&&value<Number.MAX_SAFE_INTEGER-1000;
            const validPending=pending&&typeof pending.title==='string'&&pending.data&&typeof pending.data==='object'&&!Array.isArray(pending.data)&&validRevision(pending.revision)&&validRevision(draft.revision)&&pending.revision<=draft.revision;
            // Keep restored and in-flight snapshots in one monotonic revision
            // space; an acknowledged older write must not swallow a newer draft.
            if(validRevision(draft.revision))entry.revision=Math.max(entry.revision,draft.revision);
            const acknowledged=validPending&&sameValue(pending,server);
            entry.baseUpdatedAt=acknowledged?server.updatedAt:draft.baseUpdatedAt;
            entry.pendingWrite=validPending&&!acknowledged?clone(pending):null;
            entry.blocked=entry.baseUpdatedAt!==server.updatedAt;
            backup(entry);
          }
        }
      }
      // A response may have arrived after its route unmounted. Receipts contain
      // only known task IDs; restoring them never sends another model request.
      if(!entry.readonly)for(const receipt of Object.values(receipts(entry.id))){
        const merged=bindCanvasSubmission(entry.record,receipt);
        if(JSON.stringify(merged.data)!==JSON.stringify(entry.record.data)){entry.record=merged;entry.revision++;entry.dirty=true;entry.claimBackup=true;restored=true;backup(entry);}
      }
      notify(entry);emit(entry,entry.blocked?'error':entry.dirty?'pending':'saved');
      if(entry.blocked)options.onError?.(conflict(),entry);
      else if(restored){options.onRestore?.(entry);api.schedule(entry);}
      return true;
    },
    stage(entry,record){
      if(!current(entry)||entry.readonly||!entry.record||record.id!==entry.id)return false;
      clearTimer(entry);entry.record=clone(record);entry.revision++;entry.dirty=true;entry.claimBackup=true;backup(entry);emit(entry,entry.blocked?'error':'pending');notify(entry);if(!entry.blocked)api.schedule(entry);return true;
    },
    async prepareSubmission(entry,operation){
      if(!current(entry)||!entry.record||entry.blocked)throw new Error('画布已切换或存在版本冲突，尚未提交模型请求');
      api.stage(entry,beginCanvasSubmission(entry.record,operation));await api.flush(entry);return operation;
    },
    async finishSubmission(entry,receipt){
      if(!entry.record||!read)throw new Error('原画布不可用，任务结果不会重新提交');
      // Persist the response before any further await. Even if binding HTTP fails,
      // the next load can restore the exact task without a second paid POST.
      try{storeReceipt(entry,receipt);}catch{}
      const previous=pendingByScope.get(scopeKey(entry));
      const operation=Promise.resolve(previous).catch(()=>{}).then(async()=>{
        let server,saved;
        for(let attempt=0;attempt<4;attempt++){
          server=await read(entry.id,{keepalive:false});const merged=bindCanvasSubmission(server,receipt);
          if(!server.data.submissions?.[receipt.operationId])throw new Error('原提交标记已改变，请在创作历史核对任务 '+(receipt.task?.id||''));
          if(merged===server){saved=server;break;}
          try{saved=await save(entry.id,{title:server.title,data:merged.data,expectedUpdatedAt:server.updatedAt},{keepalive:false});break;}
          catch(error){if(error?.code!=='CANVAS_VERSION_CONFLICT'||attempt===3)throw error;}
        }
        // Merge onto current local edits only for this same canvas. A/B routes,
        // deleted nodes and unrelated newer server edits are never overwritten.
        const target=selected?.id===entry.id?selected:entry;
        if(target.record){
          const local=bindCanvasSubmission(target.record,receipt),wasDirty=target.dirty;
          if(target.baseUpdatedAt!==server.updatedAt){target.blocked=true;target.dirty=true;target.record=local;target.revision++;if(current(target)){target.claimBackup=true;backup(target);}emit(target,'error');notify(target);if(current(target))options.onError?.(conflict(),target);}
          else{target.baseUpdatedAt=saved.updatedAt;target.record={...local,updatedAt:saved.updatedAt};target.revision++;target.dirty=wasDirty;
            if(wasDirty){target.claimBackup=current(target);backup(target);emit(target,'pending');if(current(target))api.schedule(target);}else{target.savedRevision=target.revision;clearBackup(target);emit(target,'saved');}notify(target);}
        }
        if(target&&current(target))options.onSaved?.(clone(saved),target);return saved;
      });
      pendingByScope.set(scopeKey(entry),operation);entry.operation=operation;
      const settled=()=>{if(pendingByScope.get(scopeKey(entry))===operation)pendingByScope.delete(scopeKey(entry));if(entry.operation===operation)entry.operation=null;};void operation.then(settled,settled);return operation;
    },
    schedule(entry){clearTimer(entry);if(!entry.dirty||entry.blocked||entry.readonly)return;entry.timer=later(()=>{entry.timer=undefined;void api.flush(entry).catch(error=>{if(current(entry))options.onError?.(error,entry);});},options.delay??650);},
    async flush(entry,{keepalive=false}={}){
      clearTimer(entry);if(entry.readonly||!entry.record||!entry.dirty)return entry.record;
      if(entry.blocked)throw conflict();
      let snapshot=clone(entry.record),version=entry.revision;
      const previous=pendingByScope.get(scopeKey(entry));
      const operation=Promise.resolve(previous).catch(()=>{}).then(async()=>{
        if(entry.blocked)throw conflict();
        // An earlier queued submission binding can add a known task ID while
        // this write waits. Refresh this same route's snapshot before sending,
        // otherwise an older pending marker could overwrite the confirmed ID.
        if(entry.revision>version){snapshot=clone(entry.record);version=entry.revision;}
        if(version<=entry.savedRevision)return entry.record;
        // A lost HTTP response is reconciled using the original exact content.
        // Never move a local draft onto an unrelated newer server version.
        if(entry.pendingWrite&&read){
          const server=await read(entry.id,{keepalive});
          if(sameValue(server,entry.pendingWrite)){
            const pendingVersion=entry.pendingWrite.revision;
            acceptSave(entry,server,pendingVersion);
            if(version<=entry.savedRevision)return server;
          }else if(server.updatedAt!==entry.baseUpdatedAt){entry.blocked=true;emit(entry,'error');throw conflict();}
        }
        entry.pendingWrite={title:snapshot.title,data:clone(snapshot.data),revision:version};backup(entry);emit(entry,'saving');
        try{
          const saved=await save(entry.id,{title:snapshot.title,data:snapshot.data,expectedUpdatedAt:entry.baseUpdatedAt},{keepalive});
          return acceptSave(entry,saved,version);
        }catch(error){
          // 409 may also acknowledge our own prior request whose response was lost.
          if(error?.code==='CANVAS_VERSION_CONFLICT'&&read){
            const server=await read(entry.id,{keepalive});
            if(sameValue(server,snapshot))return acceptSave(entry,server,version);
          }
          if(error?.code==='CANVAS_VERSION_CONFLICT'){entry.blocked=true;backup(entry);emit(entry,'error');throw conflict();}
          backup(entry);emit(entry,'error');throw error;
        }
      });
      entry.operation=operation;pendingByScope.set(scopeKey(entry),operation);
      const settled=()=>{if(pendingByScope.get(scopeKey(entry))===operation)pendingByScope.delete(scopeKey(entry));if(entry.operation===operation)entry.operation=null;};
      void operation.then(settled,settled);return operation;
    },
    leave(entry,settings){backup(entry);return api.flush(entry,settings);},
    canLeaveWithoutLoss:entry=>!entry?.dirty||entry.backedUp,
    discard(entry){clearTimer(entry);clearBackup(entry);entry.dirty=false;entry.blocked=false;entry.pendingWrite=null;},
  };
  return api;
}
