import { createHash } from 'node:crypto';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function sceneFingerprint(project, scene) {
  return hash({ referenceId: project.referenceId, scene, assets: scene.assetIds ?? project.assetIds,
    ...(project.assetRoles ? { assetRoles: project.assetRoles } : {}), instruction: project.instruction, options: project.options, settings: project.settings });
}
export function generationFingerprint(project) {
  return hash({ referenceId: project.referenceId, assetIds: project.assetIds, frameIds: project.frameIds,
    ...(project.assetRoles ? { assetRoles: project.assetRoles } : {}), ...(project.speech?.enabled ? { speech: project.speech, voiceovers: project.voiceovers } : {}), instruction: project.instruction, options: project.options, settings: project.settings, analysis: project.analysis });
}
export function voiceoverFingerprint(scene, roleId, voiceId) { return hash({ text: scene.dialogue.trim(), roleId, voiceId, start: scene.start, end: scene.end }); }
export function validSceneOutputs(project) {
  return Object.fromEntries(Object.entries(project.sceneOutputs || {}).filter(([id, output]) => {
    const scene = project.analysis?.scenes.find(scene => scene.id === id);
    return scene && output.fingerprint === sceneFingerprint(project, scene);
  }));
}
