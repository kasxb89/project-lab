import { isNativeQualityTask } from './processing-native-quality.mjs';

export function processingDraftSignature(draft){
 return JSON.stringify({tool:draft.tool,sourceId:draft.sourceId,clips:draft.clips,audioTracks:draft.audioTracks,regions:draft.regions,settings:draft.settings,inlineQualitySettings:draft.inlineQualitySettings});
}
function pendingContext(value,{scope,draft}){
 if(!value||value.scope!==scope||value.replacement!=='prepared-clip'||typeof value.clipUid!=='string'||typeof value.sourceId!=='string'||typeof value.snapshot!=='string')return null;
 const clip=draft.clips?.find(clip=>clip.uid===value.clipUid);
 return clip&&clip.id===value.sourceId&&JSON.stringify(clip)===value.snapshot?{clipUid:value.clipUid,sourceId:value.sourceId,snapshot:value.snapshot,scope,replacement:'prepared-clip'}:null;
}
export function createProcessingTaskReceipt(task,{scope,recordId,draft,editorPending}){
 const pending=isNativeQualityTask(task)?pendingContext(editorPending,{scope,draft}):null;
 return {version:1,scope,recordId,taskId:task.id,signature:processingDraftSignature(draft),...(pending?{taskKind:'native-quality',editorPending:pending}:{})};
}
export function readProcessingTaskPending(raw,context){
 const taskId=readProcessingTaskReceipt(raw,context);if(!taskId)return null;
 try{const value=JSON.parse(raw),pending=value.taskKind==='native-quality'?pendingContext(value.editorPending,context):null;return pending?{taskId,...pending}:null;}catch{return null;}
}
export function readProcessingTaskReceipt(raw,{scope,recordId,draft}){
 try{const value=JSON.parse(raw||'null');return value?.version===1&&value.scope===scope&&value.recordId===recordId&&typeof value.taskId==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(value.taskId)&&value.signature===processingDraftSignature(draft)?value.taskId:'';}catch{return '';}
}
