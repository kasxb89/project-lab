import type { CreativeTask } from './business';
import type { TaskActionIntent } from './task-poller';
const uuid=(id:unknown):id is string=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id);
/** The server supplies eligibility and the hash of its saved original response. */
export function directorRepairInfo(task:CreativeTask){
  const info=task.recovery?.directorReferenceRepair;
  if(task.tool!=='director'||task.mode!=='live'||!['failed','cancelled'].includes(task.status)||task.recovery?.available!==true||task.recovery.requiresNewSubmissions!==false||task.directorReferenceRepair||!info)return undefined;
  if(!/^[a-f0-9]{64}$/.test(info.fingerprint)||!Array.isArray(info.missingAssetIds)||!info.missingAssetIds.length||info.missingAssetIds.length>50||new Set(info.missingAssetIds).size!==info.missingAssetIds.length||info.missingAssetIds.some(id=>!uuid(id)||!task.assetIds.includes(id))||!Array.isArray(info.scenes)||!info.scenes.length||info.scenes.length>48)return undefined;
  const ids=new Set<string>();let end=0;
  for(const scene of info.scenes){if(!scene||typeof scene.id!=='string'||!scene.id||scene.id.length>200||ids.has(scene.id)||typeof scene.title!=='string'||scene.title.length>200||!Number.isFinite(scene.start)||!Number.isFinite(scene.end)||scene.start!==end||scene.end<=scene.start)return undefined;ids.add(scene.id);end=scene.end;}
  if(end!==task.settings.duration)return undefined;
  return {fingerprint:info.fingerprint,missingAssetIds:[...info.missingAssetIds],scenes:info.scenes.map(scene=>({...scene}))};
}
export function directorRepairSaved(task:CreativeTask,expected:NonNullable<TaskActionIntent['repair']>):boolean{
  const value=task.directorReferenceRepair;
  return task.tool==='director'&&task.mode==='live'&&value?.version===1&&value.fingerprint===expected.fingerprint&&value.sceneId===expected.sceneId&&value.purpose==='supporting-reference'&&value.modelRequests===0&&Array.isArray(value.assetIds)&&value.assetIds.length===expected.assetIds.length&&new Set(value.assetIds).size===value.assetIds.length&&expected.assetIds.every(id=>value.assetIds.includes(id))&&expected.assetIds.every(id=>task.assetIds.includes(id));
}
