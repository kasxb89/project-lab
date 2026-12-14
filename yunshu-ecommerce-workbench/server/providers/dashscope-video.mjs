import { CompatibleMediaClient, CompatibleMediaError } from './openai-compatible.mjs';
import { VIDEO_RATIOS, checkVideoClient, checkVideoContent, nativeInteger, nativeInvalid, nativeMetadata, nativeOptions, pollNativeVideo } from './native-video-common.mjs';

// Wan3.0's native asynchronous video-synthesis API, not the OpenAI Videos API.
export function dashscopeVideoCapabilities() {
  return { ratios: [...VIDEO_RATIOS], resolutions: ['480p', '720p', '1080p'], durations: Array.from({ length: 29 }, (_, index) => index + 2), maxImages: 10, maxVideos: 5, maxAudio: 5, maxDuration: 30, maxReferenceDuration: 15, audioOnly: true,
    advanced: { automaticDuration: true, taskTypes: ['reference', 'edit'], draft: false, outputFormats: [], seed: { min: -1, max: 2147483647 }, promptExtend: true, returnLastFrame: false, watermark: true, webSearch: false } };
}
export class DashScopeVideoClient extends CompatibleMediaClient {
  #key;
  constructor(options = {}) {
    const checked = { pollMs: 15000, ...options };
    checkVideoClient(checked, { basePath: '/api/v1', profileValid: ['wan3.0-video', 'wan3.0-video-prime'].includes(checked.model) });
    const fetchImpl = checked.fetchImpl || fetch;
    super({ ...checked, fetchImpl: (address, input) => fetchImpl(address, { ...input, headers: { ...input.headers, ...(input.method === 'POST' ? { 'X-DashScope-Async': 'enable', ...(JSON.parse(input.body).input?.media?.some(item => item.url.startsWith('oss://')) ? { 'X-DashScope-OssResourceResolve': 'enable' } : {}) } : {}) } }) });
    this.#key = checked.apiKey.trim(); this.pollMs = checked.pollMs; this.videoProvider = 'dashscope'; this.capabilities = dashscopeVideoCapabilities();
  }
  validateGeneration(input = {}) {
    nativeOptions(input, ['content', 'ratio', 'resolution', 'duration', 'audio', 'taskType', 'promptExtend', 'seed', 'watermark']);
    const { content, ratio = '16:9', resolution = '720p', duration = 5, audio = true, taskType = 'reference', promptExtend = false, seed, watermark = false } = input;
    const caps = this.capabilities, tier = typeof resolution === 'string' ? resolution.toLowerCase() : resolution;
    if (!caps.ratios.includes(ratio) || !caps.resolutions.includes(tier) || duration !== -1 && !caps.durations.includes(duration) || !caps.advanced.taskTypes.includes(taskType) || typeof audio !== 'boolean' || typeof promptExtend !== 'boolean' || typeof watermark !== 'boolean') throw nativeInvalid('参数超出所选 Wan3.0 原生接口能力');
    const checked = checkVideoContent(content, { provider: 'dashscope', capabilities: caps, maxPrompt: 20000 });
    if (taskType === 'edit' && (!checked.counts.video || checked.frameMode || !checked.prompt || ratio !== 'adaptive' || duration !== -1)) throw nativeInvalid('Wan3.0 视频编辑须包含真实参考视频和编辑指令，使用adaptive比例与自动时长');
    if (duration !== -1 && checked.totals.video + duration > 30 + 1e-6) throw nativeInvalid('Wan3.0 输入参考视频与输出视频总时长不能超过30秒');
    const media = checked.content.filter(item => item.type !== 'text').map(item => ({ type: item.role, url: item[item.type].url }));
    // Wan routes editing through prompt intent, not an upstream task_type field.
    // The app's explicit edit action supplies that intent even for terse edits.
    const prompt = taskType === 'edit' ? `编辑视频：${checked.prompt}` : checked.prompt;
    if (prompt.length > 20000) throw nativeInvalid('编辑指令与任务说明合计不能超过20000字符');
    const body = { model: this.model, input: { ...(prompt ? { prompt } : {}), ...(media.length ? { media } : {}) }, parameters: { ratio, resolution: tier.toUpperCase(), duration, audio, prompt_extend: promptExtend, watermark, ...(seed === undefined ? {} : { seed: nativeInteger(seed, -1, 2147483647, '随机种子') }) } };
    if (Buffer.byteLength(JSON.stringify(body)) > 64 * 1024 * 1024) throw nativeInvalid('Wan3.0 请求体超过本地64MB上限');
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
        if (output?.task_id !== taskId || !['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELED', 'UNKNOWN'].includes(output.task_status)) throw new CompatibleMediaError('Wan 视频任务状态响应无效；请核对原任务', 'INVALID_RESPONSE');
        if (['FAILED', 'CANCELED', 'UNKNOWN'].includes(output.task_status)) throw new CompatibleMediaError('Wan 视频任务失败、取消或已过期，请核对原任务记录', 'MODEL_TASK_FAILED');
        if (output.task_status === 'SUCCEEDED') { if (typeof output.video_url !== 'string' || output.video_url.includes(this.#key) || output.video_url.includes(encodeURIComponent(this.#key))) throw new CompatibleMediaError('Wan 视频任务成功但没有有效成片地址', 'INVALID_RESPONSE'); return { url: output.video_url, ...nativeMetadata(task, { provider: 'dashscope', key: this.#key }) }; }
        return { progress: 0, label: output.task_status === 'PENDING' ? '等待 Wan 视频模型' : 'Wan 视频生成中' };
      },
    });
  }
}
