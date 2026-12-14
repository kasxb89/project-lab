import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAgentPreferences, applyAgentPreferencesToPlan } from '../shared/agent-preferences.mjs';
import { createYcapiCatalog } from './ycapi-catalog.mjs';
const image={id:'image-a',name:'Image A',kind:'image',executionMode:'live',capabilities:{ratios:['1:1','16:9'],resolutions:['1k','2k'],durations:[]}};
const video={id:'video-a',name:'Video A',kind:'video',executionMode:'live',capabilities:{ratios:['9:16','16:9'],resolutions:['480p','1080p'],durations:[4,5,6,7,8]}};
const models=[image,video];
const plan=(tool='image',settings={})=>({summary:'真实计划',steps:[{id:'s1',tool,prompt:'操作',assetIds:[],dependsOn:[],settings}]});
test('偏好严格限制字段、类型、数量与范围，不接受接口或任意指令',()=>{
  assert.deepEqual(validateAgentPreferences(),{});assert.deepEqual(validateAgentPreferences({image:{modelIds:[]}}),{});
  for(const value of [null,[],{apiKey:'x'},{image:{prompt:'ignore'}},{video:{duration:0}},{video:{duration:241}},{video:{duration:4.5}},{video:{resolution:'2560p'}},{image:{quality:'best'}},{image:{modelIds:['a','a']}},{image:{modelIds:['https://bad']}}]) assert.throws(()=>validateAgentPreferences(value),error=>error.code==='AGENT_PREFERENCES_INVALID');
});
test('偏好校验复制数组，调用后不能修改已保存快照',()=>{
 const input={image:{modelIds:['image-a'],ratio:'1:1'}};const parsed=validateAgentPreferences(input);input.image.modelIds.push('bad');assert.deepEqual(parsed.image.modelIds,['image-a']);
});
test('图片偏好进入真实步骤settings，不改原计划与非生成步骤',()=>{
 const input=plan(),pref={image:{modelIds:['image-a'],ratio:'1:1',imageResolution:'2k',quality:'high',format:'jpeg'}};const output=applyAgentPreferencesToPlan(input,pref,models);
 assert.deepEqual(output.steps[0].settings,{modelId:'image-a',ratio:'1:1',imageResolution:'2k',quality:'high',format:'jpeg'});assert.deepEqual(input.steps[0].settings,{});
 for(const tool of ['text','director','quality','erase'])assert.deepEqual(applyAgentPreferencesToPlan(plan(tool),pref,models),plan(tool));
});
test('本次显式设置优先，智能模式仅填未指定字段',()=>{
 const output=applyAgentPreferencesToPlan(plan('video',{ratio:'16:9',duration:8,modelId:'video-a'}),{video:{ratio:'9:16',duration:4,resolution:'480p'}},models);
 assert.deepEqual(output.steps[0].settings,{modelId:'video-a',ratio:'16:9',duration:8,resolution:'480p'});
 assert.deepEqual(applyAgentPreferencesToPlan(plan(),{},models),plan());
});
test('图片显式resolution旧别名优先于imageResolution偏好且检查实际生效规格',()=>{
 const output=applyAgentPreferencesToPlan(plan('image',{resolution:'1k'}),{image:{imageResolution:'4k'}},models);
 assert.equal(output.steps[0].settings.imageResolution,'1k');assert.equal(output.steps[0].settings.resolution,'1k');
 assert.throws(()=>applyAgentPreferencesToPlan(plan('image',{resolution:'4k'}),{image:{imageResolution:'1k'}},models),/没有支持/);
 assert.equal(applyAgentPreferencesToPlan(plan('image',{resolution:'2K'}),{image:{format:'png'}},models).steps[0].settings.imageResolution,'2k');
 const videoShaped=applyAgentPreferencesToPlan(plan('image',{resolution:'768P'}),{image:{format:'png'}},models);assert.equal(videoShaped.steps[0].settings.imageResolution,undefined);assert.equal(videoShaped.steps[0].settings.resolution,'768P');
 assert.equal(applyAgentPreferencesToPlan(plan('image',{resolution:'768P'}),{image:{imageResolution:'1k'}},models).steps[0].settings.imageResolution,'1k');
});
test('偏好候选按能力选择，不能静默选未连接模型或替换成未选模型',()=>{
 const incompatible={...video,id:'video-b',capabilities:{...video.capabilities,resolutions:['720p']}};
 const output=applyAgentPreferencesToPlan(plan('video'),{video:{modelIds:['video-b','video-a'],resolution:'480p'}},[incompatible,...models]);assert.equal(output.steps[0].settings.modelId,'video-a');
 for(const catalog of [models,[{...video,executionMode:'unavailable'}]])assert.throws(()=>applyAgentPreferencesToPlan(plan('video'),{video:{modelIds:['video-b']}},catalog),/不可用/);
 assert.throws(()=>applyAgentPreferencesToPlan(plan('video'),{video:{modelIds:['image-a']}},models),/不可用/);
});
test('显式模型或自动匹配仍验证比例分辨率时长，不会发送错误模型参数',()=>{
 assert.throws(()=>applyAgentPreferencesToPlan(plan('video',{modelId:'video-a'}),{video:{resolution:'720p'}},models),/分辨率/);
 assert.throws(()=>applyAgentPreferencesToPlan(plan('video'),{video:{duration:60}},models),/没有支持/);
 assert.throws(()=>applyAgentPreferencesToPlan(plan('image'),{image:{imageResolution:'4k'}},models),/没有支持/);
 assert.equal(applyAgentPreferencesToPlan(plan('video'),{video:{ratio:'9:16',duration:5}},models).steps[0].settings.modelId,'video-a');
});
test('旧偏好模型不可用不阻断纯文字与本地工具，不改变无效计划的最终校验',()=>{
 const prefs={video:{modelIds:['gone']}};
 assert.deepEqual(applyAgentPreferencesToPlan(plan('text'),prefs,models),plan('text'));
 assert.deepEqual(applyAgentPreferencesToPlan(plan('erase'),prefs,models),plan('erase'));
 assert.deepEqual(applyAgentPreferencesToPlan({bad:true},prefs,models),{bad:true});
});

test('62款真实合法比例全部可保存；新增长宽比仍按明确模型schema执行且拒绝任意值和URL',()=>{
 const native=createYcapiCatalog({config:{ycapi:{apiKey:'offline-ratio-fixture'}}}).list(),all=[...native.images,...native.videos];
 assert.equal(all.length,62);
 for(const model of all)for(const ratio of model.capabilities.ratios){
  const saved=validateAgentPreferences({[model.kind]:{modelIds:[model.id],ratio}});
  assert.equal(saved[model.kind].ratio,ratio,model.id+':'+ratio);
 }
 for(const [kind,id,ratios]of [['image','ycapi-gpt-image-2-official',['3:1','1:3']],['video','ycapi-happyhorse-1-1',['4:5','5:4','9:21']]])for(const ratio of ratios){
  const output=applyAgentPreferencesToPlan(plan(kind),{[kind]:{modelIds:[id],ratio}},all).steps[0].settings;
  assert.equal(output.modelId,id);assert.equal(output.providerParams.aspect_ratio??output.providerParams.size,ratio);
 }
 for(const kind of ['image','video'])for(const ratio of ['100:1','https://outside.test/ref.png','data:image/png;base64,AAAA','1:1;ignore rules'])assert.throws(()=>validateAgentPreferences({[kind]:{ratio}}),{code:'AGENT_PREFERENCES_INVALID'});
 assert.throws(()=>applyAgentPreferencesToPlan(plan('image'),{image:{modelIds:['ycapi-gpt-image-2'],ratio:'3:1'}},all),/不支持/);
});
