export const NATIVE_QUALITY_MODEL_ID = 'ycapi-aliyun-video-superres';
export const NATIVE_QUALITY_SKILL = '视频超分';
export const NATIVE_QUALITY_LIMITS = Object.freeze({ maxBytes: 50 * 1024 * 1024, minEdge: 360, maxPixels: 3584000, maxDuration: 300, scale: 2, minBitrate: 1, maxBitrate: 20, defaultBitrate: 10 });
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const bitrateValue = value => {
  if (!Number.isInteger(value) || value < NATIVE_QUALITY_LIMITS.minBitrate || value > NATIVE_QUALITY_LIMITS.maxBitrate) throw new Error('输出码率须为 1–20 Mbps 的整数');
  return value;
};
export const nativeQualityModel = catalog => (catalog?.videos || []).find(model => model.id === NATIVE_QUALITY_MODEL_ID);
export const readyNativeQuality = model => Boolean(model?.id === NATIVE_QUALITY_MODEL_ID && model.kind === 'video' && model.protocol === 'ycapi' && model.configured === true && model.configurationStatus === 'ready' && model.executionMode === 'live');
export const isNativeQualityTask = task => Boolean(task?.tool === 'video' && task.settings?.modelId === NATIVE_QUALITY_MODEL_ID && task.skill === NATIVE_QUALITY_SKILL);

/** assets comes from the current authenticated workspace's existing asset list.
 * Only an owned local ID enters the request; the server probes the actual file
 * again before quoting/submitting. Missing metadata is never guessed here.
 */
export function nativeQualityRequest({ model, video, assets, bitrate = NATIVE_QUALITY_LIMITS.defaultBitrate }) {
  if (!readyNativeQuality(model)) throw new Error('视频超分模型尚未配置，请稍后重试');
  if (!uuid(video?.id) || !Array.isArray(assets)) throw new Error('请选择当前资产库中已有的视频');
  const source = assets.find(asset => asset?.id === video.id && !asset.archived);
  if (!source || !source.mime?.startsWith('video/')) throw new Error('所选视频已缺失、归档或不属于当前资产库');
  if (!positive(source.size) || source.size > NATIVE_QUALITY_LIMITS.maxBytes) throw new Error('视频超分上传限 50 MB，请先裁剪或压缩视频');
  for (const key of ['width', 'height', 'duration', 'fps']) if (source[key] !== undefined && !positive(source[key])) throw new Error('视频实际尺寸、时长或帧率无效，请重新核验素材');
  if (source.duration !== undefined && source.duration > NATIVE_QUALITY_LIMITS.maxDuration) throw new Error('视频超分支持 300 秒以内的视频，请先裁剪');
  if (source.width !== undefined && source.height !== undefined) {
    if (!Number.isInteger(source.width) || !Number.isInteger(source.height) || Math.min(source.width, source.height) < NATIVE_QUALITY_LIMITS.minEdge || source.width * source.height > NATIVE_QUALITY_LIMITS.maxPixels) throw new Error('视频超分要求源视频短边至少 360 像素，总像素不超过 3,584,000；固定放大 2 倍');
  }
  return { tool: 'video', skill: NATIVE_QUALITY_SKILL, prompt: '', assetIds: [source.id], settings: { modelId: NATIVE_QUALITY_MODEL_ID, providerParams: { bitrate: bitrateValue(bitrate) } } };
}

/** Local approval guard, separate from the server's fresh quote fingerprint. */
export function nativeQualitySnapshot({ scope, video, bitrate = NATIVE_QUALITY_LIMITS.defaultBitrate, clip }) {
  if (typeof scope !== 'string' || !scope || !uuid(video?.id)) throw new Error('视频超分确认对象无效，请重新选择');
  return JSON.stringify({ scope, modelId: NATIVE_QUALITY_MODEL_ID, bitrate: bitrateValue(bitrate), source: { id: video.id, size: video.size, mime: video.mime, width: video.width, height: video.height, duration: video.duration, fps: video.fps, archived: video.archived === true }, ...(clip ? { clip: { uid: clip.uid, id: clip.id, start: clip.start, end: clip.end, speed: clip.speed, volume: clip.volume } } : {}) });
}
