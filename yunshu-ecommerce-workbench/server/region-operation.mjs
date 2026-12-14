import { createHash } from 'node:crypto';
import { HttpError } from './validation.mjs';
import { currentOwner } from './tenant-context.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const fields = ['tool','prompt','assetIds','settings','assetRoles','roleIds','skill','modules','moduleIndex','itemIndex','messages','imagePlan','planConfirmed','sourceImageId','editInstruction','directorPlan','regionEdit','modelBinding'];
const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key,stable(value[key])])) : value;
function fingerprint(draft) {
  return createHash('sha256').update(JSON.stringify(stable(Object.fromEntries(fields.filter(key => draft[key] !== undefined).map(key => [key,draft[key]]))))).digest('hex');
}

// A task's durable operation ID survives a lost HTTP response and a server
// restart. The in-flight promise only closes the preflight/persist race; the
// persisted task is the authority, even for failed or ambiguous upstream work.
export function createRegionOperations({store}) {
  const pending = new Map();
  function find(operationId) {
    if (!UUID.test(operationId || '')) throw new HttpError(400,'图片编辑操作标识无效','REGION_OPERATION_INVALID');
    return [...store.creativeJobs.values()].find(task => task.regionOperationId === operationId);
  }
  return {
    find,
    async start(operationId, draft, create) {
      if (operationId === undefined) return create({});
      if (!UUID.test(operationId || '') || draft.tool !== 'image' || !draft.regionEdit) throw new HttpError(400,'安全编辑操作标识只适用于图片精修','REGION_OPERATION_INVALID');
      const signature = fingerprint(draft), conflict = () => { throw new HttpError(409,'此编辑操作已经绑定其他输入，请查询原任务','REGION_OPERATION_CONFLICT'); };
      const existing = find(operationId);
      if (existing) { if (existing.regionOperationFingerprint !== signature) conflict(); return existing; }
      const key = currentOwner()+':'+operationId, active = pending.get(key);
      if (active) { if (active.fingerprint !== signature) conflict(); return active.promise; }
      const entry = {fingerprint:signature};
      // Defer creation by one microtask so the guard is installed before any
      // potentially asynchronous validation, billing or persistence starts.
      entry.promise = Promise.resolve().then(() => create({regionOperationId:operationId,regionOperationFingerprint:signature}));
      pending.set(key,entry);
      try { return await entry.promise; }
      finally { if (pending.get(key) === entry) pending.delete(key); }
    }
  };
}
