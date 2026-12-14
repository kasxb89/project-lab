import { validateVideoDirectorPlan } from './video-director-plan.mjs';

/** Complete only references explicitly implied by a generated subject graph.
 * The public plan validator remains strict; this never chooses a new subject,
 * image, scene, line of dialogue or duration. Original provider text stays intact.
 */
export function normalizeGeneratedDirectorReferences(plan, options) {
  let originalError;
  try { return { director: validateVideoDirectorPlan(plan, options), additions: [] }; }
  catch (error) {
    if (error.code !== 'INVALID_VIDEO_DIRECTOR_PLAN') throw error;
    originalError = error;
  }
  // With no selected media there is exactly one possible binding: empty.
  // Supply only omitted arrays, never erase null, an explicit ID or bad timing.
  if (Array.isArray(options?.assets) && options.assets.length === 0 && Array.isArray(plan?.scenes) && plan.scenes.some(scene=>scene && typeof scene === 'object' && scene.assetIds === undefined)) {
    const candidate=structuredClone(plan), emptySceneBindings=[];
    for (const [index,scene] of candidate.scenes.entries()) if (scene && typeof scene === 'object' && scene.assetIds === undefined) {
      scene.assetIds=[];emptySceneBindings.push(scene.id || `director-scene-${index+1}`);
    }
    return {...normalizeGeneratedDirectorReferences(candidate,options),emptySceneBindings};
  }
  // A text-only brief can produce visual concepts, but it cannot establish a
  // reference identity. Preserve those concepts as explicit creative text;
  // never manufacture an asset or relax the public reference validator.
  if (Array.isArray(options?.assets) && /每个稳定主体需要至少一张所选参考图/.test(originalError.message)) {
    const concepts = [], ids = new Set();
    const hasControl = value => [...value].some(char => char < ' ' && !'\t\n\r'.includes(char) || char === '\u007f');
    const validText = (value, maximum) => typeof value === 'string' && value.length <= maximum && Boolean(value.trim()) && !hasControl(value);
    for (const subject of plan.subjects) {
      if (!subject || typeof subject !== 'object' || !validText(subject.id, 100) || !/^[\p{L}\p{N}_-]+$/u.test(subject.id.trim()) || ids.has(subject.id.trim()) || !validText(subject.title, 200) || !validText(subject.description, 4000) || !Array.isArray(subject.assetIds)) throw originalError;
      ids.add(subject.id.trim());
      if (!subject.assetIds.length) concepts.push({id:subject.id.trim(),title:subject.title.trim(),description:subject.description.trim()});
    }
    if (!concepts.length) throw originalError;
    const conceptIds = new Set(concepts.map(subject=>subject.id));
    const candidate = structuredClone(plan);
    candidate.subjects = candidate.subjects.filter(subject=>!conceptIds.has(subject.id.trim()));
    if (!Array.isArray(candidate.scenes)) throw originalError;
    for (const scene of candidate.scenes) {
      if (scene.subjectIds !== undefined && (!Array.isArray(scene.subjectIds) || new Set(scene.subjectIds).size !== scene.subjectIds.length || scene.subjectIds.some(id => !ids.has(id)))) throw originalError;
      if (scene.subjectIds !== undefined) scene.subjectIds = scene.subjectIds.filter(id=>!conceptIds.has(id));
    }
    if (candidate.constraints !== undefined && (typeof candidate.constraints !== 'string' || candidate.constraints.length > 3000 || hasControl(candidate.constraints))) throw originalError;
    candidate.constraints = [candidate.constraints?.trim(), '无参考素材的文字创作设定（仅以下主体不代表真实参考身份或外观还原）：', ...concepts.map(subject=>`${subject.title}：${subject.description}`)].filter(Boolean).join('\n');
    const normalized = normalizeGeneratedDirectorReferences(candidate,options);
    return {...normalized,textOnlySubjects:concepts.map(subject=>subject.id)};
  }
  if (!/稳定主体没有绑定其参考图|导演稿遗漏了所选图片或视频/.test(originalError.message)) throw originalError;
  // The initial strict pass has already checked the complete selected-asset
  // list and every subject definition before checking shot references.
  const images = new Set(options.assets.filter(asset => asset.mime.startsWith('image/')).map(asset => asset.id));
  const subjects = new Map((plan.subjects || []).map(subject => [subject.id.trim(), subject]));
  const candidate = structuredClone(plan), additions = [];
  for (const [index, scene] of candidate.scenes.entries()) {
    if (!scene || typeof scene !== 'object' || !Array.isArray(scene.assetIds) || scene.subjectIds !== undefined && !Array.isArray(scene.subjectIds)) throw originalError;
    for (const subjectId of scene.subjectIds || []) {
      const subject = subjects.get(subjectId);
      if (!subject || !subject.assetIds?.length || subject.assetIds.some(id => !images.has(id))) throw originalError;
      const added = subject.assetIds.filter(id => !scene.assetIds.includes(id));
      if (added.length) {
        scene.assetIds.push(...added);
        additions.push({ sceneId: scene.id || `director-scene-${index + 1}`, sceneIndex: index + 1, subjectId, assetIds: [...added] });
      }
    }
  }
  if (!additions.length) throw originalError;
  // All other checks (unknown IDs, duplicates, timing, full coverage and text)
  // run unchanged against the completed graph before anything is returned.
  return { director: validateVideoDirectorPlan(candidate, options), additions };
}
