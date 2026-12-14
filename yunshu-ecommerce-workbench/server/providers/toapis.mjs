import { setTimeout as delay } from 'node:timers/promises';

const RATIOS = ['1:1', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5', '16:9', '9:16', '2:1', '1:2', '21:9', '9:21'];
const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 128 * 1024;

export class ToApisError extends Error {
  constructor(message, { code = 'TOAPIS_ERROR', status, taskId, upstreamCode, noCharge } = {}) {
    super(message); this.name = 'ToApisError'; this.code = code;
    if (status !== undefined) this.status = status;
    if (taskId !== undefined) this.taskId = taskId;
    if (upstreamCode !== undefined) this.upstreamCode = upstreamCode;
    if (noCharge === true) this.noCharge = true;
  }
}

export function isExplicitToApisSubmissionRejection(error) {
  return error instanceof ToApisError && error.code === 'UPSTREAM_HTTP_ERROR' && error.taskId === undefined
    && [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error.status);
}

export function isConfirmedToApisTaskFailure(error) {
  return error instanceof ToApisError && error.code === 'TASK_FAILED' && error.noCharge === true
    && typeof error.taskId === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(error.taskId);
}

function inputError(message) { return new ToApisError(message, { code: 'INVALID_INPUT' }); }
function publicUrl(value) {
  if (typeof value !== 'string' || value.length > 8192) throw inputError('图片引用必须为公开的 HTTP 或 HTTPS URL');
  let url;
  try { url = new URL(value); } catch { throw inputError('图片引用必须为公开的 HTTP 或 HTTPS URL'); }
  const host = url.hostname.toLowerCase();
  const octets = /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host.split('.').map(Number) : null;
  const privateIpv4 = octets && (octets[0] === 0 || octets[0] === 10 || octets[0] === 127 || octets[0] >= 224 || (octets[0] === 169 && octets[1] === 254) || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) || (octets[0] === 192 && octets[1] === 168) || (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127));
  const privateIpv6 = /^\[(?:fc|fd|fe[89ab]|::)/i.test(host);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || privateIpv4 || privateIpv6) {
    throw inputError('图片引用必须为公开的 HTTP 或 HTTPS URL，不能使用本地地址或 Base64');
  }
  return url.href;
}

function abortable(promise, signal, error) {
  if (signal.aborted) return Promise.reject(error());
  return new Promise((resolve, reject) => {
    const aborted = () => { signal.removeEventListener('abort', aborted); reject(error()); };
    signal.addEventListener('abort', aborted, { once: true });
    Promise.resolve(promise).then(
      value => { signal.removeEventListener('abort', aborted); if (signal.aborted) reject(error()); else resolve(value); },
      failure => { signal.removeEventListener('abort', aborted); if (signal.aborted) reject(error()); else reject(failure); },
    );
  });
}

/**
 * Official contract:
 * https://docs.toapis.com/docs/cn/api-reference/images/gpt-image-2/generation
 * https://docs.toapis.com/docs/en/api-reference/uploads/images
 * https://docs.toapis.com/docs/en/api-reference/tasks/image-status
 * Upload and paid task submission are never retried automatically.
 */
export class ToApisImageClient {
  #apiKey; #fetch;
  constructor({ baseUrl = 'https://toapis.cn/v1', apiKey, model = 'gpt-image-2', fetchImpl = fetch, pollMs = 6000, timeoutMs = 600000 } = {}) {
    let base;
    try { base = new URL(baseUrl); } catch { throw inputError('ToAPIs Base URL 格式无效'); }
    const localTest = base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
    if ((!localTest && base.protocol !== 'https:') || base.username || base.password || base.search || base.hash) throw inputError('ToAPIs Base URL 必须是 HTTPS 地址');
    if (typeof model !== 'string' || !/^[a-zA-Z0-9._-]{1,100}$/.test(model)) throw inputError('ToAPIs 模型名称无效');
    if (typeof fetchImpl !== 'function') throw inputError('缺少 HTTP 请求实现');
    if (!Number.isFinite(pollMs) || pollMs < 1 || !Number.isFinite(timeoutMs) || timeoutMs < 1) throw inputError('轮询间隔和超时时间必须为正数');
    this.baseUrl = base.href.replace(/\/+$/, ''); this.model = model; this.pollMs = pollMs; this.timeoutMs = timeoutMs;
    this.#apiKey = typeof apiKey === 'string' ? apiKey.trim() : ''; this.#fetch = fetchImpl;
  }
  #context(externalSignal) {
    if (!this.#apiKey) throw new ToApisError('请先配置服务端 ToAPIs API Key', { code: 'NOT_CONFIGURED' });
    const controller = new AbortController(); let timedOut = false;
    const cancelled = () => controller.abort();
    if (externalSignal?.aborted) cancelled();
    else externalSignal?.addEventListener('abort', cancelled, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.timeoutMs); timer.unref?.();
    const context = {
      signal: controller.signal, taskId: undefined,
      error: () => {
        const error = new ToApisError(timedOut ? '生图等待超时；已提交的远端任务可能仍在执行，请通过任务 ID 查询' : '已停止生图请求或等待；已提交的远端任务可能仍在执行', { code: timedOut ? 'TIMEOUT' : 'CANCELLED', taskId: context.taskId });
        error.name = timedOut ? 'TimeoutError' : 'AbortError'; return error;
      },
      close: () => { clearTimeout(timer); externalSignal?.removeEventListener('abort', cancelled); },
    };
    return context;
  }
  #httpError(status, taskId, retryAfter) {
    const descriptions = {
      400: '生图接口拒绝了参数，请检查模型、提示词、图片和输出设置',
      401: 'ToAPIs 鉴权失败，请检查服务端 API Key',
      403: 'ToAPIs 接口权限不足，请检查模型权限和账户配置',
      404: 'ToAPIs 接口或任务不存在，请检查 Base URL 和任务 ID',
      413: 'ToAPIs 拒绝了过大的素材文件',
      429: 'ToAPIs 请求受限，请稍后查询或降低并发',
    };
    const error = new ToApisError(`${descriptions[status] || 'ToAPIs 上游请求失败'}（HTTP ${status}）`, { code: 'UPSTREAM_HTTP_ERROR', status, taskId });
    if (retryAfter) {
      const seconds = Number(retryAfter);
      const milliseconds = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
      if (Number.isFinite(milliseconds) && milliseconds >= 0) error.retryAfterMs = Math.min(milliseconds, 60000);
    }
    return error;
  }
  async #json(path, { method = 'GET', body, jsonBody } = {}, context) {
    if (context.signal.aborted) throw context.error();
    let response;
    try {
      response = await abortable(this.#fetch(this.baseUrl + path, {
        method, headers: { Authorization: `Bearer ${this.#apiKey}`, ...(jsonBody !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: jsonBody !== undefined ? JSON.stringify(jsonBody) : body,
        signal: context.signal, redirect: 'error',
      }), context.signal, context.error);
    } catch (error) {
      if (context.signal.aborted) throw context.error();
      if (error instanceof ToApisError) throw error;
      throw new ToApisError('无法连接 ToAPIs，请检查网络与 Base URL；没有自动重新提交任务', { code: 'NETWORK_ERROR', taskId: context.taskId });
    }
    if (!response.ok) {
      try { await abortable(response.body?.cancel(), context.signal, context.error); } catch { /* Never expose or log an upstream error body. */ }
      if (context.signal.aborted) throw context.error();
      throw this.#httpError(response.status, context.taskId, response.headers.get('retry-after'));
    }
    try {
      let bytes = 0; const chunks = [];
      if (!response.body?.getReader) throw new Error('No response body');
      const reader = response.body.getReader();
      try {
        while (true) {
          const part = await abortable(reader.read(), context.signal, context.error);
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new Error('Metadata too large'); }
          chunks.push(part.value);
        }
      } finally { reader.releaseLock(); }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Wrong JSON shape');
      return payload;
    } catch (error) {
      if (context.signal.aborted) throw context.error();
      throw new ToApisError('ToAPIs 返回了无法解析的任务数据，请核对接口文档', { code: 'INVALID_RESPONSE', taskId: context.taskId });
    }
  }
  #safeTaskId(value, supplied = false) {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(value) || value.includes(this.#apiKey)) {
      if (supplied) throw inputError('待查询的生图任务 ID 无效');
      throw new ToApisError('创建生图任务的响应缺少有效任务 ID；没有自动重新提交', { code: 'INVALID_RESPONSE' });
    }
    return value;
  }
  #resultUrl(value, taskId) {
    try {
      if (typeof value === 'string' && value.includes(this.#apiKey)) throw new Error('Credential in URL');
      return publicUrl(value);
    } catch {
      throw new ToApisError('ToAPIs 响应缺少可使用的公开图片 URL', { code: 'INVALID_RESPONSE', taskId });
    }
  }
  #taskFailure(payload, context) {
    const code = payload.error?.code;
    const safeCode = typeof code === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(code) && !code.includes(this.#apiKey) ? code : undefined;
    // Never expose an upstream message: it may echo Authorization or the full input.
    // A failed generation is not itself proof that billing has settled. Only
    // the task-bound refunded receipt with both final decimal amounts zero is
    // confirmed free: https://docs.toapis.cn/docs/zh/api-reference/tasks/image-status
    const billing = payload.billing;
    const noCharge = billing?.status === 'refunded' && [billing.credits, billing.cost_usd].every(value => typeof value === 'string' && /^0+(?:\.0+)?$/.test(value));
    return new ToApisError('ToAPIs 生图任务失败，请通过任务 ID 查看供应商记录', { code: 'TASK_FAILED', taskId: context.taskId, upstreamCode: safeCode, noCharge });
  }
  async #queryTask(context, onProgress, progress) {
    let retries = 0;
    while (true) {
      try { return await this.#json(`/images/generations/${encodeURIComponent(context.taskId)}`, {}, context); }
      catch (error) {
        // Only read-only polling is retried. Never repeat a paid POST after a
        // rejection, network ambiguity, timeout, or missing task identifier.
        if (!(error instanceof ToApisError) || ![429, 503].includes(error.status)) throw error;
        const retryMs = Math.max(error.retryAfterMs || 0, Math.min(60000, this.pollMs * 2 ** Math.min(++retries, 8)));
        if (onProgress) await abortable(Promise.resolve().then(() => onProgress(progress, '图片查询暂时受限，等待后继续')), context.signal, context.error);
        await abortable(delay(retryMs + Math.random() * this.pollMs * 0.2, undefined, { signal: context.signal }), context.signal, context.error);
      }
    }
  }
  async #pollTask(context, onProgress, initialTask) {
    let task = initialTask; let progress = 0;
    while (true) {
      if (context.signal.aborted) throw context.error();
      if (!task) task = await this.#queryTask(context, onProgress, progress);
      if (task.id !== undefined && task.id !== context.taskId) throw new ToApisError('ToAPIs 返回的任务 ID 不匹配', { code: 'INVALID_RESPONSE', taskId: context.taskId });
      // Query responses remain strict: only a known completed state with a
      // usable image URL can complete the local operation.
      if (!['queued', 'in_progress', 'completed', 'failed'].includes(task.status)) throw new ToApisError('ToAPIs 返回了未知的生图任务状态', { code: 'INVALID_RESPONSE', taskId: context.taskId });
      if (task.status === 'failed') throw this.#taskFailure(task, context);
      progress = task.status === 'completed' ? 100 : task.progress ?? 0;
      if (!Number.isFinite(progress) || progress < 0 || progress > 100) throw new ToApisError('ToAPIs 生图进度数据无效', { code: 'INVALID_RESPONSE', taskId: context.taskId });
      if (onProgress) await abortable(Promise.resolve().then(() => onProgress(progress, task.status === 'completed' ? '分镜图片已生成' : task.status === 'queued' ? '分镜生图排队中' : '分镜图片生成中')), context.signal, context.error);
      if (task.status === 'completed') {
        const imageUrl = this.#resultUrl(task.result?.data?.[0]?.url || task.url, context.taskId);
        return { taskId: context.taskId, imageUrl };
      }
      await abortable(delay(this.pollMs + Math.random() * this.pollMs * 0.2, undefined, { signal: context.signal }), context.signal, context.error);
      task = undefined;
    }
  }
  /** Resume an existing remote task using GET only; never submit a new image. */
  async waitForTask({ taskId, signal, onProgress } = {}) {
    if (onProgress !== undefined && typeof onProgress !== 'function') throw inputError('进度回调必须为函数');
    const context = this.#context(signal);
    try {
      context.taskId = this.#safeTaskId(taskId, true);
      if (onProgress) await abortable(Promise.resolve().then(() => onProgress(0, `继续查询已提交的上游生图任务（${context.taskId}）`)), context.signal, context.error);
      return await this.#pollTask(context, onProgress);
    } finally { context.close(); }
  }
  async upload({ bytes, mime, name = 'reference.png', signal } = {}) {
    if (!(bytes instanceof Uint8Array) && !(bytes instanceof ArrayBuffer)) throw inputError('上传素材须为文件字节，不能使用 Base64 文本');
    const fileBytes = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
    if (!fileBytes.byteLength || fileBytes.byteLength > MAX_UPLOAD_BYTES) throw inputError('ToAPIs 参考图片须为非空文件且不超过 10 MB');
    const normalizedMime = typeof mime === 'string' ? mime.toLowerCase().split(';')[0] : '';
    if (!IMAGE_MIMES.includes(normalizedMime)) throw inputError('ToAPIs 参考图片仅支持 JPEG、PNG、WebP、GIF');
    const filename = typeof name === 'string' ? name.replaceAll('\\', '/').split('/').pop().replace(/[\x00-\x1f\x7f]/g, '').slice(0, 250) || 'reference.png' : 'reference.png';
    const context = this.#context(signal);
    try {
      const body = new FormData(); body.append('file', new Blob([fileBytes], { type: normalizedMime }), filename);
      const payload = await this.#json('/uploads/images', { method: 'POST', body }, context);
      if (payload.success !== true) throw new ToApisError('ToAPIs 图片上传失败，请检查文件大小与格式', { code: 'UPLOAD_FAILED' });
      return this.#resultUrl(payload.data?.url);
    } finally { context.close(); }
  }
  async generate({ prompt, referenceUrls = [], ratio = '1:1', resolution = '2k', signal, onProgress, onSubmitted } = {}) {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32000) throw inputError('生图提示词不能为空，且最多 32000 字');
    if (!Array.isArray(referenceUrls) || referenceUrls.length > 14) throw inputError('ToAPIs 每次生图最多支持 14 张参考图片');
    const references = referenceUrls.map(publicUrl);
    if (!RATIOS.includes(ratio)) throw inputError('ToAPIs 不支持此图片比例');
    const tier = typeof resolution === 'string' ? resolution.toLowerCase() : '';
    if (!['1k', '2k', '4k'].includes(tier)) throw inputError('图片分辨率需为 1k、2k 或 4k');
    if (onProgress !== undefined && typeof onProgress !== 'function') throw inputError('进度回调必须为函数');
    if (onSubmitted !== undefined && typeof onSubmitted !== 'function') throw inputError('提交回调必须为函数');
    const context = this.#context(signal);
    try {
      const request = { model: this.model, prompt, n: 1, size: ratio, resolution: tier, response_format: 'url', ...(references.length ? { reference_images: references } : {}) };
      const task = await this.#json('/images/generations', { method: 'POST', jsonBody: request }, context);
      context.taskId = this.#safeTaskId(task.id);
      if (onSubmitted) await abortable(Promise.resolve().then(() => onSubmitted(context.taskId)), context.signal, context.error);
      if (onProgress) await abortable(Promise.resolve().then(() => onProgress(0, `上游生图任务已提交（${context.taskId}）`)), context.signal, context.error);
      // A valid ID confirms the paid submission. Some gateways omit or vary
      // the creation status; recover through the documented read-only query.
      const initialTask = ['queued', 'in_progress', 'completed', 'failed'].includes(task.status) ? task : undefined;
      return await this.#pollTask(context, onProgress, initialTask);
    } finally { context.close(); }
  }
}
