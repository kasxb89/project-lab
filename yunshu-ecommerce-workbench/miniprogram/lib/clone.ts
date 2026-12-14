import { config } from '../config';
import type { Asset, CreativeInput, ModelDescriptor } from './business';
import { materialRole, materialType } from './creation';
import type { LocalStorage } from './creation';

export const CLONE_LANGUAGES = ['无文案', '中文', '英文', '泰国', '马来西亚', '巴西', '不限'];
export interface CloneDraft {
  prompt: string; modelId: string; ratio: string; resolution: string; duration: number;
  audio: boolean; language: string; assetIds: string[]; assetRoles: Record<string, string>;
  roleIds?:string[];
  requireModelSelection?:boolean;
}
const idPattern = /^[a-f0-9-]{36}$/;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function key(owner: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(owner) || owner === 'anonymous') throw new Error('请先登录创作账号');
  return 'yunshu.mp.clone-draft.v1:' + encodeURIComponent(config.apiBaseUrl) + ':' + owner;
}
export function blankClone(): CloneDraft {
  return { prompt: '', modelId: '', ratio: '9:16', resolution: '480p', duration: 20, audio: true, language: '中文', assetIds: [], assetRoles: {} };
}
export function normalizeClone(value: unknown): CloneDraft {
  const draft = blankClone(); if (!object(value)) return draft;
  for (const field of ['prompt', 'modelId', 'ratio', 'resolution', 'language'] as const)
    if (typeof value[field] === 'string') draft[field] = value[field].slice(0, field === 'prompt' ? 16000 : 200);
  if (typeof value.duration === 'number' && Number.isFinite(value.duration)) draft.duration = value.duration;
  if (typeof value.audio === 'boolean') draft.audio = value.audio;
  if(typeof value.requireModelSelection==='boolean')draft.requireModelSelection=value.requireModelSelection;
  if (!CLONE_LANGUAGES.includes(draft.language)) draft.language = '中文';
  draft.assetIds = Array.isArray(value.assetIds) ? [...new Set(value.assetIds.filter((id): id is string => typeof id === 'string' && idPattern.test(id)))].slice(0, 50) : [];
  if(value.roleIds!==undefined){if(!Array.isArray(value.roleIds)||value.roleIds.length>10||new Set(value.roleIds).size!==value.roleIds.length||value.roleIds.some(id=>typeof id!=='string'||!idPattern.test(id)))throw new Error('原角色绑定记录无效，未替换草稿');draft.roleIds=[...value.roleIds] as string[];}
  if (object(value.assetRoles)) for (const id of draft.assetIds) {
    const role = value.assetRoles[id];
    if (typeof role === 'string' && ['product', 'person', 'background', 'reference', 'audio'].includes(role)) draft.assetRoles[id] = role;
  }
  return draft;
}
export function loadClone(storage: LocalStorage, owner: string): CloneDraft { return normalizeClone(storage.getStorageSync(key(owner))); }
export function saveClone(storage: LocalStorage, owner: string, draft: CloneDraft): void { storage.setStorageSync(key(owner), normalizeClone(draft)); }
export function applyCloneModel(draft: CloneDraft, model: ModelDescriptor): CloneDraft {
  const caps = model.capabilities, durations = caps.durations.filter(value => Number.isFinite(value) && value >= 4);
  return { ...draft, modelId: model.id,requireModelSelection:false, ratio: caps.ratios.includes(draft.ratio) ? draft.ratio : caps.ratios[0] || '',
    resolution: caps.resolutions.find(value => value.toLowerCase() === draft.resolution.toLowerCase()) || caps.resolutions[0] || '',
    duration: durations.includes(draft.duration) ? draft.duration : durations.reduce((closest, value) => Math.abs(value - draft.duration) < Math.abs(closest - draft.duration) ? value : closest, durations[0] || 6) };
}
export function cloneLimits(model: ModelDescriptor): { maxImages: number; maxVideos: number; maxAudio: number; total: number } {
  const caps = model.capabilities, native = !!caps.maxGenerationDuration;
  return { maxImages: Math.min(caps.maxImages, native ? 40 : 9), maxVideos: Math.min(caps.maxVideos, native ? 40 : 3), maxAudio: Math.min(caps.maxAudio, native ? 40 : 3), total: native ? 40 : 15 };
}
export function cloneInput(draft: CloneDraft, model: ModelDescriptor | undefined, assets: Asset[]): CreativeInput {
  if (!model || model.id !== draft.modelId || model.kind !== 'video' || model.executionMode === 'unavailable') throw new Error('请选择已连接的复刻视频模型');
  const caps = model.capabilities;
  const resolution = caps.resolutions.find(value => value.toLowerCase() === draft.resolution.toLowerCase());
  if (!caps.ratios.includes(draft.ratio) || !resolution || !Number.isFinite(draft.duration) || draft.duration < 4 || !caps.durations.includes(draft.duration)) throw new Error('当前模型不支持所选比例、清晰度或目标时长，请重新选择');
  if (typeof draft.prompt !== 'string' || draft.prompt.length > 16000 || !CLONE_LANGUAGES.includes(draft.language) || typeof draft.audio !== 'boolean') throw new Error('复刻指令或语言、声音设置无效');
  if (new Set(draft.assetIds).size !== draft.assetIds.length || draft.assetIds.some(id => !idPattern.test(id))) throw new Error('参考素材编号无效，请重新选择');
  const materials = draft.assetIds.map(id => assets.find(asset => asset.id === id && !asset.archived));
  if (materials.some(asset => !asset)) throw new Error('部分参考素材已失效或归档，请重新选择');
  const selected = materials as Asset[];
  if (selected.some(asset => !/^(image|video|audio)\//.test(asset.mime))) throw new Error('复刻只接受图片、视频或音频素材');
  const images = selected.filter(asset => materialType(asset) === 'image'), videos = selected.filter(asset => materialType(asset) === 'video'), audio = selected.filter(asset => materialType(asset) === 'audio');
  if (!videos.length) throw new Error('请先选择原参考视频，复刻不能只提交图片或文字');
  const limits = cloneLimits(model);
  if (images.length > limits.maxImages || videos.length > limits.maxVideos || audio.length > limits.maxAudio || selected.length > limits.total)
    throw new Error(`此模型最多支持${limits.maxImages}张图片、${limits.maxVideos}段视频、${limits.maxAudio}段音频，合计${limits.total}项，请调整参考素材`);
  if (videos.some(asset => !Number.isFinite(asset.duration) || asset.duration! < 2 || asset.duration! > 120) || videos.reduce((sum, asset) => sum + asset.duration!, 0) > 120)
    throw new Error('原参考视频每段及总时长需为2–120秒；时长未知时请重新上传核验');
  const maximumAudio = caps.maxReferenceDuration || 15;
  if (audio.some(asset => !Number.isFinite(asset.duration) || asset.duration! < 2 || asset.duration! > maximumAudio) || audio.reduce((sum, asset) => sum + asset.duration!, 0) > maximumAudio)
    throw new Error(`声音参考每段需为2–${maximumAudio}秒，且总时长不能超过${maximumAudio}秒`);
  return { tool: 'clone', prompt: draft.prompt.trim(), assetIds: [...draft.assetIds],...(draft.roleIds?.length?{roleIds:[...draft.roleIds]}:{}),
    assetRoles: Object.fromEntries(selected.map(asset => [asset.id, materialRole(asset, draft.assetRoles)])),
    settings: { modelId: model.id, ratio: draft.ratio, resolution, duration: draft.duration, audio: draft.audio, language: draft.language, imageResolution: '1k', format: 'png' } };
}
