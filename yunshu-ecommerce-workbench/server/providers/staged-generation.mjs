import { sceneFingerprint, generationFingerprint } from '../scene-state.mjs';
import { projectVoiceovers, composeProjectVoice } from './speech-compose.mjs';
import { saveGeneratedImage } from './media-files.mjs';
import { isExplicitMetasoSubmissionRejection } from './metaso.mjs';
import { boundedMap } from '../bounded-workers.mjs';
import { H3_MAX_TARGET_DURATION } from '../../shared/video-duration-limits.mjs';
import { assertNonSimulatedRecord } from '../simulated-provenance.mjs';

const PHASES = new Set(['images', 'videos', 'compose', 'all']);
const now = () => new Date().toISOString();
const selectedScenes = (project, operation) => operation.sceneId
  ? project.analysis.scenes.filter(scene => scene.id === operation.sceneId)
  : project.analysis.scenes;
const matches = (project, scene, output, mode = 'live') => output?.mode === mode
  && output.sceneId === scene.id && output.fingerprint === sceneFingerprint(project, scene);

function materials(project, assets, scene) {
  const byId = new Map(assets.map(asset => [asset.id, asset]));
  const labels = { image: '图片', product: '商品', person: '人物', background: '背景', audio: '音频' };
  const counts = {};
  return (scene?.assetIds ?? project.assetIds).map(id => {
    const original = byId.get(id);
    const assigned = project.assetRoles?.[id];
    const asset = original && { ...original, kind: assigned || original.kind, ...(assigned && assigned !== original.kind ? { alias: `@${labels[assigned]}_${id.slice(0, 6)}` } : {}) };
    if (!asset || !labels[asset.kind]) throw new Error('替换素材不存在或类型错误。');
    const number = counts[asset.kind] = (counts[asset.kind] || 0) + 1;
    return { ...asset, alias: asset.alias || `@${labels[asset.kind]}${number}` };
  });
}

function imageRequest(project, scene, assets) {
  const byId = new Map(assets.map(asset => [asset.id, asset]));
  const selected = materials(project, assets, scene).filter(asset => asset.kind !== 'audio');
  const inputs = [...new Map([scene.frameId && byId.get(scene.frameId), ...selected].filter(Boolean).map(asset => [asset.id, asset])).values()];
  const prompt = [
    '为当前分镜生成一张完整目标画面，不要拼图或文字注释。',
    ...inputs.map((asset, index) => `参考图${index + 1}：${asset.kind === 'frame' ? '原镜头关键帧，用于构图' : `${asset.alias}「${asset.name}」替换素材`}`),
    `画面：${scene.description}`, `镜头：${scene.camera}`, `替换要求：${scene.replacementPrompt}`,
    project.options.removeText ? '移除画面叠加的字幕、水印和未经要求的文字；商品本体上的品牌、标签与包装印刷文字必须保留。' : '', project.instruction,
  ].filter(Boolean).join('\n');
  return { prompt, inputs };
}

function videoRequest(project, scene, audioCount) {
  return [
    `只生成当前这一个连续镜头，目标画面长度 ${(scene.end - scene.start).toFixed(3)} 秒；不要加入其他镜头或转场。`,
    '图片1为已确认的目标画面，视频1为该镜头的动作与运镜参考。保持图片中替换素材的外观。',
    `画面：${scene.description}`, `镜头：${scene.camera}`, `替换要求：${scene.replacementPrompt}`,
    project.options.preserveCamera ? '保留视频参考的景别、构图和镜头运动。' : '按已确认镜头说明设计运镜。',
    project.options.preserveMotion ? '保留视频参考的主要动作和节奏。' : '按已确认画面说明设计动作。',
    project.options.removeText ? '不要添加画面叠加字幕、标题或水印；保留商品本体上的品牌、标签与包装印刷文字。' : '',
    project.settings.audio ? `对白：${scene.dialogue || '无对白'}。${project.options.preserveDialogue ? '严格采用已确认对白。' : ''}` : '生成无声画面，保存时移除音轨。',
    ...Array.from({ length: audioCount }, (_, index) => `音频${index + 1}作为声音参考。`), project.instruction,
  ].filter(Boolean).join('\n');
}

export function stageValidate(provider, project, assets, operation) {
  assertNonSimulatedRecord(project, { allowSimulated: provider.info().mode === 'mock' });
  if (!operation || !PHASES.has(operation.phase)) throw new Error('生成阶段需为 images、videos、compose 或 all。');
  if (operation.sceneId !== undefined && (typeof operation.sceneId !== 'string' || !project.analysis?.scenes?.some(scene => scene.id === operation.sceneId))) throw new Error('指定的分镜不存在。');
  if (operation.phase === 'compose' && operation.sceneId) throw new Error('合成需要使用完整分镜，不能仅指定一个镜头。');
  if (!project.analysis?.scenes?.length || project.analysis.scenes.length > 60) throw new Error('请先确认 1–60 个分镜。');
  if (['compose', 'all'].includes(operation.phase)) projectVoiceovers(project, assets);
  const h3 = /^(?:MiniMax[- ]?)?H3$/i.test(project.settings.videoModel || provider.info().videoModel || ''), maximumDuration = h3 ? H3_MAX_TARGET_DURATION : 60;
  if (!Number.isFinite(project.settings.duration) || project.settings.duration < 4 || project.settings.duration > maximumDuration) throw new Error(`分阶段成片目标时长需为 4–${maximumDuration} 秒；超过60秒仅支持H3。`);
  if (!['480p', '768P', '1080p', '2K'].includes(project.settings.resolution)) throw new Error('分阶段视频分辨率需为 480p、768P、1080p 或 2K。');
  const scenes = selectedScenes(project, operation);
  const maximum = 15;
  const selected = materials(project, assets);
  const mode = provider.info().mode === 'mock' ? 'mock' : 'live';
  if (!assets.some(asset => asset.id === project.referenceId && asset.kind === 'reference')) throw new Error('请先上传有效的参考视频。');
  if (mode === 'live' && ['images', 'all'].includes(operation.phase) && !provider.image) throw new Error('请先配置 IMAGE_API_KEY 后生成分镜图片。');
  if (mode === 'live' && ['videos', 'all'].includes(operation.phase) && !provider.video) throw new Error('请先配置 VIDEO_API_KEY 后生成分镜视频。');
  for (const scene of scenes) {
    const duration = scene.end - scene.start;
    if (!Number.isFinite(duration) || duration < 1 / 30) throw new Error(`「${scene.title}」镜头需至少包含一帧（1/30 秒）。`);
    if (['videos', 'all'].includes(operation.phase) && Math.ceil(duration) > maximum) throw new Error(`「${scene.title}」超过 ${project.settings.resolution} 单镜 ${maximum} 秒限制，请拆分后生成。`);
    if ((scene.sourceStart !== undefined || scene.sourceEnd !== undefined) && (!Number.isFinite(scene.sourceStart) || !Number.isFinite(scene.sourceEnd) || scene.sourceStart < 0 || scene.sourceEnd <= scene.sourceStart)) throw new Error(`「${scene.title}」来源时间范围无效。`);
    const request = imageRequest(project, scene, assets);
    if (request.inputs.length > 14) throw new Error('每镜关键帧与替换图片总数不能超过 14 张。');
    if (request.prompt.length > 32000) throw new Error(`「${scene.title}」生图提示词超过 32000 字。`);
    if (['videos', 'all'].includes(operation.phase) && videoRequest(project, scene, materials(project, assets, scene).filter(asset => asset.kind === 'audio').length).length > 10000) throw new Error(`「${scene.title}」视频提示词超过 10000 字。`);
    const output = project.sceneOutputs?.[scene.id];
    if (operation.phase === 'videos' && (!matches(project, scene, output, mode) || !output.imageUrl)) throw new Error(`「${scene.title}」缺少与当前分镜匹配的已保存图片，请先生成并确认分镜图。`);
    if (operation.phase === 'compose' && (!matches(project, scene, output, mode) || !output.videoUrl)) throw new Error(`「${scene.title}」缺少与当前分镜匹配的视频，请先生成该镜头。`);
  }
  if (operation.phase === 'all' && operation.sceneId) for (const scene of project.analysis.scenes.filter(scene => scene.id !== operation.sceneId)) {
    const output = project.sceneOutputs?.[scene.id];
    if (!matches(project, scene, output, mode) || !output.videoUrl) throw new Error(`「${scene.title}」缺少当前版本的视频；单镜全流程合成前请先完成其他镜头。`);
  }
  if (['videos', 'all'].includes(operation.phase)) for (const scene of scenes) {
    const audio = project.settings.audio ? materials(project, assets, scene).filter(asset => asset.kind === 'audio') : [];
    if (audio.length > 3 || audio.reduce((sum, asset) => sum + (asset.duration || 0), 0) > 15) throw new Error('H3 每镜最多接收 3 段参考音频，实际总时长不能超过 15 秒。');
  }
}

function checkpointFor(project, operation, resume) {
  const fingerprint = generationFingerprint(project);
  const saved = resume?.staged;
  if (saved && (saved.generationFingerprint !== fingerprint || saved.phase !== operation.phase || (saved.sceneId || undefined) !== operation.sceneId)) throw new Error('分镜或阶段输入已改变，不能恢复原任务。');
  const checkpoint = saved ? structuredClone(saved) : {
    phase: operation.phase, ...(operation.sceneId ? { sceneId: operation.sceneId } : {}), generationFingerprint: fingerprint,
    sceneFingerprints: Object.fromEntries(project.analysis.scenes.map(scene => [scene.id, sceneFingerprint(project, scene)])),
    imageTasks: {}, imageOutputs: {}, imagePending: [], videoTasks: {}, videoOutputs: {}, videoPending: [],
  };
  for (const key of ['imageTasks', 'imageOutputs', 'videoTasks', 'videoOutputs']) checkpoint[key] ||= {};
  for (const key of ['imagePending', 'videoPending']) checkpoint[key] ||= [];
  for (const [pending, tasks, outputs] of [['imagePending', 'imageTasks', 'imageOutputs'], ['videoPending', 'videoTasks', 'videoOutputs']]) {
    if (checkpoint[pending].some(id => !checkpoint[tasks][id] && !checkpoint[outputs][id])) throw new Error('上游提交结果尚未确认，不能自动恢复或再次提交；请核对供应商记录，避免重复收费。');
  }
  return checkpoint;
}

/** Explicit staged workflow. It never retries a chargeable creation request. */
export async function stagedGenerate(provider, { project, assets, operation, signal, onProgress: report = async () => {}, resume = {}, onCheckpoint = async () => {}, onSceneOutput = async () => {} }) {
  let lastProgress = 0;
  const onProgress = async (value, stage) => { lastProgress = Math.max(lastProgress, value); await report(lastProgress, stage); };
  stageValidate(provider, project, assets, operation);
  const checkpoint = checkpointFor(project, operation, resume);
  const save = () => onCheckpoint({ staged: structuredClone(checkpoint) });
  const scenes = selectedScenes(project, operation);
  const outputs = {};
  for (const scene of project.analysis.scenes) {
    const current = project.sceneOutputs?.[scene.id];
    if (matches(project, scene, current)) outputs[scene.id] = structuredClone(current);
    for (const key of ['imageOutputs', 'videoOutputs']) {
      const saved = checkpoint[key][scene.id];
      if (saved && matches(project, scene, saved)) outputs[scene.id] = structuredClone(saved);
    }
  }
  const publish = async output => { signal?.throwIfAborted(); outputs[output.sceneId] = output; await onSceneOutput(structuredClone(output)); };
  await onProgress(2, '检查分阶段生成参数与本地媒体工具');
  await provider.media.ready(signal);
  const byId = new Map(assets.map(asset => [asset.id, asset]));
  const doImages = ['images', 'all'].includes(operation.phase);
  const doVideos = ['videos', 'all'].includes(operation.phase);
  const doCompose = ['compose', 'all'].includes(operation.phase);
  const imageFiles = new Map();
  const imageUrls = new Map();
  const referenceClips = new Map();
  const audioFiles = new Map();
  const videoToSubmit = scenes.filter(scene => !checkpoint.videoOutputs[scene.id] && !checkpoint.videoTasks[scene.id] && (operation.sceneId || !outputs[scene.id]?.videoUrl));
  // Decode all required local inputs before the first billable creation.
  if (doImages) for (const scene of scenes) {
    if (checkpoint.imageOutputs[scene.id] || (!operation.sceneId && outputs[scene.id]?.imageUrl)) continue;
    for (const asset of imageRequest(project, scene, assets).inputs) if (!imageFiles.has(asset.id)) imageFiles.set(asset.id, await provider.media.image(asset, signal));
  }
  if (doVideos && videoToSubmit.length) {
    const reference = byId.get(project.referenceId);
    const sourceDuration = await provider.media.duration(reference, signal, 121);
    if (sourceDuration < 2 || sourceDuration > 120) throw new Error('分阶段参考视频实际时长需为 2–120 秒。');
    for (const scene of videoToSubmit) {
      const start = scene.sourceStart ?? sourceDuration * scene.start / project.settings.duration;
      const end = scene.sourceEnd ?? sourceDuration * scene.end / project.settings.duration;
      referenceClips.set(scene.id, await provider.media.referenceClip(reference, { start, end }, signal));
    }
    if (project.settings.audio) for (const scene of videoToSubmit) {
      for (const asset of materials(project, assets, scene).filter(asset => asset.kind === 'audio')) if (!audioFiles.has(asset.id)) audioFiles.set(asset.id, await provider.media.audio(asset, signal));
      if (materials(project, assets, scene).filter(asset => asset.kind === 'audio').reduce((sum, asset) => sum + audioFiles.get(asset.id).duration, 0) > 15) throw new Error('每镜参考音频的实际总时长超过 H3 的 15 秒限制。');
    }
  }
  if (doImages) {
    if (provider.imageProvider === 'toapis') for (const [id, file] of imageFiles) imageUrls.set(id, await provider.image.upload({ ...file, signal }));
    const fractions=scenes.map(()=>0),imageProgress=async(index,value,message)=>{fractions[index]=Math.max(fractions[index],Math.min(100,Number(value)||0));await onProgress(5+fractions.reduce((sum,value)=>sum+value,0)/scenes.length*(doVideos ? .35 : .9),message);};
    await boundedMap([...scenes.entries()],16,async ([index, scene]) => {
      const cached = checkpoint.imageOutputs[scene.id] || (!operation.sceneId && outputs[scene.id]?.imageUrl && outputs[scene.id]);
      if (cached) { await provider.media.readImageOutput(cached.imageUrl, signal); await publish(cached); await imageProgress(index,100,`分镜图片 ${index+1}/${scenes.length} 已复用`); return; }
      const { prompt, inputs } = imageRequest(project, scene, assets);
      const onImageProgress = (progress, message) => imageProgress(index,progress,`分镜图片 ${index + 1}/${scenes.length}${message ? ` · ${message}` : ''}`);
      let generated;
      if (checkpoint.imageTasks[scene.id]) {
        if (typeof provider.image?.waitForTask !== 'function') throw new Error('当前生图平台不能查询原异步任务，请切回原服务商。');
        generated = await provider.image.waitForTask({ taskId: checkpoint.imageTasks[scene.id], signal, onProgress: onImageProgress });
      } else {
        const submit = async () => {
          checkpoint.imagePending.push(scene.id); await save();
          try { return await provider.image.generate({ prompt, ratio: project.settings.ratio, resolution: provider.config?.storyboardImageResolution || '2k', quality: provider.config?.storyboardImageQuality || 'medium', signal,
            ...(provider.imageProvider === 'poryf' ? { referenceFiles: inputs.map(asset => imageFiles.get(asset.id)) } : { referenceUrls: inputs.map(asset => imageUrls.get(asset.id)) }),
            onSubmitted: async taskId => { checkpoint.imageTasks[scene.id] = taskId; checkpoint.imagePending = checkpoint.imagePending.filter(id => id !== scene.id); await save(); }, onProgress: onImageProgress });
          } catch(error) { if(error?.mediaRequestNotSent===true&&!checkpoint.imageTasks[scene.id]&&!checkpoint.imageOutputs[scene.id]){checkpoint.imagePending=checkpoint.imagePending.filter(id=>id!==scene.id);await save();}throw error; }
        };
        generated = provider.mediaConcurrency ? await provider.mediaConcurrency.admit(submit,{signal}) : await submit();
      }
      const file = await saveGeneratedImage(provider.media, generated, signal);
      const output = { sceneId: scene.id, fingerprint: sceneFingerprint(project, scene), imageUrl: file.url, imageProvider: generated.imageProvider || provider.imageProvider, imageModel: generated.imageModel || provider.info().imageModel, ...(generated.upstreamTaskId ? { upstreamTaskId: generated.upstreamTaskId } : {}), mode: 'live', label: '真实模型生成的分镜图。', updatedAt: now() };
      checkpoint.imageOutputs[scene.id] = output;
      checkpoint.imagePending = checkpoint.imagePending.filter(id => id !== scene.id); await save(); await publish(output);
      await imageProgress(index,100,`分镜图片 ${index+1}/${scenes.length} 已保存`);
    },{signal});
  }
  if (doVideos) {
    const uploadedAudio = new Map();
    for (const [id, file] of audioFiles) uploadedAudio.set(id, await provider.video.upload({ ...file, signal }));
    const fractions=scenes.map(()=>0),videoProgress=async(index,value,message)=>{fractions[index]=Math.max(fractions[index],Math.min(100,Number(value)||0));await onProgress((doImages?42:5)+fractions.reduce((sum,value)=>sum+value,0)/scenes.length*(doImages ? .45 : .85),message);};
    await boundedMap([...scenes.entries()],16,async ([index, scene]) => {
      const cached = checkpoint.videoOutputs[scene.id] || (!operation.sceneId && outputs[scene.id]?.videoUrl && outputs[scene.id]);
      if (cached) { await provider.media.readVideoOutput(cached.videoUrl, signal, {includeBytes:false}); await publish(cached); await videoProgress(index,100,`分镜视频 ${index+1}/${scenes.length} 已复用`); return; }
      const imageOutput = outputs[scene.id];
      if (!matches(project, scene, imageOutput) || !imageOutput.imageUrl) throw new Error(`「${scene.title}」缺少已保存的当前分镜图，不会自动生图。`);
      const duration = scene.end - scene.start;
      const audioUrls = project.settings.audio ? materials(project, assets, scene).filter(asset => asset.kind === 'audio').map(asset => uploadedAudio.get(asset.id)) : [];
      const prompt = videoRequest(project, scene, audioUrls.length);
      const onVideoProgress = (progress, message) => videoProgress(index,progress,`分镜视频 ${index + 1}/${scenes.length}${message ? ` · ${message}` : ''}`);
      let generated;
      if (checkpoint.videoTasks[scene.id]) generated = await provider.video.waitForTask({ taskId: checkpoint.videoTasks[scene.id], signal, onProgress: onVideoProgress });
      else {
        const image = await provider.media.readImageOutput(imageOutput.imageUrl, signal);
        const imageUrl = await provider.video.upload({ ...image, signal });
        const referenceUrl = await provider.video.upload({ ...referenceClips.get(scene.id), signal });
        const content = [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: imageUrl }, role: 'reference_image' },
          { type: 'video_url', video_url: { url: referenceUrl }, role: 'reference_video' }, ...audioUrls.map(url => ({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' }))];
        const submit = async () => {
          checkpoint.videoPending.push(scene.id); await save();
          try { return await provider.video.generate({ content, resolution: project.settings.resolution, ratio: project.settings.ratio, duration: Math.max(4, Math.ceil(duration)), signal,
            onSubmitted: async taskId => { checkpoint.videoTasks[scene.id] = taskId; checkpoint.videoPending = checkpoint.videoPending.filter(id => id !== scene.id); await save(); }, onProgress: onVideoProgress });
          } catch (error) {
          if ((isExplicitMetasoSubmissionRejection(error) || error?.mediaRequestNotSent===true) && !checkpoint.videoTasks[scene.id] && !checkpoint.videoOutputs[scene.id]) {
            checkpoint.videoPending = checkpoint.videoPending.filter(id => id !== scene.id); await save();
          }
          throw error;
          }
        };
        generated = provider.mediaConcurrency ? await provider.mediaConcurrency.admit(submit,{signal}) : await submit();
      }
      const raw = await provider.media.download(generated.videoUrl, 'video', signal);
      const video = await provider.media.normalizeClip(raw, { duration, ratio: project.settings.ratio, resolution: project.settings.resolution, audio: project.settings.audio }, signal);
      const output = { ...imageOutput, videoUrl: video.url, duration, mode: 'live', label: '真实模型生成并按分镜时长保存的视频。', updatedAt: now() };
      checkpoint.videoOutputs[scene.id] = output;
      checkpoint.videoPending = checkpoint.videoPending.filter(id => id !== scene.id); await save(); await publish(output);
      await videoProgress(index,100,`分镜视频 ${index+1}/${scenes.length} 已保存`);
    },{signal});
  }
  let result;
  if (doCompose) {
    const clips = project.analysis.scenes.map(scene => {
      const output = outputs[scene.id];
      if (!matches(project, scene, output) || !output.videoUrl) throw new Error(`「${scene.title}」缺少当前版本的视频，不能合成。`);
      return { sceneId: scene.id, url: output.videoUrl, duration: scene.end - scene.start, start: scene.start, end: scene.end };
    });
    await onProgress(92, '统一分镜尺寸、帧率与音轨并按顺序合成');
    const stitched = await provider.media.composeClips(clips, project.settings, signal);
    const output = await composeProjectVoice(provider, project, assets, stitched, signal);
    result = { videoUrl: output.url, mode: 'live', label: '已按确认顺序合成各分镜生成视频。', prompt: project.analysis.scenes.map(scene => videoRequest(project, scene, project.settings.audio ? materials(project, assets, scene).filter(asset => asset.kind === 'audio').length : 0)).join('\n\n'), completedAt: now() };
  }
  signal?.throwIfAborted();
  await onProgress(98, doCompose ? '多分镜成片已保存到本机' : `${operation.phase === 'images' ? '分镜图片' : '分镜视频'}已保存，可逐镜预览与重新生成`);
  return { sceneOutputs: outputs, ...(result ? { result } : {}), manifest: {
    schemaVersion: 3, mode: 'live', workflow: 'staged', operation, analysisMode: project.analysis.mode,
    providers: { image: [...new Set(Object.values(outputs).map(item=>item.imageProvider||provider.imageProvider))].join('+')||provider.imageProvider, imageModel: [...new Set(Object.values(outputs).map(item=>item.imageModel||provider.info().imageModel))].join('+')||provider.info().imageModel, video: 'Metaso', videoModel: provider.info().videoModel },
    project, storyboard: project.analysis.scenes.map(scene => ({ ...scene, ...outputs[scene.id] })),
    upstream: { imageTasks: checkpoint.imageTasks, videoTasks: checkpoint.videoTasks }, ...(result ? { outputUrl: result.videoUrl } : {}),
    postProcessing: { sequentialConcat: doCompose, ratio: project.settings.ratio, resolution: project.settings.resolution, fps: 30, audioRemoved: !project.settings.audio, voiceoversMixed: doCompose && !!project.speech?.enabled, replaceOriginalAudio: !!project.speech?.enabled && project.speech.replaceAudio },
  } };
}
