import { CompatibleMediaClient, CompatibleMediaError } from './openai-compatible.mjs';
import { checkVideoClient, nativeInvalid, nativeOptions, pollNativeVideo, referenceUrl } from './native-video-common.mjs';

const SUBMISSION_REJECTIONS = new Set([400, 401, 403, 404, 405, 413, 415, 422, 429]);

// Only a definite rejection before receiving a task ID can release submission
// uncertainty. A failed poll cannot establish whether its paid task completed.
export function isExplicitHappyWanSubmissionRejection(error) {
  return error instanceof CompatibleMediaError && error.code === 'MODEL_REQUEST_FAILED' && error.taskId === undefined && SUBMISSION_REJECTIONS.has(error.upstreamStatus);
}

// https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference
// Ordinary generation keeps its text/image-only, fixed-duration contract.
// Character replacement has a separate edit contract and input-video billing.
export function happywanVideoCapabilities() {
  return { ratios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], resolutions: ['480p', '720p', '1080p'], durations: Array.from({ length: 42 }, (_, index) => index + 4), maxImages: 50, maxVideos: 0, maxAudio: 0, maxDuration: 45, maxReferenceDuration: 0, audioOnly: false,
    characterReplacement: { maxImages: 1, maxVideos: 1, minSourceDuration: 2, maxSourceDuration: 45, sourceRatio: true, sourceDuration: true },
    advanced: { automaticDuration: false, taskTypes: ['reference'], draft: false, outputFormats: ['mp4'], seed: false, promptExtend: false, returnLastFrame: false, watermark: true, webSearch: false } };
}

function apiBase(value) {
  let url; try { url = new URL(value); } catch { throw nativeInvalid('须配置 HappyWan 接口地址'); }
  if (!['', '/api/v1', '/compatible-mode/v1'].includes(url.pathname.replace(/\/+$/, ''))) throw nativeInvalid('HappyWan 接口路径须为 /api/v1');
  url.pathname = '/api/v1';
  return url.href;
}

function imageContent(content, edit = false) {
  if (!Array.isArray(content) || !content.length || content.length > 51) throw nativeInvalid('HappyWan 需要提示词或图片参考，最多50张图片');
  let prompt = '', first = 0, last = 0, references = 0;
  const media = [];
  for (const item of content) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw nativeInvalid('HappyWan 内容项无效');
    if (item.type === 'text') {
      if (prompt || typeof item.text !== 'string' || !item.text.trim() || item.text.length > 25000) throw nativeInvalid('HappyWan 提示词须为一段非空且不超过25000字符的文字');
      prompt = item.text.trim(); continue;
    }
    if (edit && item.type === 'video_url' && item.role === 'reference_video' && item.video_url) {
      if (!Number.isFinite(item.duration) || item.duration < 2 || item.duration > 45) throw nativeInvalid('人物替换原视频需为2–45秒');
      media.push({ type: 'reference_video', url: referenceUrl(item.video_url.url, 'video', 'dashscope') }); continue;
    }
    if (item.type !== 'image_url' || !item.image_url || !(edit ? ['reference_image'] : ['first_frame', 'last_frame', 'reference_image']).includes(item.role)) throw nativeInvalid(edit ? '人物替换只接受一段原视频和一张新主人公照片' : 'HappyWan 工作台当前支持文字、首尾帧和图片参考');
    if (item.role === 'first_frame') first++; else if (item.role === 'last_frame') last++; else references++;
    media.push({ type: item.role, url: referenceUrl(item.image_url.url, 'image', 'dashscope') });
  }
  if (first > 1 || last > 1 || references > 50 || (first || last) && references) throw nativeInvalid('HappyWan 首尾帧不能与参考图片混用，首帧和尾帧各限一张');
  if (edit && (media.length !== 2 || media.filter(item => item.type === 'reference_video').length !== 1 || references !== 1 || !prompt)) throw nativeInvalid('人物替换需要原视频、新主人公照片和替换要求');
  if (!prompt && !media.length) throw nativeInvalid('请提供 HappyWan 视频提示或图片参考');
  return { input: { ...(prompt ? { prompt } : {}), ...(media.length ? { media } : {}) }, taskType: references ? 'reference' : 'auto' };
}

function completionMetadata(task, model) {
  const usage = task?.usage;
  if (usage === undefined) return undefined;
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) throw new CompatibleMediaError('HappyWan 任务用量格式无效', 'INVALID_RESPONSE');
  const metadata = {};
  for (const [source, target, minimum] of [['output_video_duration', 'duration', 0.01], ['input_video_duration', 'inputVideoDuration', 0]]) {
    const value = usage[source];
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < minimum || value > 45) throw new CompatibleMediaError('HappyWan 任务用量时长无效', 'INVALID_RESPONSE');
    metadata[target] = value;
  }
  if (usage.SR !== undefined) {
    if (![480, 720, 1080].includes(usage.SR)) throw new CompatibleMediaError('HappyWan 成片分辨率无效', 'INVALID_RESPONSE');
    metadata.resolution = `${usage.SR}p`;
  }
  if (metadata.duration !== undefined && metadata.inputVideoDuration !== undefined) metadata.billableSeconds = metadata.duration + metadata.inputVideoDuration * (model === 'happywan-prime' ? 0.6 : 1);
  return Object.keys(metadata).length ? metadata : undefined;
}

export class HappyWanVideoClient extends CompatibleMediaClient {
  #key;
  constructor(options = {}) {
    const checked = { pollMs: 15000, timeoutMs: 1200000, ...options, baseUrl: apiBase(options.baseUrl) };
    checkVideoClient(checked, { basePath: '/api/v1', profileValid: ['happywan', 'happywan-prime'].includes(checked.model) });
    const fetchImpl = checked.fetchImpl || fetch;
    super({ ...checked, fetchImpl: (address, input) => fetchImpl(address, { ...input, headers: { ...input.headers, ...(input.method === 'POST' ? { 'X-DashScope-Async': 'enable', ...(JSON.parse(input.body).input?.media?.some(item => item.url.startsWith('oss://')) ? { 'X-DashScope-OssResourceResolve': 'enable' } : {}) } : {}) } }) });
    this.#key = checked.apiKey.trim(); this.pollMs = checked.pollMs; this.videoProvider = 'happywan'; this.capabilities = happywanVideoCapabilities();
  }
  validateGeneration(input = {}) {
    nativeOptions(input, ['content', 'ratio', 'resolution', 'duration', 'audio', 'taskType', 'watermark', 'outputFormat']);
    const { content, ratio = '16:9', resolution = '720p', duration = 5, audio = true, taskType = 'reference', watermark = false, outputFormat = 'mp4' } = input;
    const caps = this.capabilities, tier = typeof resolution === 'string' ? resolution.toLowerCase() : resolution;
    const edit = taskType === 'edit';
    if (!(edit ? ratio === 'adaptive' && duration === -1 : caps.ratios.includes(ratio) && caps.durations.includes(duration) && taskType === 'reference') || !caps.resolutions.includes(tier) || typeof audio !== 'boolean' || typeof watermark !== 'boolean' || outputFormat !== 'mp4') throw nativeInvalid('参数超出 HappyWan 工作台已支持的生成范围');
    const checked = imageContent(content, edit);
    const body = { model: this.model, input: checked.input, parameters: { reference_task_type: edit ? 'edit' : checked.taskType, ratio, resolution: tier.toUpperCase(), duration, audio, watermark, output_format: outputFormat } };
    if (Buffer.byteLength(JSON.stringify(body)) > 64 * 1024 * 1024) throw nativeInvalid('HappyWan 请求体超过本地64MB上限');
    return body;
  }
  async generate({ signal, onSubmitted, onProgress, ...input } = {}) {
    const body = this.validateGeneration(input);
    const created = await this.request('/services/aigc/video-generation/video-synthesis', { method: 'POST', body: JSON.stringify(body), signal, maxBytes: 1024 * 1024 });
    const taskId = this.taskId(created?.output?.task_id); await onSubmitted?.(taskId);
    return this.waitForTask({ taskId, signal, onProgress });
  }
  async waitForTask({ taskId, signal, onProgress } = {}) {
    return pollNativeVideo(this, { taskId, signal, onProgress,
      query: combined => this.request(`/tasks/${taskId}`, { signal: combined, maxBytes: 1024 * 1024 }),
      parse: task => {
        const output = task?.output;
        if (output?.task_id !== taskId || !['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELED', 'UNKNOWN'].includes(output.task_status)) throw new CompatibleMediaError('HappyWan 任务状态响应无效；请核对原任务', 'INVALID_RESPONSE');
        if (['FAILED', 'CANCELED', 'UNKNOWN'].includes(output.task_status)) throw new CompatibleMediaError('HappyWan 视频任务失败、取消或已过期，请核对原任务记录', output.task_status === 'FAILED' ? 'MODEL_TASK_FAILED' : 'MODEL_TASK_UNCONFIRMED');
        if (output.task_status === 'SUCCEEDED') {
          const url = output.video_url || output.results?.video_url;
          if (typeof url !== 'string' || url.includes(this.#key) || url.includes(encodeURIComponent(this.#key))) throw new CompatibleMediaError('HappyWan 成功响应没有有效成片地址', 'INVALID_RESPONSE');
          const nativeMetadata = completionMetadata(task, this.model);
          return { url, ...(nativeMetadata ? { nativeMetadata } : {}) };
        }
        return { progress: 0, label: output.task_status === 'PENDING' ? '等待 HappyWan 视频模型' : 'HappyWan 视频生成中' };
      },
    });
  }
}
