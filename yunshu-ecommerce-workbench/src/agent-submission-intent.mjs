// A browser receipt is only a duplicate-submission guard. It never proves that
// a server accepted a request, and GET results are never matched by prompt/time.
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const id=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(value);
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const sources=new Set(['web','miniapp','unknown']);
const clone=value=>structuredClone(value);
const ordered=value=>Array.isArray(value)?value.map(ordered):object(value)?Object.fromEntries(Object.keys(value).sort().filter(key=>value[key]!==undefined).map(key=>[key,ordered(value[key])])):value;
const same=(first,second)=>JSON.stringify(ordered(first))===JSON.stringify(ordered(second));
const error=message=>new Error(message);
const validateRequest=request=>{
  if(!object(request)||Object.keys(request).some(key=>!['prompt','assetIds','roleIds','approvalMode','approvalScope','preferences'].includes(key))||typeof request.prompt!=='string'||!request.prompt.trim()||request.prompt.length>12000||!['request','auto'].includes(request.approvalMode)||request.approvalScope!=='tools')throw error('Agent 请求记录无效，尚未发送。');
  for(const [key,max]of [['assetIds',12],['roleIds',50]])if(!Array.isArray(request[key])||request[key].length>max||new Set(request[key]).size!==request[key].length||!request[key].every(id))throw error('Agent 请求素材记录无效，尚未发送。');
  if(!object(request.preferences))throw error('Agent 偏好记录无效，尚未发送。');
  return clone(request);
};
export function readAgentSubmissionIntent(raw){
  if(raw===null||raw===undefined||raw==='')return null;
  if(typeof raw!=='string'||raw.length>128*1024)throw error('原 Agent 请求记录无法读取，请先核对原请求。');
  let value;try{value=JSON.parse(raw);}catch{throw error('原 Agent 请求记录无法读取，请先核对原请求。');}
  if(!object(value)||value.version!==2||!uuid(value.id)||!sources.has(value.clientSource)||typeof value.sessionId!=='string'||value.sessionId!==''&&!id(value.sessionId)||!['pending','unknown'].includes(value.status)||!Number.isSafeInteger(value.createdAt)||value.createdAt<0)throw error('原 Agent 请求记录无法读取，请先核对原请求。');
  try{return {version:2,id:value.id,clientSource:value.clientSource,sessionId:value.sessionId,status:value.status,createdAt:value.createdAt,request:validateRequest(value.request)};}catch{throw error('原 Agent 请求记录无法读取，请先核对原请求。');}
}
export function agentSubmissionIdentity(status,ownerKey){
  const ownerId=status?.workspaceOwnerId??status?.ownerId,base='agentCloud.pendingSubmission';
  if(!id(ownerId)||status?.workspaceOwnerId&&status?.ownerId&&status.workspaceOwnerId!==status.ownerId||!sources.has(status?.clientSource)||ownerKey!==(ownerId==='local'?base:'workspace.'+ownerId+'.'+base))throw error('发送身份或客户端来源尚未核实，请重新读取身份；未发送模型请求。');
  return {ownerId,clientSource:status.clientSource,key:ownerKey+'.'+status.clientSource};
}
export function agentSubmissionBody(intent){return {...clone(intent.request),clientRequestId:intent.id};}
/** Only an authenticated, exact-ID server response can resolve a receipt. */
export function acceptedAgentSubmission(intent,result,{query=false}={}){
  const operation=intent.sessionId?'message':'create',binding=query?result:result?.request,session=query?result?.session:result;
  if(!object(binding)||binding.clientRequestId!==intent.id||binding.operation!==operation||!uuid(binding.runId)||binding.acceptedApprovalMode!==intent.request.approvalMode||binding.acceptedApprovalScope!==intent.request.approvalScope||!object(session)||!id(session.id)||!Array.isArray(session.runs)||intent.sessionId&&session.id!==intent.sessionId||query&&(result.sessionId!==session.id||result.clientSource!==intent.clientSource||typeof result.archived!=='boolean')||!query&&binding.archived!==undefined&&typeof binding.archived!=='boolean')throw error('原 Agent 请求回执不匹配，未重新发送。');
  const run=session.runs.find(run=>run?.id===binding.runId);
  const approvalMatches=run&&(run.approvalMode===intent.request.approvalMode||intent.request.approvalMode==='auto'&&run.approvalMode==='request'&&run.mode==='live');
  if(!run||run.clientRequestId!==intent.id||run.clientSource!==intent.clientSource||run.prompt!==intent.request.prompt||!same(run.assetIds,intent.request.assetIds)||!same(run.roleIds||[],intent.request.roleIds)||!same(run.preferences||{},intent.request.preferences)||!approvalMatches||run.approvalScope!==intent.request.approvalScope)throw error('原 Agent 请求回执不匹配，未重新发送。');
  return {session,runId:binding.runId,archived:query?result.archived===true:binding.archived===true};
}
export function createAgentSubmissionState({storage,key,clientSource,newId=()=>crypto.randomUUID(),now=()=>Date.now()}){
  if(!storage||typeof key!=='string'||!key||!sources.has(clientSource))throw error('Agent 请求记录配置无效');
  const current=()=>{const value=readAgentSubmissionIntent(storage.getItem(key));if(value&&value.clientSource!==clientSource)throw error('原 Agent 请求的客户端来源不匹配，请核对原工作区。');return value;};
  const write=value=>{const raw=JSON.stringify(value);if(raw.length>128*1024)throw error('Agent 请求记录过大，尚未发送。');storage.setItem(key,raw);return clone(value);};
  return {
    current,
    begin({sessionId='',request}){
      if(current())throw error('原 Agent 请求结果尚未核对，不能重复发送。');
      const value={version:2,id:newId(),clientSource,sessionId,status:'pending',createdAt:now(),request:validateRequest(request)};
      // Validate and persist synchronously before the caller may perform POST.
      readAgentSubmissionIntent(JSON.stringify(value));return write(value);
    },
    unknown(expectedId){const value=current();if(!value||value.id!==expectedId)throw error('Agent 请求记录已改变，请核对原请求。');return write({...value,status:'unknown'});},
    retry(expectedId){const value=current();if(!value||value.id!==expectedId)throw error('Agent 请求记录已改变，请核对原请求。');return write({...value,status:'pending'});},
    clear(expectedId){
      const value=current();if(!uuid(expectedId)||value?.id!==expectedId)throw error('Agent 请求记录已改变，请重新核对。');
      storage.removeItem(key);
    },
  };
}
