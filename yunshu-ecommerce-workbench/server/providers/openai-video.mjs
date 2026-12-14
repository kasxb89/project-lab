import { setTimeout as delay } from 'node:timers/promises';
import { CompatibleMediaClient, CompatibleMediaError } from './openai-compatible.mjs';

// Explicit gateway compatibility only. OpenAI retired its own Videos API on 2026-09-24.
// Historical protocol: https://developers.openai.com/api/reference/resources/videos
export class OpenAIVideoClient extends CompatibleMediaClient {
  constructor(options = {}) {
    super(options); this.pollMs = options.pollMs ?? 6000;
    if (!Number.isFinite(this.pollMs) || this.pollMs < 1) throw new CompatibleMediaError('视频轮询间隔无效', 'INVALID_INPUT', 400);
    if (new URL(this.baseUrl).hostname === 'api.openai.com') throw new CompatibleMediaError('OpenAI 官方 Videos API 已停用，请使用已确认兼容的网关', 'MODEL_NOT_CONFIGURED', 503);
  }
  async generate({ prompt, referenceFile, ratio = '9:16', resolution = '720p', duration = 4, signal, onSubmitted, onProgress } = {}) {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32000 || ![4, 8, 12].includes(duration) || !['9:16', '16:9'].includes(ratio) || resolution !== '720p') throw new CompatibleMediaError('视频参数超出已配置兼容协议能力', 'INVALID_INPUT', 400);
    const body = new FormData();
    for (const [key, value] of Object.entries({ model: this.model, prompt, seconds: String(duration), size: ratio === '9:16' ? '720x1280' : '1280x720' })) body.append(key, value);
    if (referenceFile) {
      if (!(referenceFile.bytes instanceof Uint8Array) || !referenceFile.bytes.length || referenceFile.bytes.length > 20 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(referenceFile.mime)) throw new CompatibleMediaError('视频参考图无效', 'INVALID_INPUT', 400);
      body.append('input_reference', new Blob([referenceFile.bytes], { type: referenceFile.mime }), referenceFile.name || 'reference.png');
    }
    const created = await this.request('/videos', { method: 'POST', body, signal, maxBytes: 1024 * 1024 });
    const taskId = this.taskId(created?.id); await onSubmitted?.(taskId);
    return this.waitForTask({ taskId, signal, onProgress });
  }
  async waitForTask({ taskId, signal, onProgress } = {}) {
    this.taskId(taskId); const deadline = Date.now() + this.timeoutMs;
    while (true) {
      signal?.throwIfAborted();
      if (Date.now() >= deadline) throw new CompatibleMediaError('视频等待超时，可通过原任务继续查询', 'MODEL_TIMEOUT');
      const task = await this.request(`/videos/${taskId}`, { signal, maxBytes: 1024 * 1024 });
      if (task.id !== taskId || !['queued', 'in_progress', 'completed', 'failed'].includes(task.status)) throw new CompatibleMediaError('视频模型状态响应无效', 'INVALID_RESPONSE');
      if (task.status === 'failed') throw new CompatibleMediaError('视频模型任务失败，请核对原任务记录', 'MODEL_TASK_FAILED');
      if (task.status === 'completed') {
        const videoBytes = await this.request(`/videos/${taskId}/content`, { signal, binary: true, maxBytes: 200 * 1024 * 1024 });
        if (videoBytes.length < 12 || videoBytes.toString('ascii', 4, 8) !== 'ftyp') throw new CompatibleMediaError('视频模型未返回有效 MP4', 'INVALID_RESPONSE');
        return { taskId, videoBytes };
      }
      await onProgress?.(Number(task.progress) || 0, task.status === 'queued' ? '等待视频模型' : '视频生成中');
      await delay(Math.min(this.pollMs, Math.max(1, deadline - Date.now())), undefined, { signal });
    }
  }
}
