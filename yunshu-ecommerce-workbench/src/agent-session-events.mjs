import { productionAgentSession } from './production-response.mjs';
import { consumeWorkspaceSnapshotEvents, watchWorkspaceSnapshotEvents } from './workspace-snapshot-events.mjs';
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const streamError=()=>new Error('实时连接暂不可用，将通过查询更新原会话。');
export function agentSessionEventsPath(sessionId){
  if(typeof sessionId!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(sessionId))throw new Error('Agent 会话标识无效');
  return '/api/agent/sessions/'+encodeURIComponent(sessionId)+'/events';
}
function snapshotOf(data,sessionId,previous){
  let value;try{value=JSON.parse(data);}catch{throw streamError();}
  if(!object(value)||value.sessionId!==sessionId||!Number.isSafeInteger(value.revision)||value.revision<=previous||!object(value.session)||value.session.id!==sessionId||!Array.isArray(value.session.runs)||value.session.runs.length>20||value.session.runs.some(run=>!object(run)||!Array.isArray(run.steps)||run.steps.some(step=>!object(step)||step.task!==undefined&&step.task!==null&&(!object(step.task)||!Array.isArray(step.task.outputs)))))throw streamError();
  productionAgentSession(value.session);
  return value;
}
export function consumeAgentSessionEvents(input){return consumeWorkspaceSnapshotEvents({...input,resourceId:input.sessionId,parseSnapshot:snapshotOf});}
export function watchAgentSessionEvents(input){return watchWorkspaceSnapshotEvents({...input,path:agentSessionEventsPath(input.sessionId),resourceId:input.sessionId,parseSnapshot:snapshotOf});}
