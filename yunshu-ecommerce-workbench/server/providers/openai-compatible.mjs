export class CompatibleMediaError extends Error {
  constructor(message, code = 'MODEL_REQUEST_FAILED', status) { super(message); this.name = 'CompatibleMediaError'; this.code = code; if (status) this.status = status; }
}

export class CompatibleMediaClient {
  #apiKey; #fetch;
  constructor({ baseUrl, apiKey, model, fetchImpl = fetch, timeoutMs = 600000 } = {}) {
    let base; try { base = new URL(baseUrl); } catch { throw new CompatibleMediaError('兼容模型接口地址无效', 'INVALID_INPUT', 400); }
    const local = base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
    if ((!local && base.protocol !== 'https:') || base.username || base.password || base.search || base.hash) throw new CompatibleMediaError('兼容模型接口须使用 HTTPS', 'INVALID_INPUT', 400);
    if (typeof apiKey !== 'string' || !apiKey.trim()) throw new CompatibleMediaError('所选模型尚未配置凭据', 'MODEL_NOT_CONFIGURED', 503);
    if (typeof model !== 'string' || !model.trim() || !Number.isFinite(timeoutMs) || timeoutMs < 1 || typeof fetchImpl !== 'function') throw new CompatibleMediaError('兼容模型配置无效', 'INVALID_INPUT', 400);
    this.baseUrl = base.href.replace(/\/+$/, ''); this.model = model; this.timeoutMs = timeoutMs;
    this.#apiKey = apiKey.trim(); this.#fetch = fetchImpl;
  }
  taskId(value) {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(value) || value.includes(this.#apiKey)) throw new CompatibleMediaError('模型未返回有效任务 ID，不能自动重新提交', 'INVALID_RESPONSE');
    return value;
  }
  async request(path, { method = 'GET', body, signal, binary = false, maxBytes = 30 * 1024 * 1024 } = {}) {
    signal?.throwIfAborted();
    const combined = AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)].filter(Boolean));
    let response;
    try { response = await this.#fetch(this.baseUrl + path, { method, headers: { Authorization: `Bearer ${this.#apiKey}`, ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}) }, body, signal: combined, redirect: 'error' }); }
    catch { signal?.throwIfAborted(); throw new CompatibleMediaError('模型连接中断或超时，请核对任务记录；未自动重发', 'MODEL_CONNECTION_FAILED'); }
    if (!response.ok) { await response.body?.cancel().catch(() => {}); throw Object.assign(new CompatibleMediaError(`所选模型请求失败（HTTP ${response.status}），请核对服务配置与任务记录`, 'MODEL_REQUEST_FAILED'), { upstreamStatus: response.status }); }
    if (!response.body || Number(response.headers.get('content-length')) > maxBytes) { await response.body?.cancel().catch(() => {}); throw new CompatibleMediaError('模型响应为空或超过保存上限', 'INVALID_RESPONSE'); }
    const chunks = []; let length = 0;
    try { for await (const chunk of response.body) { combined.throwIfAborted(); length += chunk.length; if (length > maxBytes) throw new CompatibleMediaError('模型响应超过保存上限', 'INVALID_RESPONSE'); chunks.push(chunk); } }
    catch (error) { await response.body.cancel().catch(() => {}); signal?.throwIfAborted(); if (error instanceof CompatibleMediaError) throw error; throw new CompatibleMediaError('模型响应读取中断，请核对原任务记录', 'MODEL_CONNECTION_FAILED'); }
    const bytes = Buffer.concat(chunks);
    if (binary) return bytes;
    try { return JSON.parse(bytes.toString('utf8')); } catch { throw new CompatibleMediaError('模型没有返回有效 JSON', 'INVALID_RESPONSE'); }
  }
}
