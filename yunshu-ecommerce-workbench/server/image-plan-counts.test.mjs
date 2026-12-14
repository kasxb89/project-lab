import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCreativeTools, IMAGE_SET_MODULES } from './creative-tools.mjs';

const rawPlan=()=>({productName:'白色陶瓷马克杯',productDescription:'哑光白色陶瓷直筒杯身，圆弧形把手，无可见品牌文字。',sellingPoints:['待确认'],audience:'待确认',visualStyle:'极简静物与柔和漫射光',identityConstraints:'保持纯白哑光杯身及弧形把手',modules:[{name:IMAGE_SET_MODULES[0],prompt:'纯白陶瓷杯居中，正面微侧角度，柔和漫射光，无文案'}]});
const counts=[1,0,0,0,0,0,0,0,0];
async function fixture(t,{response=rawPlan()}={}){
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-image-plan-counts-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const asset={id:crypto.randomUUID(),mime:'image/png',name:'自产杯子图',kind:'product'},store={assets:new Map([[asset.id,asset]]),async persist(){}},calls=[];
  const config={analysisBaseUrl:'https://vision-fixture.invalid/v1',analysisKey:'controlled-fixture-key',analysisModel:'kimi-k2.6'},provider={info:()=>({mode:'live'})};
  const fetchImpl=async(address,options)=>{assert.equal(String(address),'https://vision-fixture.invalid/v1/chat/completions');calls.push(JSON.parse(options.body));return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(response)}}]}),{headers:{'Content-Type':'application/json'}});};
  const runner=createCreativeTools({store,provider,dataDir,config,fetchImpl,prepareMessages:async()=>({content:[{type:'image_url',image_url:{url:'data:image/png;base64,YWJj'}}],metadata:{images:1,videos:0,audioTranscribed:false,analysisMethod:'images-and-sampled-frames',mediaCount:1}})});
  const input={tool:'image-plan',prompt:'只安排首图1张，其余模块0张，不虚构品牌、价格或容量。',assetIds:[asset.id],modules:IMAGE_SET_MODULES.map((name,index)=>({name,count:counts[index]})),settings:{format:'png',imageResolution:'1k',language:'无文案'}};
  return {runner,input,calls,config,asset,store};
}

test('image-plan数量：九模块count持久进入任务和system，0张仍要求固定JSON槽位',async t=>{
  const env=await fixture(t),task=env.runner.validate(env.input);assert.deepEqual(task.modules.map(item=>item.count),counts);assert.deepEqual(task.modules.map(item=>item.name),IMAGE_SET_MODULES);
  const result=await env.runner.execute(task),system=env.calls[0].messages[0].content;assert.equal(env.calls.length,1);assert.match(system,/count为0时仍返回/);assert.match(system,/不要更改用户数量/);
  const supplied=JSON.parse(system.split('\n').find(line=>line.startsWith('已确认的模块数量：')).slice('已确认的模块数量：'.length));assert.deepEqual(supplied.map(item=>item.count),counts);assert.equal(result.metadata.imagePlan.modules.length,9);assert.deepEqual(task.modules.map(item=>item.count),counts);
});

test('image-plan安全补齐：仅明确count0缺槽补空，不修改首图prompt，不伪装为模型生成且原响应保持原样',async t=>{
  const env=await fixture(t),task=env.runner.validate(env.input),original=rawPlan().modules[0].prompt,result=await env.runner.execute(task);
  assert.equal(result.metadata.imagePlan.modules[0].prompt,original);assert(result.metadata.imagePlan.modules.slice(1).every(module=>module.prompt===''));assert.deepEqual(result.metadata.imagePlanNormalization,{filledDisabledModules:IMAGE_SET_MODULES.slice(1),source:'explicit-task-counts'});assert.equal(JSON.parse(task.checkpoint.results.text.content).modules.length,1);assert.deepEqual(result.outputs,[]);
  const generation={...env.input,tool:'image-set',imagePlan:result.metadata.imagePlan,planConfirmed:true};assert.deepEqual(env.runner.validate(generation).modules.map(item=>item.count),counts);
  const enabled=structuredClone(generation);enabled.modules[1].count=1;assert.throws(()=>env.runner.validate(enabled),/第 2 类套图方案/);const empty=structuredClone(generation);empty.imagePlan.modules[0].prompt='';assert.throws(()=>env.runner.validate(empty),/第 1 类套图方案/);assert.equal(env.calls.length,1);
});

test('image-plan拒绝：选中模块被省略、空prompt、未知或重复模块均不靠编造补救，也不自动重POST',async t=>{
  for(const variant of ['selected-missing','selected-empty','unknown','duplicate']){
    const response=rawPlan();if(variant==='selected-empty')response.modules[0].prompt='';if(variant==='unknown')response.modules[0].name='随意模块';if(variant==='duplicate')response.modules.push({...response.modules[0]});
    const env=await fixture(t,{response}),input=structuredClone(env.input);if(variant==='selected-missing')input.modules[1].count=1;const task=env.runner.validate(input);
    await assert.rejects(env.runner.execute(task),{code:'INVALID_RESPONSE'});assert.equal(env.calls.length,1);await assert.rejects(env.runner.resume(task),{code:'INVALID_RESPONSE'});assert.equal(env.calls.length,1);
  }
});

test('image-plan恢复：已保存正文仅本地补明确禁用槽位，移除Key后恢复仍零新POST并保留数量',async t=>{
  const env=await fixture(t),task=env.runner.validate(env.input);await assert.rejects(env.runner.execute(task,{onProgress(value){if(value===100)throw new Error('controlled local finalization failure');}}));assert.equal(task.checkpoint.completed.text,true);assert.equal(env.calls.length,1);env.config.analysisKey='';
  const resumed=await env.runner.resume(task);assert.equal(resumed.metadata.recovered,true);assert.equal(resumed.metadata.imagePlan.modules.length,9);assert.deepEqual(task.modules.map(item=>item.count),counts);assert.equal(env.calls.length,1);assert.deepEqual(resumed.metadata.productAssetIds,[env.asset.id]);
});

test('image-plan历史兼容：缺数量的旧完整响应本地恢复，旧部分响应保持失败，不从自然语言猜禁用模块',async t=>{
  for(const complete of [false,true]){
    const response=rawPlan();if(complete)response.modules=IMAGE_SET_MODULES.map(name=>({name,prompt:'已保存且经用户检查的'+name+'方案'}));
    const env=await fixture(t),task=env.runner.validate(env.input);delete task.modules;task.checkpoint={startedAt:new Date().toISOString(),completed:{text:true},pending:{},taskIds:{},results:{text:{content:JSON.stringify(response)}},outputIds:[]};env.config.analysisKey='';
    if(complete){const restored=await env.runner.resume(task);assert.equal(restored.metadata.imagePlan.modules.length,9);assert.equal(task.modules,undefined);assert.equal(restored.metadata.imagePlanNormalization,undefined);}
    else await assert.rejects(env.runner.resume(task),{code:'INVALID_RESPONSE'});
    assert.equal(env.calls.length,0);
  }
});
