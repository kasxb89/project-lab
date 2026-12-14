import { workspaceFetch } from './workspace-client.mjs';
import type { Asset, AssetKind, Project } from '../shared/types';

const VIDEO_LIMIT = 100 * 1024 * 1024;
const IMAGE_LIMIT = 20 * 1024 * 1024;
const AUDIO_LIMIT = 30 * 1024 * 1024;
const MEDIA_TIMEOUT = 15_000;

/** Browser decoding checks normal media; AVI is decoded and converted by the server. */
export function validateMediaFile(kind: AssetKind, file: File): void {
  const extension = file.name.split('.').pop()?.toLowerCase() || '';
  const mime = file.type.toLowerCase().split(';')[0];
  const isVideo = kind === 'reference';
  const isAudio = kind === 'audio';
  const extensions = isVideo ? ['mp4', 'mov', 'avi', 'webm']
    : isAudio ? ['mp3', 'wav', 'm4a', 'webm', 'ogg', 'aac'] : ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'];
  const mimes = isVideo ? ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-msvideo', 'video/avi', 'video/msvideo']
    : isAudio ? ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mp4', 'audio/x-m4a', 'audio/webm', 'video/webm', 'audio/ogg', 'audio/aac']
      : ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];
  const limit = isVideo ? VIDEO_LIMIT : isAudio ? AUDIO_LIMIT : IMAGE_LIMIT;
  const label = isVideo ? '参考视频' : isAudio ? '音频' : '图片';
  if (file.size === 0) throw new Error(`${label}文件为空，请重新选择。`);
  if (file.size > limit) throw new Error(`${label}不能超过 ${limit / 1024 / 1024} MB。`);
  if (!extensions.includes(extension) || (mime && mime !== 'application/octet-stream' && !mimes.includes(mime))) {
    throw new Error(`${label}格式不支持，请选择 ${extensions.join(' / ').toUpperCase()} 文件。`);
  }
}

interface LoadedMedia<T extends HTMLMediaElement> {
  element: T;
  dispose: () => void;
}

function onceMedia<T extends HTMLMediaElement>(
  element: T,
  events: string[],
  action?: () => void,
  timeout = MEDIA_TIMEOUT,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const clean = () => {
      clearTimeout(timer);
      for (const event of events) element.removeEventListener(event, success);
      element.removeEventListener('error', failure);
    };
    const success = () => { clean(); resolve(); };
    const failure = () => { clean(); reject(new Error('浏览器无法读取这份媒体文件，请检查文件是否完整或更换格式。')); };
    for (const event of events) element.addEventListener(event, success, { once: true });
    element.addEventListener('error', failure, { once: true });
    timer = setTimeout(() => { clean(); reject(new Error('读取媒体超时，请换一个文件或重试。')); }, timeout);
    try { action?.(); } catch (error) { clean(); reject(error); }
  });
}

async function loadMedia<T extends HTMLMediaElement>(element: T, file: File): Promise<LoadedMedia<T>> {
  const url = URL.createObjectURL(file);
  const dispose = () => {
    element.pause();
    element.removeAttribute('src');
    element.load();
    URL.revokeObjectURL(url);
  };
  try {
    element.preload = 'auto';
    await onceMedia(element, ['loadedmetadata'], () => { element.src = url; element.load(); });
    // Browser-created WebM can omit a duration header. Seeking beyond the end lets
    // the decoder discover the final timestamp without playing the whole file.
    if (!Number.isFinite(element.duration)) {
      await onceMedia(element, ['durationchange', 'seeked'], () => { element.currentTime = 1e10; });
      if (Number.isFinite(element.duration) && element.duration > 0) {
        // durationchange can precede seeked. The large probe may still be seeking
        // outside the actual range, where loadeddata need not fire. Override it
        // with an ordinary seek immediately, then wait for that seek to finish.
        await seekMedia(element, 0);
      }
    }
    if (!Number.isFinite(element.duration) || element.duration <= 0) {
      throw new Error('无法确定媒体时长，请换一个完整的媒体文件。');
    }
    return { element, dispose };
  } catch (error) { dispose(); throw error; }
}

export async function inspectVideo(file: File): Promise<{ duration: number; width: number; height: number }> {
  validateMediaFile('reference', file);
  if (/\.avi$/i.test(file.name)) {
    const body = new FormData(); body.append('file', file);
    const response = await workspaceFetch('/api/video/inspect', { method: 'POST', body });
    const metadata = await response.json();
    if (!response.ok) throw new Error(metadata.error || '服务端无法读取这份AVI视频');
    if (!Number.isFinite(metadata.duration) || metadata.duration < 1 || metadata.duration > 300 || !Number.isInteger(metadata.width) || !Number.isInteger(metadata.height) || metadata.width < 2 || metadata.height < 2) throw new Error('AVI视频没有有效的真实时长和画面尺寸');
    return { duration: metadata.duration, width: metadata.width, height: metadata.height };
  }
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  const loaded = await loadMedia(video, file);
  try {
    if (video.duration < 1 || video.duration > 300) throw new Error('参考视频时长需在 1–300 秒之间；建议使用 4–60 秒素材。');
    if (!video.videoWidth || !video.videoHeight) throw new Error('视频没有可读取的画面，请更换文件。');
    return { duration: video.duration, width: video.videoWidth, height: video.videoHeight };
  } finally { loaded.dispose(); }
}

export async function inspectAudio(file: File): Promise<{ duration: number }> {
  validateMediaFile('audio', file);
  const loaded = await loadMedia(document.createElement('audio'), file);
  try { return { duration: loaded.element.duration }; } finally { loaded.dispose(); }
}

export async function inspectImage(file: File):Promise<{width:number;height:number}> {
  validateMediaFile('product',file);const url=URL.createObjectURL(file),image=new Image();
  try {
    await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{image.onload=null;image.onerror=null;reject(new Error('图片读取超时，请更换文件。'));},MEDIA_TIMEOUT);
      image.onload=()=>{clearTimeout(timer);resolve();};image.onerror=()=>{clearTimeout(timer);reject(new Error('浏览器无法解码图片，请检查文件是否完整。'));};image.src=url;});
    if(!image.naturalWidth||!image.naturalHeight||image.naturalWidth>20000||image.naturalHeight>20000)throw new Error('图片尺寸无效或超过 20000 像素边长，请缩小图片。');
    return {width:image.naturalWidth,height:image.naturalHeight};
  } finally {image.onload=null;image.onerror=null;URL.revokeObjectURL(url);}
}

async function seekMedia(media: HTMLMediaElement, time: number): Promise<void> {
  if (Math.abs(media.currentTime - time) < 0.001 && !media.seeking && media.readyState >= 2) return;
  // Seeking is permitted after metadata, even while a previous probe is pending.
  // Waiting for loadeddata first can deadlock after the WebM duration probe.
  await onceMedia(media, ['seeked'], () => { media.currentTime = time; });
  if (media.readyState < 2) await onceMedia(media, ['loadeddata', 'canplay']);
  // A seek event means a decoded frame is available; requestVideoFrameCallback
  // would wait for playback on some browsers, so do not depend on it here.
}

function pngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('保存分镜图片超时，请重试。')), MEDIA_TIMEOUT);
    canvas.toBlob(blob => {
      clearTimeout(timer);
      if (blob) resolve(blob); else reject(new Error('无法保存分镜图片，请重试。'));
    }, 'image/png');
  });
}

/** Extract representative frames locally. The uploaded source file is never changed. */
export async function extractFrames(file: File, sampling: number | 'per-second' = 6): Promise<{ file: File; time: number }[]> {
  validateMediaFile('reference', file);
  if (sampling !== 'per-second' && (!Number.isInteger(sampling) || sampling < 1 || sampling > 120)) throw new Error('抽帧数量需为 1–120 的整数。');
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  const loaded = await loadMedia(video, file);
  try {
    if (video.duration < 1 || video.duration > 300) throw new Error('参考视频时长需在 1–300 秒之间。');
    if (!video.videoWidth || !video.videoHeight) throw new Error('视频没有可读取的画面，无法抽取分镜。');
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前浏览器不支持图片画布，无法抽取分镜。');
    const count = sampling === 'per-second' ? Math.ceil(video.duration) : sampling;
    if (count > 120) throw new Error('逐秒抽帧最多支持 120 秒参考视频，请先截短素材。');
    const frames: { file: File; time: number }[] = [];
    for (let i = 0; i < count; i++) {
      // Sample the middle of each interval, avoiding black frames at either end.
      const time = Math.max(0, Math.min(video.duration - 0.05, sampling === 'per-second' ? i + 0.5 : video.duration * (i + 0.5) / count));
      await seekMedia(video, time);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await pngBlob(canvas);
      frames.push({ file: new File([blob], `frame-${String(i + 1).padStart(2, '0')}-${time.toFixed(2)}s.png`, { type: 'image/png' }), time });
    }
    return frames;
  } finally { loaded.dispose(); }
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // Do not revoke before the browser has begun the download.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Older assets use the full library order so removing a project selection cannot renumber a reference. */
export function assetAlias(asset: Asset, library: Asset[]): string {
  if (asset.alias) return asset.alias.startsWith('@') ? asset.alias : `@${asset.alias}`;
  const names: Record<AssetKind, string> = { image: '图片', reference: '参考视频', product: '商品', person: '人物', background: '背景', audio: '音频', frame: '分镜' };
  const index = library.filter(item => item.kind === asset.kind).findIndex(item => item.id === asset.id);
  return `@${names[asset.kind]}${Math.max(0, index) + 1}`;
}

export function buildPrompt(project: Project, assets: Asset[]): string {
  const reference = assets.find(asset => asset.id === project.referenceId);
  const selected = project.assetIds.map(id => assets.find(asset => asset.id === id))
    .filter((asset): asset is Asset => !!asset && asset.kind !== 'reference' && asset.kind !== 'frame');
  const materialReferences = selected.map(asset => `${assetAlias(asset, assets)}「${asset.name}」（素材 ID: ${asset.id}）`);
  const options = [
    project.options.preserveCamera ? '保留参考视频的镜头构图、运镜及节奏' : '允许重新设计镜头构图和运镜',
    project.options.preserveMotion ? '尽可能保留参考动作' : '允许调整人物动作',
    project.options.preserveDialogue ? '保留参考口播含义和顺序；以审核后的分镜口播为准' : '使用审核后改写的口播',
    project.options.removeText ? '去除原视频文字和水印，不生成未经要求的字幕' : '按分镜说明处理画面文字',
    project.settings.audio ? '输出含音频的视频' : '输出静音视频',
  ];
  const scenes = project.analysis?.scenes.map((scene, index) => [
    `分镜 ${index + 1}（目标 ${scene.start.toFixed(2)}–${scene.end.toFixed(2)} 秒；来源 ${scene.sourceStart ?? scene.start}–${scene.sourceEnd ?? scene.end} 秒）：${scene.title}`,
    `画面：${scene.description}`,
    `镜头：${scene.camera}；景别：${scene.shotSize || '未指定'}`,
    `口播：${scene.dialogue || '无'}`,
    `动作：${scene.action || '未指定'}；表情：${scene.expression || '未指定'}；道具：${scene.props || '未指定'}` ,
    `声音：${scene.sound || '未指定'}；内容结构：${scene.marketingRole || '未指定'}`,
    `本镜素材：${scene.assetIds === undefined ? '沿用全局素材' : scene.assetIds.length ? scene.assetIds.map(id => assets.find(asset => asset.id === id)).filter((asset): asset is Asset => !!asset).map(asset => assetAlias(asset, assets)).join('、') : '保留原片元素，不指定替换素材'}`,
    `替换说明：${scene.replacementPrompt || '按本镜素材与要求处理'}`,
  ].join('\n')).join('\n\n') || '尚未分析参考视频，分镜需在生成前确认。';
  return [
    `项目：${project.title}`,
    `参考视频：${reference ? `@参考视频1「${reference.name}」（素材 ID: ${reference.id}）` : '尚未选择'}`,
    `素材：${materialReferences.length ? materialReferences.join('；') : '未指定替换素材'}`,
    `输出：${project.settings.ratio}，${project.settings.resolution}，目标 ${project.settings.duration} 秒`,
    `模型：图片 ${project.settings.imageModel}；视频 ${project.settings.videoModel}`,
    '复刻要求：\n' + options.map(option => `- ${option}`).join('\n'),
    `补充说明：${project.instruction.trim() || '无'}`,
    `已审核分镜：\n${scenes}`,
  ].join('\n\n');
}

