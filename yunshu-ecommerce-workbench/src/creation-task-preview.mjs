const media = asset => asset && !asset.archived && typeof asset.url === 'string' && !!asset.url && /^(video|image|audio)\//.test(asset.mime || '');

/** Render only existing outputs. Input pictures never stand in for a result. */
export function creationTaskOutputs(task, assets) {
  if (!task || task.mode === 'mock') return [];
  return (task.outputs || []).flatMap(output => {
    const current = assets?.find(asset => asset.id === output.id);
    if (assets && !current || !media(current || output)) return [];
    return [{ ...output, ...current }];
  });
}

export function creationTaskCover(task, assets) {
  const outputs = creationTaskOutputs(task, assets);
  return outputs.find(asset => asset.outputRole === 'final') || outputs.find(asset => asset.outputRole !== 'segment') || outputs[0];
}

/** The accepted task stays attached to its draft across reloads and terminal states. */
export function creationPreviewTask(tasks, { selectedTaskId = '', generationTaskId = '', restoreVideo = false, selected = [], skill = '' } = {}, assets) {
  const id = selectedTaskId || generationTaskId;
  if (id) return tasks.find(task => task.id === id);
  return restoreVideo ? relatedCreationVideoTask(tasks, { selected, skill }, assets) : undefined;
}

/** Only a finished video with exactly this draft's original inputs may restore itself. */
export function relatedCreationVideoTask(tasks, { selected = [], skill = '' } = {}, assets) {
  const ids = [...new Set(selected)].sort();
  // Blank drafts must not silently open another project's recent video.
  if (!ids.length) return undefined;
  return tasks.filter(task => task.tool === 'video' && task.status === 'succeeded' && (task.skill || '') === skill
    && JSON.stringify([...new Set(task.assetIds || [])].sort()) === JSON.stringify(ids)
    && creationTaskOutputs(task, assets).some(asset => asset.mime.startsWith('video/') && asset.outputRole !== 'segment'))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
}

export function creationVideoToolPath(tool, asset) {
  if (!media(asset) || !asset.mime.startsWith('video/')) throw new Error('请先选择有效的成片');
  const route = { editor: '/editor', quality: '/toolbox/video-quality-enhance', subtitle: '/toolbox/video-subtitle-erase', watermark: '/toolbox/video-watermark-remove' }[tool];
  if (!route) throw new Error('不支持的视频工具');
  return route + '?assetId=' + encodeURIComponent(asset.id);
}

export function creationVideoInfo(asset, metadata = {}) {
  const width = metadata.width || asset.width, height = metadata.height || asset.height;
  const gcd = (a, b) => b ? gcd(b, a % b) : a;
  let ratio = '待读取', resolution = '待读取';
  if (width > 0 && height > 0) {
    const divisor = gcd(width, height), known = [[9, 16], [16, 9], [1, 1], [4, 3], [3, 4], [21, 9]].find(([a, b]) => Math.abs(width / height - a / b) < .015);
    ratio = (width === height ? '方形 ' : width > height ? '横屏 ' : '竖屏 ') + (known ? known.join(':') : `${width / divisor}:${height / divisor}`);
    const edge = Math.min(width, height), standard = [240, 360, 480, 720, 768, 1080, 1440, 2160].find(size => Math.abs(edge - size) / size <= .05);
    resolution = (standard || edge) + 'p';
  }
  const extension = asset.name?.split('.').pop()?.toUpperCase();
  return { width, height, ratio, resolution, format: asset.mime === 'video/quicktime' ? 'MOV' : ({ 'video/mp4': 'MP4', 'video/webm': 'WebM' }[asset.mime] || extension || '视频'), size: asset.size > 0 ? (asset.size / 1024 / 1024).toFixed(2) + ' MB' : '待读取' };
}
