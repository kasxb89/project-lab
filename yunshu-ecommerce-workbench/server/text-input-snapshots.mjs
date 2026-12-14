import { randomUUID, createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, lstat, open, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { currentOwner, withOwner } from './tenant-context.mjs';
import { HttpError } from './validation.mjs';
import { deepseekMediaBudget } from './deepseek-media-budget.mjs';

const TYPE = 'text-input-snapshot', flights = new Map(), owners = new Map();
const MAX_METADATA_BYTES = 1024 * 1024;
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = message => { throw new HttpError(409, message, 'TEXT_INPUT_SNAPSHOT_INVALID'); };
const unavailable = () => fail('已保存的文字输入快照无法核验，请核对原请求');
const handleOf = record => ({ id: record.id, requestHash: record.data.requestHash, bindingFingerprint: record.data.bindingFingerprint });
const validHandle = handle => object(handle) && Object.keys(handle).length === 3 && uuid(handle.id) && digest(handle.requestHash) && digest(handle.bindingFingerprint);
const sameHandle = (left, right) => validHandle(left) && validHandle(right) && ['id', 'requestHash', 'bindingFingerprint'].every(key => left[key] === right[key]);
function jsonCopy(value) {
  const visit = (item, depth = 0) => {
    if (depth > 100) fail('快照元数据嵌套过深');
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) return;
    if (Array.isArray(item)) { for (const child of item) visit(child, depth + 1); return; }
    if (object(item) && [Object.prototype, null].includes(Object.getPrototypeOf(item))) { for (const child of Object.values(item)) visit(child, depth + 1); return; }
    fail('快照元数据必须是可持久化的有限 JSON 数据');
  };
  visit(value);
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_METADATA_BYTES) fail('快照元数据超过私有存储上限');
  return JSON.parse(serialized);
}
function sameJson(left, right) {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => sameJson(item, right[index]));
  if (!object(left) || !object(right)) return false;
  const a = Object.keys(left), b = Object.keys(right); return a.length === b.length && a.every(key => Object.hasOwn(right, key) && sameJson(left[key], right[key]));
}
function confirmedBudget(requestBody, budget) {
  let canonical; try { canonical = deepseekMediaBudget({ requestBody, modelId: JSON.parse(requestBody).model }); } catch { fail('快照正文不符合已核实的输入预算'); }
  if (!object(budget) || Object.entries(canonical).some(([key, value]) => !Object.hasOwn(budget, key) || !sameJson(value, budget[key]))) fail('快照预算与实际正文不一致');
  return canonical;
}

function savedWorkbenchAnalysis(task, handle) {
  const result = task.analysis, evidence = task.metadata?.textUsage, billing = task.billing;
  const nonempty = (value, maximum) => typeof value === 'string' && value.trim().length > 0 && value.length <= maximum;
  const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  if (task.status !== 'succeeded' || !object(result) || result.mode !== 'live' || !nonempty(result.summary, 8000)
    || !nonempty(result.analysisModel, 300) || !['sampled-frames', 'native-video'].includes(result.analysisMethod)
    || !finite(result.sourceDuration) || result.sourceDuration === 0 || !finite(result.targetDuration) || result.targetDuration === 0
    || !Array.isArray(result.scenes) || !result.scenes.length || result.scenes.length > 60
    || !Array.isArray(result.notes) || result.notes.some(note => typeof note !== 'string')
    || !object(evidence) || evidence.requestHash !== handle.requestHash || evidence.requestedModel !== result.analysisModel || !object(evidence.usage)
    || !Number.isSafeInteger(evidence.startedAtMs) || evidence.startedAtMs < 0 || !Number.isSafeInteger(evidence.finishedAtMs) || evidence.finishedAtMs < evidence.startedAtMs
    || !(['settled', 'refunded'].includes(billing?.status) || billing?.status === 'exempt' && billing.reason === 'billing_disabled')) return false;
  let sourceEnd = 0, end = 0;
  const sceneIds = new Set(), frameIds = new Set();
  for (const scene of result.scenes) {
    if (!object(scene) || !uuid(scene.id) || sceneIds.has(scene.id)
      || !['sourceStart', 'sourceEnd', 'start', 'end'].every(key => finite(scene[key]))
      || Math.abs(scene.sourceStart - sourceEnd) > 0.05 || Math.abs(scene.start - end) > 0.05
      || scene.sourceEnd <= scene.sourceStart || scene.end <= scene.start
      || scene.sourceEnd > result.sourceDuration + 0.05 || scene.end > result.targetDuration + 0.05
      || !Object.entries({ title: 200, description: 8000, camera: 2000, replacementPrompt: 12000 }).every(([key, maximum]) => nonempty(scene[key], maximum))
      || result.analysisMethod === 'sampled-frames' && !uuid(scene.frameId)
      || scene.frameId !== undefined && (!uuid(scene.frameId) || frameIds.has(scene.frameId))) return false;
    sceneIds.add(scene.id); if (scene.frameId !== undefined) frameIds.add(scene.frameId);
    sourceEnd = scene.sourceEnd; end = scene.end;
  }
  return Math.abs(sourceEnd - result.sourceDuration) <= 0.05 && Math.abs(end - result.targetDuration) <= 0.05;
}

/** Private frozen input storage; this module exposes no HTTP or model request. */
export function createTextInputSnapshots({ store, dataDir, now = Date.now, ttlMs = 24 * 60 * 60 * 1000, maxBodyBytes = 48 * 1024 * 1024 } = {}) {
  if (!store?.records?.get || !store.records.values || typeof store.persist !== 'function' || typeof dataDir !== 'string' || !dataDir || ![ttlMs, maxBodyBytes].every(value => Number.isSafeInteger(value) && value > 0) || maxBodyBytes > 48 * 1024 * 1024) throw new Error('文字输入快照存储配置无效');
  const root = resolve(dataDir), directory = join(root, 'text-inputs');
  const time = () => { const value = typeof now === 'function' ? now() : now; if (!Number.isSafeInteger(value) || value < 0 || value + ttlMs > Number.MAX_SAFE_INTEGER) fail('快照时钟无效'); return value; };
  const exclusive = (owner, work) => {
    const key = JSON.stringify([root, owner]), previous = owners.get(key), pending = Promise.resolve(previous).catch(() => {}).then(() => withOwner(owner, work)); owners.set(key, pending);
    void pending.finally(() => { if (owners.get(key) === pending) owners.delete(key); }).catch(() => {}); return pending;
  };
  async function ready() {
    let handle;
    try {
      const rootDetails = await lstat(root); if (!rootDetails.isDirectory() || rootDetails.isSymbolicLink()) unavailable();
      await mkdir(directory, { recursive: true, mode: 0o700 });
      handle = await open(directory, constants.O_RDONLY | (constants.O_DIRECTORY || 0) | (constants.O_NOFOLLOW || 0));
      const details = await handle.stat(); if (!details.isDirectory()) unavailable();
      await handle.chmod(0o700);
    } catch (error) { if (error instanceof HttpError) throw error; unavailable(); } finally { await handle?.close(); }
  }
  const records = owner => [...store.records.values()].filter(record => record?.ownerId === owner && record.type === TYPE);
  function recordData(record, owner) {
    const value = record?.data;
    if (!record || record.ownerId !== owner || record.type !== TYPE || record.archived || !uuid(record.id) || !object(value) || value.version !== 1 || !digest(value.requestHash) || !digest(value.bindingFingerprint) || !Number.isSafeInteger(value.requestBytes) || value.requestBytes < 1 || value.requestBytes > maxBodyBytes || !Number.isSafeInteger(value.createdAtMs) || value.createdAtMs < 0 || !Number.isSafeInteger(value.expiresAtMs) || value.expiresAtMs <= value.createdAtMs || !Array.isArray(value.retainedTaskIds) || value.retainedTaskIds.some(id => !uuid(id)) || new Set(value.retainedTaskIds).size !== value.retainedTaskIds.length) unavailable();
    return value;
  }
  function acceptedTasks(owner, handle) {
    const found = [];
    for (const map of [store.creativeJobs, store.jobs]) if (map?.values) for (const task of map.values()) if (task?.ownerId === owner && uuid(task.id) && sameHandle(task.textPreparation, handle)) found.push(task);
    return found;
  }
  function protectedRecord(record, owner) {
    const handle = handleOf(record), tasks = acceptedTasks(owner, handle);
    const taskIds = new Set([...record.data.retainedTaskIds, ...tasks.map(task => task.id)]);
    const reservations = [...store.records.values()].filter(item => item?.ownerId === owner && item.type === 'commerce-credit');
    // A reservation is financial evidence even if the task was removed or a
    // crash happened before retain(). Never expire held or review input bodies.
    if (reservations.some(item => ['reserved', 'review'].includes(item.data?.status)
      && (taskIds.has(item.data.taskId) || sameHandle(item.data.pricingSnapshot?.preparedMedia, handle)))) return true;
    return tasks.some(task => {
      if (['queued', 'running'].includes(task.status)) return true;
      const workbench = task.kind === 'analysis' || task.tool === 'workbench-analysis';
      const content = task.checkpoint?.results?.text?.content;
      const saved = workbench ? savedWorkbenchAnalysis(task, handle) : typeof content === 'string' && !!content.trim();
      const taskReservations = reservations.filter(item => item.data?.taskId === task.id);
      // Completed text, usage and frozen prices persist separately. Only a
      // terminal, fully settled task with that saved text may release its body.
      return !['succeeded', 'failed', 'cancelled'].includes(task.status) || !saved
        || taskReservations.some(item => !['settled', 'refunded'].includes(item.data?.status));
    });
  }
  async function discard(record, owner) {
    if (protectedRecord(record, owner)) return false;
    store.records.delete(record.id);
    try { await store.persist(); } catch { store.records.set(record.id, record); await store.persist().catch(() => {}); unavailable(); }
    // Acceptance uses the commerce transaction rather than this module's owner
    // lock. Recheck after persistence before removing a body newly in use.
    if (protectedRecord(record, owner)) { store.records.set(record.id, record); try { await store.persist(); } catch { unavailable(); } return false; }
    try { await unlink(join(directory, record.id + '.json')); } catch (error) { if (error.code !== 'ENOENT') unavailable(); }
    return true;
  }
  async function prune(owner, bindingFingerprint) {
    const instant = time();
    for (const record of records(owner)) {
      const data = recordData(record, owner);
      if ((bindingFingerprint === undefined || data.bindingFingerprint === bindingFingerprint) && data.expiresAtMs <= instant && !protectedRecord(record, owner)) await discard(record, owner);
    }
  }
  async function readInternal(handle, owner, bindingFingerprint) {
    if (!validHandle(handle) || bindingFingerprint !== undefined && (!digest(bindingFingerprint) || bindingFingerprint !== handle.bindingFingerprint)) unavailable();
    const record = store.records.get(handle.id), data = recordData(record, owner);
    if (!sameHandle(handle, handleOf(record)) || data.expiresAtMs <= time() && !protectedRecord(record, owner)) unavailable();
    await ready(); let file;
    try {
      file = await open(join(directory, handle.id + '.json'), constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      const before = await file.stat();
      if (!before.isFile() || before.nlink !== 1 || before.size !== data.requestBytes || before.size > maxBodyBytes || (before.mode & 0o777) !== 0o600) unavailable();
      // Bound the read independently of a concurrent file growth after stat().
      const bytes = Buffer.alloc(before.size); let position = 0;
      while (position < bytes.length) { const part = await file.read(bytes, position, bytes.length - position, position); if (!part.bytesRead) unavailable(); position += part.bytesRead; }
      const extra = await file.read(Buffer.alloc(1), 0, 1, position), after = await file.stat();
      if (extra.bytesRead || before.size !== after.size || before.mtimeMs !== after.mtimeMs || hash(bytes) !== handle.requestHash) unavailable();
      const requestBody = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      const budget = confirmedBudget(requestBody, data.budget);
      if (budget.requestHash !== handle.requestHash || budget.requestBytes !== data.requestBytes) unavailable();
      return { requestBody, metadata: jsonCopy(data.metadata), budget };
    } catch (error) { if (error instanceof HttpError) throw error; unavailable(); } finally { await file?.close(); }
  }
  async function findInternal(bindingFingerprint, owner) {
    if (!digest(bindingFingerprint)) fail('快照输入绑定指纹无效');
    await ready(); await prune(owner, bindingFingerprint);
    const found = records(owner).filter(record => recordData(record, owner).bindingFingerprint === bindingFingerprint).sort((left, right) => left.data.createdAtMs - right.data.createdAtMs)[0];
    if (!found) return null;
    const handle = handleOf(found); await readInternal(handle, owner, bindingFingerprint); return handle;
  }
  return {
    find({ bindingFingerprint } = {}) { const owner = currentOwner(); return exclusive(owner, () => findInternal(bindingFingerprint, owner)); },
    save({ bindingFingerprint, requestBody, metadata = {}, budget } = {}) {
      const owner = currentOwner();
      if (!digest(bindingFingerprint) || typeof requestBody !== 'string' || Buffer.byteLength(requestBody, 'utf8') > maxBodyBytes) return Promise.reject(new HttpError(409, '快照绑定或正文大小无效', 'TEXT_INPUT_SNAPSHOT_INVALID'));
      let canonical, frozenMetadata; try { canonical = confirmedBudget(requestBody, budget); frozenMetadata = jsonCopy(metadata); } catch (error) { return Promise.reject(error); }
      const key = JSON.stringify([root, owner, bindingFingerprint]);
      if (flights.has(key)) return flights.get(key).then(handle => ({ ...handle }));
      const pending = exclusive(owner, async () => {
        const existing = await findInternal(bindingFingerprint, owner); if (existing) return existing;
        await prune(owner);
        const id = randomUUID(), target = join(directory, id + '.json'), temporary = join(directory, '.' + id + '.' + randomUUID() + '.tmp'); let file, published = false;
        try {
          file = await open(temporary, 'wx', 0o600); await file.chmod(0o600); await file.writeFile(requestBody, { encoding: 'utf8' }); await file.sync(); await file.close(); file = undefined;
          await rename(temporary, target); published = true;
          const createdAtMs = time(), record = { id, type: TYPE, ownerId: owner, title: '私有文字输入快照', archived: false, createdAt: new Date(createdAtMs).toISOString(), updatedAt: new Date(createdAtMs).toISOString(), data: { version: 1, bindingFingerprint, requestHash: canonical.requestHash, requestBytes: canonical.requestBytes, metadata: frozenMetadata, budget: canonical, createdAtMs, expiresAtMs: createdAtMs + ttlMs, retainedTaskIds: [] } };
          store.records.set(id, record);
          try { await store.persist(); } catch (error) {
            store.records.delete(id);
            // Store snapshots are queued globally. A later writer may already
            // have captured this provisional record, so queue rollback too.
            await store.persist().catch(() => {}); throw error;
          }
          return handleOf(record);
        } catch (error) { if (published) await unlink(target).catch(() => {}); if (error instanceof HttpError) throw error; unavailable(); }
        finally { await file?.close(); await unlink(temporary).catch(() => {}); }
      });
      flights.set(key, pending); void pending.finally(() => { if (flights.get(key) === pending) flights.delete(key); }).catch(() => {}); return pending.then(handle => ({ ...handle }));
    },
    read(handle, { bindingFingerprint } = {}) { const owner = currentOwner(); return exclusive(owner, () => readInternal(handle, owner, bindingFingerprint)); },
    retain(handle, taskId) {
      const owner = currentOwner();
      return exclusive(owner, async () => {
        if (!uuid(taskId)) fail('快照受理任务ID无效');
        await readInternal(handle, owner);
        const record = store.records.get(handle.id), data = recordData(record, owner);
        if (!acceptedTasks(owner, handle).some(task => task.id === taskId)) fail('受理任务没有引用此同属快照');
        if (data.retainedTaskIds.includes(taskId)) return;
        data.retainedTaskIds.push(taskId); const previous = record.updatedAt; record.updatedAt = new Date(time()).toISOString();
        try { await store.persist(); } catch { data.retainedTaskIds = data.retainedTaskIds.filter(id => id !== taskId); record.updatedAt = previous; await store.persist().catch(() => {}); unavailable(); }
      });
    },
  };
}
