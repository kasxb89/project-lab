// Public, credential-free parameter presentation shared by creation surfaces.
import { ycapiMaterialRequirements, validateYcapiSettings } from './ycapi-parameters.mjs';
import { retailSettings, retailParameterDetails } from './retail-offers.mjs';
import { effectiveYcapiMaxUploadBytes, YCAPI_MAX_UPLOAD_BYTES } from './ycapi-transport-limits.mjs';
import { stagedVideoTargetDurationRange, validStagedVideoTargetDuration } from './video-duration-limits.mjs';
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const primitive = value => ['string', 'number', 'boolean'].includes(typeof value);
const blocked = /^(?!max_tokens$).*(?:api.?key|authorization|credential|secret|token|base.?url|endpoint|headers?|pinned.?lane|callback|webhook)/i;
const mediaKeys = new Set(['prompt', 'images', 'videos', 'audios', 'url', 'image_url', 'video_url', 'audio_url', 'reference_images', 'reference_videos', 'reference_audios', 'sref', 'cref']);
const mappings = { aspect_ratio: 'ratio', resolution: 'resolution', duration: 'duration', generate_audio: 'audio', output_format: 'format', quality: 'quality', count: 'count' };
const labels = { images:'参考图片',videos:'参考视频',audios:'参考音频',url:'源素材',mode: '生成模式', aspect_ratio: '画面比例', size: '图片尺寸', resolution: '分辨率', quality: '画质', tier: '档位', model_variant: '模型档位', duration: '生成时长', count: '生成数量', generate_audio: '音频', output_format: '输出格式', bot_type: '绘图引擎', version: '模型版本', hd: '高清模式', draft: '样片模式', upscale_factor: '放大倍数', seed: '随机种子', negative_prompt: '负面提示词' };
const order = ['mode', 'bot_type', 'version', 'tier', 'model_variant', 'quality', 'aspect_ratio', 'size', 'resolution', 'duration', 'count', 'generate_audio', 'output_format'];
const equals = (a, b) => a === b || typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase() ||
  typeof a === 'number' && typeof b === 'string' && b.trim() !== '' && Number(b) === a ||
  typeof b === 'number' && typeof a === 'string' && a.trim() !== '' && Number(a) === b;
const has = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
const defaultOf = field => has(field, 'default') ? field.default : field.options?.find(option => option.is_default)?.value ?? (field.type === 'enum' ? field.enum?.[0] : field.type === 'multi_enum' ? [] : undefined);
const labelFor = (key, field) => typeof field.label === 'string' ? field.label : field.label?.zh || field.label?.en || labels[key] || key;
const ratioSize = schema => schema.size?.enum?.some(value => /^\d+:\d+$/.test(String(value)) || ['auto', 'adaptive'].includes(value));
const resolutionSize = schema => schema.size?.enum?.some(value => /^\d+(?:k|p)$/i.test(String(value)));
const aliasFor = (key, schema) => key === 'mode' ? 'mode' : key === 'size' ? ratioSize(schema) ? 'ratio' : resolutionSize(schema) ? 'imageResolution' : undefined : mappings[key];

/** A schema is authoritative. Legacy adapters expose only explicit capabilities. */
export function modelParameterSchema(model) {
  if (object(model?.paramSchema)) return Object.fromEntries(Object.entries(model.paramSchema).filter(([key, field]) => !blocked.test(key) && object(field)));
  const caps = model?.capabilities || {}, schema = {};
  const enumeration = (key, values, type = 'enum') => { if (Array.isArray(values) && values.length) schema[key] = { type, enum: [...values], required: true }; };
  enumeration('aspect_ratio', caps.ratios); enumeration('resolution', caps.resolutions);
  if (model?.kind === 'video') enumeration('duration', caps.durations);
  enumeration('quality', caps.qualities); enumeration('output_format', caps.outputFormats);
  if (caps.audioControl === true && model?.kind === 'video') schema.generate_audio = { type: 'bool', default: true };
  if (caps.outputCount && Number.isInteger(caps.outputCount.min) && Number.isInteger(caps.outputCount.max)) schema.count = { type: 'int', min: caps.outputCount.min, max: caps.outputCount.max, default: caps.outputCount.default ?? caps.outputCount.min, required: true };
  return schema;
}

function rawValues(settings, schema, model) {
  const values = {}, explicit = new Set();
  for (const [key, field] of Object.entries(schema)) {
    if (mediaKeys.has(key) || field.type === 'upload') continue;
    const alias = aliasFor(key, schema);
    if (has(settings?.providerParams, key)) { values[key] = settings.providerParams[key]; explicit.add(key); }
    else if (alias && settings?.[alias] !== undefined) { values[key] = settings[alias]; explicit.add(key); }
    else {
      const fallback = object(model?.paramSchema) ? defaultOf(field) : field.default;
      if (fallback !== undefined) values[key] = fallback;
    }
  }
  if (object(model?.paramSchema)) {
    try {
      // The shared validator is pure. Reuse its default/linkage resolution so
      // the displayed request and the quoted request agree. Explicit invalid
      // input stays visible; this projection never repairs a saved choice.
      const canonical = validateYcapiSettings(settings || {}, model, { requireAssets: false }).providerParams;
      for (const key of Object.keys(values)) if (!explicit.has(key) && has(canonical, key)) values[key] = canonical[key];
    } catch { /* Invalid saved input must remain available for correction. */ }
  }
  return values;
}
export function modelParameterAvailable(condition, values) {
  return !object(condition) || Object.entries(condition).every(([key, allowed]) => (Array.isArray(allowed) ? allowed : [allowed]).some(value => equals(value, values[key])));
}
function optionsFor(field, values) {
  let allowed = Array.isArray(field.enum) ? field.enum.filter(primitive) : (field.options || []).map(option => option.value).filter(primitive);
  const qualityAllowed = Object.entries(field.enum_values_by_quality || {}).find(([quality]) => equals(quality, values.quality))?.[1];
  if (Array.isArray(qualityAllowed)) allowed = allowed.filter(value => qualityAllowed.some(item => equals(item, value)));
  const options = Array.isArray(field.options) ? field.options : [];
  return allowed.filter(value => {
    const option = options.find(item => equals(item.value, value));
    return !option || modelParameterAvailable(option.available_when, values);
  }).map(value => {
    const option = options.find(item => equals(item.value, value));
    return { value, label: option?.label || (value === '' ? '默认' : String(value)), description: option?.description || '' };
  });
}
function bounds(key, field, model, settings) {
  let min = Number.isFinite(field.min) ? field.min : undefined, max = Number.isFinite(field.max) ? field.max : undefined;
  if (key === 'count' && model?.capabilities?.outputCount) {
    const supported = model.capabilities.outputCount;
    if (Number.isFinite(supported.min)) min = Math.max(min ?? supported.min, supported.min);
    if (Number.isFinite(supported.max)) max = Math.min(max ?? supported.max, supported.max);
  }
  if(key==='count'&&model?.id==='ycapi-minimax-h3'&&Number(settings?.targetDuration)>15)max=Math.min(max??1,1);
  return { min, max };
}
function nativeControl(key, settings, model) {
  if (object(model?.paramSchema) || !model?.capabilities?.advanced || settings?.modelId !== model.id) return undefined;
  const native = settings.native || {}, promotion = Boolean(native.draftSourceTaskId);
  if (key === 'duration' && (promotion || native.durationMode === 'auto' || native.taskType === 'edit')) return { value: '由模型决定', description: '本次不提交固定时长；按模型返回的真实成片时长处理。' };
  if (key === 'aspect_ratio' && (promotion || ['edit', 'extend'].includes(native.taskType))) return { value: promotion ? '复用样片比例' : '跟随参考视频', description: '当前生成方式保留源视频的画面比例。' };
  if (promotion && key === 'resolution') return { value: model.capabilities.advanced.draftFinalResolution || settings.resolution, description: '正式视频使用此模型支持的样片升级分辨率。' };
  if (promotion && key === 'generate_audio') return { value: '复用样片声音设置', description: '正式视频沿用所选样片的声音设置。' };
  return undefined;
}
function valid(value, field, options, range) {
  if (value === undefined || value === null) return !field.required;
  if (field.type === 'multi_enum') return Array.isArray(value) && new Set(value).size === value.length && (field.max_items === undefined || value.length <= field.max_items) && value.every(item => options.some(option => equals(option.value, item)));
  if (field.type === 'enum' || Array.isArray(field.enum)) return options.some(option => equals(option.value, value));
  if (field.type === 'bool') return typeof value === 'boolean';
  if (['int', 'float', 'number'].includes(field.type)) return typeof value === 'number' && Number.isFinite(value) && (field.type !== 'int' || Number.isInteger(value)) && (range.min === undefined || value >= range.min) && (range.max === undefined || value <= range.max);
  return field.type === 'string' && typeof value === 'string' && (!field.required || value.trim().length > 0);
}

export function modelParameterFields(model, settings = {}) {
  const schema = modelParameterSchema(model), values = rawValues(settings, schema, model);
  const fields=Object.entries(schema).filter(([key, field]) => !(key === 'model_variant' && schema.tier && model?.id === 'ycapi-viduq3') && !mediaKeys.has(key) && field.type !== 'upload' && ['enum', 'multi_enum', 'bool', 'int', 'float', 'number', 'string'].includes(field.type) && modelParameterAvailable(field.available_when, values)).sort(([a], [b]) => {
    const first = order.indexOf(a), second = order.indexOf(b);
    return (first === -1 ? 100 : first) - (second === -1 ? 100 : second);
  }).map(([key, field]) => {
    const options = optionsFor(field, values), range = bounds(key, field, model, settings), value = values[key];
    const fixed = nativeControl(key, settings, model);
    if (fixed) return { key, label: labelFor(key, field), type: 'readonly', required: false, description: fixed.description, value: fixed.value, options: [], ...range, step: 1, disabled: true, invalid: false };
    return { key, label: labelFor(key, field), type: field.type, required: field.required === true, description: key==='count'&&model?.id==='ycapi-minimax-h3'&&Number(settings?.targetDuration)>15?'长片每次生成1条，最多16段按顺序拼接。':field.description || '', value, options, ...range,
      step: field.step ?? (field.type === 'int' ? 1 : 'any'), disabled: field.always_on === true && field.type === 'bool', invalid: !valid(value, field, options, range) };
  });
  return model?.retailOffers?[...fields,...retailParameterDetails(model,settings)]:fields;
}

/** Only use on an explicit model switch: legal values survive, invalid ones reset. */
export function normalizeModelParameterSettings(settings, model) {
  if(model?.retailOffers)return retailSettings(settings,model);
  const next = { ...settings, modelId: model?.id }, schema = modelParameterSchema(model), values = rawValues(settings, schema, model), params = {};
  // Dependencies (mode/quality/engine) settle before validating dependent fields.
  const entries = Object.entries(schema).sort(([a], [b]) => (order.indexOf(a) < 0 ? 100 : order.indexOf(a)) - (order.indexOf(b) < 0 ? 100 : order.indexOf(b)));
  for (const [key, field] of entries) {
    if (nativeControl(key, settings, model)) continue;
    if (mediaKeys.has(key) || field.type === 'upload' || !modelParameterAvailable(field.available_when, values)) { delete values[key]; continue; }
    const options = optionsFor(field, values), range = bounds(key, field, model);
    let value = values[key];
    if (!valid(value, field, options, range)) {
      const fallback = defaultOf(field);
      value = fallback !== undefined && valid(fallback, field, options, range) ? fallback : options[0]?.value;
    }
    if (value !== undefined) {
      value = options.find(option => equals(option.value, value))?.value ?? value;
      values[key] = value; params[key] = value;
    } else delete values[key];
  }
  synchronizeViduTier(params, model);
  projectAliases(next, params, schema, settings, model);
  // An explicit model switch ends the old operation's mode (for example the
  // canvas frame-extraction default "per-second"). Native UI mode has one
  // source, providerParams.mode; raw conflicting requests still fail validation.
  delete next.mode;
  const targetRange = stagedVideoTargetDurationRange(model);
  if (targetRange) {
    const candidate = settings.targetDuration ?? settings.duration ?? Number(params.duration);
    next.targetDuration = validStagedVideoTargetDuration(candidate, model) ? candidate : targetRange.min;
    next.duration = Math.min(15, next.targetDuration); params.duration = String(next.duration);
  } else delete next.targetDuration;
  // Native protocol options belong only to the exact model which created them.
  if (settings?.modelId !== model?.id || !model?.capabilities?.advanced) delete next.native;
  next.providerParams = params;
  return next;
}

/** Mirror current UI aliases without replacing an explicit, visible invalid choice. */
export function synchronizeModelParameterSettings(settings, model) {
  if(model?.retailOffers)return retailSettings(settings,model);
  const next = { ...settings, providerParams: { ...settings?.providerParams } }, schema = modelParameterSchema(model);
  for (const [key, alias] of Object.entries(mappings)) {
    if (!has(schema, key) || nativeControl(key, settings, model)) continue;
    if (has(settings, alias) && settings[alias] !== undefined) next.providerParams[key] = settings[alias];
    else if (has(settings, alias) || !has(settings?.providerParams, key)) delete next.providerParams[key];
  }
  if (aliasFor('size', schema) && has(settings, aliasFor('size', schema))) next.providerParams.size = settings[aliasFor('size', schema)];
  const values = rawValues(next, schema, model);
  for (const key of Object.keys(next.providerParams)) {
    const field = schema[key];
    if (!field || blocked.test(key) || mediaKeys.has(key) || field.type === 'upload' || nativeControl(key, settings, model)) {
      delete next.providerParams[key];
    }
  }
  // A mode change can hide one field which is itself another field's condition.
  for (let pass = 0; pass < Object.keys(schema).length; pass++) {
    let changed = false;
    for (const [key, field] of Object.entries(schema)) if (!modelParameterAvailable(field.available_when, values)) {
      if (has(values, key)) { delete values[key]; changed = true; }
      delete next.providerParams[key];
      const alias = aliasFor(key, schema);
      if (alias && !nativeControl(key, settings, model)) delete next[alias];
    }
    if (!changed) break;
  }
  // A newly visible field can display a legal schema default without either
  // alias being present (for example H3 reference mode's 16:9 ratio). Persist
  // exactly that displayed default before a planning request strips native
  // fields. Explicit invalid aliases/native values remain visible and invalid.
  for (const [key, field] of Object.entries(schema)) {
    const alias=aliasFor(key,schema);
    if(!alias||has(settings,alias)||has(settings?.providerParams,key)||mediaKeys.has(key)||field.type==='upload'||nativeControl(key,settings,model)||!modelParameterAvailable(field.available_when,values))continue;
    const value=values[key],options=optionsFor(field,values),range=bounds(key,field,model,settings);
    if(value!==undefined&&valid(value,field,options,range))next.providerParams[key]=options.find(option=>equals(option.value,value))?.value??value;
  }
  synchronizeViduTier(next.providerParams, model);
  projectAliases(next, next.providerParams, schema, settings, model);
  if (!stagedVideoTargetDurationRange(model)) delete next.targetDuration;
  return next;
}

/** Editing retains invalid visible values so a dependent choice never silently downgrades. */
export function updateModelParameter(settings, model, key, value) {
  const schema = modelParameterSchema(model);
  if (!has(schema, key) || blocked.test(key) || mediaKeys.has(key) || schema[key].type === 'upload') return settings;
  if (nativeControl(key, settings, model)) return synchronizeModelParameterSettings(settings, model);
  const next = { ...settings, providerParams: { ...settings?.providerParams } };
  if (value === undefined) delete next.providerParams[key]; else next.providerParams[key] = value;
  const alias = aliasFor(key, schema);
  if (alias) { if (value === undefined) delete next[alias]; else next[alias] = ['duration', 'count'].includes(key) ? Number(value) : value; }
  if (key === 'mode') delete next.mode;
  if (key === 'duration' && stagedVideoTargetDurationRange(model) && (settings.targetDuration ?? settings.duration ?? 0) <= 15) next.targetDuration = Number(value);
  return synchronizeModelParameterSettings(next, model);
}

export function modelParameterErrors(model, settings) {
  const errors = modelParameterFields(model, settings).filter(field => field.invalid).map(field => `${field.label}${field.value === undefined ? '需要选择' : '不符合当前模型设置，请重新选择'}`);
  if (modelParameterSchema(model).mode && has(settings, 'mode') && settings.mode !== undefined && has(settings?.providerParams, 'mode') && !equals(settings.mode, settings.providerParams.mode)) errors.push('mode 与 providerParams.mode 冲突，请重新选择生成模式');
  const range = stagedVideoTargetDurationRange(model);
  if (range && !validStagedVideoTargetDuration(settings?.targetDuration ?? settings?.duration, model)) errors.push(`目标成片时长须为 ${range.min}–${range.max} 秒的整数`);
  if(model?.id==='ycapi-minimax-h3'&&Number(settings?.targetDuration)>15&&Number(settings?.providerParams?.count??settings?.count??1)>1)errors.push('H3 超过 15 秒的拼接长片每次只能生成 1 条，请将生成数量改为 1');
  const values = rawValues(settings, modelParameterSchema(model), model);
  for(const issue of model?.executionIssues||[])if(issue.mode===values.mode)errors.push(issue.message);
  for (const linkage of model?.paramLinkages || []) if (linkage.action === 'hide' && equals(values[linkage.control_param], linkage.control_value) && has(values, linkage.affected_param) && (!linkage.affected_values || linkage.affected_values.some(value => equals(value, values[linkage.affected_param])))) errors.push(linkage.reason || `${linkage.affected_param}不适用于当前模式`);
  return errors;
}
export function modelPromptOptional(model,settings={}){
  const schema=modelParameterSchema(model),values=rawValues(settings,schema,model);
  const mode=schema.mode?.options?.find(option=>equals(option.value,values.mode));
  return mode?.prompt_optional===true||model?.capabilities?.promptOptional===true||schema.url?.type==='upload';
}

export function modelMaterialRequirements(model, settings = {}) {
  const schema = modelParameterSchema(model), values = rawValues(settings, schema, model);
  if (!Object.values(schema).some(field => field.type === 'upload')) return [];
  return Object.entries(ycapiMaterialRequirements({ ...model, paramSchema: schema }, { ...settings, providerParams: values })).flatMap(([key, field]) => {
    if (!modelParameterAvailable(field.available_when, values) || field.maxItems === 0) return [];
    return [{ key, mediaType: field.type, label: labelFor(key, field), max: field.maxItems, min: field.minItems, ...(field.assetRole ? { assetRole: field.assetRole } : {}),
      formats: field.accept_formats || [], maxBytes: model?.protocol === 'ycapi' ? effectiveYcapiMaxUploadBytes(field.max_bytes) : field.max_bytes,
      ...(model?.protocol === 'ycapi' ? { nativeMaxBytes: field.max_bytes, transportMaxBytes: YCAPI_MAX_UPLOAD_BYTES } : {}),
      maxDuration: field.max_total_duration_sec, minDuration: field.min_duration_sec_by_mode?.[values.mode] ?? field.min_duration_sec, description: field.description || '' }];
  });
}

/** Limits used by pickers and compact slots must follow the selected mode. */
export function modelMaterialLimits(model, settings = {}, {directorPlan} = {}) {
  if(model?.retailOffers)return {maxImages:0,maxVideos:0,maxAudio:0};
  if(model?.id==='ycapi-minimax-h3'&&Array.isArray(directorPlan?.scenes)&&directorPlan.scenes.length)return {maxImages:50,maxVideos:50,maxAudio:50};
  if (!object(model?.paramSchema)) return { maxImages: model?.capabilities?.maxImages ?? 0, maxVideos: model?.capabilities?.maxVideos ?? 0, maxAudio: model?.capabilities?.maxAudio ?? 0 };
  const requirements = modelMaterialRequirements(model, settings);
  return { maxImages: requirements.filter(field => field.mediaType === 'image').reduce((sum, field) => sum + field.max, 0), maxVideos: requirements.filter(field => field.mediaType === 'video').reduce((sum, field) => sum + field.max, 0), maxAudio: requirements.filter(field => field.mediaType === 'audio').reduce((sum, field) => sum + field.max, 0) };
}

function projectAliases(next, params, schema, previous, model) {
  for (const alias of [...Object.values(mappings), 'imageResolution']) {
    // H3 output audio is an application setting, not a native YCAPI field.
    if(alias==='audio'&&model?.id==='ycapi-minimax-h3'&&model?.kind==='video'&&model?.protocol==='ycapi'&&!has(schema,'generate_audio')){next.audio=typeof previous?.audio==='boolean'?previous.audio:true;continue;}
    const keys = Object.keys(schema).filter(key => aliasFor(key, schema) === alias);
    const key = keys.find(candidate => has(params, candidate));
    if (key) next[alias] = ['duration', 'count'].includes(key) ? Number(params[key]) : params[key];
    else if (!keys.some(candidate => nativeControl(candidate, previous, model)) && (keys.length || model?.protocol === 'ycapi' || ['quality', 'count'].includes(alias))) delete next[alias];
  }
  if (model?.kind === 'image' && has(params, 'resolution')) next.imageResolution = params.resolution;
  else if (model?.kind === 'image' && has(params, 'size') && resolutionSize(schema)) next.resolution = params.size;
  else if (model?.kind === 'image' && has(params, 'size') && /^\d+x\d+$/i.test(String(params.size))) next.resolution = next.imageResolution = params.size;
}

function synchronizeViduTier(params, model) {
  if (model?.id !== 'ycapi-viduq3' || !has(params, 'tier')) return;
  if (params.tier === 'mix') delete params.model_variant;
  else params.model_variant = params.tier;
}
