import { YCAPI_MAX_UPLOAD_BYTES } from './ycapi-transport-limits.mjs';
import { retailSettings, retailRequestParams } from './retail-offers.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const present = value => value !== undefined && value !== null && value !== '';
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b) || !object(a) && !object(b) && !Array.isArray(a) && !Array.isArray(b) && String(a).toLowerCase() === String(b).toLowerCase();
const mediaNames = new Set(['images', 'videos', 'audios', 'url', 'cref', 'sref']);
const mjReferenceRoles = Object.freeze({ cref: 'character-reference', sref: 'style-reference' });
const mediaMimes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'video/mp4', 'video/quicktime', 'video/webm', 'video/x-msvideo', 'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/ogg', 'audio/webm', 'audio/flac']);
const forbiddenName = /^(?:api_?key|authorization|token|secret|base_?url|endpoint|lane(?:_id)?|pinned_lane_id|model(?:_id)?|provider|reference_urls)$/i;
const fail = (message, field, code = 'INVALID_YCAPI_PARAMETERS') => { const error = new Error(message); error.status = 400; error.code = code; if (field) error.field = field; throw error; };
const schemaOf = model => model?.paramSchema || model?.param_schema || {};
const logicalId = model => model.upstreamModelId || (model.id?.startsWith('ycapi-') ? model.id.slice(6) : model.id);
const label = (field, fallback) => typeof field.label === 'string' ? field.label : field.label?.zh || fallback;
const ratioValue = value => /^\d+:\d+$/.test(String(value)) || ['auto', 'adaptive'].includes(value);
const active = (conditions, values) => !conditions || Object.entries(conditions).every(([key, allowed]) => (Array.isArray(allowed) ? allowed : [allowed]).some(value => equal(value, values[key])));
const optionsFor = (field, values) => {
  let valuesAllowed = field.enum || field.options?.map(option => option.value) || [];
  const conditional = Object.entries(field.enum_values_by_quality || {}).find(([quality]) => equal(quality, values.quality))?.[1];
  if (conditional) valuesAllowed = valuesAllowed.filter(value => conditional.some(allowed => equal(value, allowed)));
  return valuesAllowed.filter(value => { const option = field.options?.find(option => equal(value, option.value)); return !option || active(option.available_when, values); });
};
const defaultOf = field => own(field, 'default') ? field.default : field.options?.find(option => option.is_default)?.value ?? (field.type === 'enum' ? field.enum?.[0] : field.type === 'multi_enum' ? [] : undefined);
const canonicalEnum = (value, values) => values.find(candidate => equal(candidate, value));

function validateScalar(value, field, key, values) {
  const name = label(field, key);
  if (field.type === 'enum') {
    const choices = optionsFor(field, values), canonical = canonicalEnum(value, choices);
    if (canonical === undefined) fail(`${name}不支持参数 ${String(value)}；当前可选 ${choices.join('、')}`, key);
    return canonical;
  }
  if (field.type === 'multi_enum') {
    if (!Array.isArray(value) || value.length > (field.max_items ?? 50) || new Set(value).size !== value.length) fail(`${name}数量无效或包含重复项`, key);
    return value.map(item => { const canonical = canonicalEnum(item, optionsFor(field, values)); if (canonical === undefined) fail(`${name}包含不支持的值`, key); return canonical; });
  }
  if (['int', 'number', 'float'].includes(field.type)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || field.type === 'int' && !Number.isInteger(value) || field.min !== undefined && value < field.min || field.max !== undefined && value > field.max) fail(`${name}须为 ${field.min ?? '-∞'}–${field.max ?? '∞'} 范围内的${field.type === 'int' ? '整数' : '数字'}`, key);
    return value;
  }
  if (field.type === 'bool') {
    if (typeof value !== 'boolean') fail(`${name}须为布尔值`, key);
    if (field.always_on && !value) fail(`${name}为模型固定开启的参数`, key);
    return value;
  }
  if (field.type === 'string') {
    if (typeof value !== 'string' || value.length > (field.max_length || 30000)) fail(`${name}文本格式或长度无效`, key);
    return value;
  }
  fail(`参数 ${key} 的类型尚不支持执行`, key, 'YCAPI_PARAMETER_NOT_SUPPORTED');
}

function parameterAliases(schema, input) {
  const size = schema.size?.enum || [];
  const ratio = schema.aspect_ratio ? 'aspect_ratio' : size.some(ratioValue) ? 'size' : undefined;
  // A pixel-size choice is its own native field, not a legacy K-resolution
  // alias. For example 1024x1024 must not become the unrelated global 768P.
  const resolution = schema.resolution ? 'resolution' : size.some(value => /^\d+(?:k|p)$/i.test(String(value))) ? 'size' : undefined;
  return { ratio, aspect_ratio: ratio, resolution, imageResolution: resolution, duration: schema.duration ? 'duration' : undefined, audio: schema.generate_audio ? 'generate_audio' : undefined, format: schema.output_format ? 'output_format' : undefined, quality: schema.quality ? 'quality' : undefined, count: schema.count ? 'count' : undefined, mode: schema.mode ? 'mode' : undefined };
}

/** Validate the model's own parameters; never substitute a different model/mode.
 * Assets must be trusted server-side metadata. For a price/form-only pass use
 * requireAssets:false; submission and buildYcapiParams always require assets.
 */
export function validateYcapiSettings(input = {}, model, { assets = [], assetRoles = {}, tool, requireAssets = true } = {}) {
  if (!object(input) || !object(model)) fail('模型设置格式无效');
  if(model.retailOffers)return retailSettings(input,model,{strict:true,assets});
  const schema = schemaOf(model);
  if (!Object.keys(schema).length || model.protocol && model.protocol !== 'ycapi') fail('缺少 YCAPI 模型参数定义', 'model', 'INVALID_MODEL');
  const supplied = input.providerParams ?? {};
  if (!object(supplied) || Object.keys(supplied).length > 100) fail('providerParams 须为模型参数对象');
  const explicit = new Set(), raw = {};
  for (const [key, value] of Object.entries(supplied)) {
    if (mediaNames.has(key) || schema[key]?.type === 'upload' || forbiddenName.test(key)) fail(`${key} 不允许由前端直接指定；素材须从本地素材库选择`, key);
    if (!own(schema, key)) fail(`所选模型不支持参数 ${key}`, key);
    raw[key] = value; explicit.add(key);
  }
  for (const [alias, key] of Object.entries(parameterAliases(schema, input))) {
    if (!own(input, alias) || input[alias] === undefined) continue;
    // Historical global settings travel between image and video pages. Ignore
    // controls absent from this model; providerParams remains strict above.
    if (!key || alias === 'imageResolution' && (model.kind || model.category) !== 'image') continue;
    const value = input[alias];
    if (own(raw, key) && !equal(raw[key], value)) fail(`${alias} 与 providerParams.${key} 冲突`, key);
    raw[key] = value; explicit.add(key);
  }
  for (const [key, field] of Object.entries(schema)) {
    if (mediaNames.has(key) || field.type === 'upload' || key === 'prompt') continue;
    if (!own(raw, key)) { const fallback = defaultOf(field); if (fallback !== undefined) raw[key] = fallback; }
  }
  // Vidu's published legacy default disagrees with tier. The current field is
  // authoritative; explicitly conflicting user choices are rejected.
  if (logicalId(model) === 'viduq3') {
    if (explicit.has('tier') && explicit.has('model_variant') && raw.tier !== raw.model_variant) fail('tier 与旧版 model_variant 档位冲突', 'tier');
    if (explicit.has('model_variant') && !explicit.has('tier')) raw.tier = raw.model_variant;
    if (raw.tier === 'mix') { if (explicit.has('model_variant')) fail('mix 档位不能同时指定旧版 model_variant', 'model_variant'); delete raw.model_variant; }
    else raw.model_variant = raw.tier;
  }
  // Defaults may depend on another default (quality/mode/version). Only
  // unspecified defaults may be narrowed; explicit incompatible values fail.
  for (let iteration = 0; iteration < 3; iteration++) for (const [key, field] of Object.entries(schema)) {
    if (!own(raw, key) || explicit.has(key) || !active(field.available_when, raw)) continue;
    if (field.type === 'enum') { const choices = optionsFor(field, raw); if (choices.length && canonicalEnum(raw[key], choices) === undefined) raw[key] = choices[0]; }
  }
  const params = {};
  for (const [key, field] of Object.entries(schema)) {
    if (mediaNames.has(key) || field.type === 'upload' || key === 'prompt') continue;
    if (!active(field.available_when, raw)) {
      if (explicit.has(key)) fail(`${label(field, key)}在当前模式或型号下不可用`, key);
      continue;
    }
    if (!own(raw, key)) { if (field.required) fail(`缺少必需参数 ${label(field, key)}`, key); continue; }
    params[key] = validateScalar(raw[key], field, key, raw);
  }
  for (const linkage of model.paramLinkages || model.linkages || []) {
    if (!equal(params[linkage.control_param], linkage.control_value) || linkage.action !== 'hide' || !present(params[linkage.affected_param])) continue;
    if (!linkage.affected_values || linkage.affected_values.some(value => equal(value, params[linkage.affected_param]))) fail(linkage.reason || `${linkage.affected_param} 与当前设置不兼容`, linkage.affected_param);
  }
  const mode = params.mode;
  const modeOption = schema.mode?.options?.find(option => equal(option.value, mode));
  const prompt = input.prompt ?? supplied.prompt;
  const promptOptional = Boolean(modeOption?.prompt_optional || schema.url || model.capabilities?.promptOptional);
  if (prompt !== undefined && (typeof prompt !== 'string' || prompt.length > (model.maxPromptChars || model.max_prompt_chars || 30000))) fail('提示词长度或格式无效', 'prompt');
  if (requireAssets && !promptOptional && !prompt?.trim()) fail('请填写提示词', 'prompt');
  const settings = { ...input, providerParams: params };
  // Remove stale aliases before projecting the canonical fields. This also
  // makes a second validation identical to the first after available_when.
  for (const alias of Object.keys(parameterAliases(schema, input))) delete settings[alias];
  if (prompt !== undefined) settings.prompt = prompt;
  for (const [native, alias] of Object.entries({ aspect_ratio: 'ratio', resolution: 'resolution', duration: 'duration', generate_audio: 'audio', output_format: 'format', quality: 'quality', count: 'count', mode: 'mode' })) {
    if (own(params, native)) settings[alias] = native === 'duration' ? Number(params[native]) : params[native];
    else delete settings[alias];
  }
  // H3 has no native generate_audio parameter on this channel. Its explicit
  // application-level silence choice controls prompt/reference compilation
  // and verified local audio removal, never an invented upstream parameter.
  if (logicalId(model) === 'minimax-h3' && (model.kind || model.category) === 'video' && !schema.generate_audio && input.audio !== undefined) {
    if (typeof input.audio !== 'boolean') fail('H3 本地成片音频设置须为布尔值', 'audio');
    settings.audio = input.audio;
  }
  if (schema.size && !schema.resolution && own(params, 'size')) {
    if (ratioValue(params.size)) settings.ratio = params.size;
    else { settings.imageResolution = params.size; settings.resolution = params.size; }
  } else if (schema.resolution && (model.kind || model.category) === 'image' && own(params, 'resolution')) settings.imageResolution = params.resolution;
  const target = input.targetDuration;
  if (target !== undefined) {
    const staged = model.capabilities?.staged;
    if (!staged || !Number.isInteger(target) || target < staged.minSegmentDuration || target > staged.maxTargetDuration) fail('该模型不支持此分段目标时长', 'targetDuration');
    if(logicalId(model)==='minimax-h3'&&target>15&&Number(params.count||1)>1)fail('H3 超过 15 秒的拼接长片每次只能生成 1 条', 'count');
  }
  validateYcapiAssets({ model, settings, assets, assetRoles, requireAssets });
  return settings;
}

function mediaType(asset) {
  if (!object(asset) || typeof asset.id !== 'string' || typeof asset.mime !== 'string') fail('素材元数据无效', 'assets');
  const kind = asset.mime.split('/')[0];
  if (!['image', 'video', 'audio'].includes(kind) || !mediaMimes.has(asset.mime)) fail(`素材 ${asset.name || asset.id} 不是受支持的图片、视频或音频文件`, 'assets');
  return kind;
}
const extension = asset => asset.mime === 'audio/mp4' ? 'm4a' : String(asset.mime).split('/')[1]?.split(';')[0].replace('mpeg', 'mp3').replace('quicktime', 'mov').replace('x-wav', 'wav').replace('wave', 'wav').replace('x-m4a', 'm4a');
const numericMetadata = (asset, key, needed) => {
  const value = asset[key] ?? asset.mediaInfo?.[key] ?? (key === 'fps' ? asset.frameRate : undefined);
  if ((needed || value !== undefined) && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)) fail(`素材 ${asset.name || asset.id} 缺少可信的 ${key} 元数据，请重新解析素材`, 'assets');
  return value;
};

export function ycapiMaterialRequirements(model, settings = {}) {
  const schema = schemaOf(model), params = settings.providerParams || {}, mode = params.mode ?? settings.mode ?? defaultOf(schema.mode || {});
  const option = schema.mode?.options?.find(candidate => equal(candidate.value, mode)) || {};
  const requirements = {};
  for (const [name, field] of Object.entries(schema)) {
    if (field.type !== 'upload') continue;
    const type = name === 'url' ? (model.kind || model.category) : name === 'images' ? 'image' : name === 'videos' ? 'video' : name === 'audios' ? 'audio' : undefined;
    if (!type) continue;
    let minimum = field.required ? 1 : 0;
    if (type === 'image') minimum = Math.max(minimum, option.ref_min || 0, ['image-edit', 'multi-reference'].includes(mode) ? 1 : 0);
    if (type === 'video') minimum = Math.max(minimum, option.ref_min_videos || 0);
    if (type === 'audio') minimum = Math.max(minimum, option.ref_min_audios || 0);
    let maximum = field.max_items_by_mode?.[mode] ?? field.max_items ?? 1;
    if (type === 'image' && option.ref_max !== undefined) maximum = Math.min(maximum, option.ref_max);
    if (type === 'image' && mode === 'first-frame') minimum = maximum = 1;
    if (type === 'image' && mode === 'first-last') minimum = maximum = 2;
    for (const linkage of model.paramLinkages || model.linkages || []) if (linkage.affected_param === name && equal(params[linkage.control_param], linkage.control_value)) {
      if (linkage.action === 'require') minimum = Math.max(minimum, 1);
      if (linkage.action === 'hide' && !linkage.affected_values) maximum = 0;
    }
    requirements[name] = { ...field, type, minItems: minimum, maxItems: maximum };
    // These public descriptions explicitly forbid audio-only references even
    // though the snapshot omits the structured flag for those two models.
    if (type === 'audio' && ['minimax-h3', 'wan-3-0'].includes(logicalId(model))) requirements[name].requires_visual_reference = true;
  }
  // The dedicated v2v model's public form labels source-video upload optional,
  // but executing without a video would silently become another operation.
  if (logicalId(model) === 'veo-4-omni-v2v' && requirements.videos) requirements.videos.minItems = 1;
  if (logicalId(model) === 'seedance-2-0-official' && mode === 'edit' && requirements.images) requirements.images.minItems = Math.max(1, requirements.images.minItems);
  if (logicalId(model) === 'mj_imagine' && mode === 'text-to-image') for (const [name, assetRole] of Object.entries(mjReferenceRoles)) {
    const field = schema[name];
    // The source schema still lists v7, but its own public description says MJ
    // removed character references in v7. Keep the snapshot intact and reject
    // that unsupported execution combination instead of silently ignoring it.
    if (!field || !active(field.available_when, params) || name === 'cref' && !['6', '6.1'].includes(String(params.version ?? ''))) continue;
    requirements[name] = { ...field, type: 'image', assetRole, minItems: 0, maxItems: 1 };
  }
  return requirements;
}

function assetsForField(field, groups, assetRoles) {
  if (field.assetRole) return groups.image.filter(asset => assetRoles[asset.id] === field.assetRole);
  if (field.type === 'image') return groups.image.filter(asset => !Object.values(mjReferenceRoles).includes(assetRoles[asset.id]));
  return groups[field.type];
}

/** Counts and constraints are checked from actual persisted Asset records. */
export function validateYcapiAssets({ model, settings = {}, assets = [], assetRoles = {}, requireAssets = true, requireMetadata = true }) {
  if (!Array.isArray(assets) || assets.length > 100 || new Set(assets.map(asset => asset?.id)).size !== assets.length) fail('素材列表格式无效或存在重复素材', 'assets');
  const groups = { image: [], video: [], audio: [] };
  for (const asset of assets) {
    groups[mediaType(asset)].push(asset);
    // Native metadata limits and upload transport limits are independent.
    // Missing metadata still follows the caller's existing trusted probe path.
    if (typeof asset.size === 'number' && Number.isFinite(asset.size) && asset.size > YCAPI_MAX_UPLOAD_BYTES) fail(`素材 ${asset.name || asset.id} 超过当前上传接口单文件 50 MiB 上限`, 'assets', 'YCAPI_UPLOAD_TOO_LARGE');
  }
  const requirements = ycapiMaterialRequirements(model, settings);
  const params = settings.providerParams || {};
  for (const asset of assets) {
    const name = Object.keys(mjReferenceRoles).find(key => mjReferenceRoles[key] === assetRoles[asset.id]);
    if (!name) continue;
    if (logicalId(model) !== 'mj_imagine' || params.mode !== 'text-to-image') fail('角色参考与风格参考仅支持 MJ 文生图模式，不能用于其他模型或多图融合', 'assetRoles');
    if (mediaType(asset) !== 'image') fail('MJ 角色参考与风格参考须选择图片', 'assetRoles');
    if (!requirements[name]) fail(name === 'cref' ? 'MJ 角色参考仅支持版本 6 / 6.1，请选择版本 6 或 6.1' : '当前 MJ 参数不支持风格参考', 'assetRoles');
  }
  if (requireAssets && params.mode === 'reference' && !assets.length) fail('参考生成模式至少需要一个图片、视频或音频素材', 'assets');
  const diagnostics = { video_total_duration_sec: 0, audio_total_duration_sec: 0 };
  for (const [type, list] of Object.entries(groups)) {
    if (list.length && !Object.values(requirements).some(field => field.type === type)) fail(`所选模型不支持${type === 'image' ? '图片' : type === 'video' ? '视频' : '音频'}素材`, 'assets');
  }
  for (const [name, field] of Object.entries(requirements)) {
    const type = field.type, list = assetsForField(field, groups, assetRoles);
    if (list.length > field.maxItems || requireAssets && list.length < field.minItems) fail(`${label(field, name)}需 ${field.minItems}–${field.maxItems} 个素材，当前 ${list.length} 个`, name);
    let total = 0, unknownDuration = false;
    for (const asset of list) {
      const size = numericMetadata(asset, 'size', Boolean(field.max_bytes) && requireMetadata);
      if (field.max_bytes && size > field.max_bytes) fail(`素材 ${asset.name || asset.id} 大于模型允许的 ${field.max_bytes} 字节`, name);
      if (field.accept_formats?.length && !field.accept_formats.includes(extension(asset)) && !(extension(asset) === 'jpeg' && field.accept_formats.includes('jpg'))) fail(`素材格式 ${asset.mime} 不符合 ${field.accept_formats.join('/')} 要求`, name);
      const needsDimensions = ['min_edge_px', 'max_edge_px', 'aspect_min', 'aspect_max', 'min_pixels', 'max_pixels'].some(key => field[key] !== undefined);
      if (type !== 'audio') {
        const width = numericMetadata(asset, 'width', needsDimensions && requireMetadata), height = numericMetadata(asset, 'height', needsDimensions && requireMetadata);
        if (width && height) {
          if (field.min_edge_px && Math.min(width, height) < field.min_edge_px || field.max_edge_px && Math.max(width, height) > field.max_edge_px || field.min_pixels && width * height < field.min_pixels || field.max_pixels && width * height > field.max_pixels || field.aspect_min && width / height < field.aspect_min || field.aspect_max && width / height > field.aspect_max) fail(`素材 ${asset.name || asset.id} 的尺寸或宽高比超出模型限制`, name);
          if (logicalId(model) === 'aliyun-image-superres' && Math.min(width, height) > 1080) fail('图片超分输入短边不能超过 1080px', name);
        }
      }
      if (type !== 'image') {
        const duration = numericMetadata(asset, 'duration', requireMetadata);
        const minimum = field.min_duration_sec_by_mode?.[params.mode] ?? field.min_duration_sec;
        if (minimum && duration < minimum || field.max_total_duration_sec && duration > field.max_total_duration_sec) fail(`素材 ${asset.name || asset.id} 的时长超出模型限制`, name);
        if(duration===undefined)unknownDuration=true;else total += duration;
        if (type === 'video') {
          const fps = numericMetadata(asset, 'fps', Boolean(field.min_fps || field.max_fps) && requireMetadata);
          if (field.min_fps && fps < field.min_fps - 0.01 || field.max_fps && fps > field.max_fps + 0.01) fail(`素材 ${asset.name || asset.id} 的帧率超出模型限制`, name);
        }
      }
    }
    if (field.max_total_duration_sec && total > field.max_total_duration_sec + 1e-6) fail(`${label(field, name)}总时长不能超过 ${field.max_total_duration_sec} 秒`, name);
    if (type !== 'image') diagnostics[`${type}_total_duration_sec`] = unknownDuration ? null : Number(total.toFixed(6));
    if (field.requires_visual_reference && list.length && groups.image.length + groups.video.length === 0) fail('参考音频必须同时选择图片或视频', name);
    if (field.max_ref_plus_output_sec && total + Number(params.duration || 0) > field.max_ref_plus_output_sec) fail('参考素材与输出的总时长超出模型限制', name);
  }
  const combined = Object.entries(requirements).filter(([, field]) => field.combined_duration_budget);
  if (combined.length > 1) {
    const maximum = Math.min(...combined.map(([, field]) => field.max_total_duration_sec));
    if (diagnostics.video_total_duration_sec + diagnostics.audio_total_duration_sec > maximum + 1e-6) fail(`参考视频与音频合计不能超过 ${maximum} 秒`, 'assets');
  }
  if (['first-frame', 'first-last'].includes(params.mode) && (model.frameReferenceExclusive || model.frame_reference_exclusive) && (groups.video.length || groups.audio.length)) fail('首帧/首尾帧模式不能混用参考视频或音频', 'assets');
  const first = groups.image.filter(asset => ['first-frame', 'first', 'start-frame'].includes(assetRoles[asset.id]));
  const last = groups.image.filter(asset => ['last-frame', 'last', 'end-frame'].includes(assetRoles[asset.id]));
  if (first.length > 1 || last.length > 1 || params.mode === 'first-last' && (first.length || last.length) && (first.length !== 1 || last.length !== 1)) fail('首尾帧角色必须分别指定一张图片', 'assetRoles');
  if (logicalId(model) === 'kling-lip-sync' && groups.audio[0] && groups.video[0] && groups.audio[0].duration > groups.video[0].duration) fail('对口型新音频不能长于源视频', 'audios');
  return { groups, requirements, diagnostics };
}

/** Transport URLs come only from server upload results, never providerParams.
 * Audio totals are diagnostics: callers must not invent audio billing rules.
 */
export function buildYcapiParams({ model, settings = {}, prompt, assets = [], assetRoles = {}, referenceUrls = {} }) {
  if(model.retailOffers){retailSettings(settings,model,{strict:true,assets});return retailRequestParams(model,settings,prompt);}
  const canonical = validateYcapiSettings({ ...settings, ...(prompt !== undefined ? { prompt } : {}) }, model, { assets, assetRoles });
  const { groups, requirements, diagnostics } = validateYcapiAssets({ model, settings: canonical, assets, assetRoles });
  const params = { ...canonical.providerParams };
  if (canonical.prompt?.trim()) params.prompt = canonical.prompt;
  const address = asset => {
    const value = referenceUrls instanceof Map ? referenceUrls.get(asset.id) : referenceUrls[asset.id];
    let url; try { url = new URL(value); } catch { fail(`素材 ${asset.name || asset.id} 尚未上传为可访问地址`, 'assets', 'YCAPI_REFERENCE_NOT_UPLOADED'); }
    const hostname = url.hostname.toLowerCase();
    const localAddress = /^(?:localhost|127\.|10\.|0\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(hostname) || /(?:\.localhost|\.local)$/.test(hostname) || hostname.startsWith('[');
    if (url.protocol !== 'https:' || url.username || url.password || localAddress || !hostname.includes('.')) fail('上游素材须为已上传的公网 HTTPS 地址', 'assets', 'YCAPI_REFERENCE_NOT_UPLOADED');
    if (schemaOf(model).url && /[^\x00-\x7F]/.test(decodeURI(url.pathname))) fail('该工具不接受中文路径，请使用无中文文件名上传素材', 'url');
    return url.href;
  };
  for (const [name, field] of Object.entries(requirements)) {
    let list = assetsForField(field, groups, assetRoles);
    if (field.type === 'image' && params.mode === 'first-last' && list.some(asset => ['first-frame', 'first', 'start-frame'].includes(assetRoles[asset.id]))) list = [...list].sort((a, b) => ['first-frame', 'first', 'start-frame'].includes(assetRoles[a.id]) ? -1 : 1);
    if (list.length) params[name] = name === 'url' || field.assetRole ? address(list[0]) : list.map(address);
  }
  if (groups.video.length) params.video_total_duration_sec = diagnostics.video_total_duration_sec;
  if (groups.audio.length) params.audio_total_duration_sec = diagnostics.audio_total_duration_sec;
  return params;
}
