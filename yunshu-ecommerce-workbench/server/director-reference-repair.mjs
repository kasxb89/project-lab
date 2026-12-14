import { createHash } from 'node:crypto';
import { validateVideoDirectorPlan } from './video-director-plan.mjs';
import { HttpError } from './validation.mjs';

const hash = content => createHash('sha256').update(content).digest('hex');
const invalid = message => { throw new HttpError(409, message, 'DIRECTOR_REFERENCE_REPAIR_INVALID'); };
function original(task) {
  const content = task.checkpoint?.results?.text?.content;
  if (task.tool !== 'director' || task.mode !== 'live' || !task.checkpoint?.completed?.text || typeof content !== 'string') invalid('原任务没有完整的已保存导演稿，不能本地补绑定');
  let plan; try { plan = JSON.parse(content); } catch { invalid('原导演稿不是完整 JSON，不能本地补绑定'); }
  if (!Array.isArray(plan?.scenes)) invalid('原导演稿没有可恢复的镜头');
  return { content, plan, fingerprint: hash(content) };
}
export function directorReferenceRepairInfo(task, assets) {
  try {
    const { plan, fingerprint } = original(task);
    if (task.directorReferenceRepair || !['failed', 'cancelled'].includes(task.status)) return undefined;
    const covered = new Set([...(plan.audioAssetIds || []), ...plan.scenes.flatMap(scene => scene.assetIds || [])]);
    const missing = assets.filter(asset => !covered.has(asset.id));
    if (!missing.length || missing.some(asset => asset.archived || !asset.mime?.startsWith('image/'))) return undefined;
    // Everything except coverage must already be valid. This does not offer a
    // shortcut around an invalid timeline, unknown references or missing subject.
    const probe = structuredClone(plan);
    probe.scenes[0].assetIds = [...(probe.scenes[0].assetIds || []), ...missing.map(asset => asset.id)];
    validateVideoDirectorPlan(probe, { assets, duration: task.settings.duration });
    return { fingerprint, missingAssetIds: missing.map(asset => asset.id), scenes: plan.scenes.map((scene, index) => ({ id: scene.id || `director-scene-${index + 1}`, title: scene.title, start: scene.start, end: scene.end })) };
  } catch { return undefined; }
}
export function prepareDirectorReferenceRepair(task, input, assets) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['fingerprint', 'sceneId', 'assetIds'].includes(key))) invalid('本地补绑定只接受原稿指纹、现有镜头与遗漏图片');
  const info = directorReferenceRepairInfo(task, assets);
  if (!info || input.fingerprint !== info.fingerprint) invalid('原稿或素材已改变，请重新读取原任务');
  if (!info.scenes.some(scene => scene.id === input.sceneId)) invalid('只能选择原稿已有镜头');
  if (!Array.isArray(input.assetIds) || !input.assetIds.length || new Set(input.assetIds).size !== input.assetIds.length || input.assetIds.some(id => !info.missingAssetIds.includes(id)) || info.missingAssetIds.some(id => !input.assetIds.includes(id))) invalid('须保留并补齐全部遗漏图片，不能新增或替换素材');
  const repair = { version: 1, fingerprint: info.fingerprint, sceneId: input.sceneId, assetIds: [...input.assetIds], purpose: 'supporting-reference', modelRequests: 0 };
  applyDirectorReferenceRepair(task, repair, assets);
  return repair;
}
export function applyDirectorReferenceRepair(task, repair, assets) {
  const { content, plan } = original(task);
  if (!repair || repair.version !== 1 || repair.fingerprint !== hash(content) || repair.purpose !== 'supporting-reference' || repair.modelRequests !== 0 || !Array.isArray(repair.assetIds) || !repair.assetIds.length || new Set(repair.assetIds).size !== repair.assetIds.length) invalid('已保存的本地补绑定记录无效');
  const scene = plan.scenes.find((scene, index) => (scene.id || `director-scene-${index + 1}`) === repair.sceneId);
  if (!scene) invalid('本地补绑定引用的原镜头已不存在');
  const covered = new Set(plan.scenes.flatMap(scene => scene.assetIds || []));
  if (repair.assetIds.some(id => covered.has(id) || !task.assetIds.includes(id) || !assets.some(asset => asset.id === id && !asset.archived && asset.mime?.startsWith('image/')))) invalid('辅助参考必须为原任务已选择、尚未使用的真实图片');
  scene.assetIds = [...scene.assetIds, ...repair.assetIds];
  scene.supportingAssetIds = [...(scene.supportingAssetIds || []), ...repair.assetIds];
  return validateVideoDirectorPlan(plan, { assets, duration: task.settings.duration });
}
