const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 30 * 1024 * 1024;
const MAX_ERROR_BYTES = 64 * 1024;
const INSUFFICIENT_QUOTA_CODES = new Set(['insufficient_quota', 'insufficient_balance', 'insufficient_user_quota', 'insufficient_account_balance', 'balance_insufficient']);
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
// Pixel dimensions preserve the requested composition. The gateway documents
// width x height, rather than the ToAPIs size/ratio + resolution contract.
const IMAGE_SIZES = {
  '1k': { '1:1': '1024x1024', '16:9': '1536x864', '9:16': '864x1536', '3:4': '768x1024', '4:3': '1024x768', '4:5': '1024x1280', '21:9': '2016x864' },
  '2k': { '1:1': '2048x2048', '16:9': '2048x1152', '9:16': '1152x2048', '3:4': '1536x2048', '4:3': '2048x1536', '4:5': '1632x2040', '21:9': '2688x1152' },
  '4k': { '1:1': '2880x2880', '16:9': '3840x2160', '9:16': '2160x3840', '3:4': '2480x3312', '4:3': '3312x2480', '4:5': '2560x3200', '21:9': '3840x1648' },
};

export class PoryfError extends Error {
  constructor(message, { code = 'PORYF_ERROR', status } = {}) {
    super(message); this.name = 'PoryfError'; this.code = code;
    if (status !== undefined) this.status = status;
  }
}

const inputError = message => new PoryfError(message, { code: 'INVALID_INPUT' });

function safeImageUrl(value, apiKey) {
  if (typeof value !== 'string' || !value.trim() || value.length > 8192 || value.includes(apiKey)) return undefined;
  let url;
  try { url = new URL(value); } catch { return undefined; }
  const host = url.hostname.toLowerCase();
  const octets = /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host.split('.').map(Number) : null;
  const privateIpv4 = octets && (octets[0] === 0 || octets[0] === 10 || octets[0] === 127 || octets[0] >= 224 || (octets[0] === 169 && octets[1] === 254) || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) || (octets[0] === 192 && octets[1] === 168) || (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127));
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || privateIpv4 || /^\[(?:fc|fd|fe[89ab]|::)/i.test(host)) return undefined;
  return url.href;
}

function abortable(promise, context) {
  const { signal, error } = context;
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
 * Synchronous Poryf Images API. Exactly one chargeable POST per generate call.
 * https://docs.token.poryf.com/api/images/gpt-image-2
 * https://docs.token.poryf.com/api/images/overview
 * There is no invented upstream task ID and no asynchronous query endpoint.
 */
export class PoryfImageClient {
  #apiKey; #fetch;
  constructor({ baseUrl = 'https://token.poryf.com/v1', apiKey, model = 'gpt-image-2', fetchImpl = fetch, timeoutMs = 10 * 60_000 } = {}) {
    let base;
    try { base = new URL(baseUrl); } catch { throw inputError('Poryf Base URL 格式无效'); }
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw inputError('Poryf Base URL 必须是 HTTPS 地址');
    if (typeof model !== 'string' || !/^[a-zA-Z0-9._-]{1,100}$/.test(model)) throw inputError('Poryf 模型名称无效');
    if (typeof fetchImpl !== 'function') throw inputError('缺少 HTTP 请求实现');
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw inputError('Poryf 超时时间必须为正数');
    this.baseUrl = base.href.replace(/\/+$/, ''); this.model = model; this.timeoutMs = timeoutMs;
    this.#apiKey = typeof apiKey === 'string' ? apiKey.trim() : ''; this.#fetch = fetchImpl;
  }
  #context(externalSignal) {
    if (!this.#apiKey) throw new PoryfError('请先配置服务端 Poryf API Key', { code: 'NOT_CONFIGURED' });
    const controller = new AbortController(); let timedOut = false;
    const cancelled = () => controller.abort();
    if (externalSignal?.aborted) cancelled();
    else externalSignal?.addEventListener('abort', cancelled, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.timeoutMs); timer.unref?.();
    return {
      signal: controller.signal,
      error: () => {
        const error = new PoryfError(timedOut
          ? 'Poryf 同步生图等待超时；上游可能继续生成和计费，请核对供应商记录后再决定是否重新提交'
          : '已停止本地生图等待；上游可能继续生成和计费，请核对供应商记录', { code: timedOut ? 'TIMEOUT' : 'CANCELLED' });
        error.name = timedOut ? 'TimeoutError' : 'AbortError'; return error;
      },
      close: () => { clearTimeout(timer); externalSignal?.removeEventListener('abort', cancelled); },
    };
  }
  #httpError(status) {
    const descriptions = {
      400: 'Poryf 生图接口拒绝了参数，请检查模型、图片和输出设置',
      401: 'Poryf 鉴权失败，请检查服务端 API Key',
      403: 'Poryf 模型权限不足，请检查账户和分组配置',
      404: 'Poryf 生图接口不存在，请检查 Base URL 和模型',
      413: 'Poryf 拒绝了过大的素材文件',
      429: 'Poryf 请求受限，请核对供应商记录后再决定是否重新提交',
    };
    return new PoryfError(`${descriptions[status] || 'Poryf 上游请求失败'}（HTTP ${status}）；没有自动重新提交`, { code: 'UPSTREAM_HTTP_ERROR', status });
  }
  #quotaFailure(payload, status) {
    // A successful task/result alongside an error is ambiguous; never re-submit.
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !payload.error || typeof payload.error !== 'object' || payload.id || payload.task_id || payload.taskId || (Array.isArray(payload.data) && payload.data.length)) return undefined;
    const code = payload.error.code || payload.error.type;
    if (typeof code !== 'string' || !INSUFFICIENT_QUOTA_CODES.has(code.toLowerCase())) return undefined;
    return new PoryfError('Poryf 明确拒绝生图：账户额度不足，未创建生图任务', { code: 'INSUFFICIENT_QUOTA', ...(status ? { status } : {}) });
  }
  async #readQuotaFailure(response, context) {
    if (![400, 402, 403, 429].includes(response.status) || Number(response.headers?.get('content-length')) > MAX_ERROR_BYTES) {
      try { await abortable(response.body?.cancel(), context); } catch { /* No upstream error text is surfaced. */ }
      return undefined;
    }
    let reader;
    try {
      if (!response.body?.getReader) return undefined;
      reader = response.body.getReader(); let size = 0; const chunks = [];
      while (true) { const part = await abortable(reader.read(), context); if (part.done) break; size += part.value.byteLength; if (size > MAX_ERROR_BYTES) { await reader.cancel(); return undefined; } chunks.push(part.value); }
      return this.#quotaFailure(JSON.parse(Buffer.concat(chunks).toString('utf8')), response.status);
    } catch { if (context.signal.aborted) throw context.error(); return undefined; }
    finally { try { reader?.releaseLock(); } catch { /* Do not expose parsing/reader failures. */ } }
  }
  async #request(path, body, context) {
    if (context.signal.aborted) throw context.error();
    const isJson = typeof body === 'string'; let response;
    try {
      response = await abortable(this.#fetch(this.baseUrl + path, {
        method: 'POST', headers: { Authorization: `Bearer ${this.#apiKey}`, ...(isJson ? { 'Content-Type': 'application/json' } : {}) },
        body, signal: context.signal, redirect: 'error',
      }), context);
    } catch (error) {
      if (context.signal.aborted) throw context.error();
      if (error instanceof PoryfError) throw error;
      // Never propagate a fetch exception or its cause: it may echo credentials.
      throw new PoryfError('无法连接 Poryf；请求可能已经提交，请核对供应商记录。没有自动重新提交', { code: 'NETWORK_ERROR' });
    }
    if (!response.ok) {
      const quotaFailure = await this.#readQuotaFailure(response, context);
      if (context.signal.aborted) throw context.error();
      throw quotaFailure || this.#httpError(response.status);
    }
    try {
      if (!response.body?.getReader) throw new Error('No response body');
      let bytes = 0; const chunks = []; const reader = response.body.getReader();
      try {
        while (true) {
          const part = await abortable(reader.read(), context);
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new Error('Metadata too large'); }
          chunks.push(part.value);
        }
      } finally { reader.releaseLock(); }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Wrong JSON shape');
      return payload;
    } catch {
      if (context.signal.aborted) throw context.error();
      throw new PoryfError('Poryf 返回了无法解析或过大的图片响应；没有自动重新提交，请核对供应商记录', { code: 'INVALID_RESPONSE' });
    }
  }
  async generate({ prompt, referenceFiles = [], ratio = '1:1', resolution = '2k', quality = 'medium', signal, onProgress } = {}) {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32000) throw inputError('生图提示词不能为空，且最多 32000 字');
    if (!Array.isArray(referenceFiles) || referenceFiles.length > 14) throw inputError('本地 Poryf 适配器每次最多支持 14 张参考图片');
    const references = referenceFiles.map(file => {
      if (!file || (!(file.bytes instanceof Uint8Array) && !(file.bytes instanceof ArrayBuffer))) throw inputError('Poryf 参考图必须为文件字节，不能使用 Base64 文本');
      const bytes = file.bytes instanceof ArrayBuffer ? new Uint8Array(file.bytes) : file.bytes;
      if (!bytes.byteLength || bytes.byteLength > MAX_UPLOAD_BYTES) throw inputError('Poryf 参考图片须为非空文件且不超过本地 10 MB 限制');
      const mime = typeof file.mime === 'string' ? file.mime.toLowerCase().split(';')[0].trim() : '';
      if (!IMAGE_MIMES.has(mime)) throw inputError('Poryf 参考图仅接受 JPEG、PNG、WebP、GIF 图片');
      const name = typeof file.name === 'string' ? file.name.replaceAll('\\', '/').split('/').pop().replace(/[\x00-\x1f\x7f]/g, '').slice(0, 250) || 'reference.png' : 'reference.png';
      return { bytes, mime, name };
    });
    const tier = typeof resolution === 'string' ? resolution.toLowerCase() : '';
    if (!Object.hasOwn(IMAGE_SIZES, tier)) throw inputError('图片分辨率需为 1k、2k 或 4k');
    if (typeof ratio !== 'string' || !Object.hasOwn(IMAGE_SIZES[tier], ratio)) throw inputError('Poryf 适配器不支持此图片比例');
    if (!['low', 'medium', 'high'].includes(quality)) throw inputError('Poryf 图片质量需为 low、medium 或 high');
    if (onProgress !== undefined && typeof onProgress !== 'function') throw inputError('进度回调必须为函数');
    const context = this.#context(signal);
    try {
      if (context.signal.aborted) throw context.error();
      if (onProgress) await abortable(Promise.resolve().then(() => onProgress(0, 'Poryf 同步生图提交中，等待完整图片响应')), context);
      const fields = { model: this.model, prompt, n: 1, size: IMAGE_SIZES[tier][ratio], quality, output_format: 'png' };
      let body; let path;
      if (references.length) {
        path = '/images/edits'; body = new FormData();
        for (const [key, value] of Object.entries(fields)) body.append(key, String(value));
        // The Poryf GPT Image page documents the native multipart field `image`.
        // Keep ordered references under that field, without a separate upload.
        for (const file of references) body.append('image', new Blob([file.bytes], { type: file.mime }), file.name);
      } else { path = '/images/generations'; body = JSON.stringify(fields); }
      const payload = await this.#request(path, body, context);
      if (payload.error) throw this.#quotaFailure(payload) || new PoryfError('Poryf 生图失败，请核对供应商记录；没有自动重新提交', { code: 'GENERATION_FAILED' });
      const result = Array.isArray(payload.data) ? payload.data[0] : undefined;
      const imageUrl = safeImageUrl(result?.url, this.#apiKey);
      let imageBytes;
      if (!imageUrl && typeof result?.b64_json === 'string' && result.b64_json.trim()) {
        const encoded = result.b64_json.trim();
        const padding = encoded.indexOf('=');
        const alphabet = padding < 0 ? encoded : encoded.slice(0,padding);
        if (encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || encoded.length%4 || /[^A-Za-z0-9+/]/.test(alphabet) || (padding>=0&&!['=','=='].includes(encoded.slice(padding)))) throw new PoryfError('Poryf 图片编码无效或超过20MB；没有自动重新提交', { code: 'INVALID_RESPONSE' });
        imageBytes = Buffer.from(encoded, 'base64');
        const png = imageBytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
        const jpg = imageBytes[0]===255&&imageBytes[1]===216&&imageBytes[2]===255;
        const webp = imageBytes.toString('ascii',0,4)==='RIFF'&&imageBytes.toString('ascii',8,12)==='WEBP';
        if (!imageBytes.length || imageBytes.length>MAX_IMAGE_BYTES || imageBytes.toString('base64')!==encoded || !(png||jpg||webp)) throw new PoryfError('Poryf 编码结果不是有效图片；没有自动重新提交', { code: 'INVALID_RESPONSE' });
      }
      if (!imageUrl && !imageBytes) {
        throw new PoryfError('Poryf 响应缺少可使用的公开图片 URL；没有自动重新提交，请核对供应商记录', { code: 'INVALID_RESPONSE' });
      }
      if (onProgress) await abortable(Promise.resolve().then(() => onProgress(100, 'Poryf 分镜图片已返回')), context);
      return imageBytes ? { taskId: undefined, imageBytes } : { taskId: undefined, imageUrl };
    } finally { context.close(); }
  }
}
