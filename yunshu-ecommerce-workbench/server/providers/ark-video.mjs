import { CompatibleMediaClient, CompatibleMediaError } from './openai-compatible.mjs';
import { VIDEO_RATIOS, checkVideoClient, checkVideoContent, nativeInteger, nativeInvalid, nativeMetadata, nativeOptions, pollNativeVideo } from './native-video-common.mjs';

// Reviewed 2026-10-21 against Volcengine's create/get video task API and
// Seedance 2.5/2.0 model tutorials. No model ID or endpoint is guessed.
const profiles = {
  'seedance-2.5': { resolutions: ['480p', '720p', '1080p'], maxImages: 30, maxVideos: 10, maxAudio: 10, maxDuration: 30, maxReferenceDuration: 30, audioOnly: true },
  'seedance-2.0': { resolutions: ['480p', '720p', '1080p', '4k'], maxImages: 9, maxVideos: 3, maxAudio: 3, maxDuration: 15, maxReferenceDuration: 15, audioOnly: false },
  'seedance-2.0-fast': { resolutions: ['480p', '720p'], maxImages: 9, maxVideos: 3, maxAudio: 3, maxDuration: 15, maxReferenceDuration: 15, audioOnly: false },
  'seedance-2.0-mini': { resolutions: ['480p', '720p'], maxImages: 9, maxVideos: 3, maxAudio: 3, maxDuration: 15, maxReferenceDuration: 15, audioOnly: false },
};
export function arkVideoCapabilities(profile) {
  const caps = profiles[profile]; if (!caps) throw nativeInvalid('须显式选择已支持的 Seedance 原生能力档案');
  return structuredClone({ ...caps, ratios: VIDEO_RATIOS, durations: Array.from({ length: caps.maxDuration - 3 }, (_, index) => index + 4), advanced: {
    automaticDuration: true, taskTypes: profile === 'seedance-2.5' ? ['reference', 'auto', 'edit', 'extend'] : ['reference'],
    draft: profile === 'seedance-2.5', ...(profile === 'seedance-2.5' ? { draftResolution: '480p', draftFinalResolution: '1080p' } : {}),
    outputFormats: profile === 'seedance-2.5' ? ['mp4', 'mov'] : [], promptExtend: false, returnLastFrame: true, watermark: true, webSearch: true,
    priority: { min: 0, max: 9 }, executionExpiresAfter: { min: 3600, max: 259200 },
  } });
}

export class ArkVideoClient extends CompatibleMediaClient {
  #key;
  constructor(options = {}) {
    const checked = { pollMs: 10000, ...options };
    checkVideoClient(checked, { basePath: '/api/v3', profileValid: Object.hasOwn(profiles, checked.profile) });
    super(checked); this.#key = checked.apiKey.trim(); this.profile = checked.profile; this.pollMs = checked.pollMs; this.videoProvider = 'ark';
    this.capabilities = arkVideoCapabilities(this.profile);
  }
  validateGeneration(input = {}) {
    nativeOptions(input, ['content', 'ratio', 'resolution', 'duration', 'audio', 'taskType', 'draft', 'draftTaskId', 'outputFormat', 'watermark', 'returnLastFrame', 'webSearch', 'priority', 'executionExpiresAfter']);
    const { content, ratio = '16:9', resolution = '720p', duration = 5, audio = true, taskType = 'reference', draft, draftTaskId, outputFormat, watermark = false, returnLastFrame, webSearch, priority, executionExpiresAfter } = input;
    const caps = this.capabilities;
    for (const value of [draft, returnLastFrame, webSearch]) if (value !== undefined && typeof value !== 'boolean') throw nativeInvalid('原生视频开关必须为布尔值');
    if (typeof watermark !== 'boolean' || outputFormat !== undefined && !caps.advanced.outputFormats.includes(outputFormat) || draft !== undefined && !caps.advanced.draft) throw nativeInvalid('所选 Seedance 档案不支持该输出格式或样片设置');
    const extras = { watermark, ...(draft === undefined ? {} : { draft }), ...(outputFormat === undefined ? {} : { output_format: outputFormat }), ...(returnLastFrame === undefined ? {} : { return_last_frame: returnLastFrame }), ...(priority === undefined ? {} : { priority: nativeInteger(priority, 0, 9, '优先级') }), ...(executionExpiresAfter === undefined ? {} : { execution_expires_after: nativeInteger(executionExpiresAfter, 3600, 259200, '任务过期秒数') }) };
    const draftContent = Array.isArray(content) && content.some(item => item?.type === 'draft_task');
    if (draftTaskId !== undefined || draftContent) {
      const id = draftTaskId ?? (content.length === 1 ? content[0]?.draft_task?.id : undefined);
      if (this.profile !== 'seedance-2.5' || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(id) || id.includes(this.#key) || resolution !== '1080p' || draft === true || draftTaskId !== undefined && content !== undefined || ['ratio', 'duration', 'audio', 'taskType', 'webSearch'].some(field => input[field] !== undefined)) throw nativeInvalid('Draft 升级仅支持同模型的已确认样片ID和1080p；不可重传素材、提示、时长、比例、声音或任务类型');
      return { model: this.model, content: [{ type: 'draft_task', draft_task: { id } }], resolution, ...extras };
    }
    if (!caps.ratios.includes(ratio) || !caps.resolutions.includes(resolution) || duration !== -1 && !caps.durations.includes(duration) || typeof audio !== 'boolean' || !caps.advanced.taskTypes.includes(taskType)) throw nativeInvalid('参数超出所选 Seedance 档案能力');
    const checked = checkVideoContent(content, { provider: 'ark', capabilities: caps, maxPrompt: 16000, minReferenceDuration: 2 });
    if (this.profile === 'seedance-2.5' && checked.frameMode && ratio !== 'adaptive') throw nativeInvalid('Seedance 2.5 首帧/首尾帧模式需使用 adaptive 比例');
    if (['edit', 'extend'].includes(taskType) && (!checked.counts.video || ratio !== 'adaptive' || checked.frameMode)) throw nativeInvalid('Seedance 2.5 编辑和延长须包含参考视频并使用adaptive比例');
    if (taskType === 'edit' && (duration !== -1 || content.some(item => item.type === 'video_url' && item.duration < 4))) throw nativeInvalid('Seedance 2.5 编辑要求duration=-1且每段待编辑视频为4–30秒');
    if (draft && resolution !== '480p') throw nativeInvalid('Seedance 2.5 Draft仅支持480p');
    const body = { model: this.model, content: checked.content, ratio, resolution, duration, generate_audio: audio, ...extras, ...(webSearch ? { tools: [{ type: 'web_search' }] } : {}) };
    if (this.profile === 'seedance-2.5' && !checked.frameMode && checked.content.some(item => item.type !== 'text')) body.omni_reference_task_type = taskType;
    if (Buffer.byteLength(JSON.stringify(body)) > 64 * 1024 * 1024) throw nativeInvalid('Seedance 请求体不能超过64MB');
    return body;
  }
  async generate({ signal, onSubmitted, onProgress, ...input } = {}) {
    const body = this.validateGeneration(input);
    const created = await this.request('/contents/generations/tasks', { method: 'POST', body: JSON.stringify(body), signal, maxBytes: 1024 * 1024 });
    const taskId = this.taskId(created?.id); await onSubmitted?.(taskId);
    return this.waitForTask({ taskId, signal, onProgress });
  }
  async waitForTask({ taskId, signal, onProgress } = {}) {
    return pollNativeVideo(this, { taskId, signal, onProgress,
      query: combined => this.request(`/contents/generations/tasks/${taskId}`, { signal: combined, maxBytes: 1024 * 1024 }),
      parse: task => {
        if (task?.id !== taskId || !['queued', 'running', 'succeeded', 'failed', 'cancelled', 'expired'].includes(task.status)) throw new CompatibleMediaError('Ark 视频任务状态响应无效；请核对原任务', 'INVALID_RESPONSE');
        if (['failed', 'cancelled', 'expired'].includes(task.status)) throw new CompatibleMediaError('Ark 视频任务失败、取消或已过期，请核对原任务记录', 'MODEL_TASK_FAILED');
        if (task.status === 'succeeded') { if (typeof task.content?.video_url !== 'string' || task.content.video_url.includes(this.#key) || task.content.video_url.includes(encodeURIComponent(this.#key))) throw new CompatibleMediaError('Ark 视频任务成功但没有有效成片地址', 'INVALID_RESPONSE'); return { url: task.content.video_url, ...nativeMetadata(task, { provider: 'ark', key: this.#key }) }; }
        return { progress: 0, label: task.status === 'queued' ? '等待 Ark 视频模型' : 'Ark 视频生成中' };
      },
    });
  }
}
