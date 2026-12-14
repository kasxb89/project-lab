import { CompatibleMediaClient, CompatibleMediaError } from './openai-compatible.mjs';

// Official Images API: https://developers.openai.com/api/reference/resources/images
export class OpenAIImageClient extends CompatibleMediaClient {
  async generate({ prompt, referenceFiles = [], ratio = '1:1', resolution = '1k', quality = 'medium', signal } = {}) {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32000 || !Array.isArray(referenceFiles) || referenceFiles.length > 16) throw new CompatibleMediaError('图片提示或参考素材无效', 'INVALID_INPUT', 400);
    const fraction = ratio.split(':').map(Number); const edge = { '1k': 1536, '2k': 2048, '4k': 3840 }[resolution];
    if (!edge || fraction.length !== 2 || fraction.some(value => !Number.isFinite(value) || value <= 0) || fraction[0] / fraction[1] < 1 / 3 || fraction[0] / fraction[1] > 3) throw new CompatibleMediaError('所选模型不支持该图片尺寸', 'INVALID_INPUT', 400);
    const longest = ratio === '1:1' ? edge === 1536 ? 1024 : edge : edge;
    let width = Math.round(longest * Math.min(1, fraction[0] / fraction[1]) / 16) * 16;
    let height = Math.round(longest * Math.min(1, fraction[1] / fraction[0]) / 16) * 16;
    if (width * height > 3840 * 2160) { const scale = Math.sqrt(3840 * 2160 / (width * height)); width = Math.floor(width * scale / 16) * 16; height = Math.floor(height * scale / 16) * 16; }
    const fields = { model: this.model, prompt, n: 1, size: `${width}x${height}`, quality, output_format: 'png' };
    let body = JSON.stringify(fields), path = '/images/generations';
    if (referenceFiles.length) {
      path = '/images/edits'; body = new FormData();
      for (const [key, value] of Object.entries(fields)) body.append(key, String(value));
      for (const file of referenceFiles) {
        if (!(file?.bytes instanceof Uint8Array) || !file.bytes.length || file.bytes.length > 20 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.mime)) throw new CompatibleMediaError('图片参考须为有效 PNG、JPEG 或 WebP', 'INVALID_INPUT', 400);
        body.append('image[]', new Blob([file.bytes], { type: file.mime }), file.name || 'reference.png');
      }
    }
    const payload = await this.request(path, { method: 'POST', body, signal });
    const data = payload?.data?.[0];
    if (typeof data?.b64_json !== 'string' || data.b64_json.length > 28 * 1024 * 1024 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(data.b64_json)) throw new CompatibleMediaError('图片模型未返回有效的 Base64 图片', 'INVALID_RESPONSE');
    const imageBytes = Buffer.from(data.b64_json, 'base64');
    if (!imageBytes.length || imageBytes.length > 20 * 1024 * 1024) throw new CompatibleMediaError('图片模型结果为空或超过保存上限', 'INVALID_RESPONSE');
    return { imageBytes, imageProvider: 'openai-compatible', imageModel: this.model };
  }
}
