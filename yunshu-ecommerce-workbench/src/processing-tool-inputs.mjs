const defaults = {
  quality: { maxSourcePixels: 1920 * 1080, maxOutputPixels: 3840 * 2160, maxDuration: 300, maxFrames: 18000 },
  erase: { maxSourcePixels: 2560 * 1440, maxOutputPixels: 3840 * 2160, maxDuration: 300, maxFrames: 18000 },
};
const positive = value => Number.isFinite(value) && value > 0;
function limitsFor(tool, info) {
  const fallback = defaults[tool] || defaults.quality;
  const supplied = info?.toolLimits?.[tool] || info?.limits || {};
  return Object.fromEntries(Object.entries({ ...fallback, ...supplied }).filter(([, value]) => positive(value)));
}
const pixelLabel = value => `${Math.round(value / 10000)}万像素`;
const timeLabel = value => value >= 60 && value % 60 === 0 ? `${value / 60}分钟` : `${value}秒`;

export function processingInputLimitsHint(tool, info) {
  const limits = limitsFor(tool, info);
  return `${tool === 'quality' ? '专业增强' : 'AI擦除'}支持源画面不超过${pixelLabel(limits.maxSourcePixels)}${tool === 'quality' && limits.maxSourcePixels === 1920 * 1080 ? '（例如1920×1080）' : ''}，最长${timeLabel(limits.maxDuration)}；插帧另有输入限制。`;
}

/** Preflight known metadata only. Unknown frame rates stay unknown; the server probes the real file. */
export function processingInputIssue(tool, source, settings = {}, info) {
  if (!['quality', 'erase'].includes(tool) || !(settings.processingMethod === 'ai' || tool === 'quality' && settings.version === 'professional')) return null;
  if (!source) return '请先选择要处理的视频。';
  const limits = limitsFor(tool, info);
  const { width, height, duration, fps } = source;
  const pixels = positive(width) && positive(height) ? width * height : undefined;
  const label = tool === 'quality' ? '专业增强' : 'AI擦除';
  if (positive(pixels) && pixels > limits.maxSourcePixels) return `${label}源画面最多${pixelLabel(limits.maxSourcePixels)}，当前为${width}×${height}；请先缩小源片或改用基础处理。`;
  if (positive(duration) && duration > limits.maxDuration) return `${label}最长支持${timeLabel(limits.maxDuration)}，请先裁剪片段。`;
  if (positive(fps) && fps > (limits.maxFps || 120)) return `${label}源帧率不能超过${limits.maxFps || 120}fps，请先降低源帧率。`;
  const outputFps = settings.fps === 'original' || settings.fps === undefined ? fps : Number(settings.fps);
  if (positive(duration) && positive(outputFps)) {
    const frames = Math.ceil(duration * outputFps);
    if (frames > limits.maxFrames || positive(pixels) && positive(limits.maxTotalSourcePixels) && frames * pixels > limits.maxTotalSourcePixels) return `${label}超过本机可处理的总帧数或总画面预算，请先缩短片段或降低帧率。`;
  }
  if (tool === 'quality' && positive(pixels)) {
    const ratios = { '9:16': 9 / 16, '16:9': 16 / 9, '1:1': 1, '3:4': 3 / 4, '4:3': 4 / 3, '21:9': 21 / 9 };
    const ratio = ratios[settings.ratio] || width / height;
    const side = { '480p': 480, '720p': 720, '768P': 768, '1080p': 1080, '2K': 1440, '4K': 2160 }[settings.resolution] || Math.min(width, height);
    const outWidth = Math.max(2, Math.round((ratio >= 1 ? side * ratio : side) / 2) * 2);
    const outHeight = Math.max(2, Math.round((ratio >= 1 ? side : side / ratio) / 2) * 2);
    if (outWidth * outHeight > limits.maxOutputPixels) return `${label}所选画幅与分辨率超过输出像素上限，请降低分辨率或调整画幅。`;
  }
  if (tool === 'quality' && settings.neuralFrameInterpolation) {
    if (!info?.neuralFrameInterpolation) return 'RIFE神经插帧模型尚未安装。';
    const rife = { maxDuration: 30, maxSourceFrames: 300, maxPixels: 1280 * 720, ...info?.interpolation?.limits };
    if (!positive(Number(settings.fps)) || settings.fps === 'original') return '神经插帧需选择30或60fps目标帧率。';
    if (positive(duration) && duration > rife.maxDuration || positive(pixels) && pixels > rife.maxPixels || positive(duration) && positive(fps) && Math.ceil(duration * fps) > rife.maxSourceFrames) return `神经插帧限${timeLabel(rife.maxDuration)}、${rife.maxSourceFrames}源帧及${pixelLabel(rife.maxPixels)}，请先裁剪或缩小。`;
    if (positive(fps) && Number(settings.fps) <= fps) return '神经插帧的目标帧率需高于源帧率。';
  }
  return null;
}
