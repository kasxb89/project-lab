import { createHash } from 'node:crypto';
import { HttpError } from './validation.mjs';

export const DEEPSEEK_MEDIA_BUDGET_LIMITS = Object.freeze({
  modelId: 'deepseek-flash', maxRequestBytes: 48 * 1024 * 1024,
  maxImageBytes: 32 * 1024 * 1024, maxTotalImageBytes: 64 * 1024 * 1024,
  maxImages: 600, maxInputTokens: 1_000_000, maxOutputTokens: 32_768,
  framingTokens: 4096, imageTokens: 1024,
});
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const integer = value => Number.isSafeInteger(value) && value >= 0;
const reject = message => { throw new HttpError(503, message, 'TEXT_PRICE_UNAVAILABLE'); };
const keysOnly = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
function actualMime(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  reject('内联图片实际内容不是已核实的 JPEG、PNG、GIF 或 WebP');
}
function inspectImage(value, messageIndex, partIndex, index) {
  if (!keysOnly(value, ['url', 'detail']) || typeof value.url !== 'string' || value.detail !== undefined && !['low', 'high', 'original', 'auto'].includes(value.detail)) reject('图片须为已冻结的 image_url data URL，且 detail 必须为支持的档位');
  const match = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/]*={0,2})$/.exec(value.url);
  if (!match || !match[2].length || match[2].length % 4) reject('不支持外部 URL、文件引用或无效的内联图片编码');
  const encoded = match[2], padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  const size = encoded.length / 4 * 3 - padding;
  if (!integer(size) || size <= 0 || size > DEEPSEEK_MEDIA_BUDGET_LIMITS.maxImageBytes) reject('单张内联图片必须非空且不超过32 MiB');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length !== size || bytes.toString('base64') !== encoded) reject('内联图片 Base64 编码不规范或不完整');
  const mime = actualMime(bytes);
  return { index, messageIndex, partIndex, declaredMime: match[1], mime, bytes: size, sha256: hash(bytes), ...(value.detail !== undefined ? { detail: value.detail } : {}) };
}

/** Budget only: accepts the exact, already-owned/preprocessed outgoing JSON.
 * This does not establish ownership, fully decode images, verify their dimensions,
 * price a request, or authorize sending it. The caller must freeze those facts.
 */
export function deepseekMediaBudget({ requestBody, modelId = DEEPSEEK_MEDIA_BUDGET_LIMITS.modelId } = {}) {
  const limits = DEEPSEEK_MEDIA_BUDGET_LIMITS;
  if (![limits.modelId, 'deepseek-v4.1-flash'].includes(modelId) || typeof requestBody !== 'string') reject('多模态预算需要已核实模型及与发送内容完全一致的 JSON 字符串');
  const requestBytes = Buffer.byteLength(requestBody, 'utf8');
  if (requestBytes > limits.maxRequestBytes) reject('多模态请求体不能超过48 MiB');
  let body; try { body = JSON.parse(requestBody); } catch { reject('多模态预算请求 JSON 无效'); }
  const allowed = ['model', 'stream', 'stream_options', 'max_tokens', 'max_completion_tokens', 'messages', 'thinking', 'response_format', 'temperature', 'top_p', 'stop', 'reasoning_effort'];
  if (!keysOnly(body, allowed) || body.model !== modelId) reject('仅支持无工具调用的 DeepSeek Flash 请求');
  const validStream = body.stream === true
    ? keysOnly(body.stream_options, ['include_usage']) && Object.keys(body.stream_options).length === 1 && body.stream_options.include_usage === true
    : (body.stream === undefined || body.stream === false) && body.stream_options === undefined;
  if (!validStream) reject('流式请求须明确返回用量，旧非流式请求不能附带流式选项');
  const output = body.max_completion_tokens ?? body.max_tokens;
  if (!integer(output) || output < 1 || output > limits.maxOutputTokens || body.max_tokens !== undefined && body.max_completion_tokens !== undefined && body.max_tokens !== body.max_completion_tokens) reject('请求须明确提供不超过32768的输出 token 上限');
  if (body.thinking !== undefined && (!keysOnly(body.thinking, ['type']) || Object.keys(body.thinking).length !== 1 || !['enabled', 'disabled'].includes(body.thinking.type))) reject('未知的思考配置');
  if (body.response_format !== undefined && (!keysOnly(body.response_format, ['type']) || Object.keys(body.response_format).length !== 1 || !['text', 'json_object'].includes(body.response_format.type))) reject('未知的输出格式');
  for (const key of ['temperature', 'top_p']) if (body[key] !== undefined && (typeof body[key] !== 'number' || !Number.isFinite(body[key]))) reject('采样参数须为有限数值');
  if (body.stop !== undefined && body.stop !== null && typeof body.stop !== 'string' && (!Array.isArray(body.stop) || body.stop.some(value => typeof value !== 'string'))) reject('停止词格式无效');
  if (body.reasoning_effort !== undefined && typeof body.reasoning_effort !== 'string') reject('未知的推理档位');
  if (!Array.isArray(body.messages) || !body.messages.length) reject('请求必须包含有效对话消息');
  const images = []; let totalImageBytes = 0;
  for (const [messageIndex, message] of body.messages.entries()) {
    if (!keysOnly(message, ['role', 'content']) || !['system', 'user', 'assistant'].includes(message.role)) reject('未知角色、工具或消息字段');
    if (typeof message.content === 'string') continue;
    if (!Array.isArray(message.content) || !message.content.length) reject('消息须为文字或非空内容数组');
    for (const [partIndex, part] of message.content.entries()) {
      if (!object(part)) reject('未知的消息内容块');
      if (part.type === 'text') {
        if (!keysOnly(part, ['type', 'text']) || Object.keys(part).length !== 2 || typeof part.text !== 'string') reject('文字内容块格式无效');
      } else if (part.type === 'image_url') {
        if (message.role !== 'user' || !keysOnly(part, ['type', 'image_url']) || Object.keys(part).length !== 2) reject('图片仅可用于 user 消息的 image_url 内容块');
        if (images.length >= limits.maxImages) reject('单个请求不能超过600张图片');
        const image = inspectImage(part.image_url, messageIndex, partIndex, images.length); images.push(image); totalImageBytes += image.bytes;
        if (totalImageBytes > limits.maxTotalImageBytes) reject('内联图片总大小不能超过64 MiB');
        // Keep all non-image JSON/envelope bytes as a conservative text upper
        // bound. Base64 and the data URL prefix are not text input tokens.
        part.image_url.url = '';
      } else reject('不支持外部 URL、文件、音频、工具或未知内容块');
    }
  }
  const textBytes = Buffer.byteLength(JSON.stringify(body), 'utf8');
  const imageInputTokenUpperBound = images.length * limits.imageTokens;
  const maxInputTokens = textBytes + limits.framingTokens + imageInputTokenUpperBound;
  if (maxInputTokens > limits.maxInputTokens) reject('多模态请求超过已核实的保守输入 token 预算');
  return { version: 1, modelId, requestBytes, requestHash: hash(requestBody), textBytes, framingTokens: limits.framingTokens, imageCount: images.length, totalImageBytes, imageInputTokenUpperBound, maxInputTokens, maxOutputTokens: output,
    reservationBasis: 'serialized_non_image_utf8_bytes_plus_4096_framing_plus_1024_per_inline_image', images };
}
