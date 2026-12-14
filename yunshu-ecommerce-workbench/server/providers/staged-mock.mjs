import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sceneFingerprint, generationFingerprint } from '../scene-state.mjs';
import { stageValidate } from './staged-generation.mjs';
import { composeProjectVoice } from './speech-compose.mjs';

const label = '模拟产物：复制原参考帧或裁剪原片并调整播放速度，未执行 AI 内容识别或画面、声音替换。';
const current = (project, scene, output) => output?.mode === 'mock' && output.sceneId === scene.id && output.fingerprint === sceneFingerprint(project, scene);

/** Local stage demo with real media files and explicit mock provenance. */
export async function stagedMock(provider, { project, assets, operation, signal, onProgress = async () => {}, onCheckpoint = async () => {}, onSceneOutput = async () => {}, resume = {} }) {
  stageValidate(provider, project, assets, operation);
  if (!provider.media || !provider.dataDir) throw new Error('模拟分阶段媒体处理需要本地数据目录。');
  const fingerprint = generationFingerprint(project);
  if (resume.staged && (resume.staged.generationFingerprint !== fingerprint || resume.staged.phase !== operation.phase || (resume.staged.sceneId || undefined) !== operation.sceneId)) throw new Error('分镜或阶段输入已改变，不能恢复原模拟任务。');
  const checkpoint = resume.staged ? structuredClone(resume.staged) : {
    phase: operation.phase, ...(operation.sceneId ? { sceneId: operation.sceneId } : {}), generationFingerprint: fingerprint,
    sceneFingerprints: Object.fromEntries(project.analysis.scenes.map(scene => [scene.id, sceneFingerprint(project, scene)])),
    imageTasks: {}, imageOutputs: {}, imagePending: [], videoTasks: {}, videoOutputs: {}, videoPending: [],
  };
  const outputs = {};
  for (const scene of project.analysis.scenes) {
    for (const output of [project.sceneOutputs?.[scene.id], checkpoint.imageOutputs[scene.id], checkpoint.videoOutputs[scene.id]]) if (current(project, scene, output)) outputs[scene.id] = structuredClone(output);
  }
  const scenes = operation.sceneId ? project.analysis.scenes.filter(scene => scene.id === operation.sceneId) : project.analysis.scenes;
  const images = ['images', 'all'].includes(operation.phase); const videos = ['videos', 'all'].includes(operation.phase); const compose = ['compose', 'all'].includes(operation.phase);
  await onProgress(3, '准备本地模拟镜头媒体；不调用模型'); await provider.media.ready(signal);
  const byId = new Map(assets.map(asset => [asset.id, asset])); const reference = byId.get(project.referenceId);
  const sourceDuration = images || videos ? await provider.media.duration(reference, signal, 121) : undefined;
  if (sourceDuration !== undefined && (sourceDuration <= 0 || sourceDuration > 120)) throw new Error('模拟分阶段参考视频实际时长需在 120 秒以内。');
  const publish = async (scene, output, key) => {
    signal?.throwIfAborted(); outputs[scene.id] = output; checkpoint[key][scene.id] = output;
    await onCheckpoint({ staged: structuredClone(checkpoint) }); await onSceneOutput(structuredClone(output));
  };
  const range = scene => ({ start: scene.sourceStart ?? sourceDuration * scene.start / project.settings.duration, end: scene.sourceEnd ?? sourceDuration * scene.end / project.settings.duration });
  if (images) for (const [index, scene] of scenes.entries()) {
    const cached = checkpoint.imageOutputs[scene.id] || (!operation.sceneId && outputs[scene.id]?.imageUrl && outputs[scene.id]);
    if (cached) { await provider.media.readImageOutput(cached.imageUrl, signal); await publish(scene, cached, 'imageOutputs'); continue; }
    const frame = scene.frameId ? byId.get(scene.frameId) : undefined; const source = range(scene);
    const file = frame ? await provider.media.image(frame, signal) : await provider.media.frameAt(reference, (source.start + source.end) / 2, signal);
    const name = `${crypto.randomUUID()}.png`; signal?.throwIfAborted();
    await writeFile(join(provider.dataDir, 'outputs', name), file.bytes, { mode: 0o600 });
    await publish(scene, { sceneId: scene.id, fingerprint: sceneFingerprint(project, scene), imageUrl: `/api/outputs/${name}`, mode: 'mock', label: '复制原参考帧（模拟），未执行画面替换。', updatedAt: new Date().toISOString() }, 'imageOutputs');
    await onProgress(5 + (index + 1) / scenes.length * (videos ? 35 : 90), `已保存原参考分镜图 ${index + 1}/${scenes.length}（模拟）`);
  }
  if (videos) for (const [index, scene] of scenes.entries()) {
    const cached = checkpoint.videoOutputs[scene.id] || (!operation.sceneId && outputs[scene.id]?.videoUrl && outputs[scene.id]);
    if (cached) { await provider.media.readVideoOutput(cached.videoUrl, signal); await publish(scene, cached, 'videoOutputs'); continue; }
    const image = outputs[scene.id];
    if (!current(project, scene, image) || !image.imageUrl) throw new Error(`「${scene.title}」缺少当前模拟分镜图，不会自动创建图片。`);
    const duration = scene.end - scene.start;
    const video = await provider.media.previewReferenceClip(reference, { ...range(scene), ...project.settings, duration }, signal);
    await publish(scene, { ...image, videoUrl: video.url, duration, mode: 'mock', label: '原参考镜头裁剪与本地调速（模拟），未执行 AI 替换。', updatedAt: new Date().toISOString() }, 'videoOutputs');
    await onProgress((images ? 42 : 5) + (index + 1) / scenes.length * (images ? 45 : 85), `已保存原片裁剪镜头 ${index + 1}/${scenes.length}（模拟）`);
  }
  let result;
  if (compose) {
    const clips = project.analysis.scenes.map(scene => {
      const output = outputs[scene.id]; if (!current(project, scene, output) || !output.videoUrl) throw new Error(`「${scene.title}」缺少当前模拟视频，不能合成。`);
      return { url: output.videoUrl, duration: scene.end - scene.start, start: scene.start, end: scene.end };
    });
    await onProgress(92, '本地拼接原参考视频镜头（模拟）');
    const stitched = await provider.media.composeClips(clips, project.settings, signal);
    const output = await composeProjectVoice(provider, project, assets, stitched, signal);
    result = { videoUrl: output.url, mode: 'mock', label: project.speech?.enabled ? '画面为原片裁剪模拟；已混入真实模型生成的角色配音。' : label, prompt: project.analysis.scenes.map(scene => `${scene.title}：${scene.replacementPrompt}`).join('\n'), completedAt: new Date().toISOString() };
  }
  signal?.throwIfAborted(); await onProgress(98, '模拟阶段完成，实际媒体文件已保存到本机');
  return { sceneOutputs: outputs, ...(result ? { result } : {}), manifest: { schemaVersion: 3, workflow: 'staged', mode: 'mock', label, operation, project,
    storyboard: project.analysis.scenes.map(scene => ({ ...scene, ...outputs[scene.id], label })), ...(result ? { outputUrl: result.videoUrl } : {}) } };
}
