import { setTimeout as delay } from 'node:timers/promises';
import { isIP } from 'node:net';
import { CompatibleMediaError } from './openai-compatible.mjs';

export const nativeInvalid = message => new CompatibleMediaError(message, 'INVALID_INPUT', 400);
export const VIDEO_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive'];
const object = value => value && typeof value === 'object' && !Array.isArray(value);

export function nativeOptions(input, fields) {
  if (!object(input) || Object.keys(input).some(key => input[key] !== undefined && !fields.includes(key))) throw nativeInvalid('包含所选原生视频接口未支持的设置');
}

export function nativeInteger(value, minimum, maximum, label) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw nativeInvalid(`${label}超出所选模型允许范围`);
  return value;
}

export function nativeMetadata(task, { provider, key } = {}) {
  const result = {};
  const number = (source, target, minimum, maximum, integer = false) => {
    if (source === undefined) return;
    if (!Number.isFinite(source) || source < minimum || source > maximum || integer && !Number.isInteger(source)) throw new CompatibleMediaError('原生视频任务的数值结果无效', 'INVALID_RESPONSE');
    result[target] = source;
  };
  if (provider === 'ark') {
    number(task.duration, 'duration', 0.01, 30); number(task.created_at, 'createdAt', 0, 100000000000, true); number(task.seed, 'seed', -1, 2147483647, true);
    if (task.draft !== undefined) { if (typeof task.draft !== 'boolean') throw new CompatibleMediaError('Ark 样片标记无效', 'INVALID_RESPONSE'); result.draft = task.draft; }
    if (task.output_format !== undefined) { if (!['mp4', 'mov'].includes(task.output_format)) throw new CompatibleMediaError('Ark 输出格式无效', 'INVALID_RESPONSE'); result.outputFormat = task.output_format; }
    if (task.content?.last_frame_url !== undefined) {
      const value = task.content.last_frame_url;
      if (typeof value !== 'string' || value.includes(key) || value.includes(encodeURIComponent(key))) throw new CompatibleMediaError('Ark 尾帧地址无效', 'INVALID_RESPONSE');
      result.lastFrameUrl = resultVideoUrl(value);
    }
    number(task.usage?.completion_tokens, 'completionTokens', 0, Number.MAX_SAFE_INTEGER, true);
    number(task.usage?.tool_usage?.web_search, 'webSearchCount', 0, Number.MAX_SAFE_INTEGER, true);
  } else {
    number(task.usage?.output_video_duration, 'duration', 0.01, 30);
    number(task.usage?.input_video_duration, 'inputVideoDuration', 0, 15);
  }
  return Object.keys(result).length ? { nativeMetadata: result } : {};
}

function publicHttps(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\s\x00-\x1f\x7f]/.test(value)) return false;
  let url; try { url = new URL(value); } catch { return false; }
  const host = url.hostname.toLowerCase();
  // Native providers fetch these references themselves. Require a public DNS
  // name; local files, loopback/IP URLs and app Cookie URLs are not uploads.
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash && host.includes('.') && !host.endsWith('.local') && !host.endsWith('.localhost') && !isIP(host) && !host.startsWith('[');
}

export function referenceUrl(value, kind, provider) {
  if (publicHttps(value)) return value;
  if (provider === 'ark' && typeof value === 'string' && /^asset:\/\/[A-Za-z0-9_-]{1,200}$/.test(value)) return value;
  if (provider === 'dashscope' && typeof value === 'string' && value.length <= 8192 && /^oss:\/\/[A-Za-z0-9_-]+\/[^\s?#]+$/.test(value)) return value;
  const maximum = kind === 'audio' ? 15 : 20;
  if (kind === 'image' || provider === 'ark' && kind === 'audio') {
    const allowed = kind === 'audio' ? 'wav|mp3' : provider === 'ark' ? 'png|jpeg|jpg|webp|bmp|tiff|gif|heic|heif' : 'png|jpeg|jpg|webp|bmp';
    if (typeof value === 'string' && value.length <= Math.ceil(maximum * 1024 * 1024 / 3) * 4 + 100 && new RegExp(`^data:${kind}/(${allowed});base64,[A-Za-z0-9+/]+={0,2}$`).test(value)) {
      const encoded = value.slice(value.indexOf(',') + 1), bytes = Buffer.from(encoded, 'base64');
      if (bytes.length && bytes.length <= maximum * 1024 * 1024 && bytes.toString('base64') === encoded) return value;
    }
  }
  throw nativeInvalid('参考素材须使用受支持的公网 HTTPS、服务商素材地址或图片/音频 Base64；本地视频须先上传');
}

export function resultVideoUrl(value) {
  if (!publicHttps(value)) throw new CompatibleMediaError('视频任务没有有效的公网 HTTPS 成片地址', 'INVALID_RESPONSE');
  return value;
}

/** duration on a timed content item is trusted local probe metadata, not API JSON. */
export function checkVideoContent(content, { provider, capabilities, maxPrompt = 20000, minReferenceDuration = 1 } = {}) {
  if (!Array.isArray(content) || !content.length || content.length > capabilities.maxImages + capabilities.maxVideos + capabilities.maxAudio + 1) throw nativeInvalid('视频内容列表为空或超过所选模型素材上限');
  const counts = { image: 0, video: 0, audio: 0 }, totals = { video: 0, audio: 0 }, output = [];
  let prompt = '', first = 0, last = 0, references = 0;
  for (const item of content) {
    if (!object(item)) throw nativeInvalid('视频内容项无效');
    if (item.type === 'text') {
      if (prompt || typeof item.text !== 'string' || !item.text.trim() || item.text.length > maxPrompt) throw nativeInvalid('视频提示须为一段非空且未超过本地长度上限的文字');
      prompt = item.text.trim(); output.push({ type: 'text', text: prompt }); continue;
    }
    const kind = { image_url: 'image', video_url: 'video', audio_url: 'audio' }[item.type];
    if (!kind || !object(item[item.type])) throw nativeInvalid('视频原生接口仅接受文字、图片、视频或音频参考');
    const role = item.role;
    if (kind === 'image' ? !['first_frame', 'last_frame', 'reference_image'].includes(role) : role !== `reference_${kind}`) throw nativeInvalid('参考素材的角色与媒体类型不匹配');
    counts[kind]++;
    if (role === 'first_frame') first++; else if (role === 'last_frame') last++; else references++;
    const url = referenceUrl(item[item.type].url, kind, provider);
    if (kind !== 'image') {
      if (!Number.isFinite(item.duration)) throw new CompatibleMediaError('视频和音频参考需先由服务端读取真实时长', 'REFERENCE_METADATA_REQUIRED', 400);
      if (item.duration < minReferenceDuration || item.duration > capabilities.maxReferenceDuration) throw nativeInvalid('参考视频或音频的单段时长超出所选模型能力');
      totals[kind] += item.duration;
    }
    output.push({ type: item.type, [item.type]: { url }, role });
  }
  if (counts.image > capabilities.maxImages || counts.video > capabilities.maxVideos || counts.audio > capabilities.maxAudio || totals.video > capabilities.maxReferenceDuration + 1e-6 || totals.audio > capabilities.maxReferenceDuration + 1e-6) throw nativeInvalid('参考素材数量或总时长超出所选模型能力');
  if (first > 1 || last > 1 || last && !first || (first || last) && references) throw nativeInvalid('首帧/首尾帧模式不能与多模态参考混用，尾帧需要同时提供首帧');
  if (!prompt && !counts.image && !counts.video && !counts.audio) throw nativeInvalid('请提供视频提示或参考素材');
  if (!capabilities.audioOnly && counts.audio && !counts.image && !counts.video) throw nativeInvalid('当前模型的音频参考需要同时提供图片或视频');
  return { content: output, prompt, counts, totals, frameMode: Boolean(first || last) };
}

export function checkVideoClient(options, { basePath, profileValid = true } = {}) {
  let url; try { url = new URL(options.baseUrl); } catch { throw nativeInvalid('须显式配置原生视频接口 Base URL'); }
  if (url.pathname.replace(/\/+$/, '') !== basePath || !profileValid || typeof options.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(options.model)) throw nativeInvalid('原生视频模型、能力档案或接口路径配置无效');
  if (typeof options.apiKey !== 'string' || !options.apiKey.trim()) throw new CompatibleMediaError('原生视频模型尚未配置凭据', 'MODEL_NOT_CONFIGURED', 503);
  if (/[\x00-\x1f\x7f]/.test(options.apiKey)) throw nativeInvalid('原生视频接口凭据格式无效');
  if (!Number.isFinite(options.pollMs) || options.pollMs < 1 || options.pollMs > 60000) throw nativeInvalid('原生视频轮询间隔需为1–60000毫秒');
}

/** One bounded poll cycle; it never creates or retries a billable submission. */
export async function pollNativeVideo(client, { taskId, signal, onProgress, query, parse } = {}) {
  client.taskId(taskId); const timeout = AbortSignal.timeout(client.timeoutMs), combined = AbortSignal.any([signal, timeout].filter(Boolean));
  try {
    while (true) {
      combined.throwIfAborted();
      const state = parse(await query(combined));
      if (state.url) return { taskId, videoUrl: resultVideoUrl(state.url), videoModel: client.model, videoProvider: client.videoProvider, ...(state.nativeMetadata ? { nativeMetadata: state.nativeMetadata } : {}) };
      await onProgress?.(state.progress, state.label);
      await delay(client.pollMs, undefined, { signal: combined });
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) throw Object.assign(new CompatibleMediaError('原生视频等待超时，请通过原任务 ID 继续查询；未重新提交', 'MODEL_TIMEOUT'), { taskId });
    throw Object.assign(error, { taskId });
  }
}
