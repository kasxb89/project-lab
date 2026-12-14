import { createHash } from 'node:crypto';
import { HttpError } from './validation.mjs';
import { validateMediaTask } from './media-processing.mjs';
import { aiMediaInfo } from './providers/ai-media.mjs';
import { neuralInterpolationInfo } from './providers/neural-interpolation.mjs';

export const AGENT_LOCAL_TOOLS = new Set(['quality', 'erase']);
const fail = (message, code = 'AGENT_LOCAL_INPUT', status = 400) => { throw new HttpError(status, message, code); };
const allowed = { quality: ['ratio', 'resolution', 'fps', 'audio', 'denoise', 'sharpen', 'interpolation', 'neuralFrameInterpolation', 'processingMethod', 'version', 'category'], erase: ['ratio', 'resolution', 'fps', 'audio', 'processingMethod', 'regions'] };
export function agentLocalToolCatalog({ provider, config = {} }) {
  if (provider.info().mode !== 'live' || typeof provider.media?.ready !== 'function') return [];
  const info = aiMediaInfo(config.mediaAi), interpolation = neuralInterpolationInfo(config.interpolation);
  return [
    { tool: 'quality', name: '画质增强', engines: [{ id: 'local-ffmpeg-quality', name: 'FFmpeg 标准增强', method: 'basic' }, ...(info.models.quality.ready ? [{ id: 'local-realesrgan-quality', name: info.models.quality.name, method: 'ai' }] : [])], limits: info.toolLimits.quality, interpolation },
    ...(info.models.erase.ready ? [{ tool: 'erase', name: '区域擦除', engines: [{ id: 'local-lama-erase', name: info.models.erase.name, method: 'ai' }], limits: info.toolLimits.erase }] : []),
  ];
}
export function validateAgentRegionSelection(value, assetIds, store) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['assetId', 'regions'].includes(key)) || !assetIds.includes(value.assetId)) fail('擦除区域必须绑定本轮明确选择的一个源素材');
  const checked = validateMediaTask({ tool: 'erase', assetIds: [value.assetId], settings: { regions: value.regions, processingMethod: 'ai', ratio: 'original', resolution: 'original' } }, store);
  return { assetId: value.assetId, regions: checked.settings.regions };
}
export function agentLocalEngine(tool, settings, catalog) {
  const entry = catalog.find(entry => entry.tool === tool), method = settings.processingMethod === 'ai' || tool === 'quality' && settings.version === 'professional' ? 'ai' : tool === 'erase' ? 'ai' : 'basic';
  const engine = entry?.engines.find(engine => engine.method === method);
  if (!engine) fail('所选本地处理引擎尚未就绪，请到对应工具检查模型状态', 'AGENT_LOCAL_UNAVAILABLE', 503);
  return { ...engine, tool, limits: entry.limits, interpolation: entry.interpolation };
}
export function validateAgentLocalSettings(tool, settings, assetIds, catalog, regionSelection) {
  if (Object.keys(settings).some(key => !allowed[tool]?.includes(key))) fail('本地工具设置包含不支持的字段', 'AGENT_PLAN_INVALID');
  if (assetIds.length !== 1) fail('本地增强或擦除必须明确选择一个源素材', 'AGENT_PLAN_INVALID');
  const normalized = { ...settings };
  if (tool === 'erase') {
    if (!regionSelection || regionSelection.assetId !== assetIds[0]) fail('擦除前请在对应工具框选源素材上的准确区域', 'AGENT_REGION_REQUIRED');
    const comparable = region => ({ unit: region.unit || 'normalized', x: region.x, y: region.y, width: region.width ?? region.w, height: region.height ?? region.h });
    if (settings.regions !== undefined && (!Array.isArray(settings.regions) || JSON.stringify(settings.regions.map(comparable)) !== JSON.stringify(regionSelection.regions.map(comparable)))) fail('规划器不能改变用户确认的擦除区域', 'AGENT_REGION_CHANGED', 409);
    normalized.regions = structuredClone(regionSelection.regions); normalized.processingMethod = 'ai'; normalized.resolution = 'original'; normalized.ratio = 'original'; normalized.fps = 'original';
  }
  const engine = agentLocalEngine(tool, normalized, catalog);
  if (tool === 'quality') { normalized.processingMethod = engine.method; normalized.version = engine.method === 'ai' ? 'professional' : 'standard'; }
  // Reuse the shared syntax validator; actual owned assets are checked again at dispatch.
  const fake = { id: assetIds[0], mime: 'video/mp4' }, checked = validateMediaTask({ tool, assetIds, settings: normalized }, { assets: new Map([[fake.id, fake]]) });
  if (checked.settings.neuralFrameInterpolation && !engine.interpolation?.configured) fail('RIFE神经插帧模型尚未就绪', 'AGENT_LOCAL_UNAVAILABLE', 503);
  return checked.settings;
}
export function checkAgentLocalInput(step, store, catalog) {
  const engine = agentLocalEngine(step.tool, step.settings, catalog), checked = validateMediaTask({ tool: step.tool, assetIds: step.assetIds, settings: step.settings }, store), source = store.assets.get(checked.assetIds[0]);
  if (engine.method !== 'ai') return checked.settings;
  const positive = value => Number.isFinite(value) && value > 0, limits = engine.limits || {}, pixels = source.width * source.height;
  if (positive(pixels) && pixels > limits.maxSourcePixels) fail('源画面超过所选本地AI工具的像素上限，请先在对应工具缩小素材');
  if (positive(source.duration) && source.duration > limits.maxDuration) fail('源片段超过本地AI工具的时长上限，请先裁剪');
  if (positive(source.size) && source.size > limits.maxBytes) fail('源素材超过本地AI工具的文件大小上限');
  if (positive(source.fps) && source.fps > (limits.maxFps || 120)) fail('源帧率超过本地AI工具上限');
  const fps = checked.settings.fps === 'original' ? source.fps : Number(checked.settings.fps), frames = Math.ceil(source.duration * fps);
  if (positive(frames) && (frames > limits.maxFrames || positive(pixels) && positive(limits.maxTotalSourcePixels) && frames * pixels > limits.maxTotalSourcePixels)) fail('所选处理超过总帧数或总画面预算，请先裁剪或降低帧率');
  if (step.tool === 'quality' && positive(pixels)) {
    const ratios = { '9:16': 9 / 16, '16:9': 16 / 9, '1:1': 1, '3:4': 3 / 4, '4:3': 4 / 3, '21:9': 21 / 9 }, ratio = ratios[checked.settings.ratio] || source.width / source.height;
    const side = { '480p': 480, '720p': 720, '768P': 768, '1080p': 1080, '2K': 1440, '4K': 2160 }[checked.settings.resolution] || Math.min(source.width, source.height);
    const width = Math.max(2, Math.round((ratio >= 1 ? side * ratio : side) / 2) * 2), height = Math.max(2, Math.round((ratio >= 1 ? side : side / ratio) / 2) * 2);
    if (width * height > limits.maxOutputPixels) fail('所选分辨率与画幅超过AI输出像素上限，请降低分辨率');
  }
  if (checked.settings.neuralFrameInterpolation) {
    const rife = engine.interpolation?.limits || {};
    if (!engine.interpolation?.configured || positive(source.duration) && source.duration > rife.maxDuration || positive(pixels) && pixels > rife.maxPixels || positive(source.duration) && positive(source.fps) && Math.ceil(source.duration * source.fps) > rife.maxSourceFrames || positive(source.fps) && fps <= source.fps) fail('源片段或目标帧率不符合当前RIFE插帧上限');
  }
  return checked.settings;
}
export function agentLocalBinding(step, catalog) { return createHash('sha256').update(JSON.stringify(agentLocalEngine(step.tool, step.settings, catalog))).digest('hex'); }
