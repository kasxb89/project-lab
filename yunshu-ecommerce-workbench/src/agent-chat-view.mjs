/** Only confirmed live text tasks can become a completed assistant reply. */
export function completedAgentText(run) {
  if (run?.status !== 'succeeded' || run.mode !== 'live' || !Array.isArray(run.steps) || !run.steps.length) return null;
  const texts = [];
  for (const step of run.steps) {
    const task = step?.task;
    if (step?.tool !== 'text' || task?.tool !== 'chat' || task.status !== 'succeeded' || task.mode !== 'live' || typeof task.text !== 'string' || !task.text.trim() || !Array.isArray(task.outputs) || task.outputs.length) return null;
    texts.push(task.text);
  }
  return texts.join('\n\n');
}
