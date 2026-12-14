import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelCatalog } from './provider-catalog.mjs';
import { validateAgentPlan } from './agent-workflow.mjs';
import { settings as projectSettings } from './validation.mjs';
import { validateVideoDirectorPlan } from './video-director-plan.mjs';
import { validateAgentPreferences, applyAgentPreferencesToPlan } from '../shared/agent-preferences.mjs';
import { H3_MAX_TARGET_DURATION, videoModelMaxTargetDuration } from '../shared/video-duration-limits.mjs';

const catalog = () => createModelCatalog({ provider:{info:()=>({mode:'live'})}, config:{videoKey:'controlled-h3'} });
const step = (tool, settings={}) => ({id:'create',title:'创作',tool,prompt:'保持顺序',assetIds:[],dependsOn:[],settings});
const plan = value => ({summary:'创作计划',steps:[value]});

test('4分钟仅native H3，换协议/相似模型名不能绕过，原模型和单次上限不改变',()=>{
 const c=catalog(),h3=c.get('minimax-h3');
 assert.equal(H3_MAX_TARGET_DURATION,240);assert.equal(videoModelMaxTargetDuration(h3),240);
 assert.equal(videoModelMaxTargetDuration('MiniMax-H3'),240);
 for(const model of [undefined,'wan-3.0','my-h3',{id:'minimax-h3',protocol:'openai-videos'}])assert.equal(videoModelMaxTargetDuration(model),60);
 assert.equal(h3.capabilities.durations.at(-1),240);assert.equal(h3.capabilities.generationDurationLimits['2K'].max,15);
 for(const model of c.list().videos.filter(model=>model.id!=='minimax-h3'))assert.equal(model.capabilities.durations.at(-1),60);
 const mapped=createModelCatalog({provider:{info:()=>({mode:'live'})},config:{modelRoutes:{'minimax-h3':{protocol:'openai-videos',model:'different-upstream',apiKey:'controlled',baseUrl:'https://controlled.invalid',capabilities:{durations:[4,60]}}}}}).get('minimax-h3');
 assert.equal(videoModelMaxTargetDuration(mapped),60);assert(!mapped.capabilities.durations.includes(240));
});

test('Agent与偏好真正按所选模型限制240；非H3不能冒用长时长',()=>{
 const h3=catalog().get('minimax-h3'),other={...h3,id:'wan-3.0',protocol:'dashscope-videos',capabilities:{...h3.capabilities,durations:Array.from({length:57},(_,i)=>i+4)}},models=[h3,other];
 assert.equal(validateAgentPlan(plan(step('video',{modelId:h3.id,duration:240})),[],models).steps[0].settings.duration,240);
 assert.equal(validateAgentPlan(plan(step('director',{duration:240})),[],models).steps[0].settings.duration,240);
 for(const duration of [61,240])assert.throws(()=>validateAgentPlan(plan(step('video',{modelId:other.id,duration})),[],models),/仅支持H3/);
 assert.throws(()=>validateAgentPlan(plan(step('video',{duration:240})),[],[]),/仅支持H3/);
 const preferences=validateAgentPreferences({video:{duration:240}}),applied=applyAgentPreferencesToPlan(plan(step('video')),preferences,models);
 assert.equal(applied.steps[0].settings.modelId,h3.id);assert.equal(applied.steps[0].settings.duration,240);
 assert.throws(()=>applyAgentPreferencesToPlan(plan(step('video',{modelId:other.id})),preferences,models),/时长/);
 assert.throws(()=>validateAgentPreferences({video:{duration:241}}),/1–240/);
});

test('旧逐镜H3项目支持240，其他模型继续60，240秒导演稿保完整末镜与台词',()=>{
 assert.equal(projectSettings({duration:240}).duration,240);
 assert.throws(()=>projectSettings({duration:240,videoModel:'Wan 3.0'}),/仅支持H3/);
 assert.throws(()=>projectSettings({duration:241}),/4–240/);
 const asset={id:'cup',mime:'image/png'},scenes=Array.from({length:16},(_,i)=>({start:i*15,end:(i+1)*15,title:'镜头'+(i+1),description:'杯子',dialogue:i===15?'完整末句。':'',camera:'固定',prompt:'The same cup.',assetIds:[asset.id]}));
 const checked=validateVideoDirectorPlan({title:'四分钟',summary:'完整计划',scenes},{assets:[asset],duration:240});
 assert.equal(checked.scenes.length,16);assert.equal(checked.scenes.at(-1).end,240);assert.equal(checked.scenes.at(-1).dialogue,'完整末句。');
 assert.throws(()=>validateVideoDirectorPlan({...checked,scenes:scenes.slice(0,-1)},{assets:[asset],duration:240}),/完整覆盖/);
});
