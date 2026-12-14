import {modelParameterDescription,modelParameterOptionLabel} from '../src/model-parameter-copy.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import { modelMaterialLimits, modelMaterialRequirements, modelParameterErrors, modelParameterFields, modelParameterSchema, modelPromptOptional, normalizeModelParameterSettings, synchronizeModelParameterSettings, updateModelParameter } from './model-parameter-settings.mjs';
import { validateYcapiSettings } from './ycapi-parameters.mjs';
import { stagedVideoTargetDurationRange, validStagedVideoTargetDuration, videoDurationHint } from './video-duration-limits.mjs';
import { createYcapiCatalog } from '../server/ycapi-catalog.mjs';

const base = { modelId: 'old', ratio: '9:16', resolution: '1K', imageResolution: '1k', quality: 'ultra', duration: 10, audio: true, format: 'webp', language: '中文' };
const model = (extra = {}) => ({ id: 'dynamic', name: '模型A', kind: 'video', protocol: 'test', configured: true, executionMode: 'live', capabilities: { ratios: ['16:9'], resolutions: ['720p'], durations: [5, 10], maxImages: 1, maxVideos: 0, maxAudio: 0 }, ...extra });
const schemaModel = () => model({ paramSchema: {
  mode: { type: 'enum', enum: ['text-to-video', 'first-frame', 'first-last'], default: 'text-to-video', options: [{ value: 'first-frame', ref_min: 1 }, { value: 'first-last', ref_min: 2 }] },
  quality: { type: 'enum', enum: ['标准', 'fast'], default: '标准' },
  resolution: { type: 'enum', enum: ['480p', '720p', '4k'], default: '720p', enum_values_by_quality: { fast: ['480p', '720p'], 标准: ['480p', '720p', '4k'] } },
  aspect_ratio: { type: 'enum', enum: ['16:9', '9:16'], default: '16:9', available_when: { mode: ['text-to-video'] } },
  duration: { type: 'enum', enum: ['5', '10'], default: '5', required: true },
  generate_audio: { type: 'bool', default: true },
  count: { type: 'int', min: 1, max: 50, default: 1, required: true },
  seed: { type: 'int', min: 0, max: 1000 },
  images: { type: 'upload', max_items: 2, max_items_by_mode: { 'text-to-video': 0, 'first-frame': 1, 'first-last': 2 }, max_bytes: 1024, accept_formats: ['png'] },
} });

test('legacy UI only exposes explicitly declared capabilities, including absence of quality/audio', () => {
  const descriptor = model();
  assert.deepEqual(Object.keys(modelParameterSchema(descriptor)), ['aspect_ratio', 'resolution', 'duration']);
  const normalized = normalizeModelParameterSettings({ ...base, providerParams: { quality: 'ultra', seed: 123, authorization: 'secret' } }, descriptor);
  assert.equal(normalized.quality, undefined);
  assert.equal(normalized.modelId, 'dynamic');
  assert.equal(normalized.ratio, '16:9');
  assert.equal(normalized.resolution, '720p');
  assert.equal(normalized.duration, 10);
  assert.deepEqual(Object.keys(normalized.providerParams), ['aspect_ratio', 'resolution', 'duration']);
});

test('switching models keeps legal choices and canonicalizes exact provider enum values', () => {
  const descriptor = model({ kind: 'image', capabilities: { ratios: ['9:16'], resolutions: ['1k', '2k'], durations: [], qualities: ['low', 'medium', 'high'], outputFormats: ['png', 'jpeg'], outputCount: { min: 1, max: 1 } } });
  const normalized = normalizeModelParameterSettings({ ...base, quality: 'high', format: 'webp', native: { draft: true } }, descriptor);
  assert.equal(normalized.resolution, '1k');
  assert.equal(normalized.imageResolution, '1k');
  assert.equal(normalized.quality, 'high');
  assert.equal(normalized.format, 'png');
  assert.equal(normalized.native, undefined);
  assert.equal(normalized.providerParams.output_format, 'png');
  assert.equal(normalized.count, 1);
});

test('editing dependent quality keeps incompatible resolution visible as invalid rather than silently downgrading', () => {
  const descriptor = schemaModel();
  const initial = normalizeModelParameterSettings({ ...base, quality: '标准', resolution: '4k' }, descriptor);
  const next = updateModelParameter(initial, descriptor, 'quality', 'fast');
  assert.equal(next.resolution, '4k');
  const field = modelParameterFields(descriptor, next).find(field => field.key === 'resolution');
  assert.equal(field.invalid, true);
  assert.deepEqual(field.options.map(option => option.value), ['480p', '720p']);
  assert(modelParameterErrors(descriptor, next).some(error => error.includes('分辨率')));
  const fixed = updateModelParameter(next, descriptor, 'resolution', '720p');
  assert.equal(modelParameterErrors(descriptor, fixed).length, 0);
});

test('mode changes remove inactive common aliases and adjust required reference slots', () => {
  const descriptor = schemaModel();
  const initial = normalizeModelParameterSettings(base, descriptor);
  assert.equal(modelMaterialRequirements(descriptor, initial).length, 0);
  const frame = updateModelParameter(initial, descriptor, 'mode', 'first-last');
  assert.equal(frame.ratio, undefined);
  assert.equal(frame.providerParams.aspect_ratio, undefined);
  assert.equal(modelParameterFields(descriptor, frame).some(field => field.key === 'aspect_ratio'), false);
  const material = modelMaterialRequirements(descriptor, frame)[0];
  assert.equal(material.key, 'images'); assert.equal(material.min, 2); assert.equal(material.max, 2);
  assert.deepEqual(material.formats, ['png']);
});

test('explicit model/mode choices remove extraction-mode aliases without weakening raw conflict validation',()=>{
  const descriptor=schemaModel();descriptor.protocol='ycapi';
  const legacy={...base,mode:'per-second',providerParams:{mode:'first-frame'}};
  const selected=normalizeModelParameterSettings(legacy,descriptor);
  assert.equal(selected.mode,undefined);assert.equal(selected.providerParams.mode,'first-frame');
  const edited=updateModelParameter({...selected,mode:'per-second'},descriptor,'mode','text-to-video');
  assert.equal(edited.mode,undefined);assert.equal(edited.providerParams.mode,'text-to-video');
  assert.equal(validateYcapiSettings(edited,descriptor,{requireAssets:false}).providerParams.mode,'text-to-video');
  assert.equal(legacy.mode,'per-second','the previous draft is not mutated');
  const conflicting={...selected,mode:'text-to-video',providerParams:{...selected.providerParams,mode:'first-frame'}};
  assert(modelParameterErrors(descriptor,conflicting).some(error=>error.includes('mode 与 providerParams.mode 冲突')));
  assert.throws(()=>validateYcapiSettings(conflicting,descriptor,{requireAssets:false}),/mode 与 providerParams.mode 冲突/);
  const untouched=synchronizeModelParameterSettings(conflicting,descriptor);
  assert.equal(untouched.mode,'text-to-video');assert.equal(untouched.providerParams.mode,'first-frame');
  assert.throws(()=>validateYcapiSettings(untouched,descriptor,{requireAssets:false}),/冲突/);
});

test('legacy mode-only inputs remain visible even when another explicit scalar is invalid',()=>{
  const descriptor=schemaModel();
  const saved={mode:'first-frame',providerParams:{resolution:'unsupported'}};
  assert.equal(modelParameterFields(descriptor,saved).find(field=>field.key==='mode').value,'first-frame');
  assert(modelParameterErrors(descriptor,saved).some(error=>error.includes('分辨率')));
  assert.equal(modelParameterFields(descriptor,{mode:'per-second'}).find(field=>field.key==='mode').invalid,true);
});

test('batch limits reflect current adapter support, and numeric duration enums retain a saved value', () => {
  const descriptor = schemaModel(); descriptor.capabilities.outputCount = { min: 1, max: 1 };
  const normalized = normalizeModelParameterSettings({ ...base, count: 20 }, descriptor);
  assert.equal(normalized.duration, 10);
  assert.equal(normalized.providerParams.duration, '10');
  assert.equal(normalized.count, 1);
  const excessive = updateModelParameter(normalized, descriptor, 'count', 2);
  assert(modelParameterErrors(descriptor, excessive).some(error => error.includes('生成数量')));
});

test('reference URLs, credentials, transport fields, and unknown saved provider keys never become editable parameters', () => {
  const descriptor = schemaModel(); Object.assign(descriptor.paramSchema, { api_key: { type: 'string' }, endpoint: { type: 'string' }, sref: { type: 'string' }, url: { type: 'string' } });
  const normalized = normalizeModelParameterSettings({ ...base, providerParams: { api_key: 'private', endpoint: 'https://private', sref: 'https://image', url: 'https://video', unknown: 'x', seed: 0 } }, descriptor);
  assert.equal(normalized.providerParams.seed, 0);
  assert.equal(Object.keys(normalized.providerParams).some(key => ['api_key', 'endpoint', 'sref', 'url', 'unknown'].includes(key)), false);
  assert.equal(modelParameterFields(descriptor, normalized).some(field => ['api_key', 'endpoint', 'sref', 'url'].includes(field.key)), false);
});

test('native edit/auto/sample promotion retain source parameters without blocking on ordinary fixed fields', () => {
  const descriptor = model({ capabilities: { ratios: ['16:9'], resolutions: ['480p', '1080p'], durations: [5, 10, 25], audioControl: true, advanced: { draftFinalResolution: '1080p' } } });
  const original = { ...base, modelId: descriptor.id, ratio: 'adaptive', duration: 30, native: { taskType: 'edit', durationMode: 'auto' }, providerParams: { aspect_ratio: 'adaptive', duration: 25 } };
  const fixed = normalizeModelParameterSettings(original, descriptor);
  assert.equal(fixed.ratio, 'adaptive'); assert.equal(fixed.duration, 30);
  assert.equal(fixed.providerParams.duration, undefined); assert.equal(fixed.providerParams.aspect_ratio, undefined);
  assert.equal(modelParameterErrors(descriptor, fixed).length, 0);
  for (const key of ['aspect_ratio', 'duration']) assert.equal(modelParameterFields(descriptor, fixed).find(field => field.key === key).type, 'readonly');
  assert.deepEqual(updateModelParameter(fixed, descriptor, 'duration', 5), fixed);
  const promotion = { ...fixed, native: { draftSourceTaskId: 'original-task' } };
  assert.equal(modelParameterFields(descriptor, promotion).find(field => field.key === 'resolution').type, 'readonly');
  assert.equal(modelParameterFields(descriptor, promotion).find(field => field.key === 'generate_audio').type, 'readonly');
});

test('existing fixed native mirrors are removed on edit, extend, automatic duration, and sample promotion transitions', () => {
  const descriptor = model({ capabilities: { ratios: ['9:16', '16:9'], resolutions: ['480p', '720p', '1080p'], durations: [5, 10, 25], audioControl: true, outputCount: { min: 1, max: 1 }, advanced: { draftFinalResolution: '1080p' } } });
  const fixed = normalizeModelParameterSettings({ ...base, modelId: descriptor.id, ratio: '9:16', resolution: '720p', duration: 5 }, descriptor);
  assert.deepEqual(fixed.providerParams, { aspect_ratio: '9:16', resolution: '720p', duration: 5, count: 1, generate_audio: true });
  const edit = synchronizeModelParameterSettings({ ...fixed, ratio: 'adaptive', native: { taskType: 'edit', durationMode: 'auto' } }, descriptor);
  assert.equal(edit.ratio, 'adaptive'); assert.equal(edit.duration, 5);
  assert.equal(edit.providerParams.aspect_ratio, undefined); assert.equal(edit.providerParams.duration, undefined);
  assert.equal(edit.providerParams.resolution, '720p');
  const extend = synchronizeModelParameterSettings({ ...fixed, ratio: 'adaptive', duration: 10, native: { taskType: 'extend', durationMode: 'fixed' } }, descriptor);
  assert.equal(extend.providerParams.aspect_ratio, undefined); assert.equal(extend.providerParams.duration, 10);
  const automatic = synchronizeModelParameterSettings({ ...fixed, native: { durationMode: 'auto' } }, descriptor);
  assert.equal(automatic.duration, fixed.duration); assert.equal(automatic.providerParams.duration, undefined);
  assert.equal(automatic.providerParams.aspect_ratio, '9:16');
  const promotion = synchronizeModelParameterSettings({ ...fixed, ratio: '16:9', resolution: '1080p', audio: false, native: { draftSourceTaskId: 'original-task', durationMode: 'auto' } }, descriptor);
  assert.deepEqual(promotion.providerParams, { count: 1 });
  assert.equal(promotion.resolution, '1080p'); assert.equal(promotion.audio, false);
  for (const state of [edit, extend, automatic, promotion]) assert.deepEqual(modelParameterErrors(descriptor, state), []);

  // Exiting a native mode mirrors the current aliases, not the old fixed snapshot.
  const restored = synchronizeModelParameterSettings({ ...promotion, native: undefined, ratio: '9:16', resolution: '720p', duration: 10, audio: true }, descriptor);
  assert.deepEqual(restored.providerParams, { count: 1, aspect_ratio: '9:16', resolution: '720p', duration: 10, generate_audio: true });
  const editExit = synchronizeModelParameterSettings({ ...edit, native: undefined, ratio: '16:9', duration: 25 }, descriptor);
  assert.equal(editExit.providerParams.aspect_ratio, '16:9'); assert.equal(editExit.providerParams.duration, 25);
  const autoExit = synchronizeModelParameterSettings({ ...automatic, native: { durationMode: 'fixed' }, duration: 10 }, descriptor);
  assert.equal(autoExit.providerParams.duration, 10);
  assert.equal(fixed.providerParams.aspect_ratio, '9:16'); assert.equal(fixed.providerParams.duration, 5, 'transitions do not mutate the previous snapshot');
});

test('alias synchronization preserves explicit invalid choices while removing hidden or unsupported transport values', () => {
  const descriptor = schemaModel();
  const initial = normalizeModelParameterSettings({ ...base, quality: '标准', resolution: '4k' }, descriptor);
  const edited = synchronizeModelParameterSettings({ ...initial, quality: 'fast', resolution: '4k', providerParams: { ...initial.providerParams, seed: 0, unknown: 'x', images: ['https://image'], api_key: 'private' } }, descriptor);
  assert.equal(edited.resolution, '4k'); assert.equal(edited.providerParams.resolution, '4k');
  assert.equal(edited.quality, 'fast'); assert.equal(edited.providerParams.quality, 'fast');
  assert.equal(edited.providerParams.seed, 0);
  assert(modelParameterErrors(descriptor, edited).some(error => error.includes('分辨率')));
  for (const key of ['unknown', 'images', 'api_key']) assert.equal(edited.providerParams[key], undefined);
  const hidden = synchronizeModelParameterSettings({ ...edited, providerParams: { ...edited.providerParams, mode: 'first-frame' } }, descriptor);
  assert.equal(hidden.ratio, undefined); assert.equal(hidden.providerParams.aspect_ratio, undefined);
});

const componentSource = (await readFile(new URL('../src/ModelParameterSettings.tsx', import.meta.url), 'utf8')).replace(/^import .*\n/gm, '').replace('export default function', 'function').replace(/^export interface /gm, 'interface ');
const compiled = ts.transpileModule(componentSource, { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText.replace(/^export /gm, '');
const Component = new Function('React', 'modelMaterialRequirements', 'modelParameterFields', 'updateModelParameter', 'videoDurationHint', 'stagedVideoTargetDurationRange', 'validStagedVideoTargetDuration', 'modelParameterDescription', 'modelParameterOptionLabel', compiled + ';return ModelParameterSettings;')(React, modelMaterialRequirements, modelParameterFields, updateModelParameter, videoDurationHint, stagedVideoTargetDurationRange, validStagedVideoTargetDuration, modelParameterDescription, modelParameterOptionLabel);
const walk = node => {
  if (!React.isValidElement(node)) return [];
  if (typeof node.type === 'function') return walk(node.type(node.props));
  return [node, ...React.Children.toArray(node.props.children).flatMap(walk)];
};

test('rendered model forms change with actual capability fields and controls write the provider parameter', () => {
  const limited = model(), nodes = walk(Component({ model: limited, settings: base, setSettings: () => {} }));
  assert.equal(nodes.some(node => node.props['aria-label'] === '音频 含音频'), false);
  assert.equal(nodes.some(node => node.props['aria-label']?.startsWith('画质')), false);
  const descriptor = schemaModel(); let settings = normalizeModelParameterSettings(base, descriptor);
  const render = () => walk(Component({ model: descriptor, settings, setSettings: change => { settings = change(settings); } }));
  render().find(node => node.type === 'button' && node.props['aria-label'] === '音频 静音').props.onClick();
  assert.equal(settings.audio, false); assert.equal(settings.providerParams.generate_audio, false);
  assert(render().find(node => node.type === 'button' && node.props['aria-label'] === '音频 静音').props['aria-pressed']);
});

test('unconfigured models are visibly unavailable and their controls cannot generate a misleading editable configuration', () => {
  const nodes = walk(Component({ model: model({ executionMode: 'unavailable', configured: false }), settings: base, setSettings: () => {} }));
  assert(nodes.some(node => node.props.role === 'status' && String(node.props.children).includes('尚未连接')));
  assert(nodes.filter(node => ['button', 'input', 'select', 'textarea'].includes(node.type)).every(node => node.props.disabled));
});

const ycapi = createYcapiCatalog({ config: { ycapi: { apiKey: 'offline-test' } } });
test('62 model switches and selectable modes use one native mode source while preserving explicit invalid non-mode settings',()=>{
  for(const descriptor of [...ycapi.list().images,...ycapi.list().videos]) {
    const normalized=normalizeModelParameterSettings({...base,mode:'per-second'},descriptor);
    assert.equal(normalized.mode,undefined,descriptor.id);
    const modes=modelParameterFields(descriptor,normalized).find(field=>field.key==='mode')?.options||[];
    for(const {value}of modes) {
      const changed=updateModelParameter({...normalized,mode:'per-second'},descriptor,'mode',value);
      assert.equal(changed.mode,undefined,descriptor.id+':'+value);assert.equal(changed.providerParams.mode,value,descriptor.id);
      assert(!modelParameterErrors(descriptor,changed).some(error=>error.includes('mode 与 providerParams.mode')),descriptor.id);
    }
    if(descriptor.paramSchema.resolution){const invalid=updateModelParameter(normalized,descriptor,'resolution','unsupported');assert.equal(invalid.providerParams.resolution,'unsupported');assert(modelParameterErrors(descriptor,invalid).some(error=>error.includes('重新选择')),descriptor.id);}
  }
});
test('素材表单同时明确原生和当前运输上限，50MiB不会误标50MB且更小native不放宽',()=>{
  for(const [id,key] of [['ycapi-seedance-2-5','videos'],['ycapi-aliyun-video-superres','url']]) {
    const descriptor=ycapi.get(id),settings=normalizeModelParameterSettings({providerParams:id==='ycapi-seedance-2-5'?{mode:'reference'}:{}},descriptor);
    const material=modelMaterialRequirements(descriptor,settings).find(item=>item.key===key);
    assert.equal(material.maxBytes,50*1024*1024);assert.equal(material.transportMaxBytes,50*1024*1024);
    assert.equal(material.nativeMaxBytes,descriptor.paramSchema[key].max_bytes);
    const rendered=JSON.stringify(Component({model:descriptor,settings,setSettings:()=>{}}));
    assert.match(rendered,/单个不超过 50 MiB/);assert.match(rendered,/模型原生上限/);assert.match(rendered,/当前上传接口上限/);
    assert.doesNotMatch(rendered,/单个不超过 50 MB/);
    assert.equal(descriptor.paramSchema[key].max_bytes,material.nativeMaxBytes,'public native schema remains intact');
  }
  const descriptor=ycapi.get('ycapi-seedance-2-5'),settings=normalizeModelParameterSettings({providerParams:{mode:'reference'}},descriptor);
  descriptor.paramSchema.videos.max_bytes=1_000_000;
  const material=modelMaterialRequirements(descriptor,settings).find(item=>item.key==='videos');
  assert.equal(material.maxBytes,1_000_000);assert.equal(material.nativeMaxBytes,1_000_000);
  const rendered=JSON.stringify(Component({model:descriptor,settings,setSettings:()=>{}}));
  assert.match(rendered,/单个不超过 1 MB/);
});
test('all 62 model switches normalize real historical global settings into each native schema', () => {
  for (const descriptor of [...ycapi.list().images, ...ycapi.list().videos]) {
    const normalized = normalizeModelParameterSettings({ ...base, duration: 25, format: 'png', resolution: '768P', imageResolution: '1k', count: 1, providerParams: { unknown: true } }, descriptor);
    assert.deepEqual(modelParameterErrors(descriptor, normalized), [], descriptor.id);
    assert.doesNotThrow(() => validateYcapiSettings({ ...normalized, prompt: '明亮的白色陶瓷杯' }, descriptor, { requireAssets: false }), descriptor.id);
    assert.equal(normalized.providerParams.unknown, undefined);
    const synchronized = synchronizeModelParameterSettings(normalized, descriptor);
    assert.doesNotThrow(() => validateYcapiSettings({ ...synchronized, prompt: '明亮的白色陶瓷杯' }, descriptor, { requireAssets: false }), descriptor.id + ' synchronized');
  }
});

test('native size controls update the correct ratio, K-resolution or pixel field', () => {
  const qwen = ycapi.get('ycapi-qwen-image-3.0');
  const initial = normalizeModelParameterSettings(base, qwen);
  const portrait = updateModelParameter(initial, qwen, 'size', '3:4');
  assert.equal(portrait.ratio, '3:4'); assert.equal(portrait.providerParams.size, '3:4');
  assert.equal(portrait.resolution, portrait.providerParams.resolution);
  const gemini = ycapi.get('ycapi-gemini-3.1-flash-image');
  const high = updateModelParameter(normalizeModelParameterSettings(base, gemini), gemini, 'size', '4K');
  assert.equal(high.imageResolution, '4K'); assert.equal(high.resolution, '4K'); assert.equal(high.providerParams.size, '4K');
  const pixels = ycapi.get('ycapi-gpt-image-2-c');
  const wide = updateModelParameter(normalizeModelParameterSettings(base, pixels), pixels, 'size', '1792x1024');
  assert.equal(wide.providerParams.size, '1792x1024'); assert.equal(wide.resolution, '1792x1024');
  assert.doesNotThrow(() => validateYcapiSettings({ ...wide, prompt: '白色杯子' }, pixels, { requireAssets: false }));
});

test('H3 target input stays separate from native duration and cannot appear on other models', () => {
  const h3 = ycapi.get('ycapi-minimax-h3'); let settings = normalizeModelParameterSettings({ ...base, duration: 25 }, h3);
  assert.equal(settings.targetDuration, 25); assert.ok(settings.duration >= 4 && settings.duration <= 15);
  const nativeDuration = settings.providerParams.duration;
  const render = () => walk(Component({ model: h3, settings, setSettings: change => { settings = change(settings); } }));
  const input = render().find(node => node.type === 'input' && node.props['aria-label'] === '目标成片时长（秒）');
  assert.equal(input.props.max, 240); assert.equal(input.props.min, 4);
  input.props.onChange({ target: { value: '240' } });
  assert.equal(settings.targetDuration, 240); assert.equal(settings.providerParams.duration, nativeDuration);
  assert.deepEqual(modelParameterErrors(h3, settings), []);
  input.props.onChange({ target: { value: '241' } });
  assert(modelParameterErrors(h3, settings).some(error => error.includes('目标成片时长')));
  const other = ycapi.get('ycapi-wan-3-0'), switched = normalizeModelParameterSettings(settings, other);
  assert.equal(switched.targetDuration, undefined);
  assert.equal(walk(Component({ model: other, settings: switched, setSettings: () => {} })).some(node => node.props['aria-label'] === '目标成片时长（秒）'), false);
});

test('material requirements use mode-specific exact counts and native URL tools', () => {
  const h3 = ycapi.get('ycapi-minimax-h3');
  const firstLast = updateModelParameter(normalizeModelParameterSettings(base, h3), h3, 'mode', 'first-last');
  assert.deepEqual(modelMaterialLimits(h3, firstLast), { maxImages: 2, maxVideos: 0, maxAudio: 0 });
  const text = updateModelParameter(firstLast, h3, 'mode', 'text-to-video');
  assert.deepEqual(modelMaterialRequirements(h3, text), []);
  const videoTool = ycapi.get('ycapi-aliyun-video-superres'), requirement = modelMaterialRequirements(videoTool, {})[0];
  assert.equal(requirement.key, 'url'); assert.equal(requirement.mediaType, 'video'); assert.equal(requirement.min, 1); assert.equal(requirement.max, 1);
  assert.deepEqual(modelMaterialLimits(videoTool, {}), { maxImages: 0, maxVideos: 1, maxAudio: 0 });
});
test('long H3 count is capped in the form, remains invalid without silent reset, and MJ mode issues are visible',()=>{
 const h3=ycapi.get('ycapi-minimax-h3');const initial=normalizeModelParameterSettings({duration:10,count:2},h3);
 const long={...initial,targetDuration:240,duration:15,providerParams:{...initial.providerParams,duration:'15'}};
 const field=modelParameterFields(h3,long).find(field=>field.key==='count');assert.equal(field.max,1);assert.equal(field.invalid,true);assert.equal(long.count,2);
 assert(modelParameterErrors(h3,long).some(message=>message.includes('每次只能生成 1 条')));
 assert.throws(()=>validateYcapiSettings({...long,prompt:'长片'},h3,{requireAssets:false}),/只能生成 1 条/);
 assert.doesNotThrow(()=>validateYcapiSettings({...initial,prompt:'短片'},h3,{requireAssets:false}));
 const mj={...ycapi.get('ycapi-mj_imagine'),executionIssues:[{mode:'multi-reference',message:'MJ 多图融合当前上游报价异常，暂时无法提交；文生图可用。'}]};
 const saved=normalizeModelParameterSettings({providerParams:{mode:'multi-reference'}},mj);
 assert(modelParameterErrors(mj,saved).some(message=>message.includes('上游报价异常')));
 assert(walk(Component({model:mj,settings:saved,setSettings:()=>{}})).some(node=>node.props.role==='alert'&&String(node.props.children).includes('上游报价异常')));
});
test('prompt_optional follows the selected mode and project union limits only apply to actual H3 director plans',()=>{
 const mj=ycapi.get('ycapi-mj_imagine');assert.equal(mj.capabilities.promptOptional,false);
 assert.equal(modelPromptOptional(mj,{providerParams:{mode:'multi-reference'}}),true);assert.equal(modelPromptOptional(mj,{providerParams:{mode:'text-to-image'}}),false);
 const h3=ycapi.get('ycapi-minimax-h3'),settings={providerParams:{mode:'first-frame'}};
 assert.equal(modelMaterialLimits(h3,settings).maxImages,1);
 assert.equal(modelMaterialLimits(h3,settings,{directorPlan:{scenes:[{assetIds:['picture']}]}}).maxImages,50);
 assert.equal(modelMaterialLimits(ycapi.get('ycapi-wan-3-0'),settings,{directorPlan:{scenes:[{}]}}).maxImages,1);
});

test('62 model defaults and finite single-enum variants display the same defaults accepted by the shared validator',()=>{
 const descriptors=[...ycapi.list().images,...ycapi.list().videos];assert.equal(descriptors.length,62);
 const same=(left,right)=>JSON.stringify(left)===JSON.stringify(right)||left!==undefined&&right!==undefined&&!Array.isArray(left)&&!Array.isArray(right)&&String(left).toLowerCase()===String(right).toLowerCase();
 let accepted=0;
 for(const descriptor of descriptors){
  // This is a finite default/linkage sample, not every Cartesian combination.
  const variants=[{},normalizeModelParameterSettings({modelId:descriptor.id},descriptor),...Object.entries(descriptor.paramSchema).filter(([,field])=>field.type==='enum').flatMap(([key,field])=>(field.enum||field.options?.map(option=>option.value)||[]).map(value=>({providerParams:{[key]:value}})))];
  for(const settings of variants){
   let params;try{params=validateYcapiSettings(settings,descriptor,{requireAssets:false}).providerParams;}catch{continue;}
   accepted++;const fields=modelParameterFields(descriptor,settings);
   for(const [key,value]of Object.entries(params)){
    if(descriptor.id==='ycapi-viduq3'&&key==='model_variant')continue; // tier is its visible replacement.
    if(!['enum','multi_enum','bool','int','number','float'].includes(descriptor.paramSchema[key]?.type))continue;
    const field=fields.find(item=>item.key===key),label=descriptor.id+':'+key+':'+JSON.stringify(settings);
    assert(field,label);assert(same(field.value,value),label);assert.equal(field.invalid,false,label);
   }
  }
 }
 assert(accepted>1000,'the sample must cover defaults plus the published enum values');
});

test('MJ empty version/style defaults are visibly selected and activate the same HD field as the server',()=>{
 const mj=ycapi.get('ycapi-mj_imagine'),fields=modelParameterFields(mj,{}),nodes=walk(Component({model:mj,settings:{},setSettings:()=>{}}));
 for(const key of ['style','version']){
  const field=fields.find(item=>item.key===key),option=field.options.find(item=>item.value==='');
  assert.equal(field.value,'');assert.equal(field.invalid,false);
  const control=nodes.find(node=>node.type==='button'&&node.props['aria-label']===field.label+' '+option.label);
  assert(control,key+' default option is rendered');assert.equal(control.props['aria-pressed'],true,key);
 }
 const hd=fields.find(item=>item.key==='hd');assert(hd);assert.equal(hd.value,false);
 assert.equal(nodes.find(node=>node.type==='button'&&node.props['aria-label']===hd.label+' 关闭').props['aria-pressed'],true);
});

test('schema option defaults beat enum order, while absent required scalar input is never invented',()=>{
 const descriptor=model({protocol:'ycapi',kind:'image',paramSchema:{variant:{type:'enum',enum:['first','chosen'],options:[{value:'first'},{value:'chosen',is_default:true}]},style:{type:'enum',enum:['','raw']},voices:{type:'multi_enum',enum:['a']}}});
 const fields=modelParameterFields(descriptor,{});
 assert.equal(fields.find(field=>field.key==='variant').value,'chosen');assert.equal(fields.find(field=>field.key==='style').value,'');assert.deepEqual(fields.find(field=>field.key==='voices').value,[]);
 assert.equal(normalizeModelParameterSettings({},descriptor).providerParams.variant,'chosen');
 const missing={...descriptor,paramSchema:{seed:{type:'int',min:5,max:10,required:true},input:{type:'string',required:true},enabled:{type:'bool',required:true}}};
 for(const settings of [{},normalizeModelParameterSettings({},missing)]){
  for(const field of modelParameterFields(missing,settings)){assert.equal(field.value,undefined);assert.equal(field.invalid,true);}
  assert.throws(()=>validateYcapiSettings(settings,missing,{requireAssets:false}));
 }
});

test('conditional defaults converge without repairing explicit stale values or losing case-insensitive controller rules',()=>{
 for(const [id,settings,key,expected]of [['seedance-2-0-ecom-special',{},'duration','10'],['veo-4-omni',{providerParams:{mode:'first-last'}},'duration','4'],['seedance-2-0-special',{providerParams:{quality:'高清'}},'mode','reference']]){
  const field=modelParameterFields(ycapi.get('ycapi-'+id),settings).find(item=>item.key===key);assert.equal(field.value,expected);assert.equal(field.invalid,false);
 }
 const descriptor=ycapi.get('ycapi-seedance-2-0-ecom-special'),stale={providerParams:{duration:'5'}},original=structuredClone(stale);
 const field=modelParameterFields(descriptor,stale).find(item=>item.key==='duration');assert.equal(field.value,'5');assert.equal(field.invalid,true);assert.deepEqual(stale,original);
 const conditional={...schemaModel(),protocol:'ycapi'},uppercase={providerParams:{quality:'FAST'}};
 assert.deepEqual(modelParameterFields(conditional,uppercase).find(item=>item.key==='resolution').options.map(option=>option.value),['480p','720p']);
 const invalid={providerParams:{quality:'FAST',resolution:'4k'}},snapshot=structuredClone(invalid);
 assert.equal(modelParameterFields(conditional,invalid).find(item=>item.key==='resolution').invalid,true);assert.deepEqual(invalid,snapshot);
});
