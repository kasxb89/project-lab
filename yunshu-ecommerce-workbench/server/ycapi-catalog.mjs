import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { HttpError } from './validation.mjs';

// This is a public snapshot, not account routing or credentials. Keep the web
// identity distinct from existing adapters, especially the older Metaso H3.
const snapshot = JSON.parse(readFileSync(new URL('../shared/ycapi-catalog.json', import.meta.url), 'utf8'));
const retailSnapshot = JSON.parse(readFileSync(new URL('../shared/retail-model-catalog.json', import.meta.url), 'utf8'));
export const YCAPI_CATALOG_METADATA = Object.freeze({ ...snapshot.metadata });
const definitions = new Map(snapshot.models.map(model => [model.id, model]));
const retailDefinitions = new Map(retailSnapshot.models.map(model => [model.id, model]));
export const ycapiModelId = logicalId => `ycapi-${logicalId}`;
export const ycapiUpstreamId = webId => typeof webId === 'string' && webId.startsWith('ycapi-') && (definitions.has(webId.slice(6))||retailDefinitions.has(webId.slice(6))) ? webId.slice(6) : undefined;
export const ycapiDefinitions = () => structuredClone(snapshot.models);
const enumValues = field => [...(field?.enum || [])];
const isRatio = value => typeof value === 'string' && (/^\d+:\d+$/.test(value) || ['auto', 'adaptive'].includes(value));

export function ycapiCapabilities(definition) {
  if(definition.retail_offers){
    const params=definition.retail_offers.map(offer=>offer.params),unique=key=>[...new Set(params.map(value=>value[key]).filter(value=>value!==undefined))];
    const ratios=unique('aspect_ratio').length?unique('aspect_ratio'):unique('size').filter(isRatio);
    const resolutions=unique('resolution').length?unique('resolution'):unique('size').filter(value=>!isRatio(value));
    const durations=unique('duration').map(Number);
    return {ratios,resolutions,durations,qualities:unique('quality'),maxImages:0,maxVideos:0,maxAudio:0,outputCount:{min:1,max:1,default:1},promptOptional:false,audioOnly:definition.category==='audio',maxGenerationDuration:durations.length?Math.max(...durations):undefined};
  }
  const s = definition.param_schema || definition.paramSchema || {};
  const image = (definition.category || definition.kind) === 'image';
  const sizes = enumValues(s.size);
  const ratios = enumValues(s.aspect_ratio).length ? enumValues(s.aspect_ratio) : sizes.filter(isRatio);
  const resolutions = enumValues(s.resolution).length ? enumValues(s.resolution) : sizes.filter(value => !isRatio(value));
  const durations = enumValues(s.duration).map(Number).filter(Number.isFinite);
  const urlKind = s.url?.type === 'upload' ? image ? 'image' : 'video' : null;
  const promptOptional = Boolean(s.url || s.mode?.options?.length && s.mode.options.every(option => option.prompt_optional));
  const capabilities = {
    ratios, resolutions, durations,
    maxImages: Number(s.images?.max_items || (urlKind === 'image' ? 1 : 0)),
    maxVideos: Number(s.videos?.max_items || (urlKind === 'video' ? 1 : 0)),
    maxAudio: Number(s.audios?.max_items || 0),
    qualities: enumValues(s.quality), outputFormats: enumValues(s.output_format),
    audioControl: Boolean(s.generate_audio && !s.generate_audio.always_on),
    outputCount: { min: s.count?.min ?? 1, max: s.count?.max ?? 1, default: s.count?.default ?? 1 },
    promptOptional, maxGenerationDuration: durations.length ? Math.max(...durations) : undefined,
    maxReferenceDuration: s.videos?.max_total_duration_sec,
    audioOnly: Boolean(s.audios && !s.audios.requires_visual_reference && !['minimax-h3', 'wan-3-0'].includes(definition.id)),
    materialFields: Object.fromEntries(Object.entries(s).filter(([, field]) => field.type === 'upload')),
  };
  if (definition.id === 'minimax-h3') {
    capabilities.generationDurationLimits = { '768p': { min: 4, max: 15 }, '2k': { min: 4, max: 15 } };
    capabilities.staged = { maxTargetDuration: 240, maxSegments: 16, minSegmentDuration: 4, maxSegmentDuration: 15, orderedComposition: true };
  }
  return capabilities;
}

export function createYcapiCatalog({ config = {} } = {}) {
    const connection = config.ycapi || {};
  const activeDefinitions=connection.retailOnly?retailDefinitions:definitions;
  const metadata=connection.retailOnly?retailSnapshot.metadata:snapshot.metadata;
  const configured = connection.enabled !== false && typeof connection.apiKey === 'string' && Boolean(connection.apiKey.trim());
  const descriptor = definition => ({
    id: ycapiModelId(definition.id), upstreamModelId: definition.id,
    name: definition.display_name_zh || definition.display_name || definition.id,
    kind: definition.category, provider: 'ycapi', vendor: definition.provider,
    protocol: 'ycapi', capabilities: ycapiCapabilities(definition),
    paramSchema: structuredClone(definition.param_schema),
    paramLinkages: structuredClone(definition.linkages || []),
    frameReferenceExclusive: Boolean(definition.frame_reference_exclusive),
    maxPromptChars: definition.max_prompt_chars || 30000,
    capabilitiesSource: 'native', configured,
    configurationStatus: configured ? 'ready' : 'missing-credentials',
    executionMode: configured ? 'live' : 'unavailable',
    billingMode: definition.billing_mode, billingUnit: definition.billing_unit,
    description: definition.description_zh || definition.description || '',
    catalogMetadata: structuredClone(metadata),
    ...(connection.retailOnly&&definition.retail_offers?{retailOffers:structuredClone(definition.retail_offers)}:{}),
  });
  const get = id => {
    const logicalId = ycapiUpstreamId(id);
    if (!logicalId) throw new HttpError(400, '所选 YCAPI 模型不存在或当前账号不可用', 'INVALID_MODEL');
    const definition=activeDefinitions.get(logicalId)||definitions.get(logicalId);
    if(!definition)throw new HttpError(400,'此模型尚未上架','INVALID_MODEL');
    return descriptor(definition);
  };
  return {
    list() { const models = [...activeDefinitions.values()].map(descriptor); return { images: models.filter(model => model.kind === 'image'), videos: models.filter(model => model.kind === 'video'),...(connection.retailOnly?{texts:models.filter(model=>model.kind==='text'),audios:models.filter(model=>model.kind==='audio')}:{} ) }; },
    get,
    route(id) { const model = get(id); return { protocol: 'ycapi', provider: 'ycapi', model: model.upstreamModelId, baseUrl: connection.baseUrl, apiKey: connection.apiKey }; },
    validate(id, kind) {
      if(connection.retailOnly&&!activeDefinitions.has(ycapiUpstreamId(id)))throw new HttpError(400,'此模型未通过优惠价格核验，已停止新建任务','RETAIL_MODEL_UNAVAILABLE');
      const model = get(id);
      if (model.kind !== kind) throw new HttpError(400, '所选模型与创作类型不匹配', 'MODEL_KIND_MISMATCH');
      if (!configured) throw new HttpError(503, 'YCAPI 尚未配置有效连接', 'MODEL_NOT_CONFIGURED');
      return model;
    },
    fingerprint(id) { const model = get(id); return createHash('sha256').update(JSON.stringify({ version: 1, id, upstreamModelId: model.upstreamModelId, protocol: 'ycapi', catalog: metadata.sha256, baseUrl: connection.baseUrl || '', key: connection.apiKey?.trim() || '', enabled: connection.enabled !== false })).digest('hex'); },
  };
}
