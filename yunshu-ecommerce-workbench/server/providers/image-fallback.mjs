import { createHash } from 'node:crypto';
import { PoryfError } from './poryf.mjs';

const PREFIX = 'toapis_';
const fingerprint = config => createHash('sha256').update(JSON.stringify(config)).digest('hex');

/** Fall back only after an explicit quota rejection. Async IDs retain their source. */
export class QuotaFallbackImageClient {
  constructor({ primary, fallback, primaryConfig = {}, fallbackConfig = {} } = {}) {
    if (!primary?.generate || !fallback?.generate || !fallback?.upload || !fallback?.waitForTask) throw new Error('图片额度回退需要主接口及可查询的备用接口');
    this.primary = primary; this.fallback = fallback; this.model = primary.model; this.baseUrl = primary.baseUrl;
    this.fingerprints = { poryf: fingerprint({ provider: 'poryf', ...primaryConfig }), toapis: fingerprint({ provider: 'toapis', ...fallbackConfig }) };
  }
  fingerprint(provider = 'poryf') { return this.fingerprints[provider]; }
  sourceForTask(taskId) { return typeof taskId === 'string' && taskId.startsWith(PREFIX) ? 'toapis' : undefined; }
  async generate(input = {}) {
    if (input.onSubmitted !== undefined && typeof input.onSubmitted !== 'function') throw new PoryfError('提交回调必须为函数', { code: 'INVALID_INPUT' });
    input.signal?.throwIfAborted();
    try { return { ...await this.primary.generate(input), imageProvider: 'poryf', imageModel: this.primary.model }; }
    catch (error) {
      if (!(error instanceof PoryfError) || error.code !== 'INSUFFICIENT_QUOTA' || error.taskId || input.signal?.aborted) throw error;
      input.signal?.throwIfAborted();
      await input.onProgress?.(0, 'Poryf 额度不足，切换 ToAPIs 继续本次生图');
      input.signal?.throwIfAborted();
      const references = [...(input.referenceUrls || [])];
      for (const file of input.referenceFiles || []) { input.signal?.throwIfAborted(); references.push(await this.fallback.upload({ ...file, signal: input.signal })); }
      input.signal?.throwIfAborted();
      const wrap = taskId => PREFIX + taskId;
      let result;
      try { result = await this.fallback.generate({ ...input, referenceUrls: references, onSubmitted: input.onSubmitted ? (taskId) => input.onSubmitted(wrap(taskId), { imageProvider: 'toapis', imageModel: this.fallback.model, upstreamTaskId: taskId }) : undefined }); }
      catch (error) { if (typeof error?.taskId === 'string') error.taskId = wrap(error.taskId); throw error; }
      if (typeof result?.taskId !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(result.taskId)) throw new PoryfError('备用生图接口未返回有效任务 ID，不能自动重发', { code: 'INVALID_RESPONSE' });
      return { ...result, taskId: wrap(result.taskId), upstreamTaskId: result.taskId, imageProvider: 'toapis', imageModel: this.fallback.model, fallbackReason: 'poryf-insufficient-quota' };
    }
  }
  async waitForTask({ taskId, ...input } = {}) {
    if (this.sourceForTask(taskId) !== 'toapis') throw new PoryfError('此图片任务没有可查询的 ToAPIs 来源，不能重新提交', { code: 'INVALID_INPUT' });
    const original = taskId.slice(PREFIX.length);
    let result; try { result = await this.fallback.waitForTask({ ...input, taskId: original }); } catch (error) { if (typeof error?.taskId === 'string') error.taskId = taskId; throw error; }
    return { ...result, taskId, upstreamTaskId: original, imageProvider: 'toapis', imageModel: this.fallback.model, fallbackReason: 'poryf-insufficient-quota' };
  }
}
