const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function previewAsset(asset,available){
  if(!asset||!UUID.test(asset.id)||asset.archived)return null;
  const current=available.get(asset.id)||asset;
  if(current.archived||typeof current.name!=='string'||typeof current.mime!=='string')return null;
  return {...current,url:`/api/assets/${asset.id}/file`};
}

/** Only references in this authenticated session are candidates, never the asset library itself. */
function collectSessionPreviewFiles(session, assets=[]) {
  if(!session?.id||!Array.isArray(session.runs))return [];
  const available=new Map(assets.map(asset=>[asset.id,asset])),files=new Map();
  const append=(asset,source)=>{
    const current=previewAsset(asset,available);if(!current)return;
    const id='asset:'+asset.id;
    if(!files.has(id))files.set(id,{id,kind:'asset',name:current.name,mime:current.mime,source,asset:current});
  };
  for(const run of session.runs){
    for(const id of Array.isArray(run?.assetIds)?run.assetIds:[])append(available.get(id),'attachment');
    for(const step of Array.isArray(run?.steps)?run.steps:[]){
      const task=step?.task;
      if(!task||task.status!=='succeeded'||!['live','local'].includes(task.mode))continue;
      let outputs=(Array.isArray(task.outputs)?task.outputs:[]).filter(asset=>!['segment','last-frame'].includes(asset?.outputRole));
      if(task.metadata?.finalOutputId)outputs=outputs.filter(asset=>asset.id===task.metadata.finalOutputId);
      else if(outputs.some(asset=>asset.outputRole==='final'))outputs=outputs.filter(asset=>asset.outputRole==='final');
      for(const asset of outputs)append(asset,'output');
      if(typeof task.id==='string'&&typeof task.text==='string'&&task.text.trim()){
        const id='text:'+task.id;
        if(!files.has(id))files.set(id,{id,kind:'text',name:(String(step.title||'文字结果').replace(/[\\/:*?"<>|\u0000-\u001f]/g,' ').trim()||'文字结果')+'.txt',mime:'text/plain',source:'output',text:task.text,taskId:task.id});
      }
    }
  }
  return [...files.values()];
}

/** Metadata here comes only from authenticated server tasks, never editable draft records. */
export function linkedAgentEditTasks(session,assets=[],tasks=[]){
  if(!session?.id||!Array.isArray(session.runs)||!Array.isArray(tasks)||!tasks.length)return [];
  const available=new Map(assets.map(asset=>[asset.id,asset]));
  const roots=new Set(collectSessionPreviewFiles(session,assets).filter(file=>file.kind==='asset'&&file.mime.startsWith('image/')).map(file=>file.asset.id));
  const bySource=new Map();
  for(const task of tasks){
    const edit=task?.metadata?.regionEdit;
    if(!task?.id||task.tool!=='image'||task.status!=='succeeded'||!['live','local'].includes(task.mode)||!edit||edit.sessionId!==session.id||!UUID.test(edit.sourceId)||!Array.isArray(task.assetIds)||!task.assetIds.includes(edit.sourceId)||!Array.isArray(task.outputs))continue;
    const masked=edit.composited===true&&UUID.test(edit.maskId)&&UUID.test(edit.guideId);
    const whole=edit.composited===false&&edit.wholeImage===true&&!edit.maskId&&!edit.guideId;
    if(!masked&&!whole)continue;
    const outputs=task.outputs.map(asset=>previewAsset(asset,available)).filter(asset=>asset&&asset.id!==edit.sourceId&&asset.taskId===task.id&&asset.mime.startsWith('image/'));
    if(!outputs.length)continue;
    const candidates=bySource.get(edit.sourceId)||[];candidates.push({task,outputs});bySource.set(edit.sourceId,candidates);
  }
  const queue=[...roots],seen=new Set(),result=[];
  for(let index=0;index<queue.length;index++)for(const candidate of bySource.get(queue[index])||[]){
    if(seen.has(candidate.task.id))continue;
    seen.add(candidate.task.id);result.push({...candidate.task,outputs:candidate.outputs});
    for(const output of candidate.outputs)if(!roots.has(output.id)){roots.add(output.id);queue.push(output.id);}
  }
  return result;
}

export function collectAgentPreviewFiles(session,assets=[],editTasks=[]){
  const files=collectSessionPreviewFiles(session,assets),seen=new Set(files.map(file=>file.id));
  for(const task of linkedAgentEditTasks(session,assets,editTasks))for(const asset of task.outputs){
    const id='asset:'+asset.id;if(seen.has(id))continue;
    seen.add(id);files.push({id,kind:'asset',name:asset.name,mime:asset.mime,source:'output',asset});
  }
  return files;
}

export function initialAgentPreviewTabs(id='tab-1') { return {tabs:[{id,fileId:null}],activeId:id}; }
export function updateAgentPreviewTabs(state,action) {
  if(action.type==='new')return state.tabs.some(tab=>tab.id===action.id)?state:{tabs:[...state.tabs,{id:action.id,fileId:null}],activeId:action.id};
  if(action.type==='select')return state.tabs.some(tab=>tab.id===action.id)?{...state,activeId:action.id}:state;
  if(action.type==='close'){
    const index=state.tabs.findIndex(tab=>tab.id===action.id);if(index<0)return state;
    const tabs=state.tabs.filter(tab=>tab.id!==action.id);
    return {tabs,activeId:state.activeId===action.id?(tabs[Math.min(index,tabs.length-1)]?.id||''):state.activeId};
  }
  if(action.type==='open'){
    const existing=state.tabs.find(tab=>tab.fileId===action.fileId);
    if(existing)return {...state,activeId:existing.id};
    return {...state,tabs:state.tabs.map(tab=>tab.id===state.activeId?{...tab,fileId:action.fileId}:tab)};
  }
  if(action.type==='list')return {...state,tabs:state.tabs.map(tab=>tab.id===state.activeId?{...tab,fileId:null}:tab)};
  return state;
}

export const clampAgentPreviewWidth=value=>Math.round(Math.max(22,Math.min(75,Number.isFinite(value)?value:60)));
export function agentPreviewWidthFromPointer(rect,clientX) { return clampAgentPreviewWidth(rect.width>0?(rect.right-clientX)/rect.width*100:60); }
export function agentPreviewWidthFromKey(value,key,shift=false) {
  if(key==='Home')return 22;if(key==='End')return 75;
  if(key==='ArrowLeft')return clampAgentPreviewWidth(value+(shift?5:1));
  if(key==='ArrowRight')return clampAgentPreviewWidth(value-(shift?5:1));
  return null;
}
