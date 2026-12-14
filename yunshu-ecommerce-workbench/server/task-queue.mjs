import { captureContext, withContext } from './tenant-context.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
const executionScope = new AsyncLocalStorage();
export const isTaskExecution = () => executionScope.getStore() === true;

export class TaskQueue {
  constructor({ concurrency = 16 } = {}) {
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('TASK_CONCURRENCY 必须为 1–16 的整数');
    this.concurrency = concurrency; this.waiting = []; this.active = new Map(); this.closed = false;
  }
  enqueue(id, work) {
    if (this.closed) throw new Error('任务队列已停止接收任务');
    if (this.active.has(id) || this.waiting.some(item => item.id === id)) throw new Error('任务已在队列中');
    const context = captureContext();
    const promise = new Promise((resolve, reject) => { this.waiting.push({ id, context, work, resolve, reject }); });
    setImmediate(() => this.pump()); return promise;
  }
  // Cancels admission only. The caller owns task state and settlement; an
  // active job is never interrupted or removed through this method.
  cancelQueued(id) {
    const index = this.waiting.findIndex(item => item.id === id);
    if (index < 0) return false;
    const [item] = this.waiting.splice(index, 1);
    item.resolve();
    return true;
  }
  pump() {
    while (!this.closed && this.active.size < this.concurrency && this.waiting.length) {
      const item = this.waiting.shift();
      const run = Promise.resolve().then(() => executionScope.run(true, () => withContext(item.context, item.work)));
      this.active.set(item.id, run);
      const finish = () => { this.active.delete(item.id); this.pump(); };
      run.then(value => { finish(); item.resolve(value); }, error => { finish(); item.reject(error); });
    }
  }
  async close() {
    this.closed = true;
    for (const item of this.waiting.splice(0)) item.resolve();
    await Promise.allSettled([...this.active.values()]);
  }
  setConcurrency(value) {
    if (!Number.isInteger(value) || value < 1 || value > 16) throw new Error('任务并发需为1–16');
    this.concurrency = value; this.pump();
  }
  info() { return { concurrency:this.concurrency, active:this.active.size, queued:this.waiting.length }; }
}
