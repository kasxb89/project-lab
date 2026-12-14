import { H3_MAX_TARGET_DURATION } from '../shared/video-duration-limits.mjs';

export const connectedCreativeModel = model => model?.configured === true && model.executionMode === 'live' && model.configurationStatus === 'ready';

export function planningCapability(catalog, provider, materials = []) {
  const textModel = catalog.texts?.find(connectedCreativeModel);
  if (!textModel) return { issue: '脚本策划尚未接通文本模型，请在电商-api 启用已配置的文本渠道。' };
  if (materials.some(asset => asset.mime.startsWith('image/') || asset.mime.startsWith('video/')) && provider?.analysisConfigured !== true) {
    return { textModel, issue: '图片和视频的视觉解析尚未接通。可移除视觉素材后用文字策划；参考图仍可直接用于生图或视频生成。' };
  }
  return { textModel, issue: '' };
}

export function directorDurationChoices(model) {
  if (!connectedCreativeModel(model)) return [];
  const staged = model.capabilities?.staged;
  if (staged || model.protocol === 'metaso-h3') {
    const min = staged?.minSegmentDuration ?? 4, max = staged?.maxTargetDuration ?? H3_MAX_TARGET_DURATION;
    return Number.isInteger(min) && Number.isInteger(max) && min > 0 && max >= min && max <= H3_MAX_TARGET_DURATION ? Array.from({ length: max - min + 1 }, (_, index) => min + index) : [];
  }
  return [...new Set(model.capabilities?.durations?.filter(value => Number.isInteger(value) && value > 0) || [])].sort((a, b) => a - b);
}

export function directorPlanningDurationIssue(model, duration) {
  const choices = directorDurationChoices(model);
  if (!choices.length) return '尚未选择已接通的视频生成模型，请退出编导后选择模型。';
  return choices.includes(duration) ? '' : `当前脚本为 ${duration} 秒，${model.name} 不支持该时长。请在脚本设置选择 ${choices[0]}–${choices.at(-1)} 秒内的可用档位；原稿不会自动改写。`;
}

export const creationLanguageLabel = value => ({ '泰国': '泰语', '马来西亚': '马来语', '巴西': '葡萄牙语（巴西）' })[value] || value;
