/** Decide from the server's recovery view; never infer an upstream result. */
export function canvasTaskRecoveryState(task) {
  if (!task) return 'new';
  if (['queued', 'running'].includes(task.status)) return 'active';
  const checkpoint=task.checkpoint;
  const unknown=checkpoint&&Object.keys(checkpoint.pending||{}).some(step=>checkpoint.pending[step]&&!checkpoint.taskIds?.[step]&&!checkpoint.completed?.[step]);
  if (task.recovery?.code === 'AMBIGUOUS_UPSTREAM_SUBMISSION'||unknown) return 'unknown';
  if (task.status === 'succeeded') return 'succeeded';
  if (task.recovery?.available) return task.recovery.requiresNewSubmissions ? 'approval' : 'resume';
  return 'new';
}

/** Null authorizes a new task only when none exists, or explicitly requested. */
export async function recoverCanvasTask(node, { api, inputChanged = false, allowNewSubmissions = false, newTask = false }) {
  if (!node.taskId) return null;
  const task = await api.task(node.taskId), state = canvasTaskRecoveryState(task);
  if (state === 'unknown') throw new Error(task.recovery?.reason || '上游提交结果未知，请先核对原任务；不会重复生成');
  if (state === 'active') {
    if (newTask) throw new Error('原任务仍在执行，请先完成或取消原任务');
    return task;
  }
  if (newTask) return null;
  if (inputChanged) throw new Error('节点输入已改变，不能将原任务结果绑定到新输入；请明确选择重新生成新任务');
  if (state === 'succeeded') return task;
  if (state === 'approval' && !allowNewSubmissions) throw new Error('原任务还有未提交步骤，请在节点中批准补齐；继续可能产生费用');
  if (state === 'resume' || state === 'approval') return api.resume(task.id, state === 'approval' && allowNewSubmissions);
  throw new Error(task.recovery?.reason || '原任务没有可恢复信息，请在节点中明确选择重新生成新任务');
}
