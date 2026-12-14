import { isNativeQualityTask } from './processing-native-quality.mjs';

export const nativeEditorModels = catalog => (catalog?.videos || []).filter(model => model.capabilities?.advanced?.taskTypes?.includes('edit'));
export const readyNativeEditor = model => !!model && model.configured === true && model.configurationStatus === 'ready' && model.executionMode === 'live' && model.capabilities?.advanced?.taskTypes?.includes('edit');

export function nativeEditPreparation(clip, audio = true) {
  if (!clip?.id || ![clip.start,clip.end,clip.speed,clip.volume].every(Number.isFinite) || clip.start < 0 || clip.end <= clip.start || clip.speed < .25 || clip.speed > 4) throw new Error('选中片段的实际入出点或速度无效');
  return {tool:'editor',prompt:'AI视频编辑输入准备',assetIds:[clip.id],clips:[{id:clip.id,start:clip.start,end:clip.end,speed:clip.speed,volume:clip.volume}],settings:{resolution:'original',ratio:'original',fps:'original',audio}};
}

export function nativeEditRequest({model,resolution,prompt,video,references = []}) {
  if (!readyNativeEditor(model)) throw new Error('所选视频编辑模型尚未配置，请先接入该模型服务');
  if (!String(prompt || '').trim()) throw new Error('请描述需要编辑的视频内容');
  if (!video?.id || !video.mime?.startsWith('video/') || !Number.isFinite(video.duration) || video.duration <= 0) throw new Error('编辑需要已完成准备的真实视频片段');
  if (video.duration > (model.capabilities.maxReferenceDuration || 30) + .04) throw new Error('所选片段超出该编辑模型的参考视频时长上限');
  if (!model.capabilities.resolutions.includes(resolution)) throw new Error('所选编辑分辨率不受该模型支持');
  if (!model.capabilities.maxVideos || references.length > model.capabilities.maxImages || references.some(asset => !asset?.id || !asset.mime?.startsWith('image/'))) throw new Error('参考图片类型或数量不符合该视频编辑模型的能力');
  return {tool:'video',prompt:String(prompt).trim(),assetIds:[video.id,...references.map(asset => asset.id)],settings:{modelId:model.id,ratio:'adaptive',resolution,audio:true,native:{taskType:'edit'}}};
}

export async function waitForEditPreparation(id, {fetchTask,isCurrent,onTask = () => {},delay = milliseconds => new Promise(resolve => setTimeout(resolve,milliseconds)),maxPolls = 750,staleMessage = '编辑对象已变更，本次未提交视频编辑模型'}) {
  for (let index = 0;index < maxPolls;index++) {
    if (!isCurrent()) throw new Error(staleMessage);
    const task = await fetchTask(id);
    if (!isCurrent()) throw new Error(staleMessage);
    onTask(task);
    if (task.status === 'succeeded') {
      const output = task.outputs?.find(asset => asset.mime?.startsWith('video/'));
      if (!output) throw new Error('输入准备没有生成有效视频');
      return output;
    }
    if (['failed','cancelled'].includes(task.status)) throw new Error(task.error || '视频编辑输入准备未完成');
    await delay(800);
  }
  throw new Error('视频编辑输入准备仍在运行，请在任务页核对结果后重试；未提交视频编辑模型');
}

export function editorTaskCategory(task) {
  if (isNativeQualityTask(task)) return 'quality';
  if (task.tool === 'video' && task.settings?.native?.taskType === 'edit') return 'editor';
  if (task.tool === 'editor') return 'editor';
  if (task.tool === 'quality') return 'quality';
  if (task.tool === 'erase') return task.settings?.eraseCategory==='subtitle'?'subtitle':task.settings?.eraseCategory==='watermark'?'watermark':/字幕/.test(task.prompt || '') ? 'subtitle' : 'watermark';
  if (task.tool === 'face-privacy') return 'face-privacy';
  return null;
}
