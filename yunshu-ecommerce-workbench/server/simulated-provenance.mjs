import { HttpError } from './validation.mjs';
import { referencesUrl } from './tenant-context.mjs';
const list = value => Array.isArray(value) ? value : [];

/** Only explicit provenance establishes simulation; names or local processing do not. */
export function isSimulatedRecord(value, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  if (value.mode === 'mock' || value.result?.mode === 'mock' || value.metadata?.mode === 'mock' || value.analysis?.mode === 'mock') return true;
  // Follow only server protocol nodes, never arbitrary text or providerParams.
  return [value.snapshot, value.data, value.planner, ...list(value.runs), ...list(value.outputs), ...list(value.steps), ...list(value.nodes), ...list(value.messages), ...list(value.chatSessions), ...Object.values(value.sceneOutputs || {})]
    .some(entry => isSimulatedRecord(entry?.task || entry, seen));
}

export function assertNonSimulatedRecord(value, { allowSimulated = false } = {}) {
  if (!allowSimulated && isSimulatedRecord(value)) throw new HttpError(409, '此历史记录来自模拟流程，不能作为正式结果读取或继续执行；请新建真实任务。', 'SIMULATED_RECORD_UNAVAILABLE');
  return value;
}

export function isSimulatedAsset(asset, store, visited = new Set()) {
  if (!asset || visited.has(asset.id)) return false;
  visited.add(asset.id);
  if (isSimulatedRecord(asset)) return true;
  // A simulated job can reference an original upload without creating it.
  if (asset.source === 'upload') return false;
  const taskId = asset.taskId || asset.jobId || asset.processing?.taskId;
  const task = taskId && ((store.maps?.creativeJobs || store.creativeJobs)?.get(taskId) || (store.maps?.jobs || store.jobs)?.get(taskId));
  if (isSimulatedRecord(task)) return true;
  return (asset.processing?.sourceAssetIds || []).some(id => isSimulatedAsset((store.maps?.assets || store.assets)?.get(id), store, visited));
}

export function isSimulatedOutput(url, store) {
  for (const map of [store.jobs, store.creativeJobs, store.projects]) {
    for (const record of map?.values() || []) if (isSimulatedRecord(record) && referencesUrl(record, url)) return true;
  }
  return [...(store.assets?.values() || [])].some(asset => referencesUrl(asset, url) && isSimulatedAsset(asset, store));
}
