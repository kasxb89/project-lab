const clone=value=>structuredClone(value);
export function pendingCanvasSubmission(record,kind,targetId){
 return Object.values(record?.data?.submissions||{}).find(item=>item.canvasId===record.id&&item.kind===kind&&item.targetId===targetId&&item.state==='pending'&&!item.taskId);
}
export function beginCanvasSubmission(record,operation){
 if(!record||operation.canvasId!==record.id||!['node','chat'].includes(operation.kind)||!operation.targetId)throw new Error('画布提交目标无效');
 if(pendingCanvasSubmission(record,operation.kind,operation.targetId))throw new Error('原提交结果未确认，请在创作历史核对；不会重新提交收费请求');
 const next=clone(record);next.data.submissions={...(next.data.submissions||{}),[operation.id]:clone(operation)};
 if(operation.kind==='node'){
  if(!next.data.nodes?.some(node=>node.id===operation.targetId))throw new Error('原画布节点已删除');
  next.data.nodes=next.data.nodes.map(node=>node.id===operation.targetId?{...node,pending:true}:node);
 }else{
  if(!next.data.chatSessions?.some(session=>session.id===operation.targetId))throw new Error('原画布对话已删除');
  next.data.chatSessions=next.data.chatSessions.map(session=>session.id===operation.targetId?{...session,title:session.messages.length?session.title:operation.userText.slice(0,24),messages:[...session.messages,{role:'user',text:operation.userText,assetIds:operation.assetIds||[],submissionId:operation.id}]}:session);
 }
 return next;
}
export function bindCanvasSubmission(record,receipt){
 const operation=record?.data?.submissions?.[receipt.operationId];
 if(!operation||operation.canvasId!==record.id)return record;
 if(operation.taskId&&operation.taskId!==receipt.task?.id)throw new Error('原画布操作已绑定其他任务，不能覆盖');
 if(operation.taskId===receipt.task?.id&&operation.taskId&&operation.state==='bound'||!receipt.task&&operation.state==='rejected')return record;
 const next=clone(record),taskId=receipt.task?.id;
 next.data.submissions={...next.data.submissions,[operation.id]:{...operation,state:taskId?'bound':receipt.state||'rejected',...(taskId?{taskId}:{})}};
 if(operation.kind==='node')next.data.nodes=(next.data.nodes||[]).map(node=>node.id===operation.targetId?{...node,...(taskId?{taskId,taskInput:operation.inputSignature}:{}),pending:!!taskId&&['queued','running'].includes(receipt.task.status),outdated:taskId?!!(node.outputIds?.length||node.outputText):node.outdated}:node);
 else next.data.chatSessions=(next.data.chatSessions||[]).map(session=>session.id===operation.targetId?{...session,messages:session.messages.map(message=>message.submissionId===operation.id?{...message,...(taskId?{taskId}:{failed:true}),...(!taskId?{text:message.text+'（未提交成功）'}:{})}:message)}:session);
 return next;
}
