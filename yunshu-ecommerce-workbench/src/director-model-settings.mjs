import { normalizeModelParameterSettings, synchronizeModelParameterSettings } from '../shared/model-parameter-settings.mjs';
import { validVideoTargetDuration } from '../shared/video-duration-limits.mjs';

// Switching a renderer does not edit the saved story. Retain authoring settings
// and adapt only supported generation durations; incompatibility is explicit.
export function preserveDirectorModelSettings(previous, next, model, { planning = false, plan, taskDuration, taskSettings = {} } = {}) {
  const rendererChanged = previous.modelId !== next.modelId || previous.providerParams?.mode !== next.providerParams?.mode;
  if (!model || !rendererChanged || !planning && !plan && !taskDuration) return next;
  const duration = plan?.scenes?.at(-1)?.end ?? taskDuration ?? previous.targetDuration ?? previous.duration;
  const authoring={ratio:previous.ratio??taskSettings.ratio,audio:previous.audio??taskSettings.audio,language:previous.language??taskSettings.language};
  const references=new Set((plan?.scenes||[]).flatMap(scene=>scene.assetIds||[]));
  const referenceMode=previous.modelId!==next.modelId&&plan&&(references.size>1||model.id==='ycapi-minimax-h3')&&model.paramSchema?.mode?.options?.some(option=>option.value==='reference');
  const preserved = { ...next, ...authoring,...(referenceMode?{providerParams:{...next.providerParams,mode:'reference'}}:{}) };
  if (planning) return { ...preserved, duration, targetDuration: undefined };
  if (model.capabilities?.staged && validVideoTargetDuration(duration, model.capabilities)) return { ...normalizeModelParameterSettings({ ...preserved, targetDuration: duration }, model), ...authoring };
  if (validVideoTargetDuration(duration, model.capabilities)) return { ...synchronizeModelParameterSettings({ ...preserved, duration, targetDuration: undefined }, model), ...authoring };
  return preserved;
}
export function directorModelDurationIssue(plan, settings) {
  const expected = plan?.scenes?.at(-1)?.end, actual = settings.targetDuration ?? settings.duration;
  return Number.isFinite(expected) && expected !== actual ? `已保留原导演稿（${expected}秒）。当前模型设置为${actual}秒，请选择支持原时长的模型或调整视频设置；不会自动重新编导。` : '';
}
