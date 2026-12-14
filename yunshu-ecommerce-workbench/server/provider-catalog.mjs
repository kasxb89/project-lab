import { HttpError } from './validation.mjs';
import { createHash } from 'node:crypto';
import { arkVideoCapabilities } from './providers/ark-video.mjs';
import { dashscopeVideoCapabilities } from './providers/dashscope-video.mjs';
import { happywanVideoCapabilities } from './providers/happywan.mjs';
import { referenceUrl } from './providers/native-video-common.mjs';
import { H3_GENERATION_DURATION_LIMITS, H3_MAX_TARGET_DURATION } from '../shared/video-duration-limits.mjs';
import { createYcapiCatalog, ycapiUpstreamId } from './ycapi-catalog.mjs';

const imagePreview = { ratios: ['9:16', '16:9', '1:1', '3:4', '4:3', '4:5', '21:9', 'auto'], resolutions: ['1k', '2k', '4k'], durations: [], maxImages: 14, maxVideos: 0, maxAudio: 0 };
const lcPreview = { ...imagePreview, ratios: ['auto', '16:9', '4:3', '1:1', '3:4', '9:16'], maxImages: 9 };
const videoPreview = { ratios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], resolutions: ['480p', '720p', '1080p'], durations: Array.from({ length: 57 }, (_, i) => i + 4), maxImages: 9, maxVideos: 3, maxAudio: 3 };
const compatibleVideo = { ratios: ['9:16', '16:9'], resolutions: ['720p'], durations: [...videoPreview.durations], maxImages: 1, maxVideos: 0, maxAudio: 0, maxReferenceDuration: 15, audioOnly: false };
const definitions = [
  ...[['lc-image-2.5-pro', 'LC Image 2.5 Pro'], ['lc-image-2.5-fast', 'LC Image 2.5 Fast']].map(([id, name]) => ({ id, name, kind: 'image', provider: 'LC' })),
  ...[['seedance-2.5', 'Seedance-2.5'], ['seedance-2.0', 'Seedance-2.0'], ['seedance-2.0-fast', 'Seedance-2.0-Fast'], ['wan-3.0', 'Wan 3.0'], ['seedance-2.0-mini', 'Seedance-2.0-Mini']].map(([id, name]) => ({ id, name, kind: 'video', provider: id.startsWith('wan') ? 'Wan' : 'Seedance' })),
  { id: 'toapis-image', name: 'GPT Image 2 · ToAPIs', kind: 'image', provider: 'toapis', protocol: 'toapis-images', legacy: true },
  { id: 'poryf-image', name: 'GPT Image 2 · Poryf', kind: 'image', provider: 'poryf', protocol: 'poryf-images', legacy: true },
  { id: 'minimax-h3', name: 'MiniMax H3', kind: 'video', provider: 'metaso', protocol: 'metaso-h3', legacy: true },
  { id: 'qwen3-tts-flash', name: '千问声音合成', kind: 'audio', provider: '阿里云', protocol: 'qwen-tts' },
  ...['happywan', 'happywan-prime'].map(id => ({ id, name: id === 'happywan' ? 'HappyWan' : 'HappyWan Prime', kind: 'video', provider: '阿里云', protocol: 'happywan-videos' })),
];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const invalid = message => new HttpError(400, message, 'INVALID_MODEL_CONFIGURATION');
const nativeProtocols = new Set(['ark-videos', 'dashscope-videos', 'happywan-videos']);

// Presentation hints describe options actually consumed by the adapter or the
// local output converter. They do not replace a route's execution identity.
function parameterCapabilities(definition, route) {
  const protocol = route?.protocol || definition.protocol || (definition.id.startsWith('seedance-') ? 'ark-videos' : definition.id === 'wan-3.0' ? 'dashscope-videos' : 'mapping-required');
  return definition.kind === 'image'
    ? { outputFormats: ['png', 'jpeg', 'webp'], qualities: ['poryf-images', 'openai-images'].includes(protocol) ? ['low', 'medium', 'high'] : [], outputCount: { min: 1, max: 1, default: 1 }, promptOptional: false }
    : { audioControl: ['metaso-h3', 'ark-videos', 'dashscope-videos', 'happywan-videos'].includes(protocol), outputCount: { min: 1, max: 1, default: 1 }, promptOptional: false };
}

function nativeCapabilities(route) {
  const native = route.protocol === 'ark-videos' ? arkVideoCapabilities(route.profile) : route.protocol === 'happywan-videos' ? happywanVideoCapabilities() : dashscopeVideoCapabilities();
  // The application exposes its own bounded target duration; longer targets
  // are split using the native profile's generation limits, then composed.
  return { ratios: native.ratios.filter(value => videoPreview.ratios.includes(value)), resolutions: native.resolutions.filter(value => ['480p', '720p', '1080p'].includes(value)), durations: route.protocol === 'happywan-videos' ? [...native.durations] : [...videoPreview.durations],
    maxImages: native.maxImages, maxVideos: native.maxVideos, maxAudio: native.maxAudio,
    maxGenerationDuration: native.maxDuration, maxReferenceDuration: native.maxReferenceDuration, audioOnly: native.audioOnly,
    ...(native.characterReplacement ? { characterReplacement: structuredClone(native.characterReplacement) } : {}),
    ...(route.protocol === 'happywan-videos' ? {} : { advanced: { ...structuredClone(native.advanced), outputFormats: native.advanced.outputFormats.filter(value => value === 'mp4') } }),
  };
}

/** Server-only mapping. Never return this object from an HTTP endpoint. */
export function parseModelRoutes(value = {}) {
  let routes = value;
  if (typeof value === 'string') { try { routes = JSON.parse(value || '{}'); } catch { throw invalid('MODEL_ROUTES 必须为 JSON 对象'); } }
  if (!object(routes)) throw invalid('MODEL_ROUTES 必须为 JSON 对象');
  for (const [id, route] of Object.entries(routes)) {
    const definition = definitions.find(item => item.id === id);
    if (!definition || definition.availabilityOnly || !object(route)) throw invalid(`模型映射 ${id} 不存在或格式无效`);
    const protocols = definition.kind === 'image' ? ['openai-images'] : definition.protocol === 'happywan-videos' ? ['happywan-videos'] : ['openai-videos', ...(id.startsWith('seedance-') ? ['ark-videos'] : id === 'wan-3.0' ? ['dashscope-videos'] : [])];
    if (!protocols.includes(route.protocol)) throw invalid(`模型 ${id} 需要明确的 ${protocols.join(' / ')} 协议映射`);
    if (typeof route.model !== 'string' || !/^[a-zA-Z0-9._:/-]{1,160}$/.test(route.model)) throw invalid(`模型 ${id} 缺少有效的上游模型 ID`);
    let url; try { url = new URL(route.baseUrl); } catch { throw invalid(`模型 ${id} 接口地址无效`); }
    if ((!['https:'].includes(url.protocol) && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) || url.username || url.password || url.search || url.hash) throw invalid(`模型 ${id} 接口须使用 HTTPS`);
    // OpenAI's own Videos API was retired; this protocol is for explicitly configured gateways.
    if (route.protocol === 'openai-videos' && url.hostname === 'api.openai.com') throw invalid('OpenAI 官方 Videos API 已停用，请配置已确认兼容的视频网关');
    if (route.protocol === 'ark-videos' && (route.profile !== id || url.pathname.replace(/\/+$/, '') !== '/api/v3')) throw invalid(`模型 ${id} 的 Ark 档案须与所选模型一致，接口路径须为 /api/v3`);
    if (route.protocol === 'dashscope-videos' && (!['wan3.0-video', 'wan3.0-video-prime'].includes(route.model) || url.pathname.replace(/\/+$/, '') !== '/api/v1')) throw invalid('Wan 3.0 须显式配置已支持的官方模型及 /api/v1 接口');
    if (route.protocol === 'happywan-videos' && (route.model !== id || !['', '/api/v1', '/compatible-mode/v1'].includes(url.pathname.replace(/\/+$/, '')))) throw invalid('HappyWan 须使用对应模型及原生 /api/v1 接口');
    if (route.referenceUrls !== undefined) {
      if (!nativeProtocols.has(route.protocol) || !object(route.referenceUrls) || Object.keys(route.referenceUrls).length > 1000) throw invalid(`模型 ${id} 的服务端素材地址映射无效`);
      for (const [assetId, address] of Object.entries(route.referenceUrls)) {
        if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(assetId)) throw invalid('原生参考地址须绑定有效的本地素材 ID');
        try { referenceUrl(address, 'video', route.protocol === 'ark-videos' ? 'ark' : 'dashscope'); } catch { throw invalid('原生素材映射须为受支持的公网或服务商素材地址'); }
      }
    }
    if (route.apiKey !== undefined && typeof route.apiKey !== 'string') throw invalid(`模型 ${id} 凭据格式无效`);
    if (route.capabilities !== undefined && !object(route.capabilities)) throw invalid(`模型 ${id} 能力配置无效`);
    const caps = route.capabilities || {};
    if (Object.keys(caps).some(key => !['ratios', 'resolutions', 'durations', 'maxImages', 'maxVideos', 'maxAudio'].includes(key))) throw invalid(`模型 ${id} 包含未知能力字段`);
    for (const key of ['ratios', 'resolutions']) if (caps[key] !== undefined && (!Array.isArray(caps[key]) || !caps[key].length || caps[key].some(item => typeof item !== 'string' || item.length > 30))) throw invalid(`模型 ${id} 的 ${key} 配置无效`);
    if (caps.durations !== undefined && (!Array.isArray(caps.durations) || caps.durations.some(item => !Number.isInteger(item) || item < 4 || item > 60))) throw invalid(`模型 ${id} 时长配置无效`);
    for (const key of ['maxImages', 'maxVideos', 'maxAudio']) if (caps[key] !== undefined && (!Number.isInteger(caps[key]) || caps[key] < 0 || caps[key] > 30)) throw invalid(`模型 ${id} 素材数量配置无效`);
    if (route.protocol === 'openai-images' && ((caps.maxImages ?? 14) > 14 || (caps.maxVideos ?? 0) > 0 || (caps.maxAudio ?? 0) > 0 || caps.ratios?.some(item => !imagePreview.ratios.includes(item)) || caps.resolutions?.some(item => !imagePreview.resolutions.includes(item)) || caps.durations?.length)) throw invalid(`模型 ${id} 配置超出已实现的 OpenAI 图片兼容协议能力`);
    if (route.protocol === 'openai-videos' && caps.durations && !caps.durations.length) throw invalid(`模型 ${id} 须声明可生成的目标时长`);
    if (route.protocol === 'openai-videos' && ((caps.maxImages ?? 1) > 1 || (caps.maxVideos ?? 0) > 0 || (caps.maxAudio ?? 0) > 0 || caps.ratios?.some(item => !compatibleVideo.ratios.includes(item)) || caps.resolutions?.some(item => item !== '720p'))) throw invalid(`模型 ${id} 配置超出已实现的 OpenAI 视频兼容协议能力`);
    if (nativeProtocols.has(route.protocol)) {
      const available = nativeCapabilities(route);
      if (caps.ratios?.some(value => !available.ratios.includes(value)) || caps.resolutions?.some(value => !available.resolutions.includes(value)) || ['maxImages', 'maxVideos', 'maxAudio'].some(key => caps[key] !== undefined && caps[key] > available[key]) || caps.durations && (!caps.durations.length || route.protocol === 'happywan-videos' && caps.durations.some(value => !available.durations.includes(value)))) throw invalid(`模型 ${id} 配置超出已实现的原生协议能力`);
    }
  }
  return structuredClone(routes);
}

export function createModelCatalog({ provider, config = {} } = {}) {
  if (config.workbenchControl) {
    const snapshot = () => createModelCatalog({ provider, config: { ...config, workbenchControl:undefined } });
    return Object.fromEntries(['list','get','route','fingerprint','validate'].map(method => [method,(...args)=>snapshot()[method](...args)]));
  }
  const ycapi = createYcapiCatalog({ config });
  const routes = parseModelRoutes(config.modelRoutes || {});
  const info = provider?.info?.() || { mode: 'unavailable' };
  const activeImage = info.imageProvider || config.imageProvider || 'toapis';
  const availability = config.modelAvailability;
  const textId = config.textModel || config.textModelId;
  const textKey = config.textKey || config.textApiKey;
  const textDefinition = typeof textId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(textId)
    ? { id: textId, name: textId, kind: 'text', provider: 'openai-compatible', protocol: 'openai-chat-completions' } : undefined;
  const availableDefinitions = textDefinition ? [...definitions, textDefinition] : definitions;
  const upstreamId = id => id === 'toapis-image' ? 'yunshu-internal-gpt-image-2' : routes[id]?.model || ycapiUpstreamId(id) || id;
  const allowed = id => !availability || availability.allows(upstreamId(id));
  function descriptor(definition) {
    if (definition.protocol === 'qwen-tts') {
      const speech=provider?.speech?.info?.();
      const configured=config.speechProvider==='qwen-tts'&&config.speechModel===definition.id&&Boolean(config.speechKey?.trim())&&speech?.provider==='qwen-tts'&&speech.configured===true;
      return {...definition,capabilities:{inputModalities:['text'],maxTextCharacters:600,presetVoices:true,voiceCloning:false,entryPoint:'speech'},capabilitiesSource:'native',configured,configurationStatus:configured?'ready':'missing-credentials',executionMode:info.mode==='mock'?'mock':info.mode==='live'&&configured?'live':'unavailable'};
    }
    if (definition.kind === 'text') {
      const configured = typeof textKey === 'string' && Boolean(textKey.trim()) && typeof config.textBaseUrl === 'string' && Boolean(config.textBaseUrl.trim());
      return { ...definition, capabilities: { inputModalities: ['text'] }, capabilitiesSource: 'configured', configured,
        configurationStatus: configured ? 'ready' : 'missing-credentials',
        executionMode: info.mode === 'mock' ? 'mock' : info.mode === 'live' && configured ? 'live' : 'unavailable' };
    }
    const route = routes[definition.id];
    const native = definition.legacy && (definition.kind === 'video' || definition.provider === activeImage);
    const configured = Boolean(route ? route.apiKey?.trim() : native && (definition.kind === 'image' ? config.imageKey?.trim() : config.videoKey?.trim()));
    const configurationStatus = route || native ? configured ? 'ready' : 'missing-credentials' : 'mapping-required';
    const preview = definition.id.startsWith('seedance-') ? nativeCapabilities({ protocol: 'ark-videos', profile: definition.id }) : definition.id === 'wan-3.0' ? nativeCapabilities({ protocol: 'dashscope-videos' }) : videoPreview;
    const capabilities = route ? { ...(nativeProtocols.has(route.protocol) ? nativeCapabilities(route) : definition.kind === 'image' ? imagePreview : compatibleVideo), ...route.capabilities } : definition.id === 'minimax-h3' ? { ...videoPreview, durations:Array.from({length:H3_MAX_TARGET_DURATION-3},(_,i)=>i+4), resolutions: ['480p', '768P', '1080p', '2K'], generationDurationLimits:H3_GENERATION_DURATION_LIMITS, maxReferenceDuration: 15, audioOnly: false } : definition.kind === 'image' ? definition.legacy ? imagePreview : lcPreview : preview;
    return { id: definition.id, name: definition.name, kind: definition.kind, provider: route?.provider || definition.provider,
      protocol: route?.protocol || definition.protocol || 'mapping-required', capabilities: { ...structuredClone(capabilities), ...parameterCapabilities(definition, route) },
      capabilitiesSource: route ? 'configured' : definition.legacy ? 'native' : 'preview', configured, configurationStatus,
      executionMode: info.mode === 'mock' ? 'mock' : info.mode === 'live' && configured ? 'live' : 'unavailable',
      ...(info.mode === 'mock' ? { mockReason: '当前为模拟模式；仅记录模型选择与任务设置，未调用真实模型。' } : {}),
    };
  }
  // A channel switch blocks new submissions without changing the immutable
  // adapter identity used to query a previously submitted task.
  const get = id => { if (ycapiUpstreamId(id)) return ycapi.get(id); const definition = availableDefinitions.find(item => item.id === id); if (!definition) throw new HttpError(400, '所选模型不存在，请重新选择', 'INVALID_MODEL'); return descriptor(definition); };
  return {
    list() {
      const connected = config.ycapi ? ycapi.list() : {images:[],videos:[]};
      if (availability) return Object.fromEntries(['images', 'videos', 'texts', 'audios'].map(kind => [kind, [...availableDefinitions.filter(item => item.kind === kind.slice(0, -1)).map(descriptor), ...(connected[kind] || [])].filter(model => allowed(model.id))]));
      const texts = textDefinition ? [descriptor(textDefinition)] : [];
      if(config.ycapi?.retailOnly)return { ...connected, texts: [...texts, ...(connected.texts || [])] };
      return { images: [...definitions.filter(item => item.kind === 'image' && !item.availabilityOnly).map(descriptor), ...connected.images], videos: [...definitions.filter(item => item.kind === 'video' && !item.availabilityOnly).map(descriptor), ...connected.videos], texts };
    },
    get,
    route(id) { if (ycapiUpstreamId(id)) return ycapi.route(id); const model = get(id); if (model.kind === 'text') return { protocol: model.protocol, provider: model.provider, model: model.id, baseUrl: config.textBaseUrl, apiKey: textKey }; return routes[id] && structuredClone(routes[id]); },
    fingerprint(id) {
      if (ycapiUpstreamId(id)) return ycapi.fingerprint(id);
      const model = get(id), route = routes[id], kind = model.kind;
      if(model.protocol==='qwen-tts')return createHash('sha256').update(JSON.stringify({version:1,id,protocol:model.protocol,baseUrl:config.speechBaseUrl||'',model:config.speechModel||'',key:config.speechKey||''})).digest('hex');
      // Additive hints keep the identity of previously submitted routes stable.
      const { advanced, generationDurationLimits, qualities, outputFormats, audioControl, outputCount, promptOptional, characterReplacement, ...identityCapabilities } = model.capabilities;
      // Extending H3's composed target is additive. Existing submitted tasks
      // retain the same provider identity and resume their saved segment plan.
      if (!route && model.protocol === 'metaso-h3') identityCapabilities.durations = [...videoPreview.durations];
      const address = route?.baseUrl || config[`${kind}BaseUrl`] || provider?.[kind]?.baseUrl;
      return createHash('sha256').update(JSON.stringify({ version: 1, id, protocol: model.protocol, provider: model.provider, executionMode: model.executionMode,
        baseUrl: address ? new URL(address).href.replace(/\/+$/, '') : '', model: route?.model || provider?.[kind]?.model || config[`${kind}Model`] || '',
        key: (route ? route.apiKey || '' : config[`${kind}Key`] || '').trim(), capabilities: identityCapabilities,
        ...(route && nativeProtocols.has(route.protocol) ? { profile: route.profile || '', referenceUrls: Object.entries(route.referenceUrls || {}).sort(([a], [b]) => a.localeCompare(b)), referenceUpload: { baseUrl: config.modelReferenceUpload?.baseUrl || '', key: config.modelReferenceUpload?.apiKey?.trim() || '' } } : {}),
        ...(!route && kind === 'image' && typeof provider?.image?.fingerprint === 'function' ? { nativeImageIdentity: { primary: provider.image.fingerprint('poryf'), fallback: provider.image.fingerprint('toapis') } } : {}),
      })).digest('hex');
    },
    validate(id, kind) { availability?.assertFresh(); if (!allowed(id)) throw new HttpError(503, '该模型未在电商-api 创作渠道启用，请重新选择', 'MODEL_CHANNEL_DISABLED'); if(config.ycapi?.retailOnly&&!availability&&ycapiUpstreamId(id))return ycapi.validate(id,kind);const model = get(id); if (model.kind !== kind) throw new HttpError(400, '所选模型与当前创作类型不匹配', 'MODEL_KIND_MISMATCH'); if (model.executionMode === 'unavailable') throw new HttpError(503, `${model.name} 暂未连接，请完成该模型的服务配置后再生成`, 'MODEL_NOT_CONFIGURED'); return model; },
  };
}
