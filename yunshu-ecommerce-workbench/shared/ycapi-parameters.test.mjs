import test from 'node:test';
import assert from 'node:assert/strict';
import { createYcapiCatalog } from '../server/ycapi-catalog.mjs';
import { normalizeModelParameterSettings, modelMaterialRequirements, modelMaterialLimits } from './model-parameter-settings.mjs';
import { validateYcapiSettings, validateYcapiAssets, ycapiMaterialRequirements, buildYcapiParams } from './ycapi-parameters.mjs';
import { YCAPI_MAX_UPLOAD_BYTES } from './ycapi-transport-limits.mjs';

const catalog = createYcapiCatalog({ config: { ycapi: { apiKey: 'offline-fixture-only' } } });
const models = [...catalog.list().images, ...catalog.list().videos];
const model = id => catalog.get(`ycapi-${id}`);
const settings = (params = {}, extra = {}) => ({ prompt: '白色陶瓷杯放在木桌上，柔和的窗边光线。', providerParams: params, ...extra });
const image = (id = 'image', extra = {}) => ({ id, mime: 'image/jpeg', size: 1024, width: 1024, height: 1024, name: `${id}.jpg`, ...extra });
const video = (id = 'video', extra = {}) => ({ id, mime: 'video/mp4', size: 1024, width: 1024, height: 1024, duration: 4, fps: 24, name: `${id}.mp4`, ...extra });
const audio = (id = 'audio', extra = {}) => ({ id, mime: 'audio/wav', size: 1024, duration: 4, name: `${id}.wav`, ...extra });
const urls = assets => Object.fromEntries(assets.map(asset => [asset.id, `https://media.example.test/${asset.name}`]));

test('已知文件大小按实际50MiB上传上限先拒绝；原生更小限制与未知元数据probe语义保持',()=>{
  const descriptor=model('seedance-2-5'),canonical=validateYcapiSettings(settings({mode:'reference'}),descriptor,{requireAssets:false});
  assert(descriptor.paramSchema.videos.max_bytes>YCAPI_MAX_UPLOAD_BYTES);
  const source=video('large-video',{size:YCAPI_MAX_UPLOAD_BYTES+1});
  assert.throws(()=>validateYcapiAssets({model:descriptor,settings:canonical,assets:[source],requireMetadata:false}),{code:'YCAPI_UPLOAD_TOO_LARGE'});
  assert.doesNotThrow(()=>validateYcapiAssets({model:descriptor,settings:canonical,assets:[{...source,size:YCAPI_MAX_UPLOAD_BYTES}]}));
  const smaller=structuredClone(descriptor);smaller.paramSchema.videos.max_bytes=1024;
  assert.throws(()=>validateYcapiAssets({model:smaller,settings:canonical,assets:[{...source,size:1025}]}),/大于模型允许/);
  assert.doesNotThrow(()=>validateYcapiAssets({model:descriptor,settings:canonical,assets:[{...source,size:undefined}],requireMetadata:false}));
  assert.throws(()=>validateYcapiAssets({model:descriptor,settings:canonical,assets:[{...source,size:undefined}]}),/缺少可信的 size/);
});

function defaultCase(descriptor) {
  const canonical = validateYcapiSettings(settings(), descriptor, { requireAssets: false });
  const requirements = ycapiMaterialRequirements(descriptor, canonical);
  const assets = Object.entries(requirements).flatMap(([key, field]) => Array.from({ length: field.minItems }, (_, index) => {
    const create = { image, video, audio }[field.type];
    return create(`${key}-${index}`, field.type === 'image' ? {} : { duration: Math.max(4, field.min_duration_sec || 0) });
  }));
  // Reference mode requires some real input; its media fields are alternatives.
  if (canonical.providerParams.mode === 'reference' && !assets.length) {
    const entry = Object.entries(requirements).find(([, field]) => field.type === 'image' && field.maxItems > 0) || Object.entries(requirements).find(([, field]) => field.maxItems > 0);
    assets.push({ image, video, audio }[entry[1].type](entry[0]));
  }
  return { canonical, assets };
}

for (const descriptor of models) {
  test(`${descriptor.id}: native defaults, required media, safe transport and unknown-parameter rejection`, () => {
    const { canonical, assets } = defaultCase(descriptor);
    const validated = validateYcapiSettings(canonical, descriptor, { assets });
    assert.deepEqual(validateYcapiSettings(validated, descriptor, { assets }), validated, 'canonical settings are idempotent');
    const params = buildYcapiParams({ model: descriptor, settings: validated, assets, referenceUrls: urls(assets) });
    assert.equal(params.prompt, validated.prompt);
    assert.ok(!Object.hasOwn(params, 'model') && !Object.hasOwn(params, 'targetDuration'));
    assert.throws(() => validateYcapiSettings(settings({ unknown_parameter: true }), descriptor, { requireAssets: false }), { code: 'INVALID_YCAPI_PARAMETERS' });
    if (descriptor.paramSchema.count) {
      const count = descriptor.paramSchema.count;
      assert.throws(() => validateYcapiSettings(settings({ count: count.max + 1 }), descriptor, { requireAssets: false }));
      assert.throws(() => validateYcapiSettings(settings({ count: 1.1 }), descriptor, { requireAssets: false }));
      assert.equal(validateYcapiSettings(settings({ count: count.max }), descriptor, { requireAssets: false }).providerParams.count, count.max);
    }
    for (const [key, field] of Object.entries(descriptor.paramSchema)) {
      if (field.type === 'enum') assert.throws(() => validateYcapiSettings(settings({ [key]: '__unsupported__' }), descriptor, { requireAssets: false }), undefined, `enum boundary: ${key}`);
      if (['int', 'number', 'float'].includes(field.type)) assert.throws(() => validateYcapiSettings(settings({ [key]: '1' }), descriptor, { requireAssets: false }), undefined, `numeric type: ${key}`);
    }
    if (assets.length) assert.throws(() => validateYcapiSettings(canonical, descriptor, { assets: [] }), undefined, 'required material cannot silently fall back to text generation');
  });
}

test('legacy global controls absent from a native schema are stripped across all 62 models except the explicit local H3 audio policy', () => {
  const globals = { ratio: '9:16', resolution: '768P', duration: 25, audio: true, format: 'png', imageResolution: '1k', quality: 'old-legacy-quality', count: 1 };
  for (const descriptor of models) {
    const { canonical, assets } = defaultCase(descriptor);
    const input = { ...globals, ...canonical, providerParams: canonical.providerParams };
    // Apply the same model-switch normalization as the shared UI. The explicit
    // provider fields remain authoritative; irrelevant aliases are historical.
    const normalized = normalizeModelParameterSettings(input, descriptor);
    const chosen = normalized;
    if (descriptor.paramSchema.resolution) chosen.resolution = canonical.providerParams.resolution;
    if (descriptor.kind === 'image' && descriptor.paramSchema.resolution) chosen.imageResolution = canonical.providerParams.resolution;
    if (descriptor.paramSchema.size?.enum?.some(value => /^\d+k$/i.test(String(value)))) chosen.resolution = chosen.imageResolution = canonical.providerParams.size;
    const validated = validateYcapiSettings(chosen, descriptor, { assets });
    for (const alias of ['format', 'quality', 'count', 'duration', 'audio']) {
      const native = { format: 'output_format', quality: 'quality', count: 'count', duration: 'duration', audio: 'generate_audio' }[alias];
      if (!descriptor.paramSchema[native] && !(descriptor.id === 'ycapi-minimax-h3' && alias === 'audio')) assert.ok(!Object.hasOwn(validated, alias), `${descriptor.id} strips ${alias}`);
    }
    if (descriptor.kind === 'video') assert.ok(!Object.hasOwn(validated, 'imageResolution'));
    assert.throws(() => validateYcapiSettings(settings({ unsupported_legacy_control: 'png' }), descriptor, { requireAssets: false }));
  }
});

test('H3 local audio intent survives canonical validation without inventing an upstream parameter', () => {
  const descriptor = model('minimax-h3');
  for (const enabled of [false, true]) {
    const input = settings({ mode: 'text-to-video', duration: '4' }, { audio: enabled });
    const canonical = validateYcapiSettings(input, descriptor);
    assert.equal(canonical.audio, enabled);
    assert.deepEqual(validateYcapiSettings(canonical, descriptor), canonical);
    const params = buildYcapiParams({ model: descriptor, settings: canonical });
    assert.equal(params.generate_audio, undefined); assert.equal(params.audio, undefined);
  }
  assert.throws(() => validateYcapiSettings(settings({ mode: 'text-to-video' }, { audio: 'false' }), descriptor), /布尔/);
  assert.throws(() => validateYcapiSettings(settings({ generate_audio: false }), descriptor, { requireAssets: false }), /不支持/);
  const unrelated = model('gpt-image-2');
  assert.equal(validateYcapiSettings(settings({}, { audio: false }), unrelated, { requireAssets: false }).audio, undefined);
});

test('ratio / resolution / size aliases preserve each model native field and reject conflicts', () => {
  const gemini = validateYcapiSettings(settings({}, { ratio: '16:9', imageResolution: '2k' }), model('gemini-3.1-flash-image'), { requireAssets: false });
  assert.equal(gemini.providerParams.size, '2K'); assert.equal(gemini.providerParams.aspect_ratio, '16:9');
  assert.ok(!Object.hasOwn(gemini.providerParams, 'resolution'));
  const qwen = validateYcapiSettings(settings({}, { ratio: '3:4', imageResolution: '2k' }), model('qwen-image-3.0'), { requireAssets: false });
  assert.equal(qwen.providerParams.size, '3:4'); assert.equal(qwen.providerParams.resolution, '2K');
  const pixels = validateYcapiSettings(settings({ size: '1792x1024' }, { imageResolution: '1k', resolution: '768P' }), model('gpt-image-2-c'), { requireAssets: false });
  assert.equal(pixels.providerParams.size, '1792x1024');
  assert.throws(() => validateYcapiSettings(settings({ aspect_ratio: '1:1' }, { ratio: '16:9' }), model('gpt-image-2'), { requireAssets: false }), /冲突/);
  assert.throws(() => validateYcapiSettings(settings({ size: '4K' }, { imageResolution: '1K' }), model('gemini-3.1-flash-image'), { requireAssets: false }), /冲突/);
});

test('quality and mode dependent choices, available_when, draft linkage and Vidu aliases', () => {
  assert.throws(() => validateYcapiSettings(settings({ quality: '高清', mode: 'first-frame' }), model('seedance-2-0-special'), { requireAssets: false }));
  assert.throws(() => validateYcapiSettings(settings({ quality: 'fast', resolution: '4k' }), model('seedance-2-0-official'), { requireAssets: false }));
  assert.throws(() => validateYcapiSettings(settings({ mode: 'first-frame', aspect_ratio: '16:9' }), model('minimax-h3'), { requireAssets: false }), /不可用/);
  assert.throws(() => validateYcapiSettings(settings({ draft: true, mode: 'text-to-video', resolution: '720p' }), model('seedance-2-5'), { requireAssets: false }), /480P/);
  const defaults = validateYcapiSettings(settings(), model('viduq3'), { requireAssets: false });
  assert.equal(defaults.providerParams.model_variant, defaults.providerParams.tier);
  const mix = validateYcapiSettings(settings({ tier: 'mix' }), model('viduq3'), { requireAssets: false });
  assert.ok(!Object.hasOwn(mix.providerParams, 'model_variant'));
  assert.throws(() => validateYcapiSettings(settings({ tier: 'pro', model_variant: 'turbo' }), model('viduq3'), { requireAssets: false }), /冲突/);
  assert.throws(() => validateYcapiSettings(settings({ voices: ['eve', 'ara', 'luna', 'rex'] }), model('grok-imagine-1.5'), { requireAssets: false }), /数量/);
});

test('first/last frame counts, role ordering and references are enforced without fallback', () => {
  const h3 = model('minimax-h3');
  assert.throws(() => validateYcapiSettings(settings({ mode: 'first-frame' }), h3, { assets: [image('a'), image('b')] }), /1–1/);
  assert.throws(() => validateYcapiSettings(settings({ mode: 'first-last' }), h3, { assets: [image()] }), /2–2/);
  assert.throws(() => validateYcapiSettings(settings({ mode: 'first-frame' }), h3, { assets: [image(), video()] }));
  assert.throws(() => validateYcapiSettings(settings({ mode: 'reference' }), h3, { assets: [audio()] }), /必须同时选择/);
  assert.throws(() => validateYcapiSettings(settings({ mode: 'reference' }), h3), /至少需要/);
  const assets = [image('last'), image('first')];
  const params = buildYcapiParams({ model: h3, settings: settings({ mode: 'first-last' }), assets, assetRoles: { first: 'first-frame', last: 'last-frame' }, referenceUrls: urls(assets) });
  assert.deepEqual(params.images, ['https://media.example.test/first.jpg', 'https://media.example.test/last.jpg']);
  assert.throws(() => validateYcapiSettings(settings({ mode: 'image-edit' }), model('gpt-image-2'), { assets: [] }));
  assert.throws(() => validateYcapiSettings(settings({ mode: 'multi-reference' }), model('mj_imagine'), { assets: [image()] }), /2–4/);
});

test('actual metadata controls file limits, video/audio totals, fps and combined budgets', () => {
  const h3 = model('minimax-h3'), input = settings({ mode: 'reference' });
  for (const badImage of [image('large', { size: 999999999 }), image('tiny', { width: 16 }), image('ratio', { width: 6000, height: 300 }), image('unknown', { width: undefined })]) assert.throws(() => validateYcapiSettings(input, h3, { assets: [badImage] }));
  assert.throws(() => validateYcapiSettings(input, h3, { assets: [image(), video('one', { duration: 8 }), video('two', { duration: 8 })] }), /总时长/);
  assert.throws(() => validateYcapiSettings(input, h3, { assets: [image(), video('no-fps', { fps: undefined })] }), /fps/);
  assert.throws(() => validateYcapiSettings(input, h3, { assets: [image(), video('fps', { fps: 120 })] }), /帧率/);
  assert.throws(() => validateYcapiSettings(settings({ mode: 'reference' }), model('seedance-2-0-official'), { assets: [image(), video('v', { duration: 9 }), audio('a', { duration: 7 })] }), /合计/);
  const assets = [image(), video('v', { duration: 4.25 }), audio('a', { duration: 3.5 })];
  const params = buildYcapiParams({ model: h3, settings: input, assets, referenceUrls: urls(assets) });
  assert.equal(params.video_total_duration_sec, 4.25); assert.equal(params.audio_total_duration_sec, 3.5);
  assert.ok(!Object.hasOwn(params, 'billed_audio_seconds'));
});

test('transport credentials, raw reference URLs and lane/model overrides cannot enter frontend params', () => {
  for (const [key, value] of Object.entries({ images: ['https://bad.test/a.jpg'], videos: ['https://bad.test/a.mp4'], audios: ['https://bad.test/a.mp3'], url: 'https://bad.test/a.jpg', lane_id: 'x', pinned_lane_id: 'x', apiKey: 'x', baseUrl: 'https://bad.test', model_id: 'other', sref: 'https://bad.test/style.jpg' })) {
    assert.throws(() => validateYcapiSettings(settings({ [key]: value }), model('gpt-image-2'), { requireAssets: false }), /不允许/);
  }
  const assets = [image()];
  assert.throws(() => buildYcapiParams({ model: model('gpt-image-2'), settings: settings({ mode: 'image-edit' }), assets }), { code: 'YCAPI_REFERENCE_NOT_UPLOADED' });
  assert.throws(() => buildYcapiParams({ model: model('gpt-image-2'), settings: settings({ mode: 'image-edit' }), assets, referenceUrls: { image: 'http://127.0.0.1/a.jpg' } }), /HTTPS/);
});

test('MJ owned character and style references use independent native fields without consuming ordinary padding slots', () => {
  const mj = model('mj_imagine'), input = settings({ mode: 'text-to-image', version: '6.1', count: 1 });
  const ordinary = Array.from({ length: 4 }, (_, index) => image(`padding-${index}`));
  const character = image('character'), style = image('style'), assets = [style, ...ordinary, character];
  const assetRoles = { [character.id]: 'character-reference', [style.id]: 'style-reference' };
  const params = buildYcapiParams({ model: mj, settings: input, assets, assetRoles, referenceUrls: urls(assets) });
  assert.deepEqual(params.images, ordinary.map(asset => urls(assets)[asset.id]));
  assert.equal(params.cref, 'https://media.example.test/character.jpg');
  assert.equal(params.sref, 'https://media.example.test/style.jpg');
  assert.equal(params.count, 1, 'six reference inputs still request only one billable output');
  const requirements = modelMaterialRequirements(mj, input);
  assert.deepEqual(requirements.filter(field => field.assetRole).map(field => [field.key, field.assetRole, field.min, field.max]), [['cref', 'character-reference', 0, 1], ['sref', 'style-reference', 0, 1]]);
  assert.equal(modelMaterialLimits(mj, input).maxImages, 6);
  for (const [role, name] of Object.entries({ 'character-reference': 'cref', 'style-reference': 'sref' })) {
    const ref = image('only-reference');
    const only = buildYcapiParams({ model: mj, settings: input, assets: [ref], assetRoles: { [ref.id]: role }, referenceUrls: urls([ref]) });
    assert.equal(only[name], urls([ref])[ref.id]); assert.equal(only.images, undefined);
  }
});

test('MJ special reference roles enforce native versions, independent maxima, supported modes and uploaded URLs', () => {
  const mj = model('mj_imagine'), refs = [image('one'), image('two')];
  for (const version of ['6', '6.1']) assert.doesNotThrow(() => validateYcapiSettings(settings({ version }), mj, { assets: [refs[0]], assetRoles: { one: 'character-reference' } }));
  for (const version of ['', '5.2', '7']) {
    const input = settings({ version });
    assert.throws(() => validateYcapiSettings(input, mj, { assets: [refs[0]], assetRoles: { one: 'character-reference' } }), /6 \/ 6\.1/);
    assert.equal(modelMaterialRequirements(mj, input).some(field => field.key === 'cref'), false);
    assert.equal(modelMaterialLimits(mj, input).maxImages, 5);
  }
  for (const role of ['character-reference', 'style-reference']) {
    assert.throws(() => validateYcapiSettings(settings({ version: '6.1' }), mj, { assets: refs, assetRoles: { one: role, two: role } }), /0–1/);
    assert.throws(() => validateYcapiSettings(settings({ version: '6.1', mode: 'multi-reference' }), mj, { assets: refs, assetRoles: { one: role } }), /仅支持 MJ 文生图/);
    assert.throws(() => validateYcapiSettings(settings(), model('gpt-image-2'), { assets: refs, assetRoles: { one: role } }), /仅支持 MJ 文生图/);
    assert.throws(() => validateYcapiSettings(settings({ version: '6.1' }), mj, { assets: [audio('one')], assetRoles: { one: role } }), /须选择图片/);
    assert.throws(() => buildYcapiParams({ model: mj, settings: settings({ version: '6.1' }), assets: [refs[0]], assetRoles: { one: role } }), { code: 'YCAPI_REFERENCE_NOT_UPLOADED' });
  }
  assert.throws(() => validateYcapiSettings(settings({ version: '6.1' }), mj, { assets: [...refs, ...Array.from({ length: 3 }, (_, index) => image(`extra-${index}`))] }), /0–4/);
  for (const field of ['cref', 'sref']) assert.throws(() => validateYcapiSettings(settings({ [field]: 'https://outside.example.test/ref.png' }), mj), /不允许/);
});

test('tool uploads and speech-driven modes have distinct material contracts and optional prompts', () => {
  const source = image('source');
  const upscaled = buildYcapiParams({ model: model('aliyun-image-superres'), settings: { providerParams: {} }, assets: [source], referenceUrls: urls([source]) });
  assert.equal(upscaled.url, 'https://media.example.test/source.jpg'); assert.ok(!Object.hasOwn(upscaled, 'images')); assert.ok(!Object.hasOwn(upscaled, 'prompt'));
  const vid = video();
  const videoTool = buildYcapiParams({ model: model('aliyun-video-superres'), settings: {}, assets: [vid], referenceUrls: urls([vid]) });
  assert.equal(videoTool.url, 'https://media.example.test/video.mp4'); assert.ok(!Object.hasOwn(videoTool, 'videos'));
  assert.throws(() => validateYcapiSettings({}, model('aliyun-image-superres'), { assets: [video()] }));
  assert.throws(() => validateYcapiSettings({}, model('aliyun-image-superres'), { assets: [image('too-big', { width: 1920, height: 1200 })] }), /1080px/);
  assert.doesNotThrow(() => validateYcapiSettings({}, model('kling-avatar'), { assets: [image(), audio()] }));
  assert.doesNotThrow(() => validateYcapiSettings({}, model('kling-lip-sync'), { assets: [video(), audio()] }));
  assert.throws(() => validateYcapiSettings({}, model('kling-lip-sync'), { assets: [video(), audio('long', { duration: 5 })] }), /不能长于/);
});

test('H3 target duration stays separate from a single upstream generation duration', () => {
  const h3 = model('minimax-h3');
  assert.throws(() => validateYcapiSettings(settings({ mode: 'text-to-video', duration: '240' }), h3));
  const canonical = validateYcapiSettings(settings({ mode: 'text-to-video', duration: '15' }, { targetDuration: 240 }), h3);
  const params = buildYcapiParams({ model: h3, settings: canonical });
  assert.equal(canonical.targetDuration, 240); assert.equal(params.duration, '15'); assert.ok(!Object.hasOwn(params, 'targetDuration'));
  assert.throws(() => validateYcapiSettings(settings({ mode: 'text-to-video' }, { targetDuration: 241 }), h3));
  assert.throws(() => validateYcapiSettings(settings({ mode: 'text-to-video' }, { targetDuration: 240 }), model('wan-3-0')));
});
