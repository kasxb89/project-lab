import {acceptedAgentSubmission,agentSubmissionBody,createAgentSubmissionState} from '../src/agent-submission-intent.mjs';
export function agentSubmissionTestResponse(value,body,operation='create'){
  const runId=crypto.randomUUID(),run={...structuredClone(body),id:runId,clientSource:'web',status:'planning',steps:[]};
  return {...value,runs:[...(value.runs||[]),run],request:{clientRequestId:body.clientRequestId,runId,operation,acceptedApprovalMode:body.approvalMode,acceptedApprovalScope:body.approvalScope}};
}
export function agentSubmissionTestContext({storage,key='controlled-agent-submission'}={}){
  const values=new Map();storage||={getItem:name=>values.get(name)??null,setItem:(name,value)=>values.set(name,value),removeItem:name=>values.delete(name)};
  const context={acceptedAgentSubmission,agentSubmissionBody,submissionGuard:createAgentSubmissionState({storage,key,clientSource:'web'}),submissionBlocked:false,submissionRecovery:{intent:null,error:''}};
  context.syncSubmissionRecovery=()=>{try{context.submissionRecovery={intent:context.submissionGuard.current(),error:''};}catch(error){context.submissionRecovery={intent:null,error:error.message};}context.submissionBlocked=!!context.submissionRecovery.intent||!!context.submissionRecovery.error;};
  context.syncSubmissionRecovery();return context;
}
