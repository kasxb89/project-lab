import { setTimeout as delay } from 'node:timers/promises';
import { h3GenerationDurationLimit } from '../../shared/video-duration-limits.mjs';

const SUCCEEDED = new Set(['success', 'succeeded', 'completed', 'done']);
const FAILED = new Set(['failed', 'fail', 'cancelled', 'canceled', 'expired', 'error']);
const IN_PROGRESS = new Set(['queued', 'queue', 'pending', 'processing', 'running', 'preparing', 'submitted', 'created', 'waiting', 'initializing']);
const RATIOS = new Set(['16:9', '9:16', '4:3', '3:4', '1:1', '21:9']);
const MAX_JSON_BYTES = 64 * 1024 * 1024;
const MAX_ERROR_BYTES = 64 * 1024;
const REJECTION_HTTP_STATUSES = new Set([400, 401, 402, 403, 404, 405, 413, 415, 422, 429]);
const UNCERTAIN_ERROR = /timeout|timed.?out|connection|network|internal|gateway|duplicate|already[ _-]?(?:submitted|accepted|created|exists?)|unknown|uncertain|超时|断开|网络|重复|已(?:接收|提交|创建)|不确定|未知/i;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** A typed rejection is emitted only by a chargeable creation response. */
export class MetasoSubmissionRejectedError extends Error {
  constructor(message, { httpStatus } = {}) {
    super(message); this.name = 'MetasoSubmissionRejectedError';
    this.code = 'UPSTREAM_REQUEST_REJECTED'; this.submissionState = 'rejected';
    this.httpStatus = httpStatus;
  }
}
export const isExplicitMetasoSubmissionRejection = error => error instanceof MetasoSubmissionRejectedError
  && error.code === 'UPSTREAM_REQUEST_REJECTED' && error.submissionState === 'rejected'
  && REJECTION_HTTP_STATUSES.has(error.httpStatus) && !error.taskId;

// Inspect evidence without ever retaining or exposing the response body.
function acceptedEvidence(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 12) return depth > 12;
  return Object.entries(value).some(([key, item]) => {
    const normalized = key.replace(/[_-]/g, '').toLowerCase();
    if (['id', 'taskid', 'videoid', 'generationid', 'jobid'].includes(normalized) && item != null && String(item).trim()) return true;
    if (['task', 'job', 'result', 'output'].includes(normalized) && item != null) return true;
    if (['url', 'videourl', 'downloadurl', 'outputurl'].includes(normalized) && typeof item === 'string' && item.trim()) return true;
    if (['success', 'accepted', 'submitted', 'created'].includes(normalized) && item != null && ![false, 0, '', 'false', '0'].includes(item)) return true;
    if (['status', 'state'].includes(normalized) && typeof item === 'string' && (SUCCEEDED.has(item.trim().toLowerCase()) || IN_PROGRESS.has(item.trim().toLowerCase()) || ['accepted', 'ok'].includes(item.trim().toLowerCase()))) return true;
    if (['statuscode', 'code'].includes(normalized) && [0, '0', 200, '200', 'success', 'ok'].includes(item)) return true;
    return typeof item === 'object' && acceptedEvidence(item, depth + 1);
  });
}
function errorFields(payload) {
  if (!object(payload)) return undefined;
  const base = payload.base_resp;
  if (object(base) && Number.isFinite(Number(base.status_code)) && Number(base.status_code) !== 0) return [base.status_msg, base.status_code];
  const error = payload.error;
  if (typeof error === 'string' && error.trim()) return [error];
  if (object(error) && [error.message, error.code, error.type].some(value => typeof value === 'string' && value.trim() || typeof value === 'number' && value !== 0)) return [error.message, error.code, error.type, error.param];
  if (typeof payload.detail === 'string' && payload.detail.trim()) return [payload.detail];
  if (Array.isArray(payload.detail) && payload.detail.length && payload.detail.every(item => object(item) && typeof item.msg === 'string' && Array.isArray(item.loc))) return payload.detail.flatMap(item => [item.msg, ...item.loc]);
  if ((typeof payload.code === 'string' && payload.code.trim() || typeof payload.code === 'number' && payload.code !== 0 || typeof payload.error_code === 'string' && payload.error_code.trim()) && typeof payload.message === 'string' && payload.message.trim()) return [payload.message, payload.code, payload.error_code];
  return undefined;
}
function rejectionSummary(fields, httpStatus) {
  const hint = fields.filter(item => typeof item === 'string').join(' ');
  // Known categories and parameter names are translated into fixed labels.
  // No free-form upstream message, prompt, credential, or URL is returned.
  const categories = [
    [/resolution|分辨率/i, '视频分辨率'], [/duration|时长/i, '视频时长'],
    [/ratio|aspect|比例/i, '画面比例'], [/image|图片/i, '图片参考'],
    [/video|视频/i, '视频参考'], [/audio|声音|音频/i, '音频参考'],
    [/role|角色/i, '参考素材角色'], [/model|模型/i, '模型名称'],
    [/prompt|text|提示词/i, '提示词'], [/content|素材/i, '生成内容'],
  ].filter(([pattern]) => pattern.test(hint)).map(([, label]) => label);
  let advice = categories.length ? `请检查${[...new Set(categories)].slice(0, 3).join('、')}。` : '请检查生成参数与素材要求。';
  if ([401, 403].includes(httpStatus) || /auth|permission|api.?key|unauthorized|forbidden|鉴权|权限/i.test(hint)) advice = '请检查接口密钥及模型权限。';
  else if (httpStatus === 402 || /quota|balance|credit|余额|额度/i.test(hint)) advice = '请检查服务商余额与额度。';
  else if (httpStatus === 429 || /rate.?limit|too many|限流/i.test(hint)) advice = '请求被限流，请稍后手动重试。';
  else if (httpStatus === 413) advice = '参考素材或请求过大，请压缩或减少素材。';
  return advice;
}
async function readErrorPayload(response) {
  const length = Number(response.headers?.get?.('content-length'));
  if (length > MAX_ERROR_BYTES || !response.body?.getReader) return undefined;
  const reader = response.body.getReader(); const chunks = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > MAX_ERROR_BYTES) { await reader.cancel().catch(() => {}); return undefined; }
      chunks.push(value);
    }
    const payload = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
    return object(payload) ? payload : undefined;
  } catch { return undefined; }
  finally { reader.releaseLock(); }
}

/** MiniMax H3 gateway client. Never retries a chargeable task creation request. */
export class MetasoVideoClient {
  constructor({ baseUrl = 'https://metaso.cn/api/minimax', apiKey, model = 'MiniMax-H3', fetchImpl = fetch, pollMs = 10_000, timeoutMs = 30 * 60_000 } = {}) {
    if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('尚未配置秘塔视频接口密钥。');
    let parsed;
    try { parsed = new URL(baseUrl); } catch { throw new Error('秘塔视频接口地址无效。'); }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('秘塔视频接口地址无效。');
    if (typeof fetchImpl !== 'function') throw new Error('视频接口请求函数无效。');
    if (!Number.isFinite(pollMs) || pollMs < 0 || !Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('视频接口轮询配置无效。');
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey.trim();
    this.model = model;
    this.fetchImpl = fetchImpl;
    this.pollMs = pollMs;
    this.timeoutMs = timeoutMs;
  }

  safeMessage(value) {
    if (typeof value !== 'string') return '';
    return value.split(this.apiKey).join('[已隐藏]')
      .replace(/Bearer\s+[^\s,;"'<>]+/gi, 'Bearer [已隐藏]')
      .replace(/\b(?:mk|sk)-[a-z0-9_-]+/gi, '[已隐藏]')
      .replace(/data:[^\s"'<>]+/gi, '[媒体数据已隐藏]')
      .replace(/https?:\/\/[^\s"'<>]+/gi, '[网址已隐藏]')
      .replace(/[\r\n\t]/g, ' ').slice(0, 240);
  }

  async bounded(signal, work) {
    const controller = new AbortController();
    let timedOut = false;
    const forwardAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', forwardAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.timeoutMs);
    let rejectAbort;
    const aborted = new Promise((_, reject) => { rejectAbort = reject; });
    const abort = () => {
      const message = timedOut
        ? '秘塔视频接口等待超时。已提交的上游任务可能继续执行和计费，请核对任务状态后再决定是否重新提交。'
        : '已停止本地视频任务等待。已提交的上游任务可能继续执行和计费。';
      rejectAbort(new DOMException(message, timedOut ? 'TimeoutError' : 'AbortError'));
    };
    controller.signal.addEventListener('abort', abort, { once: true });
    try {
      if (controller.signal.aborted) abort();
      return await Promise.race([aborted, Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return work(controller.signal);
      })]);
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', abort);
      signal?.removeEventListener('abort', forwardAbort);
    }
  }

  async request(path, { method = 'GET', body, signal } = {}) {
    signal?.throwIfAborted();
    const headers = { Authorization: `Bearer ${this.apiKey}` };
    if (typeof body === 'string') headers['Content-Type'] = 'application/json';
    let response;
    try { response = await this.fetchImpl(this.baseUrl + path, { method, headers, body, signal }); }
    catch (error) {
      if (signal?.aborted) throw error;
      // Fetch exceptions and response bodies can contain credentials or prompts.
      throw new Error('秘塔视频接口连接失败，请检查网络与接口配置。');
    }
    signal?.throwIfAborted();
    if (!response.ok) {
      const payload = await readErrorPayload(response);
      signal?.throwIfAborted();
      const fields = errorFields(payload);
      if (method === 'POST' && path === '/v2/video_generation' && REJECTION_HTTP_STATUSES.has(response.status)
        && fields && !acceptedEvidence(payload) && !fields.some(value => typeof value === 'string' && UNCERTAIN_ERROR.test(value))) {
        throw new MetasoSubmissionRejectedError(`秘塔未创建视频任务，已明确拒绝本次请求（HTTP ${response.status}）。${rejectionSummary(fields, response.status)}修正后可手动重新生成。`, { httpStatus: response.status });
      }
      throw new Error(`秘塔视频接口请求失败（HTTP ${response.status}）。`);
    }
    let result;
    try { result = await response.json(); } catch { throw new Error('秘塔视频接口返回了无法解析的数据。'); }
    signal?.throwIfAborted();
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('秘塔视频接口返回格式不正确。');
    if (result.base_resp?.status_code != null && Number(result.base_resp.status_code) !== 0) {
      const number = Number(result.base_resp.status_code);
      const code = Number.isSafeInteger(number) ? String(number) : '未知错误';
      const message = this.safeMessage(result.base_resp.status_msg);
      throw new Error(`秘塔视频接口拒绝请求（${code}）${message ? `：${message}` : '。'}`);
    }
    return result;
  }

  async upload({ bytes, mime = 'application/octet-stream', name = 'reference.mp4', signal } = {}) {
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error('上传视频素材不能为空。');
    return this.bounded(signal, async requestSignal => {
      const form = new FormData();
      form.append('purpose', 'video_generation_input');
      form.append('file', new Blob([bytes], { type: mime }), name);
      const result = await this.request('/v1/files/upload', { method: 'POST', body: form, signal: requestSignal });
      const file = result.file;
      if (file?.file_id != null && String(file.file_id).trim()) return `mm_file://${file.file_id}`;
      if (typeof file?.download_url === 'string') {
        try { if (['https:', 'http:'].includes(new URL(file.download_url).protocol)) return file.download_url; } catch { /* Invalid upload response. */ }
      }
      throw new Error('秘塔素材上传未返回有效的文件引用。');
    });
  }

  validateGeneration({ content, resolution, duration, ratio }) {
    const normalized = typeof resolution === 'string' ? resolution.toLowerCase() : '';
    if (!['480p', '768p', '1080p', '2k'].includes(normalized)) throw new Error('视频分辨率需为 480p、768P、1080p 或 2K。');
    const maximum = h3GenerationDurationLimit(normalized).max;
    if (!Number.isInteger(duration) || duration < 4 || duration > maximum) throw new Error(`${resolution} 视频时长需为 4–${maximum} 秒的整数。`);
    if (ratio != null && ratio !== 'adaptive' && !RATIOS.has(ratio)) throw new Error('视频画面比例不支持。');
    if (!Array.isArray(content) || !content.length) throw new Error('视频生成内容不能为空。');
    const counts = { image_url: 0, video_url: 0, audio_url: 0 };
    const media = [];
    let hasText = false;
    for (const item of content) {
      if (!item || typeof item !== 'object') throw new Error('视频素材格式不正确。');
      if (item.type === 'text') {
        if (typeof item.text !== 'string' || !item.text.trim()) throw new Error('视频提示词不能为空。');
        hasText = true;
      } else if (Object.hasOwn(counts, item.type)) {
        counts[item.type]++;
        const url = item[item.type]?.url;
        if (typeof url !== 'string' || !/^(https?:\/\/|mm_file:\/\/|data:)/i.test(url)) throw new Error('视频素材需使用公网网址、上传文件引用或 Base64 数据。');
        media.push(item);
      } else throw new Error('视频生成内容类型不支持。');
    }
    if (!hasText) throw new Error('视频生成至少需要一条非空文字提示词。');
    if (counts.image_url > 9 || counts.video_url > 3 || counts.audio_url > 3) throw new Error('最多可使用 9 张图片、3 段视频与 3 段音频参考。');
    if (counts.audio_url && !counts.image_url && !counts.video_url) throw new Error('声音参考需要同时提供图片或视频参考。');
    for (const item of media) {
      if (item.type === 'video_url' && item.role !== 'reference_video') throw new Error('视频参考素材必须声明 reference_video 角色。');
      if (item.type === 'audio_url' && item.role !== 'reference_audio') throw new Error('音频参考素材必须声明 reference_audio 角色。');
      if (item.type === 'image_url' && item.role !== undefined && !['reference_image', 'first_frame', 'last_frame'].includes(item.role)) throw new Error('图片角色需为 reference_image、first_frame 或 last_frame。');
    }
    const frameMode = media.some(item => ['first_frame', 'last_frame'].includes(item.role));
    if (frameMode && media.some(item => !['first_frame', 'last_frame'].includes(item.role))) throw new Error('首尾帧模式不能与图片、视频或音频参考模式混用。');
    if (['first_frame', 'last_frame'].some(role => media.filter(item => item.role === role).length > 1)) throw new Error('首帧和尾帧各只能提供一张图片。');
  }

  checkedTaskId(taskId) {
    if (typeof taskId !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(taskId)) {
      throw new Error('秘塔视频任务 ID 无效，请核对原任务记录；不会重新创建任务。');
    }
    return taskId;
  }

  /** Recover an existing billed task using query requests only. */
  async waitForTask({ taskId, signal, onProgress = async () => {} } = {}) {
    this.checkedTaskId(taskId);
    return this.bounded(signal, requestSignal => this.pollTask({ taskId, signal: requestSignal, onProgress }));
  }

  async pollTask({ taskId, signal, onProgress }) {
    let polls = 0;
    while (true) {
      signal.throwIfAborted();
      const result = await this.request(`/v2/query/video_generation/${encodeURIComponent(taskId)}`, { signal });
      const task = result.task;
      if (!task || typeof task !== 'object' || Array.isArray(task)) throw new Error('秘塔视频查询未返回有效任务状态。');
      const status = String(task.status || '').trim().toLowerCase();
      if (FAILED.has(status)) {
        const message = this.safeMessage(task.error?.message || task.error);
        throw new Error(`上游视频任务失败${message ? `：${message}` : '，请核对上游任务记录。'}`);
      }
      if (SUCCEEDED.has(status)) {
        const videoUrl = task.content?.url;
        if (typeof videoUrl !== 'string' || !videoUrl.trim()) throw new Error('上游视频任务已完成但没有结果网址，请先核对任务记录。');
        try { if (!['https:', 'http:'].includes(new URL(videoUrl).protocol)) throw new Error(); }
        catch { throw new Error('上游视频任务返回了无效的结果网址。'); }
        await onProgress(100, '上游视频生成完成');
        return { taskId, videoUrl, task };
      }
      if (!IN_PROGRESS.has(status)) throw new Error('上游视频任务返回未知状态，请核对接口协议与任务记录。');
      await onProgress(Math.min(90, 15 + polls * 5), '等待上游视频任务完成');
      polls++;
      await delay(this.pollMs, undefined, { signal });
    }
  }

  async generate({ content, resolution = '768P', duration = 5, ratio, signal, onProgress = async () => {}, onSubmitted = async () => {} } = {}) {
    this.validateGeneration({ content, resolution, duration, ratio });
    if (typeof onSubmitted !== 'function') throw new Error('视频任务保存回调无效；不会创建任务。');
    const payload = {
      model: this.model, content, resolution, duration,
      context_ir_enabled: false, fast_mode: false,
      ...(ratio != null && ratio !== 'adaptive' ? { ratio } : {}),
    };
    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body) > MAX_JSON_BYTES) throw new Error('视频生成请求超过 64 MB，请压缩素材或使用上传文件引用。');
    return this.bounded(signal, async requestSignal => {
      await onProgress(0, '提交上游视频任务');
      requestSignal.throwIfAborted();
      const created = await this.request('/v2/video_generation', { method: 'POST', body, signal: requestSignal });
      if ((typeof created.task_id !== 'string' && typeof created.task_id !== 'number') || !String(created.task_id).trim()) {
        throw new Error('秘塔视频接口未返回任务 ID，请先核对上游记录，避免重复提交计费。');
      }
      const taskId = this.checkedTaskId(String(created.task_id));
      // Save the confirmed ID before progress callbacks or polling can fail.
      // Any failure here propagates without another chargeable creation request.
      await onSubmitted(taskId);
      await onProgress(10, `上游视频任务已提交（${this.safeMessage(taskId)}）`);
      return this.pollTask({ taskId, signal: requestSignal, onProgress });
    });
  }
}
