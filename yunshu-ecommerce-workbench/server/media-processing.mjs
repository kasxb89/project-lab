import { readFile, writeFile, unlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MediaFiles } from './providers/media-files.mjs';
import { HttpError } from './validation.mjs';

const run = promisify(execFile);
export const MEDIA_TOOLS = new Set(['quality', 'erase', 'editor', 'frames', 'extract-audio', 'face-privacy', 'action-reference']);
export const QUALITY_PROFILES = Object.freeze({
  AIGC: { denoise: 'hqdn3d=0.8:0.8:2:2', sharpen: 'unsharp=5:5:0.35:3:3:0', extra: [] },
  '短剧': { denoise: 'hqdn3d=1.2:1.2:4:4', sharpen: 'unsharp=5:5:0.45:3:3:0', extra: ['eq=contrast=1.03:saturation=1.03'] },
  UGC: { denoise: 'hqdn3d=2:2:6:6', sharpen: 'unsharp=5:5:0.55:3:3:0', extra: [] },
  '老电影': { denoise: 'hqdn3d=3:3:9:9', sharpen: 'unsharp=5:5:0.3:3:3:0', extra: ['deband=1thr=0.015:2thr=0.015:3thr=0.015:4thr=0.015'] },
});
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const bad = message => { throw new HttpError(400, message, 'MEDIA_INPUT'); };
const numeric = (value, name, min, max) => { if (!Number.isFinite(value) || value < min || value > max) bad(`${name}需在 ${min}–${max} 之间`); return value; };
const video = asset => asset?.mime?.startsWith('video/');
const image = asset => asset?.mime?.startsWith('image/');
const audio = asset => asset?.mime?.startsWith('audio/') || asset?.kind === 'audio' && asset?.mime === 'video/webm';
const labels = { image: '图片', product: '商品', person: '人物', background: '背景', audio: '音频', reference: '参考视频', frame: '关键帧' };
const descriptions = {
  quality: 'FFmpeg 本地缩放、降噪、锐化和可选运动插帧，未执行 AI 模型修复。',
  erase: '传统矩形区域去标志处理；仅处理用户指定区域，未执行 AI 内容修复。',
  editor: '本地裁剪、调整速度和音量、统一画幅并按顺序拼接，支持按时间位置混合独立音频轨。',
  frames: '从实际视频中抽取带来源时间戳的原始画面。',
  'extract-audio': '从源视频或音频中裁剪并保存真实原音轨，未执行语音克隆或声音合成。',
  'face-privacy': '对用户指定的矩形区域进行局部模糊；未执行自动人脸识别。',
  'action-reference': '原视频的灰度或轮廓运动参考；未执行姿态、骨架或深度估计。',
};

function region(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad('矩形区域格式错误');
  const unit = value.unit || 'normalized'; if (!['normalized', 'pixels'].includes(unit)) bad('区域单位需为 normalized 或 pixels');
  const maximum = unit === 'normalized' ? 1 : 20000;
  const result = { unit, x: numeric(value.x, '区域横坐标', 0, maximum), y: numeric(value.y, '区域纵坐标', 0, maximum),
    width: numeric(value.width ?? value.w, '区域宽度', Number.EPSILON, maximum), height: numeric(value.height ?? value.h, '区域高度', Number.EPSILON, maximum) };
  if (result.x + result.width > maximum || result.y + result.height > maximum) bad('矩形区域超出范围');
  return result;
}

/** Validate generic creative-task input without probing files or changing state. */
export function validateMediaTask(input, store) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) bad('媒体任务必须为对象');
  const tool = input.tool || input.type; if (!MEDIA_TOOLS.has(tool)) bad('不支持的本地媒体工具');
  const rawSettings = input.settings ?? {}; if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) bad('媒体设置必须为对象');
  let assetIds = input.assetIds ?? (input.sourceId || input.assetId ? [input.sourceId || input.assetId] : undefined);
  const suppliedClips = input.clips ?? (tool === 'editor' ? input.assets : undefined);
  if (!assetIds && Array.isArray(suppliedClips)) assetIds = [...new Set([...suppliedClips,...(Array.isArray(rawSettings.audioTracks)?rawSettings.audioTracks:[])].map(clip => clip?.id ?? clip?.assetId))];
  if (!Array.isArray(assetIds) || !assetIds.length || assetIds.length > 30 || assetIds.some(id => typeof id !== 'string' || !uuid.test(id)) || new Set(assetIds).size !== assetIds.length) bad('请提供 1–30 个有效且不重复的素材 ID');
  const assets = assetIds.map(id => store.assets.get(id));
  if (assets.some(asset => !asset || asset.archived || (!video(asset) && !image(asset) && !(['editor','extract-audio'].includes(tool)&&audio(asset))))) bad('源素材不存在、已归档或类型不支持');
  if (tool !== 'editor' && assetIds.length !== 1) bad('此工具一次处理一个源素材');
  if(tool==='editor'&&assets.some(asset=>!video(asset)&&!audio(asset)))bad('剪辑素材需要视频或音频，不能使用静态图片');
  if (['frames', 'action-reference'].includes(tool) && assets.some(asset => !video(asset))) bad('此工具需要视频素材');
  if(tool==='extract-audio'&&assets.some(asset=>!video(asset)&&!audio(asset)))bad('音频提取需要含音轨的视频或音频素材');
  const resolution = rawSettings.resolution || (tool === 'quality' ? '1080p' : tool === 'editor' ? '768P' : 'original');
  if (!['480p', '720p', '768P', '1080p', '2K', '4K', 'original'].includes(resolution)) bad('不支持的本地输出分辨率');
  const fps = rawSettings.fps ?? 'original'; if (!['original', 30, 60, '30', '60'].includes(fps)) bad('帧率需为 original、30 或 60');
  const ratio = rawSettings.ratio || 'original'; if (!['original', '9:16', '16:9', '1:1', '3:4', '4:3', '21:9'].includes(ratio)) bad('不支持的画幅比例');
  if (rawSettings.audio !== undefined && typeof rawSettings.audio !== 'boolean') bad('声音设置需为布尔值');
  const settings = { resolution, fps: fps === 'original' ? fps : Number(fps), ratio, audio: rawSettings.audio !== false };
  if(rawSettings.neuralFrameInterpolation!==undefined){if(tool!=='quality'||typeof rawSettings.neuralFrameInterpolation!=='boolean')bad('神经插帧设置需为画质工具的布尔值');settings.neuralFrameInterpolation=rawSettings.neuralFrameInterpolation;if(settings.neuralFrameInterpolation&&fps==='original')bad('神经插帧需选择30或60帧目标');}
  if (rawSettings.processingMethod !== undefined) {
    if (!['basic', 'ai'].includes(rawSettings.processingMethod) || !['quality', 'erase'].includes(tool)) bad('当前工具不支持所选处理方式');
    settings.processingMethod = rawSettings.processingMethod;
  }
  if (tool === 'quality') for (const key of ['denoise', 'sharpen', 'interpolation']) {
    if (rawSettings[key] !== undefined && typeof rawSettings[key] !== 'boolean') bad(`${key}需为布尔值`);
    settings[key] = rawSettings[key] ?? true;
  }
  if (tool === 'quality') {
    settings.category = rawSettings.category || 'AIGC';
    if (!Object.hasOwn(QUALITY_PROFILES, settings.category)) bad('不支持的增强场景');
    settings.version = rawSettings.version || (settings.processingMethod === 'ai' ? 'professional' : 'standard');
    if (!['standard', 'professional'].includes(settings.version)) bad('增强版本需为 standard 或 professional');
    if (settings.version === 'professional') settings.processingMethod = 'ai';
    if(settings.neuralFrameInterpolation&&settings.version!=='professional')bad('神经插帧请先选择专业版。');
  }
  if(tool==='erase'&&rawSettings.eraseCategory!==undefined){
    if(!['watermark','subtitle'].includes(rawSettings.eraseCategory))bad('擦除类型需为 watermark 或 subtitle');
    settings.eraseCategory=rawSettings.eraseCategory;
  }
  if (['erase', 'face-privacy'].includes(tool)) {
    if (tool==='face-privacy') {
      if (rawSettings.autoDetectFaces!==undefined && typeof rawSettings.autoDetectFaces!=='boolean') bad('自动人脸识别设置需为布尔值');
      settings.autoDetectFaces=rawSettings.autoDetectFaces===true;
    }
    if (rawSettings.removeSubtitles !== undefined && typeof rawSettings.removeSubtitles !== 'boolean') bad('移除字幕设置需为布尔值');
    const rawRegions = rawSettings.regions ?? rawSettings.rectangles ?? input.regions ?? [];
    if (!Array.isArray(rawRegions) || rawRegions.length > 10) bad('每次最多处理十个矩形区域');
    settings.regions = rawRegions.map(region);
    if (tool === 'erase' && rawSettings.removeSubtitles) settings.regions.push(region(rawSettings.subtitleRegion || { x: 0.05, y: 0.78, width: 0.9, height: 0.17 }));
    if (!settings.regions.length && !settings.autoDetectFaces) bad('请先指定需要处理的矩形区域');
    if (settings.regions.length > 10) bad('字幕区域与其他区域合计不能超过十个');
  }
  if (tool === 'frames') {
    settings.mode = rawSettings.mode || 'per-second'; if (!['per-second', 'seconds', 'keyframes','samples'].includes(settings.mode)) bad('抽帧方式需为 per-second、keyframes 或 samples');
    settings.interval = numeric(rawSettings.interval ?? 1, '抽帧间隔', 0.1, 60);
    settings.maxFrames = numeric(rawSettings.maxFrames ?? 60, '抽帧上限', 1, 60); if (!Number.isInteger(settings.maxFrames)) bad('抽帧上限需为整数');
    settings.threshold = numeric(rawSettings.threshold ?? 0.3, '场景切换阈值', 0.01, 1);
    if(settings.mode==='samples'){settings.count=numeric(rawSettings.count??6,'候选画面数量',1,60);if(!Number.isInteger(settings.count))bad('候选画面数量需为整数');}
    if (rawSettings.contactSheet !== undefined && typeof rawSettings.contactSheet !== 'boolean') bad('分镜拼图设置需为布尔值');
    settings.contactSheet = rawSettings.contactSheet === true;
    settings.columns = numeric(rawSettings.columns ?? 4, '分镜拼图列数', 1, 8);
    if (!Number.isInteger(settings.columns)) bad('分镜拼图列数需为整数');
  }
  if (['frames','extract-audio'].includes(tool)) {
    settings.start = numeric(rawSettings.start ?? 0, '开始时间', 0, 300);
    if (rawSettings.end !== undefined) settings.end = numeric(rawSettings.end, '结束时间', 0.001, 300);
    if (settings.end !== undefined && settings.end <= settings.start) bad('结束时间需晚于开始时间');
  }
  if (tool === 'action-reference') { settings.style = rawSettings.style || 'pose'; if (!['grayscale', 'outline', 'pose', 'depth'].includes(settings.style)) bad('运动参考样式需为 pose、depth、grayscale 或 outline'); }
  let clips;
  if (tool === 'editor') {
    const rawClips = suppliedClips ?? assetIds.filter(id=>video(store.assets.get(id))&&!audio(store.assets.get(id))).map(id => ({ id }));
    if (!Array.isArray(rawClips) || !rawClips.length || rawClips.length > 30) bad('视频导出需要至少一个视频片段，最多30个；纯音频不能直接导出视频');
    clips = rawClips.map(clip => {
      if (!clip || typeof clip !== 'object' || Array.isArray(clip)) bad('剪辑片段格式错误');
      const id = clip.id ?? clip.assetId; if (!assetIds.includes(id) || !video(store.assets.get(id)) || audio(store.assets.get(id))) bad('剪辑片段必须引用所选视频素材；纯音频不能作为画面片段');
      const value = { id, start: numeric(clip.start ?? 0, '片段开始时间', 0, 300), speed: numeric(clip.speed ?? 1, '片段速度', 0.25, 4), volume: numeric(clip.volume ?? 1, '片段音量', 0, 2) };
      if (clip.end !== undefined) value.end = numeric(clip.end, '片段结束时间', 0.001, 300);
      if (value.end !== undefined && value.end <= value.start) bad('片段结束时间需晚于开始时间');
      return value;
    });
    const rawAudioTracks=rawSettings.audioTracks??[];
    if(!Array.isArray(rawAudioTracks)||rawAudioTracks.length>16)bad('独立音频轨最多包含16个片段');
    settings.audioTracks=rawAudioTracks.map(track=>{
      if(!track||typeof track!=='object'||Array.isArray(track))bad('音频轨片段格式错误');
      const id=track.id??track.assetId,asset=store.assets.get(id);
      if(!assetIds.includes(id)||(!audio(asset)&&!video(asset)))bad('音频轨必须引用所选音频或视频素材');
      const value={id,start:numeric(track.start??0,'音频开始时间',0,300),offset:numeric(track.offset??0,'音频在成片中的位置',0,300),speed:numeric(track.speed??1,'音频速度',0.25,4),volume:numeric(track.volume??1,'音频音量',0,2)};
      if(track.end!==undefined)value.end=numeric(track.end,'音频结束时间',0.001,300);
      if(value.end!==undefined&&value.end<=value.start)bad('音频结束时间需晚于开始时间');
      return value;
    });
  }
  return { tool, assetIds: [...assetIds], settings, ...(clips ? { clips } : {}), prompt: '', label: descriptions[tool], executionMode: 'local' };
}

async function probeFile(media, path, signal, requireVideo=true) {
  let stderr;
  try { ({ stderr } = await run(media.ffmpeg, ['-nostdin', '-hide_banner', '-i', path], { signal, timeout: 10000, maxBuffer: 1024 * 1024 })); }
  catch (error) { signal?.throwIfAborted(); stderr = error.stderr; }
  const text = stderr || '';
  const videoLine = text.split('\n').find(line => /Stream #[^\n]*Video:/.test(line));
  const size = /Video:[^\n]*?\b(\d{1,5})x(\d{1,5})\b/.exec(videoLine || '');
  if (!size&&requireVideo) throw new Error('无法解码媒体文件的实际画面。');
  if(!size&&!/Audio:/.test(stderr||''))throw new Error('无法解码源素材的实际音轨。');
  let width = size && Number(size[1]), height = size && Number(size[2]);
  if (size) {
    // FFmpeg autorotates before filtering; normalized regions use display size.
    const videoDetails = text.slice(text.indexOf(videoLine)).split(/\n\s*Stream #/, 1)[0];
    const matrix = /display\s*matrix:\s*rotation of\s*(\S+)\s+degrees/i.exec(videoDetails);
    const rotation = matrix || /^\s*rotate\s*:\s*(\S+)/im.exec(videoDetails);
    if (!matrix && /display\s*matrix:/i.test(videoDetails)) bad('视频旋转角度无法识别，请先转正视频。');
    if (rotation) {
      const angle = Number(rotation[1]), quarter = Math.round(angle / 90);
      if (!Number.isFinite(angle) || Math.abs(angle - quarter * 90) > .01) bad('视频旋转角度仅支持0、90、180或270度，请先转正视频。');
      if (Math.abs(quarter % 2) === 1) [width, height] = [height, width];
    }
  }
  const time = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr || '');
  return { ...(size?{width,height}:{}), fps: Number(/([\d.]+) fps/.exec(videoLine || '')?.[1] || 30), duration: time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : undefined, audio: /Audio:/.test(stderr) };
}
async function probe(media, asset, signal) {
  const details = await probeFile(media, media.path(asset), signal,!audio(asset));
  const duration = video(asset)||audio(asset) ? await media.duration(asset, signal, 301) : undefined;
  if (duration !== undefined && (duration <= 0 || duration > 300)) throw new Error('本地媒体工具支持实际时长不超过 300 秒的视频或音频。');
  return { ...details, duration };
}

// Container duration may include audio after the last video frame. Decode the
// video stream alone so candidate references never seek into that audio tail.
async function videoFrameTimes(media, asset, signal) {
  const { stderr } = await run(media.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'info', '-i', media.path(asset),
    '-map', '0:v:0', '-an', '-t', '301', '-vf', 'scale=2:2,setpts=PTS-STARTPTS,showinfo', '-fps_mode', 'passthrough', '-f', 'null', '-'],
  { signal, timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
  const times = [...stderr.matchAll(/\bn:\s*\d+[^\n]*?\bpts_time:([\d.e+-]+)/g)].map(match => Number(match[1])).filter(value => Number.isFinite(value) && value >= 0);
  if (!times.length) throw new Error('没有可解码的实际视频画面。');
  return [...new Set(times)].sort((first, second) => first - second);
}

function nearestFrame(times, target) {
  let low = 0, high = times.length;
  while (low < high) { const middle = (low + high) >>> 1; if (times[middle] < target) low = middle + 1; else high = middle; }
  if (!low) return times[0];
  if (low === times.length) return times.at(-1);
  return target - times[low - 1] <= times[low] - target ? times[low - 1] : times[low];
}

function dimensions(settings, source) {
  const ratios = { '9:16': 9 / 16, '16:9': 16 / 9, '1:1': 1, '3:4': 3 / 4, '4:3': 4 / 3, '21:9': 21 / 9 };
  const ratio = settings.ratio === 'original' ? source.width / source.height : ratios[settings.ratio];
  const side = { '480p': 480, '720p': 720, '768P': 768, '1080p': 1080, '2K': 1440, '4K': 2160 }[settings.resolution] || Math.min(source.width, source.height);
  const width = Math.round((ratio >= 1 ? side * ratio : side) / 2) * 2; const height = Math.round((ratio >= 1 ? side : side / ratio) / 2) * 2;
  if (width > 8192 || height > 8192) throw new Error('目标画幅超过本地 8192 像素边长限制。');
  return { width, height, fps: settings.fps === 'original' ? source.fps : settings.fps };
}
const scale = size => `scale=${size.width}:${size.height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${size.width}:${size.height}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
function pixels(rect, source) {
  const factorX = rect.unit === 'normalized' ? source.width : 1; const factorY = rect.unit === 'normalized' ? source.height : 1;
  const x = Math.round(rect.x * factorX); const y = Math.round(rect.y * factorY); const width = Math.round(rect.width * factorX); const height = Math.round(rect.height * factorY);
  if (width < 4 || height < 4 || x + width > source.width || y + height > source.height) throw new Error('处理区域需至少 4×4 像素，并完整位于实际画面内。');
  return { x, y, width, height };
}
function tempoFilters(speed) {
  const filters = [];
  while (speed < 0.5) { filters.push('atempo=0.5'); speed *= 2; }
  while (speed > 2) { filters.push('atempo=2'); speed /= 2; }
  filters.push(`atempo=${speed}`); return filters.join(',');
}

// Compact bitmap labels avoid a platform font/drawtext dependency. The labels
// identify actual source timestamps, and each thumbnail is decoded from an
// already published source frame rather than an unrelated poster.
const LABEL_GLYPHS = {
  '0':['111','101','101','101','111'],'1':['010','110','010','010','111'],
  '2':['111','001','111','100','111'],'3':['111','001','111','001','111'],
  '4':['101','101','111','001','001'],'5':['111','100','111','001','111'],
  '6':['111','100','111','101','111'],'7':['111','001','010','010','010'],
  '8':['111','101','111','101','111'],'9':['111','101','111','001','111'],
  '.':['000','000','000','000','010'],'s':['000','111','100','111','011'],
  ':':['000','010','000','010','000'],' ':['000','000','000','000','000'],
};
async function contactSheet(media, frames, path, prefix, columns, signal) {
  const count = frames.length, cols = Math.min(count, columns), rows = Math.ceil(count / cols);
  const tileHeight = Math.min(204, Math.floor(8192 / rows)), labelHeight = 24;
  if (tileHeight < 48) throw new Error('分镜拼图过长，请增加列数或减少抽帧数量。');
  const pictureHeight = tileHeight - labelHeight, tileWidth = Math.min(240, Math.floor(pictureHeight * 4 / 3));
  const width = tileWidth * cols, height = tileHeight * rows, rgb = Buffer.alloc(width * height * 3, 18);
  for (const [index, frame] of frames.entries()) {
    signal?.throwIfAborted();
    const { stdout } = await run(media.ffmpeg, ['-nostdin','-hide_banner','-loglevel','error','-i',media.path(frame),'-frames:v','1',
      '-vf',`scale=${tileWidth}:${pictureHeight}:force_original_aspect_ratio=decrease,pad=${tileWidth}:${pictureHeight}:(ow-iw)/2:(oh-ih)/2:color=0x121212`,
      '-f','rawvideo','-pix_fmt','rgb24','pipe:1'], { signal, encoding:'buffer', timeout:30000,maxBuffer:tileWidth * pictureHeight * 3 + 1024 });
    if (stdout.length !== tileWidth * pictureHeight * 3) throw new Error('分镜图片解码失败，未生成拼图。');
    const left = index % cols * tileWidth, top = Math.floor(index / cols) * tileHeight;
    for (let y=0;y<pictureHeight;y++) stdout.copy(rgb,((top+y)*width+left)*3,y*tileWidth*3,(y+1)*tileWidth*3);
    const text = `${index+1}: ${frame.timestamp.toFixed(2)}s`;
    for (const [characterIndex, character] of [...text].entries()) for (const [y,line] of (LABEL_GLYPHS[character] || LABEL_GLYPHS[' ']).entries()) for (let x=0;x<3;x++) if(line[x]==='1') {
      for (let dy=0;dy<2;dy++) for(let dx=0;dx<2;dx++) {
        const px=left+8+characterIndex*8+x*2+dx,py=top+pictureHeight+6+y*2+dy;
        if(px<left+tileWidth && py<height) rgb.fill(240,(py*width+px)*3,(py*width+px)*3+3);
      }
    }
  }
  const rawPath = `${prefix}-sheet.rgb`; await writeFile(rawPath,rgb,{mode:0o600});
  await media.command(['-n','-f','rawvideo','-pix_fmt','rgb24','-s',`${width}x${height}`,'-i',rawPath,'-frames:v','1','-c:v','png',path],signal);
  return {width,height};
}

/** Execute a local task and register durable generated assets. Never calls models. */
export async function executeMediaTask(task, { store, provider, dataDir, signal, onProgress = async () => {}, onOutput = async () => {} }) {
  signal?.throwIfAborted();
  const input = validateMediaTask(task, store);
  if (input.settings.processingMethod === 'ai') throw new HttpError(503, 'AI 处理需由本地模型服务执行，未返回基础滤镜替代结果。', 'MEDIA_AI_DISPATCH_REQUIRED');
  if (input.tool==='face-privacy' && input.settings.autoDetectFaces) throw new HttpError(503, '自动人脸保护需由本地视觉服务执行，未返回固定区域替代结果。', 'VISION_MODEL_NOT_READY');
  if (input.tool === 'action-reference' && ['pose','depth'].includes(input.settings.style)) throw new HttpError(503, '姿态或深度模型需由本地视觉服务执行，未返回灰度替代结果。', 'VISION_MODEL_NOT_READY');
  const media = new MediaFiles({ dataDir, ffmpegPath: provider?.config?.ffmpegPath });
  await onProgress(3, '检查本地媒体与 FFmpeg'); await media.ready(signal);
  const assets = input.assetIds.map(id => store.assets.get(id)); const details = new Map();
  for (const asset of assets) details.set(asset.id, await probe(media, asset, signal));
  const outputs = [];
  const publish = async (path, { kind, mime, name, duration, width, height, timestamp, contactSheet: isContactSheet, timestamps, sourceFrameIds } = {}) => {
    signal?.throwIfAborted(); const bytes = await readFile(path, { signal });
    if (bytes.length > 200 * 1024 * 1024) throw new Error('本地结果超过 200 MB，请降低分辨率、帧率或缩短片段。');
    const id = crypto.randomUUID();
    const number = Math.max(0, ...[...store.assets.values()].filter(asset => asset.kind === kind).map(asset => Number(asset.alias?.match(/(\d+)$/)?.[1]) || 0)) + 1;
    const output = { id, kind, mime, name, size: bytes.length, createdAt: new Date().toISOString(), url: `/api/assets/${id}/file`, alias: `@${labels[kind] || '素材'}${number}`, source: 'generated',
      ...(duration !== undefined ? { duration } : {}), ...(width ? { width, height } : {}), ...(timestamp !== undefined ? { timestamp } : {}),
      ...(isContactSheet ? {contactSheet:true,timestamps,sourceFrameIds} : {}),
      processing: { tool: input.tool, taskId: task.id, method: 'ffmpeg-local', sourceAssetIds: input.assetIds, label: descriptions[input.tool] } };
    await writeFile(media.path(output), bytes, { mode: 0o600 }); signal?.throwIfAborted();
    store.assets.set(id, output); await store.persist(); outputs.push(output); await onOutput(output); return output;
  };
  const temporary = `${crypto.randomUUID()}`;
  const prefix = join(dataDir, 'outputs', temporary);
  const cleanup = async () => { const files = await readdir(join(dataDir, 'outputs')); await Promise.all(files.filter(name => name.startsWith(temporary + '-')).map(name => unlink(join(dataDir, 'outputs', name)).catch(() => {}))); };
  try {
    if (input.tool === 'frames') {
      const asset = assets[0]; const source = details.get(asset.id); const { start, interval, maxFrames, threshold } = input.settings;
      const frameTimes = await videoFrameTimes(media, asset, signal);
      const frameDuration = frameTimes.length > 1 ? frameTimes.at(-1) - frameTimes.at(-2) : 1 / source.fps;
      const videoDuration = Math.min(source.duration, frameTimes.at(-1) + frameDuration);
      const requestedEnd = input.settings.end ?? videoDuration;
      if (start >= requestedEnd || start >= videoDuration || requestedEnd > videoDuration + 0.04) throw new Error('抽帧时间范围超出视频实际画面时长。');
      const end = Math.min(requestedEnd, videoDuration);
      const candidates = frameTimes.filter(time => time >= start - 1e-6 && time < end - 1e-6);
      if (!candidates.length) throw new Error('指定时间范围没有可解码的视频画面。');
      if (input.settings.mode !== 'keyframes') {
        const sampled=input.settings.mode==='samples';
        const first = candidates[0], last = candidates.at(-1);
        const count = sampled ? input.settings.count : Math.floor((last - start + 1e-6) / interval) + 1;
        if (!sampled&&count > maxFrames) throw new Error(`按当前间隔将抽取 ${count} 张，超过 ${maxFrames} 张上限；请提高间隔或缩短范围。`);
        for (let index = 0; index < count; index++) {
          const target = sampled ? count === 1 ? first : first + (last - first) * index / (count - 1) : start + index * interval;
          const timestamp = nearestFrame(candidates, target); const path = `${prefix}-${index}.png`;
          // Stay just before the decoded PTS: decimal rounding must not advance
          // a tail seek past the final available frame.
          const frame = await media.frameAt(asset, Math.max(0, timestamp - 0.00001), signal); await writeFile(path, frame.bytes);
          await publish(path, { kind: 'frame', mime: 'image/png', name: `${asset.name}-frame-${timestamp.toFixed(2)}s.png`, timestamp, width: frame.bytes.readUInt32BE(16), height: frame.bytes.readUInt32BE(20) });
          await onProgress(5 + (index + 1) / count * 90, `保存原视频画面 ${index + 1}/${count}`);
        }
      } else {
        const { stderr } = await run(media.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'info', '-ss', String(start), '-t', String(end - start), '-i', media.path(asset),
          '-vf', `select=eq(n\\,0)+gt(scene\\,${threshold}),scale=w=min(1280\\,iw):h=min(1280\\,ih):force_original_aspect_ratio=decrease,showinfo`,
          '-fps_mode', 'vfr', '-frames:v', String(maxFrames), '-f', 'image2', `${prefix}-%04d.png`], { signal, timeout: 120000, maxBuffer: 2 * 1024 * 1024 });
        const times = [...stderr.matchAll(/pts_time:([\d.]+)/g)].map(match => Number(match[1]) + start);
        const files = (await readdir(join(dataDir, 'outputs'))).filter(name => name.startsWith(temporary + '-') && name.endsWith('.png')).sort();
        for (let index = 0; index < files.length; index++) {
          const timestamp = Number((times[index] ?? start).toFixed(6)); const path = join(dataDir, 'outputs', files[index]); const bytes = await readFile(path);
          await publish(path, { kind: 'frame', mime: 'image/png', name: `${asset.name}-keyframe-${timestamp.toFixed(2)}s.png`, timestamp, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) });
          await onProgress(20 + (index + 1) / files.length * 75, `保存场景关键帧 ${index + 1}/${files.length}`);
        }
      }
      if (!outputs.length) throw new Error('没有抽取到有效视频画面。');
      if (input.settings.contactSheet) {
        const frames = [...outputs], path = `${prefix}-sheet.png`;
        await onProgress(96, '合成带源时间戳的分镜拼图');
        const size = await contactSheet(media,frames,path,prefix,input.settings.columns,signal);
        await publish(path,{kind:'frame',mime:'image/png',name:`${asset.name}-storyboard.png`,...size,contactSheet:true,timestamps:frames.map(frame=>frame.timestamp),sourceFrameIds:frames.map(frame=>frame.id)});
      }
    } else if(input.tool==='extract-audio') {
      const asset=assets[0],source=details.get(asset.id),start=input.settings.start,end=input.settings.end??source.duration;
      if(!source.audio)throw new Error('源素材没有可解码的音轨，无法提取音频。');
      if(start>=end||end>source.duration+0.04)throw new Error('音频提取范围超出源素材实际时长。');
      const path=`${prefix}-audio.wav`;
      await onProgress(18,descriptions[input.tool]);
      await media.command(['-n','-ss',String(start),'-t',String(end-start),'-i',media.path(asset),'-map','0:a:0','-vn','-c:a','pcm_s16le','-ar','48000','-ac','2',path],signal);
      const actual=await probeFile(media,path,signal,false);
      if(!actual.audio||!actual.duration||Math.abs(actual.duration-(end-start))>0.12)throw new Error('指定范围没有完整可解码音轨，请缩短音频提取范围。');
      await publish(path,{kind:'audio',mime:'audio/wav',name:`audio-${asset.name.replace(/\.[^.]+$/,'')}.wav`,duration:actual.duration});
    } else {
      const asset = input.tool==='editor'?store.assets.get(input.clips[0].id):assets[0]; const source = details.get(asset.id); const isVideo = input.tool === 'editor' || video(asset);
      const suffix = isVideo ? 'mp4' : 'png'; const path = `${prefix}-result.${suffix}`; const args = ['-n']; const settings = input.settings;
      let duration = source.duration; let size = input.tool === 'editor' || input.tool === 'quality' ? dimensions(settings, source) : source;
      if (input.tool === 'editor') {
        const clips = input.clips.map(clip => { const actual = details.get(clip.id); const end = clip.end ?? actual.duration;
          if (clip.start >= end || end > actual.duration + 0.04) throw new Error('剪辑范围超出源视频实际时长。');
          const duration = (end - clip.start) / clip.speed; if (duration < 1 / 30) throw new Error('每个剪辑片段需至少包含一帧。');
          return { ...clip, end, duration, source: actual }; });
        duration = clips.reduce((sum, clip) => sum + clip.duration, 0); if (duration > 300) throw new Error('剪辑成片不能超过 300 秒。');
        const audioTracks=settings.audioTracks.map(track=>{
          const actual=details.get(track.id),end=track.end??actual.duration;
          if(!actual.audio)throw new Error('音频轨引用的素材没有可解码的音轨。');
          if(track.start>=end||end>actual.duration+0.04)throw new Error('音频裁剪范围超出源素材的实际时长。');
          if(track.offset>=duration)throw new Error('音频轨起点必须位于成片时间范围内。');
          const segmentDuration=(end-track.start)/track.speed;
          if(segmentDuration<1/48000)throw new Error('音频片段需至少包含一个采样。');
          return {...track,end,duration:Math.min(segmentDuration,duration-track.offset)};
        });
        const filters = [];
        for (const [index, clip] of clips.entries()) {
          args.push('-ss', String(clip.start), '-t', String(clip.end - clip.start), '-i', media.path(store.assets.get(clip.id)));
          filters.push(`[${index}:v:0]setpts=(PTS-STARTPTS)/${clip.speed},${scale(size)},tpad=stop_mode=clone:stop_duration=${clip.duration},fps=${size.fps},trim=duration=${clip.duration},setpts=PTS-STARTPTS[v${index}]`);
          if (settings.audio) filters.push(clip.source.audio
            ? `[${index}:a:0]asetpts=PTS-STARTPTS,${tempoFilters(clip.speed)},volume=${clip.volume},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${clip.duration},asetpts=PTS-STARTPTS[a${index}]`
            : `anullsrc=r=48000:cl=stereo,atrim=duration=${clip.duration},asetpts=PTS-STARTPTS[a${index}]`);
        }
        const mixing=settings.audio&&audioTracks.length>0;
        filters.push(`${clips.map((_, index) => `[v${index}]${settings.audio ? `[a${index}]` : ''}`).join('')}concat=n=${clips.length}:v=1:a=${settings.audio ? 1 : 0}[video]${settings.audio ? mixing?'[originalaudio]':'[audio]' : ''}`);
        if(mixing){
          for(const [index,track] of audioTracks.entries()){
            args.push('-ss',String(track.start),'-t',String(track.end-track.start),'-i',media.path(store.assets.get(track.id)));
            // Cap the source before adding timeline silence. A second timestamp
            // trim after adelay can drop the leading delay on tempo-filtered audio.
            // amix below is already bounded by the complete video timeline.
            filters.push(`[${clips.length+index}:a:0]asetpts=PTS-STARTPTS,${tempoFilters(track.speed)},volume=${track.volume},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${track.duration},adelay=${Math.round(track.offset*1000)}:all=1[mix${index}]`);
          }
          filters.push(`[originalaudio]${audioTracks.map((_,index)=>`[mix${index}]`).join('')}amix=inputs=${audioTracks.length+1}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95:level=0:latency=1,apad,atrim=duration=${duration},asetpts=PTS-STARTPTS[audio]`);
        }
        args.push('-filter_complex', filters.join(';'), '-map', '[video]', ...(settings.audio ? ['-map', '[audio]'] : ['-an']));
      } else {
        args.push('-i', media.path(asset)); const filters = [];
        if (input.tool === 'quality') {
          const profile = QUALITY_PROFILES[settings.category];
          if (settings.denoise) filters.push(profile.denoise);
          filters.push(...profile.extra);
          if (settings.sharpen) filters.push(profile.sharpen);
          if (isVideo && settings.fps !== 'original') {
            if (settings.interpolation) {
              const available = (await media.command(['-filters'], signal)).stdout;
              if (!/\bminterpolate\b/.test(available)) throw new Error('当前 FFmpeg 没有 minterpolate 运动插帧滤镜，请使用原帧率或关闭插帧。');
              filters.push(`tpad=stop_mode=clone:stop_duration=0.3,minterpolate=fps=${size.fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1,trim=duration=${duration},setpts=PTS-STARTPTS`);
            } else filters.push(`fps=${size.fps}`);
          }
          filters.push(scale(size));
        } else if (input.tool === 'erase') {
          for (const region of settings.regions) { const rect = pixels(region, source); const x = Math.max(1, rect.x); const y = Math.max(1, rect.y); const width = Math.min(rect.width, source.width - x - 1); const height = Math.min(rect.height, source.height - y - 1);
            if (width < 4 || height < 4) throw new Error('去标志区域需要保留至少一像素外边界。'); filters.push(`delogo=x=${x}:y=${y}:w=${width}:h=${height}:show=0`); }
        } else if (input.tool === 'action-reference') filters.push(settings.style === 'outline' ? 'format=gray,edgedetect=low=0.08:high=0.2' : 'format=gray');
        if (input.tool === 'face-privacy') {
          const chains = []; let current = '0:v:0';
          for (const [index, region] of settings.regions.entries()) { const rect = pixels(region, source); const radius = Math.max(1, Math.min(20, Math.floor(Math.min(rect.width, rect.height) / 4)));
            chains.push(`[${current}]split=2[base${index}][crop${index}]`, `[crop${index}]crop=${rect.width}:${rect.height}:${rect.x}:${rect.y},boxblur=luma_radius=${radius}:luma_power=2:chroma_radius=0[blur${index}]`, `[base${index}][blur${index}]overlay=${rect.x}:${rect.y}[privacy${index}]`); current = `privacy${index}`; }
          args.push('-filter_complex', chains.join(';'), '-map', `[${current}]`);
        } else args.push('-map', '0:v:0', ...(filters.length ? ['-vf', filters.join(',')] : []));
        args.push(...(isVideo && settings.audio ? ['-map', '0:a?'] : ['-an']));
      }
      if (isVideo) args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p', ...(settings.audio ? ['-c:a', 'aac', '-ar', '48000', '-ac', '2'] : []), '-t', String(duration), '-movflags', '+faststart');
      else args.push('-frames:v', '1', '-c:v', 'png');
      args.push(path); await onProgress(18, descriptions[input.tool]); await media.command(args, signal); signal?.throwIfAborted();
      const actual = await probeFile(media, path, signal);
      if (input.tool === 'editor' && Math.abs(actual.duration - duration) > 0.12) throw new Error('剪辑成片实际时长与确认的范围/速度不一致，请检查源片段。');
      if (isVideo) duration = actual.duration;
      size = actual;
      await publish(path, { kind: isVideo ? 'reference' : asset.kind, mime: isVideo ? 'video/mp4' : 'image/png', name: `${input.tool}-${asset.name.replace(/\.[^.]+$/, '')}.${suffix}`, duration: isVideo ? duration : undefined, width: size.width, height: size.height });
    }
    await onProgress(98, `本地处理完成，已保存 ${outputs.length} 个真实媒体文件`);
    return { outputs, mode: 'local', executionMode: 'local', label: descriptions[input.tool], summary: descriptions[input.tool],
      ...(input.tool==='frames'?{metadata:{mode:input.settings.mode,frameCount:outputs.filter(output=>!output.contactSheet).length,contactSheet:outputs.find(output=>output.contactSheet)?.id,timestamps:outputs.filter(output=>!output.contactSheet).map(output=>output.timestamp)}}:{}),
      ...(input.tool==='quality'?{metadata:{version:input.settings.version,category:input.settings.category,filters:QUALITY_PROFILES[input.settings.category],neural:false,neuralFrameInterpolation:false}}:{}) };
  } finally { await cleanup(); }
}
