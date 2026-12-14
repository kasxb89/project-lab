import { planningSettings } from '../shared/planning-settings.mjs';
import { cloneRequestPrompt } from './clone-modes.mjs';

export const cloneReconstructionModel = model => model?.protocol === 'happywan-videos';
export const cloneReconstructionConfirmed = draft => !!(draft.directorPlan && draft.directorTaskId && draft.cloneReferenceId);
export const characterReplacementModel = model => model?.protocol === 'happywan-videos' && model?.capabilities?.characterReplacement?.maxVideos === 1 && model.capabilities.characterReplacement.maxImages === 1;

export function characterReplacementIssue(model, assets, assetRoles={}) {
  if (!characterReplacementModel(model)) return '请选择支持人物替换且已接通的 HappyWan 模型。';
  const videos=assets.filter(asset=>asset.mime?.startsWith('video/')), images=assets.filter(asset=>asset.mime?.startsWith('image/'));
  if (videos.length!==1 || assets.some(asset=>!/^image\/|^video\//.test(asset.mime||''))) return '人物替换需要一段原视频和一张新主人公照片，不支持附加声音。';
  if (images.length!==1 || assets.length!==2) return '请上传一张新主人公照片；人物替换只使用一段原视频和一张照片。';
  if (assetRoles[videos[0].id]!=='reference' || assetRoles[images[0].id]!=='person') return '请将原视频设为参考、新主人公照片设为人物。';
  const source=videos[0],caps=model.capabilities.characterReplacement;
  if (!['video/mp4','video/quicktime'].includes(source.mime)) return '人物替换原视频支持 MP4、MOV，请转换格式后重新上传。';
  if (Number.isFinite(source.duration) && (source.duration<caps.minSourceDuration || source.duration>caps.maxSourceDuration)) return `人物替换原视频需为 ${caps.minSourceDuration}–${caps.maxSourceDuration} 秒，请先剪辑。`;
  if (source.size>200*1024*1024) return '人物替换原视频不能超过 200 MB。';
  return undefined;
}

export function characterReplacementRequest(draft, assets) {
  const source=assets.find(asset=>draft.selected.includes(asset.id)&&asset.mime?.startsWith('video/'));
  const settings={...draft.settings,characterReplacement:true,...(Number.isFinite(source?.duration)?{duration:source.duration}:{})};
  for (const key of ['cloneReconstruction','native','providerParams','targetDuration']) delete settings[key];
  return {tool:'clone',skill:'元素替换',prompt:cloneRequestPrompt('元素替换',draft.prompt),assetIds:[...draft.selected],assetRoles:{...draft.assetRoles},roleIds:[],settings};
}

export function cloneReconstructionRequest(draft) {
  const confirmed = cloneReconstructionConfirmed(draft) && draft.director !== true, input = !confirmed && draft.cloneReferenceId ? restoreCloneAnalysisInputs(draft) : draft, tool = confirmed ? 'video' : 'director', settings = {...draft.settings};
  delete settings.cloneReconstruction;
  return {tool, prompt:cloneRequestPrompt(draft.skill, draft.prompt), assetIds:[...input.selected], roleIds:[...input.roleIds], assetRoles:{...input.assetRoles}, skill:draft.skill,
    settings:planningSettings({...settings, ...(confirmed ? {} : {cloneReconstruction:true})}, tool),
    ...(confirmed ? {directorPlan:draft.directorPlan, cloneAnalysisTaskId:draft.directorTaskId} : {cloneUserPrompt:draft.prompt})};
}

export function cloneReconstructionApplication(task) {
  const reconstruction = task.metadata?.cloneReconstruction;
  if (reconstruction?.method !== 'sampled-frame-script') return undefined;
  if (!Array.isArray(reconstruction.generationAssetIds) || !reconstruction.generationAssetIds.length || typeof reconstruction.sourceVideoId !== 'string' || !Array.isArray(reconstruction.samples)) throw new Error('视频重建分析缺少实际采样图记录，请核对原分析任务。');
  const selected = [...reconstruction.generationAssetIds];
  return {selected, prompt:reconstruction.userPrompt ?? '', cloneReferenceId:reconstruction.sourceVideoId, cloneFrameIds:reconstruction.samples.map(sample=>sample.assetId), assetRoles:Object.fromEntries(selected.map(id=>[id,task.assetRoles?.[id] || 'reference']))};
}

export function restoreCloneAnalysisInputs(draft) {
  if (!draft.cloneReferenceId) return draft;
  const selected = [...new Set([...draft.selected.filter(id=>!draft.cloneFrameIds?.includes(id)), draft.cloneReferenceId])];
  return {...draft, selected, assetRoles:Object.fromEntries(selected.map(id=>[id, draft.assetRoles[id] || 'reference'])), cloneReferenceId:undefined, cloneFrameIds:undefined, directorPlan:undefined, directorTaskId:undefined};
}
