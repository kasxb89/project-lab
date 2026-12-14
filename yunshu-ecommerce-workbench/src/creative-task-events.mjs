import { productionResponse } from './production-response.mjs';
import { consumeWorkspaceSnapshotEvents, watchWorkspaceSnapshotEvents } from './workspace-snapshot-events.mjs';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export function creativeTaskEventsPath(id) {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw Error('任务标识无效');
  return '/api/creative/jobs/' + encodeURIComponent(id) + '/events';
}
function snapshotOf(data, id, previous) {
  let value; try { value = JSON.parse(data); } catch { throw Error('任务事件格式无效'); }
  const task = value?.session;
  if (!object(value) || value.sessionId !== id || !Number.isSafeInteger(value.revision) || value.revision <= previous || !object(task) || task.id !== id || !Array.isArray(task.outputs) || typeof task.tool !== 'string' || !['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(task.status) || task.partialText !== undefined && (typeof task.partialText !== 'string' || task.partialText.length > 100000)) throw Error('任务事件与原任务不符');
  productionResponse('/api/creative/jobs/' + id, task);
  return { taskId: id, revision: value.revision, task };
}
export function consumeCreativeTaskEvents(input) {
  creativeTaskEventsPath(input.taskId);
  return consumeWorkspaceSnapshotEvents({ ...input, resourceId: input.taskId, parseSnapshot: snapshotOf });
}
export function watchCreativeTaskEvents(input) {
  return watchWorkspaceSnapshotEvents({ ...input, path: creativeTaskEventsPath(input.taskId), resourceId: input.taskId, parseSnapshot: snapshotOf });
}
// A delayed polling response must not roll back text already received via SSE.
export function mergeCreativeTaskSnapshot(previous, next) {
  if (!previous || previous.id !== next.id) return next;
  if (typeof previous.updatedAt === 'string' && typeof next.updatedAt === 'string' && previous.updatedAt > next.updatedAt) return previous;
  const terminal = status => ['succeeded', 'failed', 'cancelled'].includes(status);
  if (previous.updatedAt === next.updatedAt && (terminal(previous.status) && !terminal(next.status) || previous.status === next.status && (previous.partialText?.length || 0) > (next.partialText?.length || 0))) return previous;
  return { ...previous, ...next, ...(previous.metadata || next.metadata ? { metadata: { ...previous.metadata, ...next.metadata } } : {}) };
}
