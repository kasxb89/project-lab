// Metaso's current H3 page: https://metaso.cn/minimax-h3 (2026-10-21).
// Single-generation limits are separate from the application's target duration.
export const H3_MAX_TARGET_DURATION = 240;
export const DEFAULT_VIDEO_MAX_TARGET_DURATION = 60;
export function videoModelMaxTargetDuration(modelOrId) {
  if (modelOrId && typeof modelOrId === 'object' && typeof modelOrId.protocol === 'string') {
    if (modelOrId.protocol === 'metaso-h3') return H3_MAX_TARGET_DURATION;
    if (modelOrId.protocol === 'ycapi') return stagedVideoTargetDurationRange(modelOrId)?.max ?? videoTargetDurationRange(modelOrId.capabilities).max;
    return DEFAULT_VIDEO_MAX_TARGET_DURATION;
  }
  const id = typeof modelOrId === 'string' ? modelOrId : modelOrId?.id;
  return typeof id === 'string' && ['minimax-h3', 'ycapi-minimax-h3'].includes(id.toLowerCase()) ? H3_MAX_TARGET_DURATION : DEFAULT_VIDEO_MAX_TARGET_DURATION;
}
export const H3_GENERATION_DURATION_LIMITS=Object.freeze({
  '480p':Object.freeze({min:4,max:30}),
  '768P':Object.freeze({min:4,max:30}),
  '1080p':Object.freeze({min:4,max:30}),
  '2K':Object.freeze({min:4,max:15}),
});
export function h3GenerationDurationLimit(resolution){return Object.entries(H3_GENERATION_DURATION_LIMITS).find(([key])=>key.toLowerCase()===String(resolution).toLowerCase())?.[1];}
export function videoTargetDurationRange(capabilities){
  if (capabilities?.staged) return {min:capabilities.staged.minSegmentDuration,max:capabilities.staged.maxTargetDuration};
  const durations=capabilities?.durations?.filter(value=>Number.isInteger(value))||[];
  return {min:durations.length?Math.min(...durations):4,max:durations.length?Math.max(...durations):60};
}
export function validVideoTargetDuration(duration,capabilities){
  const range=videoTargetDurationRange(capabilities);
  return Number.isInteger(duration)&&duration>=range.min&&duration<=range.max&&(Boolean(capabilities?.staged)||!capabilities?.durations?.length||capabilities.durations.includes(duration));
}
export function stagedVideoTargetDurationRange(model) {
  const staged = model?.protocol === 'ycapi' && model?.capabilities?.staged;
  return staged && Number.isInteger(staged.minSegmentDuration) && Number.isInteger(staged.maxTargetDuration) ? { min: staged.minSegmentDuration, max: staged.maxTargetDuration } : undefined;
}
export function validStagedVideoTargetDuration(duration, model) {
  const range = stagedVideoTargetDurationRange(model);
  return Boolean(range && Number.isInteger(duration) && duration >= range.min && duration <= range.max);
}
export function videoDurationHint(model,resolution){
  const range=videoTargetDurationRange(model?.capabilities),limit=Object.entries(model?.capabilities?.generationDurationLimits||{}).find(([key])=>key.toLowerCase()===String(resolution).toLowerCase())?.[1];
  return limit?`目标时长 ${range.min}–${range.max} 秒；当前 ${resolution} 规格单次上限 ${limit.max} 秒，超出按段生成后合成。${model?.protocol === 'ycapi' && model.capabilities?.staged ? `最多 ${model.capabilities.staged.maxSegments} 段，按顺序拼接；不足 4 秒的末段生成后裁剪。` : ''}`:'';
}
