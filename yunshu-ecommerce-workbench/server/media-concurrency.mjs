import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { currentOwner } from './tenant-context.mjs';
import { isExplicitMetasoSubmissionRejection } from './providers/metaso.mjs';
import { isExplicitYcapiSubmissionRejection } from './providers/ycapi.mjs';
import { isExplicitHappyWanSubmissionRejection } from './providers/happywan.mjs';
import { isExplicitToApisSubmissionRejection, isConfirmedToApisTaskFailure } from './providers/toapis.mjs';

const MAXIMUM = 16;
const creationPath = /(?:\/images\/(?:generations|edits)|\/v2\/video_generation|\/videos|\/contents\/generations\/tasks|\/services\/aigc\/video-generation\/video-synthesis|\/api\/v1\/model-runtime\/invoke|\/v1\/videos\/generations|\/v1\/media\/generate)\/?$/;
const digest = value => createHash('sha256').update(String(value)).digest('hex');
const problem = (message, code, notSent = false) => Object.assign(new Error(message), { code, status: 409, ...(notSent ? { mediaRequestNotSent: true } : {}) });
const aborted = signal => signal?.reason instanceof Error ? signal.reason : new DOMException('媒体任务已取消', 'AbortError');
const unsent = error => { if (error && typeof error === 'object') { try { error.mediaRequestNotSent = true; } catch {} } return error; };
const admissionGroups = new AsyncLocalStorage();
export function withMediaAdmissionGroup(work) {
  const parent = admissionGroups.getStore(), controller = new AbortController();
  const group = { controller, signal: parent ? AbortSignal.any([parent.signal, controller.signal]) : controller.signal };
  return admissionGroups.run(group, work);
}
export function failMediaAdmissionGroup() {
  const group = admissionGroups.getStore();
  // Never reuse the first worker's error as the cancellation reason: queued
  // admission marks its own error unsent, while the first request can be unknown.
  if (group && !group.controller.signal.aborted) group.controller.abort(problem('本任务已有步骤失败，已停止尚未提交的同组步骤；已提交任务保留原记录', 'MEDIA_GROUP_STOPPED', true));
}
function interrupted(work, signal) {
  if (!signal) return Promise.resolve().then(work);
  if (signal.aborted) return Promise.reject(aborted(signal));
  return new Promise((resolve, reject) => {
    const stop = () => { signal.removeEventListener('abort', stop); reject(aborted(signal)); };
    signal.addEventListener('abort', stop, { once: true });
    Promise.resolve().then(() => { signal.throwIfAborted(); return work(); }).then(value => { signal.removeEventListener('abort', stop); resolve(value); }, error => { signal.removeEventListener('abort', stop); reject(error); });
  });
}

/** A cancellable local resource pool. Callers enqueue work, never other pool jobs. */
export class ResourceSlots {
  constructor(maximum) { if (!Number.isInteger(maximum) || maximum < 1 || maximum > MAXIMUM) throw new Error('媒体并发上限需为1–16'); this.maximum = maximum; this.active = 0; this.waiting = []; }
  acquire(signal) {
    if (signal?.aborted) return Promise.reject(aborted(signal));
    return new Promise((resolve, reject) => {
      const item = { resolve, reject, signal, stop: null };
      item.stop = () => { const index = this.waiting.indexOf(item); if (index >= 0) this.waiting.splice(index, 1); signal?.removeEventListener('abort', item.stop); reject(aborted(signal)); };
      this.waiting.push(item); signal?.addEventListener('abort', item.stop, { once: true }); this.pump();
    });
  }
  pump() {
    while (this.active < this.maximum && this.waiting.length) {
      const item = this.waiting.shift(); item.signal?.removeEventListener('abort', item.stop);
      if (item.signal?.aborted) { item.reject(aborted(item.signal)); continue; }
      this.active++; let released = false;
      item.resolve(() => { if (released) return; released = true; this.active--; this.pump(); });
    }
  }
  async run(work, { signal } = {}) { const release = await this.acquire(signal); try { signal?.throwIfAborted(); return await work(); } finally { release(); } }
  setMaximum(value) { if (!Number.isInteger(value) || value < 1 || value > MAXIMUM) throw new Error('媒体并发上限需为1–16'); this.maximum = value; this.pump(); }
  info() { return { maximum: this.maximum, active: this.active, queued: this.waiting.length }; }
}
const localSlots = new ResourceSlots(Number(process.env.LOCAL_MEDIA_CONCURRENCY || 2));
export const runLocalMedia = (work, options) => localSlots.run(work, options);
export const localMediaInfo = () => localSlots.info();
export const setLocalMediaConcurrency = value => { if (!Number.isInteger(value) || value < 1 || value > 4) throw new Error('本地媒体并发需为1–4'); localSlots.setMaximum(value); };

/** One service instance's media admission with durable, credential-free leases.
 * A stopped/unknown remote job retains only its own slot until its original ID
 * is queried to a terminal result. Other requests use remaining capacity.
 */
export class MediaConcurrency {
  setMaximum(value) { if (!Number.isInteger(value) || value < 1 || value > MAXIMUM) throw new Error('媒体生成并发需为1–16'); this.maximum = value; this.pump(); }
  constructor({ maximum = MAXIMUM, dataDir } = {}) {
    if (!Number.isInteger(maximum) || maximum < 1 || maximum > MAXIMUM) throw new Error('媒体生成并发需为1–16');
    this.maximum = maximum; this.dataDir = dataDir; this.leases = new Map(); this.waiting = []; this.context = new AsyncLocalStorage(); this.writes = Promise.resolve(); this.closed = false; this.fatal = false;
  }
  ready() { return this.loading ||= this.load(); }
  async load() {
    if (!this.dataDir) return;
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    let source; try { source = JSON.parse(await readFile(join(this.dataDir, 'media-generation-leases.json'), 'utf8')); } catch (error) { if (error.code === 'ENOENT') return; throw problem('媒体生成租约记录不可读取，请核对原任务后恢复', 'MEDIA_LEASE_INVALID'); }
    if (source?.version !== 1 || !Array.isArray(source.leases) || source.leases.length > MAXIMUM || source.leases.some(lease => !lease || typeof lease.id !== 'string' || !/^[a-f0-9-]{36}$/.test(lease.id) || !['image', 'video', 'audio'].includes(lease.kind) || !/^[a-f0-9]{64}$/.test(lease.identity) || typeof lease.ownerId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(lease.ownerId) || lease.taskKey !== undefined && !/^[a-f0-9]{64}$/.test(lease.taskKey))) throw problem('媒体生成租约记录无效，请核对原任务后恢复', 'MEDIA_LEASE_INVALID');
    for (const lease of source.leases) { if (this.leases.has(lease.id)) throw problem('媒体生成租约重复', 'MEDIA_LEASE_INVALID'); this.leases.set(lease.id, { id: lease.id, kind: lease.kind, identity: lease.identity, ownerId: lease.ownerId, ...(lease.taskKey ? { taskKey: lease.taskKey } : {}), started: true, running: false }); }
  }
  persist() {
    if (!this.dataDir) return Promise.resolve();
    const write = this.writes.catch(() => {}).then(async () => {
      const records = [...this.leases.values()].filter(lease => lease.started).map(({ id, kind, identity, ownerId, taskKey }) => ({ id, kind, identity, ownerId, ...(taskKey ? { taskKey } : {}) }));
      const path = join(this.dataDir, 'media-generation-leases.json'), temporary = path + '.' + randomUUID(); let file;
      try { file = await open(temporary, 'wx', 0o600); await file.writeFile(JSON.stringify({ version: 1, leases: records })); await file.sync(); await file.close(); file = undefined; await rename(temporary, path); }
      catch { this.fatal = true; throw problem('媒体生成租约无法保存，已暂停新生成；请保留原任务记录', 'MEDIA_LEASE_PERSISTENCE'); }
      finally { await file?.close().catch(() => {}); await unlink(temporary).catch(() => {}); }
    });
    this.writes = write; return write;
  }
  unresolved() { return [...this.leases.values()].filter(lease => lease.started && !lease.running).length; }
  blocked() { return problem('媒体并发名额均被未确认的上游任务占用，请通过原任务继续查询后重试；未重复提交', 'MEDIA_GENERATION_UNCERTAIN', true); }
  async acquire(signal) {
    await this.ready(); if (signal?.aborted) throw unsent(aborted(signal));
    if (this.closed || this.fatal) throw problem('媒体生成服务正在停止或租约不可保存', 'MEDIA_GENERATION_UNAVAILABLE', true);
    if (this.leases.size >= this.maximum && this.unresolved() === this.leases.size) throw this.blocked();
    return new Promise((resolve, reject) => {
      const item = { resolve, reject, signal, ownerId: currentOwner(), stop: null };
      item.stop = () => { const index = this.waiting.indexOf(item); if (index >= 0) this.waiting.splice(index, 1); signal?.removeEventListener('abort', item.stop); reject(unsent(aborted(signal))); };
      this.waiting.push(item); signal?.addEventListener('abort', item.stop, { once: true }); this.pump();
    });
  }
  pump() {
    if (this.closed || this.fatal || this.leases.size >= this.maximum && this.unresolved() === this.leases.size) {
      for (const item of this.waiting.splice(0)) { item.signal?.removeEventListener('abort', item.stop); item.reject(this.blocked()); } return;
    }
    while (this.leases.size < this.maximum && this.waiting.length) {
      const item = this.waiting.shift(); item.signal?.removeEventListener('abort', item.stop);
      if (item.signal?.aborted) { item.reject(unsent(aborted(item.signal))); continue; }
      const lease = { id: randomUUID(), ownerId: item.ownerId, started: false, running: true }; this.leases.set(lease.id, lease); item.resolve(lease);
    }
  }
  async discard(lease) {
    if (this.leases.get(lease.id) !== lease) return;
    this.leases.delete(lease.id); if (lease.started) await this.persist(); this.pump();
  }
  async admit(work, { signal } = {}) {
    if (this.context.getStore()?.gate === this) return work();
    const group = admissionGroups.getStore(), admissionSignal = group ? AbortSignal.any([group.signal, ...(signal ? [signal] : [])]) : signal;
    const lease = await this.acquire(admissionSignal), context = { gate: this, lease, queryOnly: false, terminal: false };
    try { admissionSignal?.throwIfAborted(); const result = await this.context.run(context, () => interrupted(work, signal)); await this.discard(lease); return result; }
    catch (error) {
      failMediaAdmissionGroup();
      if (!lease.started || context.terminal || isExplicitMetasoSubmissionRejection(error) || (isExplicitYcapiSubmissionRejection(error) || isExplicitHappyWanSubmissionRejection(error) || isExplicitToApisSubmissionRejection(error)) && !lease.taskKey || isConfirmedToApisTaskFailure(error) && lease.taskKey === digest(error.taskId) || error?.code === 'INSUFFICIENT_QUOTA' && !lease.taskKey) { await this.discard(lease); if (!lease.started) unsent(error); }
      else { lease.running = false; await this.persist(); this.pump(); }
      throw error;
    }
  }
  fetch(fetchImpl = fetch) {
    return async (input, options = {}) => {
      const context = this.context.getStore(), method = String(options.method || (input instanceof Request ? input.method : 'GET')).toUpperCase(), url = new URL(input instanceof Request ? input.url : String(input));
      let creationLease, previouslyStarted = false;
      if (context?.gate === this && method === 'POST' && creationPath.test(url.pathname)) {
        if (context.queryOnly) throw problem('恢复查询不能创建新媒体任务', 'MEDIA_QUERY_ONLY');
        const lease = context.lease; if (!lease?.kind || !lease.identity) throw problem('媒体任务缺少执行租约', 'MEDIA_ADMISSION_REQUIRED', true);
        const signal = options.signal || (input instanceof Request ? input.signal : undefined); signal?.throwIfAborted();
        creationLease = lease; previouslyStarted = lease.started;
        lease.started = true; try { await this.persist(); } catch (error) { lease.started = previouslyStarted; throw error; }
        try { signal?.throwIfAborted(); } catch (error) { lease.started = previouslyStarted; await this.persist(); if (!previouslyStarted) unsent(error); else delete error.mediaRequestNotSent; throw error; }
      }
      let response;
      try { response = await fetchImpl(input, options); }
      catch (error) {
        if (creationLease && error.mediaRequestNotSent) {
          if (!previouslyStarted) { creationLease.started = false; await this.persist(); }
          else delete error.mediaRequestNotSent; // An earlier creation in this lease can still be unresolved.
        }
        throw error;
      }
      if (context?.gate === this && method === 'GET' && response.ok && context.lease?.taskKey && (context.queryKeys || new Set([context.lease.taskKey])).has(digest(decodeURIComponent(url.pathname.split('/').at(-1))))) {
        try {
          const length = Number(response.headers.get('content-length')); if (length > 256 * 1024) return response;
          const clone = response.clone(), reader = clone.body?.getReader(); let size = 0, chunks = [];
          if (reader) { while (true) { const item = await reader.read(); if (item.done) break; size += item.value.length; if (size > 256 * 1024) { void reader.cancel().catch(() => {}); chunks = []; break; } chunks.push(item.value); } }
          if (chunks.length) { const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')), task = payload?.task || payload?.output || payload?.data || payload, responseId = task?.id ?? task?.task_id;
            const matches = responseId === undefined || (context.queryKeys || new Set([context.lease.taskKey])).has(digest(String(responseId)));
            const status = task?.task_status ?? task?.status;
            const ycapi=/\/model-runtime\/tasks\/|^\/v1\/tasks\//.test(url.pathname);
            if (matches && (!ycapi||task.is_final===true) && typeof status === 'string' && ['completed', 'succeeded', 'success', 'failed', 'cancelled', 'canceled', 'expired'].includes(status.toLowerCase())) context.terminal = true;
          }
        } catch { /* A query parse error retains the conservative unresolved lease. */ }
      }
      return response;
    };
  }
  wrapClient(client, { kind, identity, queryTaskId }) {
    if (!client) return client;
    if (!['image', 'video', 'audio'].includes(kind) || !/^[a-f0-9]{64}$/.test(identity)) throw new Error('媒体客户端租约标识无效');
    const gate = this;
    // This mapper comes only from a trusted adapter constructor. It never
    // changes the persisted/public task identity or permits another owner's ID.
    const queryKeys = id => {
      const result = new Set([digest(String(id))]), mapped = typeof queryTaskId === 'function' ? queryTaskId(String(id)) : undefined;
      if (typeof mapped === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(mapped)) result.add(digest(mapped)); return result;
    };
    return new Proxy(client, { get(target, key) {
      if (key === 'generate') return (input = {}) => gate.admit(async () => {
        const context = gate.context.getStore(), lease = context.lease;
        if (context.queryOnly) throw problem('恢复查询不能重新生成', 'MEDIA_QUERY_ONLY');
        if (lease.kind && (lease.kind !== kind || lease.identity !== identity)) throw problem('同一媒体租约不能嵌套不同生成请求', 'MEDIA_NESTED_GENERATION');
        lease.kind = kind; lease.identity = identity;
        return target.generate({ ...input, onSubmitted: async (...args) => {
          if (typeof args[0] !== 'string' && typeof args[0] !== 'number' || String(args[0]).length > 256) throw problem('上游媒体任务标识无效，请核对原记录', 'MEDIA_TASK_INVALID');
          lease.taskKey = digest(String(args[0])); context.queryKeys = queryKeys(args[0]); await gate.persist(); await input.onSubmitted?.(...args);
        } });
      }, { signal: input.signal });
      if (key === 'waitForTask' && typeof target.waitForTask === 'function') return async (input = {}) => {
        await gate.ready(); const taskKey = digest(String(input.taskId)), ownerId = currentOwner();
        const lease = [...gate.leases.values()].find(item => item.ownerId === ownerId && item.kind === kind && item.identity === identity && item.taskKey === taskKey);
        const context = { gate, lease, queryOnly: true, terminal: false, queryKeys: queryKeys(input.taskId) }; if (lease) lease.running = true;
        try { const result = await gate.context.run(context, () => interrupted(() => target.waitForTask(input), input.signal)); if (lease) await gate.discard(lease); return result; }
        catch (error) { if (lease) { if (context.terminal) await gate.discard(lease); else { lease.running = false; await gate.persist(); gate.pump(); } } throw error; }
      };
      const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
  }
  info() { return { maximum: this.maximum, active: [...this.leases.values()].filter(lease => lease.running).length, queued: this.waiting.length, unresolved: this.unresolved(), creationPaused: this.closed || this.fatal || this.leases.size >= this.maximum && this.unresolved() === this.leases.size }; }
  async close() { this.closed = true; this.pump(); await this.writes.catch(() => {}); }
}
