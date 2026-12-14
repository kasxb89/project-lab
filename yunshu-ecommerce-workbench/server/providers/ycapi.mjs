// YCAPI public contracts: /v1/skills/guide and /v1/logical-models.
// A disconnected submission may still be billable. This client never retries POST.
import { YCAPI_MAX_UPLOAD_BYTES } from '../../shared/ycapi-transport-limits.mjs';
const MAX_JSON_BYTES = 32 * 1024 * 1024;
const MAX_UPLOAD_BYTES = YCAPI_MAX_UPLOAD_BYTES;
const KINDS = new Set(['image', 'video','audio']);
const RESERVED_PARAMS = new Set(['model', 'model_id', 'modality', 'operation', 'lane_id', 'lane_ids', 'pinned_lane_id', 'pinned_lane_ids', 'client_request_id', 'callback_url', 'callback_secret']);
const FAILURES = new Set(['failed', 'cancelled', 'canceled']);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const number = value => (typeof value === 'number' || typeof value === 'string' && value.trim()) && Number.isFinite(Number(value)) ? Number(value) : undefined;
const amount = value => { const n = number(value); return n !== undefined && n >= 0 ? n : undefined; };

// This checks that a quote describes the timed inputs actually compiled by
// the application. It does not invent a supplier's audio/video rate or turn a
// billing quantum into an exact delivered duration.
export function ycapiPriceTimingEvidence({ model, params = {}, priceBasis = {} } = {}) {
  const logicalModel = typeof model === 'string' ? model.replace(/^ycapi-/, '') : '';
  const sourceField = ({ 'kling-avatar': 'audio_total_duration_sec', 'kling-lip-sync': 'video_total_duration_sec', 'aliyun-video-superres': 'video_total_duration_sec' })[logicalModel];
  const timed = [
    ...(Array.isArray(params.videos) && params.videos.length || logicalModel === 'aliyun-video-superres' && params.url ? [['video_total_duration_sec', 'reference_video_sec', 'reference_video_sec_source']] : []),
    ...(Array.isArray(params.audios) && params.audios.length ? [['audio_total_duration_sec', 'reference_audio_sec', 'reference_audio_sec_source']] : []),
  ];
  let mediaDurationVerified = true;
  for (const [field, echo, origin] of timed) {
    const seconds = number(params[field]), reflected = priceBasis[echo] === undefined ? undefined : number(priceBasis[echo]);
    if (!(seconds > 0) || String(priceBasis[origin] || '').toLowerCase() === 'assumed' || priceBasis[echo] !== undefined && (!(reflected > 0) || Math.abs(reflected - seconds) > 1e-6)) mediaDurationVerified = false;
  }
  const sourceDurationSeconds = sourceField ? number(params[sourceField]) : undefined;
  const outputBillingSeconds = number(priceBasis.output_duration_sec);
  const assumedOutput = ['output_duration_sec_source', 'output_duration_source'].some(field => String(priceBasis[field] || '').toLowerCase() === 'assumed');
  // These three tools explicitly derive their output from the input duration.
  // Real quotes round fractional sources differently (e.g. 5.17 -> 5 or 6).
  // Preserve that supplier value; only reject a clearly different time range.
  const outputDurationVerified = !sourceField || sourceDurationSeconds > 0 && outputBillingSeconds > 0 && !assumedOutput && outputBillingSeconds >= Math.floor(sourceDurationSeconds + 1e-6) - 1e-6 && outputBillingSeconds <= Math.ceil(sourceDurationSeconds - 1e-6) + 1e-6;
  return { mediaDurationVerified, outputDurationVerified, ...(sourceField ? { sourceField, sourceDurationSeconds, outputBillingSeconds, outputSecondsMeaning: 'supplier-billing-seconds' } : {}) };
}

export class YcapiError extends Error {
  constructor(message, code = 'YCAPI_REQUEST_FAILED', details = {}) {
    super(message); this.name = 'YcapiError'; this.code = code;
    for (const key of ['status', 'taskId', 'clientRequestId', 'submissionState', 'billing', 'receipt']) if (details[key] !== undefined) this[key] = details[key];
  }
}

/** Only a proven rejection before an upstream task exists can release a
 * billable admission lease. Transport errors and 5xx remain ambiguous. */
export function isExplicitYcapiSubmissionRejection(error) {
  if (!(error instanceof YcapiError) || error.taskId) return false;
  if (error.submissionState === 'not_submitted') return error.code === 'YCAPI_NOT_SUBMITTED';
  return error.submissionState === 'rejected' && error.code === 'YCAPI_REQUEST_FAILED' && Number.isInteger(error.status) && error.status >= 400 && error.status < 500 && error.status !== 408;
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new YcapiError('已停止等待；原任务可能仍在运行', 'YCAPI_WAIT_ABORTED'));
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', aborted); resolve(); };
    const aborted = () => { clearTimeout(timer); signal?.removeEventListener('abort', aborted); reject(new YcapiError('已停止等待；原任务可能仍在运行', 'YCAPI_WAIT_ABORTED')); };
    const timer = setTimeout(done, ms); signal?.addEventListener('abort', aborted, { once: true });
  });
}

export class YcapiClient {
  #apiKey; #fetch;
  constructor({ baseUrl = 'https://ycapi.token6688.com', apiKey, pollMs = 3000, timeoutMs = 60000, maxWaitMs = 2 * 60 * 60 * 1000, fetchImpl = fetch } = {}) {
    let base; try { base = new URL(baseUrl); } catch { throw new YcapiError('YCAPI 接口地址无效', 'INVALID_INPUT'); }
    const loopback = base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
    if ((!loopback && base.protocol !== 'https:') || base.username || base.password || base.search || base.hash) throw new YcapiError('YCAPI 接口须使用 HTTPS', 'INVALID_INPUT');
    if (typeof apiKey !== 'string' || !apiKey.trim() || /[\r\n]/.test(apiKey)) throw new YcapiError('YCAPI 尚未配置有效凭据', 'MODEL_NOT_CONFIGURED');
    if (![pollMs, timeoutMs, maxWaitMs].every(n => Number.isSafeInteger(n) && n > 0) || typeof fetchImpl !== 'function') throw new YcapiError('YCAPI 等待配置无效', 'INVALID_INPUT');
    this.baseUrl = base.href.replace(/\/+$/, ''); this.pollMs = pollMs; this.timeoutMs = timeoutMs; this.maxWaitMs = maxWaitMs;
    this.#apiKey = apiKey.trim(); this.#fetch = fetchImpl;
  }

  #safeText(value, maxLength = 300) {
    return typeof value === 'string' && value.length <= maxLength && !value.includes(this.#apiKey) && !value.includes(encodeURIComponent(this.#apiKey)) && !/[\u0000-\u001f]/.test(value) ? value : undefined;
  }
  #copy(value, depth = 0) {
    if (depth > 10) return undefined;
    if (typeof value === 'string') return this.#safeText(value, 4000);
    if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value;
    if (Array.isArray(value)) return value.slice(0, 1000).map(v => this.#copy(v, depth + 1));
    if (!isObject(value)) return undefined;
    return Object.fromEntries(Object.entries(value).slice(0, 1000).filter(([key]) => !/^(?:authorization|api[_-]?key|token|access_token|secret|headers|request|request_body|prompt|negative_prompt|callback_secret|__proto__|constructor|prototype)$/i.test(key)).map(([key, v]) => [key, this.#copy(v, depth + 1)]).filter(([, v]) => v !== undefined));
  }
  #taskId(value) {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(value) || value.includes(this.#apiKey)) throw new YcapiError('YCAPI 未返回有效任务 ID；请凭请求编号核对原任务，不要重新生成', 'YCAPI_SUBMISSION_UNKNOWN', { submissionState: 'unknown' });
    return value;
  }
  #lane(value) {
    if (!this.#safeText(value, 500) || !/^[^\s@]+@[^\s:]+:[^\s]+$/.test(value)) throw new YcapiError('须提供报价所选的完整 YCAPI 渠道标识', 'YCAPI_LANE_REQUIRED');
    return value;
  }
  #params(params) {
    if (!isObject(params) || Object.keys(params).some(key => RESERVED_PARAMS.has(key))) throw new YcapiError('YCAPI 模型参数无效或包含受保护的提交字段', 'INVALID_INPUT');
    let json; try { json = JSON.stringify(params); } catch { throw new YcapiError('YCAPI 模型参数不可序列化', 'INVALID_INPUT'); }
    if (json.length > 8 * 1024 * 1024) throw new YcapiError('请先上传参考素材再提交公开链接', 'INVALID_INPUT');
    return JSON.parse(json);
  }
  #model(model) {
    if (!this.#safeText(model, 200) || !/^[a-zA-Z0-9._/-]+$/.test(model)) throw new YcapiError('YCAPI 模型标识无效', 'INVALID_INPUT');
    return model;
  }
  #url(value) {
    if (typeof value !== 'string' || value.length > 16384 || value.includes(this.#apiKey) || value.includes(encodeURIComponent(this.#apiKey))) return undefined;
    let url; try { url = new URL(value); } catch { return undefined; }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return undefined;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1' || host === '::' || /^(?:f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:|::ffff:)/i.test(host) || /^(?:0|10|127)\./.test(host) || /^169\.254\./.test(host) || /^192\.168\./.test(host) || /^172\.(?:1[6-9]|2\d|3[01])\./.test(host)) return undefined;
    return url.href;
  }
  // MJ's native image surface uses an attachment envelope. Its quote endpoint
  // additionally needs the real reference count; `images` alone is ignored.
  // Keep the application's approved/canonical params unchanged on both paths.
  #imageTransport(model, params) {
    if (model !== 'mj_imagine' || params.mode !== 'multi-reference') return { params };
    if (['attachments', 'image_count', 'reference_images'].some(key => Object.hasOwn(params, key))) throw new YcapiError('MJ 参考图片须通过素材上传传递', 'INVALID_INPUT');
    const { images, count, ...native } = params;
    if (count !== undefined) native.n = count;
    if (images === undefined) {
      if (params.mode === 'multi-reference') throw new YcapiError('MJ 多图融合需要 2–4 张不同的图片', 'INVALID_INPUT');
      return { params: native };
    }
    if (!Array.isArray(images)) throw new YcapiError('MJ 参考图片格式无效', 'INVALID_INPUT');
    const attachments = [];
    for (const value of images) {
      const url = this.#url(typeof value === 'string' ? value.trim() : value);
      if (!url) throw new YcapiError('MJ 参考图片须为已上传的公开 HTTPS 地址', 'INVALID_INPUT');
      if (!attachments.includes(url)) attachments.push(url);
    }
    if (attachments.length > 4 || params.mode === 'multi-reference' && attachments.length < 2) throw new YcapiError('MJ 多图融合需要 2–4 张不同的图片', 'INVALID_INPUT');
    return { params: native, ...(attachments.length ? { attachments } : {}) };
  }
  async #request(path, { method = 'GET', body, signal, submission = false, taskResponse = false } = {}) {
    if (signal?.aborted) throw new YcapiError(submission ? '提交前已取消' : '已停止等待；原任务可能仍在运行', submission ? 'YCAPI_NOT_SUBMITTED' : 'YCAPI_WAIT_ABORTED', { submissionState: submission ? 'not_submitted' : undefined });
    const combined = AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)].filter(Boolean));
    const headers = { Authorization: `Bearer ${this.#apiKey}`, ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}) };
    let response;
    try { response = await this.#fetch(this.baseUrl + path, { method, headers, body, signal: combined, redirect: 'error' }); }
    catch { throw new YcapiError(submission ? 'YCAPI 提交结果未知；请凭请求编号恢复原任务，未自动重发' : 'YCAPI 连接中断或超时；可继续查询原任务', submission ? 'YCAPI_SUBMISSION_UNKNOWN' : signal?.aborted ? 'YCAPI_WAIT_ABORTED' : 'YCAPI_CONNECTION_FAILED', { submissionState: submission ? 'unknown' : undefined }); }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const unknown = submission && (response.status >= 500 || response.status === 408);
      throw new YcapiError(unknown ? 'YCAPI 提交结果未知；请核对原任务，未自动重发' : `YCAPI 请求失败（HTTP ${response.status}）`, unknown ? 'YCAPI_SUBMISSION_UNKNOWN' : 'YCAPI_REQUEST_FAILED', { status: response.status, submissionState: submission ? unknown ? 'unknown' : 'rejected' : undefined });
    }
    if (!response.body || Number(response.headers.get('content-length')) > MAX_JSON_BYTES) { await response.body?.cancel().catch(() => {}); throw new YcapiError('YCAPI 响应为空或超过安全上限', submission ? 'YCAPI_SUBMISSION_UNKNOWN' : 'YCAPI_INVALID_RESPONSE', { submissionState: submission ? 'unknown' : undefined }); }
    const chunks = []; let length = 0;
    try { for await (const chunk of response.body) { combined.throwIfAborted(); length += chunk.length; if (length > MAX_JSON_BYTES) throw new Error('limit'); chunks.push(chunk); } }
    catch { await response.body.cancel().catch(() => {}); throw new YcapiError('YCAPI 响应读取中断；请继续查询原任务', submission ? 'YCAPI_SUBMISSION_UNKNOWN' : signal?.aborted ? 'YCAPI_WAIT_ABORTED' : 'YCAPI_CONNECTION_FAILED', { submissionState: submission ? 'unknown' : undefined }); }
    let data; try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new YcapiError('YCAPI 响应格式无效；请核对原任务', submission ? 'YCAPI_SUBMISSION_UNKNOWN' : 'YCAPI_INVALID_RESPONSE', { submissionState: submission ? 'unknown' : undefined }); }
    if (!isObject(data)) throw new YcapiError('YCAPI 响应格式无效', submission ? 'YCAPI_SUBMISSION_UNKNOWN' : 'YCAPI_INVALID_RESPONSE', { submissionState: submission ? 'unknown' : undefined });
    const taskSnapshot = taskResponse && typeof data.status === 'string' || submission && typeof (data.task_id ?? data.id) === 'string';
    if ((data.error || data.success === false) && !taskSnapshot) throw new YcapiError('YCAPI 返回请求错误；请核对原任务与参数', submission ? 'YCAPI_SUBMISSION_UNKNOWN' : 'YCAPI_REQUEST_FAILED', { submissionState: submission ? 'unknown' : undefined });
    return { data, idempotentReplay: response.headers.get('x-idempotent-replay') === 'true' };
  }

  async estimate({ model, params, pinnedLaneId, signal } = {}) {
    model = this.#model(model); params = this.#params(params);
    const transport = this.#imageTransport(model, params);
    const quoteParams = { ...transport.params, ...(transport.attachments ? { attachments: transport.attachments, image_count: transport.attachments.length } : {}) };
    const body = { model, params: quoteParams, include_all_channels: true, ...(pinnedLaneId ? { pinned_lane_id: this.#lane(pinnedLaneId) } : {}) };
    const { data } = await this.#request('/v1/pricing-estimate', { method: 'POST', body: JSON.stringify(body), signal });
    const raw = isObject(data.data) ? data.data : data;
    const channels = Array.isArray(raw.channels) ? raw.channels : [];
    const head = channels.find(channel => channel.is_delivery_head === true);
    const laneId = this.#lane(head?.lane);
    if (pinnedLaneId && laneId !== pinnedLaneId) throw new YcapiError('YCAPI 报价未使用固定渠道；请刷新报价', 'YCAPI_LANE_MISMATCH');
    const effectiveTotalRmb = amount(raw.effective_total_rmb);
    const requiredFreezeRmb = amount(raw.required_freeze_rmb)??(raw.modality==='chat'?effectiveTotalRmb:undefined);
    if (effectiveTotalRmb === undefined || requiredFreezeRmb === undefined) throw new YcapiError('YCAPI 未提供可核对的人民币报价与预占金额', 'YCAPI_PRICE_UNVERIFIED');
    const billingMode = raw.billing_mode ?? head?.billing_mode;
    if (!['fixed_amount', 'token_metered'].includes(billingMode)) throw new YcapiError('YCAPI 未提供明确计费模式', 'YCAPI_PRICE_UNVERIFIED');
    const paramAdjustments = this.#copy(raw.param_adjustments ?? []);
    const requiresConfirmation = Array.isArray(paramAdjustments) ? paramAdjustments.length > 0 : isObject(paramAdjustments) ? Object.keys(paramAdjustments).length > 0 : Boolean(paramAdjustments);
    const effectiveParams = isObject(raw.applied_params) ? this.#copy(raw.applied_params) : isObject(raw.effective_params) ? this.#copy(raw.effective_params) : requiresConfirmation ? null : structuredClone(params);
    const priceBasis = this.#copy(raw.price_basis ?? head?.price_basis ?? {});
    const { mediaDurationVerified } = ycapiPriceTimingEvidence({ model, params, priceBasis });
    return { model, laneId, effectiveTotalRmb, requiredFreezeRmb, billingMode, priceBasis, paramAdjustments, requestedParams: structuredClone(params), effectiveParams, requiresConfirmation, mediaDurationVerified, channels: this.#copy(channels), supportsN: head?.supports_n === true, maxEffectiveTotalRmb: amount(raw.max_effective_total_rmb) };
  }
  async currentRates({model,signal}={}){
    model=this.#model(model);
    const {data}=await this.#request('/v1/skills/models/'+encodeURIComponent(model)+'/pricing?status=active',{signal});
    return this.#copy(data.data??data);
  }

  #billing(data) {
    const raw = isObject(data.billing) ? data.billing : isObject(data.result?.billing) ? data.result.billing : {};
    const result = this.#copy(raw);
    // CREDIT and micro-USD remain in their original units. Only an explicit CNY field is CNY.
    for (const key of ['actual_cost_rmb', 'actual_cost_credits', 'actual_cost_micro_usd']) {
      const val = amount(raw[key] ?? data[key]); if (val !== undefined) result[key] = val;
    }
    if (result.actual_cost_rmb !== undefined) { result.actualCostRmb = result.actual_cost_rmb; result.cnyVerified = true; }
    else result.cnyVerified = false;
    return result;
  }
  #snapshot(data, taskId) {
    const candidate = typeof data.status === 'string' ? data.status.toLowerCase() : '';
    const status = ['pending', 'queued', 'processing', 'running', 'completed', 'failed', 'cancelled', 'canceled'].includes(candidate) ? candidate : 'unknown';
    const metadata = {};
    for (const key of ['model', 'model_id', 'lane', 'lane_id', 'vendor', 'created_at', 'updated_at', 'completed_at', 'cdn_pending', 'usage', 'actual_metadata', 'metadata']) { const value = this.#copy(data[key]); if (value !== undefined) metadata[key] = value; }
    const isFinal = data.is_final === true;
    return { taskId, status, isFinal, billing: this.#billing(data), metadata };
  }
  #outputs(data, kind) {
    const output = []; const seen = new Set();
    const append = item => {
      if (typeof item === 'string') item = { url: item };
      if (!isObject(item)) return;
      const url = this.#url(item.url ?? item.output_url ?? item.result_url);
      if (!url || seen.has(url)) return;
      seen.add(url); const result = { url };
      const mime = this.#safeText(item.mime ?? item.mime_type ?? item.content_type, 100); if (mime?.startsWith(`${kind}/`)) result.mime = mime;
      for (const key of ['width', 'height', 'duration', 'duration_sec', 'size', 'index', 'seed']) { const value = number(item[key]); if (value !== undefined) result[key] = value; }
      const metadata = this.#copy(item.metadata ?? item.actual_metadata); if (metadata !== undefined) result.metadata = metadata;
      output.push(result);
    };
    // Prefer arrays: the scalar URL commonly repeats only their first artifact.
    for (const list of [data.outputs, data.result?.outputs, data.result?.[`${kind}s`], data[`${kind}s`], data.output_urls, data.result_urls]) {
      if (Array.isArray(list)) list.forEach(append);
      if (output.length) return output;
    }
    for (const item of [data.output_url, data.result_url, data.result?.output_url, data.result?.result_url,...(kind==='audio'?[data.audio_url,data.result?.audio_url]:[])]) { append(item); if (output.length) break; }
    return output;
  }
  async #notify(callback, args, receipt, clientRequestId) {
    if (!callback) return;
    try { await callback(...args); } catch { throw new YcapiError('原任务已受理，但本地任务记录更新失败；请恢复查询原任务', 'YCAPI_RECEIPT_CALLBACK_FAILED', { taskId: receipt.taskId, clientRequestId, submissionState: 'accepted', billing: receipt.billing, receipt }); }
  }

  async generate({ model, kind, params, laneId, clientRequestId, operation, signal, onSubmitted, onProgress, onReceipt } = {}) {
    model = this.#model(model); params = this.#params(params); laneId = this.#lane(laneId);
    if (!KINDS.has(kind) || !this.#safeText(clientRequestId, 128) || !clientRequestId || operation !== undefined && !['generate', 'edit'].includes(operation)) throw new YcapiError('YCAPI 生成类型或请求编号无效', 'INVALID_INPUT', { submissionState: 'not_submitted' });
    const path = kind === 'video' ? '/v1/videos/generations':'/api/v1/model-runtime/invoke';
    const transport = kind === 'image' ? this.#imageTransport(model, params) : { params };
    const body = kind !== 'video' ? { model_id: model, modality: kind, operation: kind==='audio'?'speech':operation ?? (/image-to-image|image-edit/.test(params.mode ?? '') ? 'edit' : 'generate'), params: transport.params, ...(transport.attachments ? { attachments: transport.attachments } : {}), lane_id: laneId, client_request_id: clientRequestId } : { ...params, model, lane_id: laneId, client_request_id: clientRequestId };
    let created;
    try { created = await this.#request(path, { method: 'POST', body: JSON.stringify(body), signal, submission: true }); }
    catch (error) { if (error instanceof YcapiError) error.clientRequestId = clientRequestId; throw error; }
    let taskId; try { taskId = this.#taskId(created.data.task_id ?? created.data.id); } catch (error) { error.clientRequestId = clientRequestId; throw error; }
    const receipt = this.#snapshot(created.data, taskId);
    await this.#notify(onSubmitted, [taskId, { clientRequestId, kind, model, laneId, status: receipt.status, idempotentReplay: created.idempotentReplay }], receipt, clientRequestId);
    await this.#notify(onReceipt, [receipt], receipt, clientRequestId);
    try { return await this.waitForTask({ taskId, kind, signal, onProgress, onReceipt, initialReceipt: receipt }); }
    catch (error) { if (error instanceof YcapiError) error.clientRequestId = clientRequestId; throw error; }
  }

  async waitForTask({ taskId, kind, signal, onProgress, onReceipt, initialReceipt } = {}) {
    taskId = this.#taskId(taskId);
    if (!KINDS.has(kind)) throw new YcapiError('YCAPI 任务类型无效', 'INVALID_INPUT');
    const path = kind === 'video'?'/v1/tasks/':'/api/v1/model-runtime/tasks/';
    const started = Date.now(); let receipt = initialReceipt ?? { taskId, status: 'unknown', isFinal: false, billing: {}, metadata: {} };
    const waitSignal = AbortSignal.any([signal, AbortSignal.timeout(this.maxWaitMs)].filter(Boolean));
    try {
      while (true) {
        if (Date.now() - started >= this.maxWaitMs) throw new YcapiError('已达到本次等待时限；原任务仍可继续查询，请勿重新生成', 'YCAPI_WAIT_TIMEOUT');
        const { data } = await this.#request(path + encodeURIComponent(taskId), { signal: waitSignal, taskResponse: true });
        const returnedId = data.task_id ?? data.id;
        if (returnedId !== undefined && this.#taskId(returnedId) !== taskId) throw new YcapiError('YCAPI 返回了其他任务；请继续核对原任务', 'YCAPI_TASK_MISMATCH');
        const snapshot = this.#snapshot(data, taskId);
        const billing = { ...receipt.billing, ...snapshot.billing };
        billing.cnyVerified = billing.actual_cost_rmb !== undefined;
        receipt = { ...snapshot, billing, metadata: { ...receipt.metadata, ...snapshot.metadata } };
        await this.#notify(onReceipt, [receipt], receipt);
        const reported = data.progress_available === false ? null : number(data.progress);
        const progress = receipt.isFinal && receipt.status === 'completed' ? 100 : reported !== undefined && reported >= 0 && reported <= 100 ? reported : null;
        await this.#notify(onProgress, [progress, receipt.status === 'completed' && !receipt.isFinal ? '结果处理中' : receipt.status, { taskId, status: receipt.status }], receipt);
        if (receipt.isFinal) {
          if (FAILURES.has(receipt.status)) throw new YcapiError(receipt.status.startsWith('cancel') ? 'YCAPI 原任务已取消' : 'YCAPI 原任务生成失败', receipt.status.startsWith('cancel') ? 'YCAPI_TASK_CANCELLED' : 'YCAPI_TASK_FAILED');
          if (receipt.status !== 'completed') throw new YcapiError('YCAPI 终态不明确；请核对原任务', 'YCAPI_INVALID_RESPONSE');
          const outputs = this.#outputs(data, kind);
          if (!outputs.length) throw new YcapiError('YCAPI 任务已结束但未返回可保存的公开 HTTPS 产物', 'YCAPI_OUTPUT_UNAVAILABLE');
          return { taskId, outputs, billing: receipt.billing, metadata: receipt.metadata };
        }
        await delay(Math.min(this.pollMs, Math.max(1, this.maxWaitMs - (Date.now() - started))), waitSignal);
      }
    } catch (error) {
      const safe = error instanceof YcapiError ? error : new YcapiError('查询原任务中断；请继续恢复查询，不要重新生成', 'YCAPI_CONNECTION_FAILED');
      if (!signal?.aborted && waitSignal.aborted) { safe.code = 'YCAPI_WAIT_TIMEOUT'; safe.message = '已达到本次等待时限；原任务仍可继续查询，请勿重新生成'; }
      Object.assign(safe, { taskId, submissionState: 'accepted', billing: receipt.billing, receipt }); throw safe;
    }
  }

  async upload({ file, kind, signal } = {}) {
    const bytes = file?.bytes;
    if (!['image', 'video', 'audio'].includes(kind) || !(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > MAX_UPLOAD_BYTES || typeof file.mime !== 'string' || !file.mime.startsWith(`${kind}/`) || !/^[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+$/.test(file.mime)) throw new YcapiError('YCAPI 上传需有效的图片、视频或音频，单文件不超过 50 MiB', 'INVALID_INPUT');
    const name = typeof file.name === 'string' ? file.name.split(/[\\/]/).pop().replace(/[\u0000-\u001f"]/g, '').slice(0, 160) : '';
    const form = new FormData(); form.append('file', new Blob([bytes], { type: file.mime }), name || `reference.${file.mime.split('/')[1]}`);
    const { data } = await this.#request('/v1/files', { method: 'POST', body: form, signal });
    const url = this.#url(data.url ?? data.data?.url);
    if (!url) throw new YcapiError('YCAPI 未返回可用的公开 HTTPS 素材地址；请重新上传', 'YCAPI_UPLOAD_UNAVAILABLE');
    return { url, mime: file.mime, bytes: bytes.byteLength, name: name || undefined };
  }
}
