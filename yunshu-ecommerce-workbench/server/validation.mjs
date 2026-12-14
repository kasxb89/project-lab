import { videoModelMaxTargetDuration } from '../shared/video-duration-limits.mjs';
export class HttpError extends Error {
  constructor(status, message, code = 'INVALID_REQUEST') { super(message); this.status = status; this.code = code; }
}
const bad = message => { throw new HttpError(400, message); };
export const DEFAULT_SETTINGS = { ratio: '9:16', resolution: '768P', duration: 12, audio: true, videoModel: 'MiniMax-H3', imageModel: 'gpt-image-2' };
export const DEFAULT_OPTIONS = { preserveCamera: true, preserveMotion: true, preserveDialogue: true, removeText: true };
export const ASSET_KINDS = ['image', 'reference', 'product', 'person', 'background', 'audio', 'frame'];
export function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad(`${name} 必须是对象`);
  return value;
}
export function text(value, name, max, fallback = '') {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || value.length > max) bad(`${name} 必须是 ${max} 字以内的文本`);
  return value;
}
export function ids(value, name, max) {
  if (!Array.isArray(value) || value.length > max || value.some(id => typeof id !== 'string' || id.length > 100)) bad(`${name} 格式错误或超过 ${max} 项`);
  if (new Set(value).size !== value.length) bad(`${name} 不能包含重复素材`);
  return value;
}
export function settings(value, existing = DEFAULT_SETTINGS) {
  object(value, '视频设置');
  const merged = { ...existing, ...Object.fromEntries(Object.entries(value).filter(([key]) => key in DEFAULT_SETTINGS)) };
  if (!['9:16', '16:9', '1:1', '3:4', '4:3', '21:9'].includes(merged.ratio)) bad('不支持的画面比例');
  if (!['480p', '720p', '768P', '1080p', '2K'].includes(merged.resolution)) bad('不支持的分辨率');
  const maximum = videoModelMaxTargetDuration(merged.videoModel);
  if (!Number.isFinite(merged.duration) || merged.duration < 4 || merged.duration > maximum) bad(`目标时长必须在 4–${maximum} 秒之间；超过60秒仅支持H3`);
  if (typeof merged.audio !== 'boolean') bad('声音设置必须是布尔值');
  merged.imageModel = text(merged.imageModel, '生图模型', 100);
  merged.videoModel = text(merged.videoModel, '生视频模型', 100);
  if (!merged.imageModel || !merged.videoModel) bad('模型名称不能为空');
  return merged;
}
export function options(value, existing = DEFAULT_OPTIONS) {
  object(value, '复刻选项');
  const merged = { ...existing };
  for (const key of Object.keys(DEFAULT_OPTIONS)) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'boolean') bad(`${key} 必须是布尔值`);
      merged[key] = value[key];
    }
  }
  return merged;
}
export function validateAssetReferences(project, assetMap, { requireReference = false } = {}) {
  if (project.referenceId) {
    const reference = assetMap.get(project.referenceId);
    if (!reference || reference.kind !== 'reference') bad('参考视频不存在或素材类型错误');
  } else if (requireReference) bad('请先上传参考视频');
  for (const id of project.assetIds) {
    const asset = assetMap.get(id);
    const assigned = project.assetRoles?.[id];
    if (!asset || asset.archived || (!['image', 'product', 'person', 'background', 'audio'].includes(asset.kind) && !(asset.kind === 'frame' && ['person', 'product', 'background'].includes(assigned)))) bad('替换素材不存在或素材类型错误');
  }
  for (const id of project.frameIds) {
    if (assetMap.get(id)?.kind !== 'frame') bad('关键帧不存在或素材类型错误');
  }
}
/** Validate task-local purposes without changing the library's asset classification. */
export function validateRoleReferences(project, assetMap, recordMap) {
  if (project.assetRoles !== undefined) {
    object(project.assetRoles, '素材用途');
    const allowed = ['product', 'person', 'background', 'audio', 'reference'];
    for (const [id, role] of Object.entries(project.assetRoles)) {
      const asset = assetMap.get(id);
      if (!project.assetIds.includes(id) || !asset || !allowed.includes(role)) bad('素材用途必须对应当前项目的已选素材');
      const type = asset.mime?.split('/')[0];
      if (type === 'audio' ? role !== 'audio' : type !== 'image' || !['person', 'product', 'background'].includes(role)) bad('素材用途与媒体类型不匹配');
    }
  }
  if (project.roleIds !== undefined) {
    project.roleIds = ids(project.roleIds, '角色列表', 10);
    for (const id of project.roleIds) {
      const role = recordMap?.get(id);
      if (!role || role.type !== 'role' || role.archived || role.data?.authorized !== true) bad('角色不存在、已归档或尚未确认素材授权');
      for (const assetId of [...(role.data.imageIds || []).filter(Boolean), ...(role.data.audioId ? [role.data.audioId] : [])]) {
        if (!assetMap.get(assetId) || assetMap.get(assetId).archived) bad('角色引用的素材不可用，请编辑角色档案');
      }
    }
  }
  if (project.speech !== undefined) {
    object(project.speech, '配音设置');
    const { enabled, roleId, replaceAudio } = project.speech;
    if (typeof enabled !== 'boolean' || typeof replaceAudio !== 'boolean' || typeof roleId !== 'string') bad('配音设置格式无效');
    if (enabled) {
      const role = recordMap?.get(roleId);
      if (!role || role.type !== 'role' || role.archived || role.data?.authorized !== true || !role.data?.voice?.id) bad('配音角色尚未建立已授权的可用音色');
    }
    project.speech = { enabled, roleId, replaceAudio };
  }
}
export function analysis(value, project, assetMap) {
  object(value, '分镜分析');
  if (!Array.isArray(value.scenes) || !value.scenes.length || value.scenes.length > 60) bad('分镜数量必须在 1–60 个之间');
  const scenes = value.scenes.map(scene => {
    object(scene, '分镜');
    if (!Number.isFinite(scene.start) || !Number.isFinite(scene.end) || scene.start < 0 || scene.end <= scene.start) bad('分镜开始和结束时间必须有效，结束时间必须晚于开始时间');
    const id = text(scene.id, '分镜 ID', 100);
    if (!id) bad('分镜 ID 不能为空');
    const checked = {
      id, start: scene.start, end: scene.end, title: text(scene.title, '分镜标题', 200),
      description: text(scene.description, '画面描述', 8000), dialogue: text(scene.dialogue, '对白', 8000),
      camera: text(scene.camera, '镜头描述', 2000), replacementPrompt: text(scene.replacementPrompt, '替换提示词', 12000),
    };
    if (scene.frameId) {
      if (!project.frameIds.includes(scene.frameId) || assetMap.get(scene.frameId)?.kind !== 'frame') bad('分镜关键帧不属于本项目');
      checked.frameId = scene.frameId;
    }
    if (scene.sourceStart !== undefined || scene.sourceEnd !== undefined) {
      const duration = assetMap.get(project.referenceId)?.duration;
      if (!Number.isFinite(scene.sourceStart) || !Number.isFinite(scene.sourceEnd) || scene.sourceStart < 0 || scene.sourceEnd <= scene.sourceStart || (duration && scene.sourceEnd > duration + 0.01)) bad('来源镜头时间必须位于参考视频内，结束晚于开始');
      checked.sourceStart = scene.sourceStart; checked.sourceEnd = scene.sourceEnd;
    }
    if (scene.assetIds !== undefined) {
      checked.assetIds = ids(scene.assetIds, '分镜替换素材', 18);
      if (checked.assetIds.some(id => !project.assetIds.includes(id))) bad('分镜素材必须来自本项目的替换素材');
    }
    for (const key of ['shotSize', 'action', 'expression', 'props', 'sound', 'marketingRole']) {
      if (scene[key] !== undefined) checked[key] = text(scene[key], key, 2000);
    }
    const old = project.analysis?.scenes.find(item => item.id === scene.id);
    if (old?.dialogueStatus && scene.dialogue === old.dialogue) checked.dialogueStatus = old.dialogueStatus;
    return checked;
  });
  if (new Set(scenes.map(scene => scene.id)).size !== scenes.length) bad('分镜 ID 不能重复');
  const metadata = Object.fromEntries(['analysisModel', 'sourceDuration', 'analysisProvider', 'analysisMethod', 'audioAnalyzed', 'audioTranscribed', 'videoFps', 'usage'].filter(key => project.analysis?.[key] !== undefined).map(key => [key, structuredClone(project.analysis[key])]));
  return { summary: text(value.summary, '分析摘要', 8000), scenes, notes: Array.isArray(value.notes) ? value.notes.map(note => text(note, '分析提示', 2000)).slice(0, 30) : [], mode: project.analysis?.mode || 'manual', ...metadata, targetDuration: project.settings.duration };
}
export function generationOperation(value) {
  object(value, '生成步骤');
  if (!['images', 'videos', 'compose', 'all'].includes(value.phase)) bad('生成步骤须为 images、videos、compose 或 all');
  const result = { phase: value.phase };
  if (value.sceneId !== undefined) { result.sceneId = text(value.sceneId, '分镜 ID', 100); if (!result.sceneId || ['compose', 'all'].includes(result.phase)) bad('该步骤不能指定单镜头'); }
  return result;
}
export function validateTimeline(project) {
  if (!project.analysis?.scenes?.length) bad('请先完成参考视频分析并确认分镜');
  let previousEnd = 0;
  for (const scene of project.analysis.scenes) {
    if (Math.abs(scene.start - previousEnd) > 0.005) bad('分镜时间轴必须从 0 秒开始，按顺序连续排列，不能留空或重叠');
    if (!Number.isFinite(scene.end) || scene.end <= scene.start) bad('分镜结束时间必须晚于开始时间');
    if (!scene.description.trim() || !scene.replacementPrompt.trim()) bad('每个分镜都需要画面描述和替换提示词');
    previousEnd = scene.end;
  }
  if (Math.abs(previousEnd - project.settings.duration) > 0.005) bad(`分镜总时长须覆盖目标时长 ${project.settings.duration} 秒`);
}
