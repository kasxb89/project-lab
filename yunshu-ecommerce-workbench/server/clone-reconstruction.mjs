import { normalizeGeneratedDirectorReferences } from './director-reference-normalization.mjs';

export const CLONE_RECONSTRUCTION_METHOD = 'sampled-frame-script';
export const CLONE_RECONSTRUCTION_NOTE = '本次采用视频抽帧分析与脚本重建；视频模型接收采样图片和确认脚本，不接收原视频，不保证逐帧、动作或原声音色相同。';

export function cloneGenerationGuidance(reconstruction, bindings) {
  if (!reconstruction) return '';
  const references = new Map(bindings.references.map(reference=>[reference.id,reference]));
  return [CLONE_RECONSTRUCTION_NOTE,
    '下列图片来自同一原视频不同时刻，按时间理解构图与动作线索，不将它们拼成同一画面或同时出现的多个主体。用户另选的商品、人物与背景图片定义目标外观，源视频采样不覆盖已确认的目标身份。',
    ...reconstruction.samples.map(sample=>{const reference=references.get(sample.assetId);if(!reference||!Number.isFinite(sample.time))throw new Error('视频重建采样图与实际请求编号不一致');return `${reference.nativeLabel}：原视频实际采样时间 ${sample.time.toFixed(3)} 秒，仅提供该时刻可见的构图和动作线索。`;}),
    '只执行已确认脚本中的时间线与台词。未采样的动作由脚本重建，不声称原片逐帧一致；声音由目标模型生成，不复制原音轨或原声音色。',
  ].join('\n');
}

export function validateCloneAnalysisAssets(assets) {
  const videos = assets.filter(asset => asset.mime?.startsWith('video/'));
  if (videos.length !== 1 || assets.some(asset => !/^(?:image|video)\//.test(asset.mime || '')) || assets.filter(asset => asset.mime?.startsWith('image/')).length > 34) throw new Error('视频重建需选择一段 2–120 秒参考视频，可另选最多34张图片；原声将转写为脚本，不支持附加声音参考。');
  if (Number.isFinite(videos[0].duration) && (videos[0].duration < 2 || videos[0].duration > 120)) throw new Error('视频重建参考视频需为 2–120 秒，请先剪辑后再分析。');
  return videos[0];
}

// Only already observed sample times may become generation references. This
// transformation is local; it must never submit another model request.
export async function prepareCloneReconstruction({task, director, assets, samples, media, findFrame, saveFrame, signal}) {
  const source = validateCloneAnalysisAssets(assets), sample = samples?.find(item => item.assetId === source.id);
  if (!sample || !Number.isFinite(sample.duration) || sample.duration < 2 || sample.duration > 120 || !Array.isArray(sample.timestamps) || !sample.timestamps.length || sample.timestamps.length > 6 || sample.timestamps.some((time, index, list) => !Number.isFinite(time) || time < 0 || time >= sample.duration || index > 0 && time <= list[index - 1])) throw new Error('原分析任务没有有效的真实视频采样时间，不能自动重建；请核对分析记录。');
  const frames = [];
  for (const time of sample.timestamps) {
    signal?.throwIfAborted();
    const step = `clone-frame:${source.id}:${time}`;
    let frame = await findFrame(step);
    if (frame && (frame.archived || frame.taskId !== task.id || frame.mime !== 'image/png' || frame.sourceVideoId !== source.id || frame.sourceTime !== time)) throw new Error('已保存的采样图片来源不一致，请核对原任务；不会重新调用模型。');
    if (!frame) frame = await saveFrame(await media.frameAt(source, time, signal), {step, sourceVideoId:source.id, sourceTime:time});
    frames.push(frame);
  }
  const generationAssets = assets.filter(asset => asset.id !== source.id).concat(frames);
  const mapped = structuredClone(director);
  if (!mapped || !Array.isArray(mapped.scenes)) throw new Error('视频重建导演稿缺少真实镜头结构');
  const replaceSource = ids => ids.flatMap(id => id === source.id ? frames.map(frame=>frame.id) : [id]);
  // Generated vision plans can name a visible subject with its source-video
  // ID. Only that exact selected source may become its actually observed PNGs.
  // Never deduplicate here: duplicate/unknown references remain strict errors.
  const subjectFrameBindings = [];
  if (Array.isArray(mapped.subjects)) for (const subject of mapped.subjects) {
    if (Array.isArray(subject?.assetIds)) {
      if (subject.assetIds.includes(source.id)) subjectFrameBindings.push({subjectId:subject.id, sourceVideoId:source.id, assetIds:frames.map(frame=>frame.id)});
      subject.assetIds = replaceSource(subject.assetIds);
    }
  }
  for (const scene of mapped.scenes) {
    for (const key of ['assetIds', 'supportingAssetIds']) if (Array.isArray(scene?.[key])) scene[key] = replaceSource(scene[key]);
  }
  const normalized = normalizeGeneratedDirectorReferences(mapped, {assets:generationAssets, duration:task.settings.duration}), checked = normalized.director;
  checked.notes = [...new Set([CLONE_RECONSTRUCTION_NOTE, '采样图片只约束原片实际可见的主体外观、构图与动作线索；未采样细节、真实身份及未确认对白仍需人工核对，用户另选素材按确认稿执行。', ...checked.notes])].slice(0, 30);
  return {director:checked, additions:normalized.additions, frames, provenance:{version:1, method:CLONE_RECONSTRUCTION_METHOD, analysisTaskId:task.id, sourceVideoId:source.id, sourceDuration:sample.duration, userPrompt:task.cloneUserPrompt ?? task.prompt ?? '', samples:frames.map((frame,index)=>({assetId:frame.id,time:sample.timestamps[index]})), generationAssetIds:generationAssets.map(asset=>asset.id), ...(subjectFrameBindings.length?{subjectFrameBindings}:{}), nativeVideoReference:false}};
}

export function cloneGenerationSource(input, {store, model, assetIds, duration}) {
  if (input.cloneAnalysisTaskId === undefined) return undefined;
  const source = store.creativeJobs.get(input.cloneAnalysisTaskId), reconstruction = source?.metadata?.cloneReconstruction;
  if (input.tool !== 'video' || model?.protocol !== 'happywan-videos' || !input.directorPlan || source?.tool !== 'director' || source.status !== 'succeeded' || source.settings?.cloneReconstruction !== true || reconstruction?.method !== CLONE_RECONSTRUCTION_METHOD || source.settings.duration !== duration || !Array.isArray(reconstruction.generationAssetIds) || reconstruction.generationAssetIds.length !== assetIds.length || reconstruction.generationAssetIds.some(id => !assetIds.includes(id))) throw new Error('视频重建须使用同一成功分析任务的采样图、目标时长与已确认导演稿；请重新应用原分析结果后核价。');
  const video = store.assets.get(reconstruction.sourceVideoId);
  if (!video || video.archived || !video.mime?.startsWith('video/')) throw new Error('视频重建的原参考视频已失效，请重新选择并分析。');
  return structuredClone(reconstruction);
}
