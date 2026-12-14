import { planningSettings } from '../shared/planning-settings.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { createModelCatalog } from './provider-catalog.mjs';
import { createCreativeTools } from './creative-tools.mjs';
import { normalizeModelParameterSettings, synchronizeModelParameterSettings } from '../shared/model-parameter-settings.mjs';

const fixtureKey = 'fixture-cross-layer-model-key';
const configuration = () => ({
  modelRoutes: { 'seedance-2.5': { protocol: 'ark-videos', profile: 'seedance-2.5', baseUrl: 'https://native.fixture.invalid/api/v3', model: 'fixture-native-model', apiKey: fixtureKey } },
  textBaseUrl: 'https://analysis.fixture.invalid/v1', textModel: 'fixture-analysis-model', textKey: fixtureKey,
  analysisBaseUrl: 'https://analysis.fixture.invalid/v1', analysisModel: 'fixture-analysis-model', analysisKey: fixtureKey,
});
function nativeFixture() {
  const config = configuration(), info = () => ({ mode: 'live' }), assets = new Map(), creativeJobs = new Map();
  const sourceVideo = { id: crypto.randomUUID(), kind: 'reference', name: '源视频.mp4', mime: 'video/mp4', size: 1024, duration: 5 };
  assets.set(sourceVideo.id, sourceVideo);
  const store = { assets, creativeJobs, async persist() {} };
  const tools = createCreativeTools({ store, provider: { info }, config, dataDir: '/unused', fetchImpl: () => { assert.fail('Cross-layer parameter validation must not call an upstream'); } });
  const model = createModelCatalog({ provider: { info }, config }).get('seedance-2.5');
  const settings = normalizeModelParameterSettings({ modelId: model.id, ratio: '16:9', resolution: '720p', duration: 10, audio: false, imageResolution: '1k', format: 'png' }, model);
  return { tools, store, model, settings, sourceVideo };
}

test('生产参数normalize→同步→Node校验：edit/extend/auto/样片升级不携带过期镜像', async t => {
  const env = nativeFixture(), oldSettings = structuredClone(env.settings);
  assert.equal(env.settings.providerParams.duration, 10);
  for (const [name, change, expectedDuration] of [
    ['edit', { ratio: 'adaptive', native: { taskType: 'edit' } }, 30],
    ['extend', { ratio: 'adaptive', duration: 8, native: { taskType: 'extend' } }, 8],
    ['auto', { native: { durationMode: 'auto' } }, 30],
  ]) await t.test(name, () => {
    const settings = synchronizeModelParameterSettings({ ...env.settings, ...change }, env.model);
    if (name !== 'extend') assert.equal(Object.hasOwn(settings.providerParams, 'duration'), false);
    else assert.equal(settings.providerParams.duration, 8, 'An explicit changed duration replaces the old ten-second mirror');
    if (name !== 'auto') assert.equal(Object.hasOwn(settings.providerParams, 'aspect_ratio'), false);
    const request = { tool: 'video', prompt: '保留商品并调整画面', assetIds: name === 'auto' ? [] : [env.sourceVideo.id], settings };
    const validated = env.tools.validate(request);
    assert.equal(validated.settings.duration, expectedDuration);
    assert.equal(env.tools.validate(validated).settings.duration, expectedDuration, 'Persisted task settings also pass the production parser');
  });

  await t.test('promotion', () => {
    const draftSettings = synchronizeModelParameterSettings({ ...env.settings, resolution: '480p', duration: 5, native: { draft: true } }, env.model);
    const draft = env.tools.validate({ tool: 'video', prompt: '真实样片原始指令', assetIds: [], settings: draftSettings });
    const output = { id: crypto.randomUUID(), kind: 'reference', mime: 'video/mp4', taskId: draft.id, duration: 5, name: '已完成样片.mp4' };
    Object.assign(draft, { status: 'succeeded', outputs: [output], metadata: { native: { draft: true, createdAt: Math.floor(Date.now() / 1000) } }, checkpoint: { taskIds: { video: 'confirmed_fixture_draft_task' } } });
    env.store.assets.set(output.id, output); env.store.creativeJobs.set(draft.id, draft);
    const settings = synchronizeModelParameterSettings({ ...env.settings, ratio: draft.settings.ratio, resolution: '1080p', duration: draft.settings.duration, audio: draft.settings.audio, native: { draftSourceTaskId: draft.id, durationMode: 'auto' } }, env.model);
    for (const key of ['aspect_ratio', 'resolution', 'duration', 'generate_audio']) assert.equal(Object.hasOwn(settings.providerParams, key), false, key + ' is controlled by the confirmed draft');
    const validated = env.tools.validate({ tool: 'video', prompt: '', assetIds: [], settings });
    assert.equal(validated.prompt, draft.prompt);
    assert.equal(validated.settings.resolution, '1080p');
    assert.equal(validated.settings.audio, false);
    assert.equal(validated.settings.duration, 30);
    assert.equal(env.tools.validate(validated).settings.native.draftSourceTaskId, draft.id);
  });
  assert.deepEqual(env.settings, oldSettings, 'Native panel changes never mutate the prior model settings');
});

const creationSource = await readFile(new URL('../src/CreationWorkspace.tsx', import.meta.url), 'utf8');
const creationAst = ts.createSourceFile('CreationWorkspace.tsx', creationSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
assert.equal(creationAst.parseDiagnostics.length, 0);
const declaration = (statements, name) => statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
const workspace = declaration(creationAst.statements, 'CreationWorkspace');
const requestFunction = declaration(workspace.body.statements, 'creationRequest');
assert(requestFunction, 'The production creationRequest function must be available');
function productionCreationRequest(context) {
  const code = ts.transpileModule(requestFunction.getText(creationAst), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  return new Function('planningSettings',...Object.keys(context), code + ';return creationRequest;')(planningSettings,...Object.values(context));
}

test('生产creationRequest剥离生成镜像：120秒编导不被旧10秒providerParams或60秒模型上限挡住', () => {
  const env = nativeFixture(), image = { id: crypto.randomUUID(), kind: 'product', mime: 'image/png', name: '白色杯子.png', size: 512 };
  env.store.assets.set(image.id, image);
  const draft = { tool: 'video', prompt: '为这只杯子编写两分钟脚本', selected: [image.id], roleIds: [], assetRoles: { [image.id]: 'product' }, skill: '', director: true, autoDirector: true,
    settings: { ...env.settings, duration: 120, count: 1, native: { draft: true } }, counts: Array.from({ length: 9 }, () => 1) };
  const previous = structuredClone(draft), request = productionCreationRequest({ tool: 'video', isSet: false, assets: [image], mediaType: asset => asset.mime.startsWith('audio/') ? 'audio' : asset.mime.startsWith('video/') ? 'video' : 'image', MODULES: Array.from({ length: 9 }, (_, i) => '模块' + i) })(draft);
  assert.equal(request.tool, 'director');
  assert.equal(request.settings.duration, 120);
  for (const key of ['providerParams', 'native', 'count']) assert.equal(Object.hasOwn(request.settings, key), false, key + ' must not be a script-generation setting');
  const validated = env.tools.validate(request);
  assert.equal(validated.tool, 'director');
  assert.equal(validated.settings.duration, 120);
  assert.equal(env.tools.validate(validated).settings.duration, 120);
  assert.deepEqual(draft, previous, 'Preparing a script request does not change the editable generation draft');
  assert.equal(env.tools.validate({ ...request, settings: draft.settings }).settings.duration, 120, 'The server isolates media settings for planning too, including Agent/API callers');
});

test('director/image-plan实际请求保留目标modelId上下文，隔离执行字段；真实video请求不被规划转换改写',()=>{
 const env=nativeFixture(),image={id:crypto.randomUUID(),kind:'product',mime:'image/png',name:'实际参考图.png',size:512};env.store.assets.set(image.id,image);
 for(const [tool,modelId,isSet]of [['video','ycapi-minimax-h3',false],['image-set','ycapi-gpt-image-2',true]]){
  const draft={tool,prompt:'参考真实素材编写完整方案',selected:[image.id],roleIds:[],assetRoles:{[image.id]:'product'},skill:'',director:!isSet,autoDirector:false,settings:{modelId,ratio:'16:9',resolution:'768P',imageResolution:'4k',duration:4,audio:false,format:'png',quality:'high',language:'中文',count:1,providerParams:{mode:'reference',duration:'4',aspect_ratio:'16:9'},native:{draft:true}},counts:Array.from({length:9},()=>1)},before=structuredClone(draft);
  const request=productionCreationRequest({tool,isSet,assets:[image],mediaType:asset=>asset.mime.split('/')[0],MODULES:Array.from({length:9},(_,i)=>'模块'+i)})(draft);
  assert.equal(request.tool,isSet?'image-plan':'director');assert.equal(request.settings.modelId,modelId);assert.equal(request.settings.ratio,'16:9');assert.equal(request.settings.duration,4);assert.equal(request.settings.audio,false);assert.equal(request.settings.language,'中文');assert.deepEqual(request.assetIds,[image.id]);assert.deepEqual(request.assetRoles,draft.assetRoles);
  for(const key of ['providerParams','native','count','targetDuration'])assert.equal(Object.hasOwn(request.settings,key),false,key);
  assert.equal(env.tools.validate(request).settings.modelId,modelId,'The production planning parser keeps the intended generation-model context');assert.deepEqual(draft,before);
  if(!isSet){const video=productionCreationRequest({tool,isSet:false,assets:[image],mediaType:asset=>asset.mime.split('/')[0],MODULES:Array.from({length:9},(_,i)=>'模块'+i)})({...draft,director:false});assert.equal(video.tool,'video');assert.deepEqual(video.settings,draft.settings,'Actual generation keeps its exact visible native mode and fields');}
 }
});

test('mini视频档位与图片auto/fast画质不进入编导/套图规划的图片质量校验，草稿及真实生成参数保持原值',()=>{
 const env=nativeFixture(),asset={id:crypto.randomUUID(),kind:'product',mime:'image/png',name:'真实鼠标.png',size:512};env.store.assets.set(asset.id,asset);
 for(const[tool,modelId,isSet,quality]of [['video','ycapi-seedance-2-0-promo',false,'mini'],['image-set','ycapi-gpt-image-2',true,'auto'],['image-set','ycapi-gemini-3.1-flash-image',true,'fast']]){
  const draft={tool,prompt:'根据参考素材编写方案',selected:[asset.id],roleIds:[],assetRoles:{[asset.id]:'product'},skill:'口播带货',director:!isSet,autoDirector:false,settings:{modelId,ratio:'9:16',resolution:'480p',duration:25,audio:true,quality,imageResolution:'0.5k',format:'bmp',count:2,providerParams:{quality,mode:'reference',count:2}},counts:Array(9).fill(1)},before=structuredClone(draft);
  const request=productionCreationRequest({tool,isSet,assets:[asset],mediaType:asset=>asset.mime.split('/')[0],MODULES:Array.from({length:9},(_,i)=>'模块'+i)})(draft);
  for(const key of ['quality','imageResolution','format','providerParams','native','count'])assert.equal(Object.hasOwn(request.settings,key),false);
  const checked=env.tools.validate(request),direct=env.tools.validate({...request,settings:draft.settings});assert.equal(checked.settings.duration,25);assert.equal(direct.settings.duration,25);assert.equal(checked.settings.quality,undefined);assert.deepEqual(draft,before);
  const generate=productionCreationRequest({tool,isSet:false,assets:[asset],mediaType:asset=>asset.mime.split('/')[0],MODULES:[]})({...draft,director:false});assert.deepEqual(generate.settings,before.settings);
 }
});
