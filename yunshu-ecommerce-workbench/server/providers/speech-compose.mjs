import { voiceoverFingerprint } from '../scene-state.mjs';

export function projectVoiceovers(project, assets) {
  if (!project.speech?.enabled) return [];
  if (!project.settings.audio) throw new Error('角色配音需要开启成片声音。');
  const byId = new Map(assets.map(asset => [asset.id, asset]));
  return project.analysis.scenes.filter(scene => scene.dialogue.trim()).map(scene => {
    const saved = project.voiceovers?.[scene.id];
    const asset = saved && byId.get(saved.assetId);
    if (!saved || saved.roleId !== project.speech.roleId || saved.fingerprint !== voiceoverFingerprint(scene, saved.roleId, saved.voiceId)
      || !asset || asset.archived || !asset.mime.startsWith('audio/') || asset.roleId !== saved.roleId) {
      throw new Error(`「${scene.title}」缺少当前对白的角色配音，请先生成配音。`);
    }
    if (!Number.isFinite(asset.duration) || asset.duration <= 0 || asset.duration > scene.end - scene.start + 0.04) throw new Error(`「${scene.title}」配音超过镜头时长，请调整文案或镜头后重新生成。`);
    return { asset, start: scene.start, end: scene.end };
  });
}

export async function composeProjectVoice(provider, project, assets, output, signal) {
  const entries = projectVoiceovers(project, assets);
  if (!entries.length) return output;
  return provider.media.mixVoiceovers(output, entries, { duration: project.settings.duration, replaceAudio: project.speech.replaceAudio }, signal);
}
