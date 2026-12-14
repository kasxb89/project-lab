import { createAgentEventHub } from './agent-events.mjs';
import { currentOwner, currentClientSource, withContext } from './tenant-context.mjs';
import { HttpError } from './validation.mjs';

// Reuse the bounded/authenticated snapshot transport; no subscription starts,
// retries or cancels a generation. Private provider checkpoints stay server-side.
export function createCreativeTaskEvents({ store, describe, authorize }) {
  const hub = createAgentEventHub(), persisted = new Map();
  const view = id => {
    const task = store.creativeJobs.get(id);
    if (!task) throw new HttpError(404, '任务不存在');
    const source = describe(task), result = {};
    for (const key of ['id', 'tool', 'prompt', 'assetIds', 'assetRoles', 'roleIds', 'skill', 'settings', 'status', 'progress', 'stage', 'outputs', 'text', 'partialText', 'error', 'mode', 'createdAt', 'updatedAt', 'recovery', 'billing']) if (source[key] !== undefined) result[key] = source[key];
    if (source.metadata?.director) result.metadata = { director: source.metadata.director };
    return result;
  };
  const changed = task => { if (['succeeded', 'failed', 'cancelled'].includes(task.status)) persisted.delete(task.id); hub.publish(task.ownerId, task.id); };
  return {
    subscribe(id, request, response) {
      view(id);
      const captured = { ownerId: currentOwner(), clientSource: currentClientSource() };
      return hub.subscribe({ request, response, ...captured, sessionId: id,
        validate: () => { if (authorize) { const actual = authorize(request); if (actual?.ownerId !== captured.ownerId || actual?.clientSource !== captured.clientSource) throw new HttpError(401, '登录状态已改变'); } },
        snapshot: () => withContext(captured, () => view(id)) });
    },
    async textDelta(task, delta) {
      if (task.tool !== 'director' || task.status !== 'running' || task.mode !== 'live' || typeof delta !== 'string' || !delta) return false;
      const previous = typeof task.partialText === 'string' ? task.partialText : '';
      if (previous.length + delta.length > 100000) throw new HttpError(503, '编导流式输出超过上限', 'DIRECTOR_STREAM_TOO_LARGE');
      task.partialText = previous + delta; task.updatedAt = new Date().toISOString(); changed(task);
      const at = Date.now();
      if (at - (persisted.get(task.id) || 0) >= 500) { persisted.set(task.id, at); await store.persist(); }
      return true;
    },
    changed,
    close() { hub.close(); persisted.clear(); },
  };
}
