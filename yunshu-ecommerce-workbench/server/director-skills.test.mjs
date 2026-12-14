import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { directorSkillIdentity, buildDirectorSystemPrompt, reviewDirectorPlan } from './director-skills.mjs';
import { validateVideoDirectorPlan } from './video-director-plan.mjs';
import { createApp } from './app.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=','base64');
const scene=(start,end,beat,assetId,dialogue='')=>({start,end,title:beat,description:'人物拿起商品并完成当前动作',camera:'中景固定镜头',prompt:'A medium shot shows the person completing one clear action with the referenced product in soft daylight.',speaker:dialogue?'旁白':'',dialogue,assetIds:[assetId],beat,purpose:'让观众看见一次明确动作的结果',continuityIn:'人物站在桌前，商品放在桌上',continuityOut:'商品在人物右手中，人物保持站位'});
const plan=assetId=>({title:'商品小故事',summary:'从关注商品到实际使用',visualStyle:'自然光写实',continuity:'人物与商品保持同一身份',constraints:'保持真实外观，不虚构功效',audioDirections:'安静的室内底噪，不拷贝原声台词',audioAssetIds:[],subjects:[{id:'product',title:'参考商品',description:'包装结构和颜色以实际图片为准',assetIds:[assetId]}],scenes:[scene(0,4,'hook',assetId,'给今天留一点从容。'),scene(4,18,'value',assetId),scene(18,25,'cta',assetId,'看看适合你的选择。')],cta:'了解商品',notes:[]});
async function until(read){for(let n=0;n<200;n++){const result=await read();if(result)return result;await delay(10);}assert.fail('编导任务超时');}
async function fixture(t,configuration={}){
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-director-pack-')),config={textBaseUrl:'https://api.deepseek.com/v1',textKey:'fixture-director-text-private',textModel:'deepseek-flash',analysisBaseUrl:'https://director-vision.invalid/v1',analysisKey:'fixture-director-vision-private',analysisModel:'kimi-k2.6',commerce:{billing:{enabled:true,prices:[{tool:'director',unit:'task',credits:3}]},redeemCodes:[{id:'director-fixture-card',codeHash:createHash('sha256').update('DIRECTOR-TEST-CARD').digest('hex'),credits:100,days:30}]},...configuration},state={posts:[],assetId:''};
  const fetchImpl=async(address,options)=>{const url=new URL(String(address));assert(['api.deepseek.com','director-vision.invalid'].includes(url.hostname),'所有模型请求只能进入受控fetchImpl');assert.equal(url.pathname,'/v1/chat/completions');const body=JSON.parse(options.body);state.posts.push(body);return new Response(JSON.stringify({model:'deepseek-flash',usage:{prompt_tokens:100,prompt_cache_hit_tokens:20,prompt_cache_miss_tokens:80,completion_tokens:50,total_tokens:150},choices:[{message:{content:JSON.stringify(plan(state.assetId))},finish_reason:'stop'}]}),{headers:{'Content-Type':'application/json'}});};
  let app,base;const options={dataDir,providerMode:'live',providerConfig:config,fetchImpl,taskConcurrency:2};async function boot(){app=await createApp(options);base='http://127.0.0.1:'+(await app.listen(0)).port;}await boot();t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  const call=async(path,{method='GET',body,status=200}={})=>{const response=await fetch(base+'/api'+path,{method,headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}),value=await response.json();assert.equal(response.status,status,`${method} ${path}: ${JSON.stringify(value)}`);return value;};
  const upload=async()=>{const form=new FormData();form.set('file',new Blob([png],{type:'image/png'}),'自产参考.png');form.set('kind','product');const response=await fetch(base+'/api/assets',{method:'POST',body:form});assert.equal(response.status,201);const asset=await response.json();state.assetId=asset.id;return asset;};
  const wait=id=>until(async()=>{const task=await call('/creative/jobs/'+id);return ['succeeded','failed','cancelled'].includes(task.status)?task:undefined;});
  return {config,state,call,upload,wait,get app(){return app;},input:asset=>({tool:'director',prompt:'围绕实际商品设计一条短广告，不虚构功效',skill:'口播带货',assetIds:[asset.id],settings:{duration:25,ratio:'16:9',audio:true,language:'中文'}}),async fund(){await call('/account/redeem',{method:'POST',body:{code:'DIRECTOR-TEST-CARD'}});},async balance(){return(await call('/account/summary')).balance;},async restart(){await app.close();await boot();}};
}

test('内置编导规则包：18场景保留三类兼容ID并分别使用独立规则摘要',()=>{
  for(const value of ['口播带货','ecommerce-pain-point-solution','品牌故事','unknown-user-direction'])assert.equal(directorSkillIdentity(value).id,'product-ad');
  for(const value of ['门店发现','local-store-signature-experience','同城团购'])assert.equal(directorSkillIdentity(value).id,'store-visit');
  for(const value of ['反转短剧','short-drama-dialogue','产品植入'])assert.equal(directorSkillIdentity(value).id,'story-short');
  const first=directorSkillIdentity('门店发现');assert.match(first.hash,/^[a-f0-9]{64}$/);first.name='mutated';assert.equal(directorSkillIdentity('门店发现').name,'门店发现');assert.equal(first.sceneId,'local-store-discovery');assert.notEqual(first.hash,directorSkillIdentity('到店实录').hash);assert.notEqual(first.hash,directorSkillIdentity('反转短剧').hash);
  assert.equal(first.version,'2026-12-11.4');assert.equal(first.source.upstreamRepo,'zenstory-ai/drama-skills');assert.match(first.source.bodySha256,/^[a-f0-9]{64}$/);
});

test('内置编导规则包：运行时prompt含事实边界、时间与素材约束，中文审核和英文执行描述，无自动额外工具',()=>{
  const asset={id:'controlled-id',mime:'image/png',kind:'product'},store=buildDirectorSystemPrompt({skill:'门店发现',settings:{duration:25,ratio:'16:9',audio:true,language:'中文'},assets:[asset]}),story=buildDirectorSystemPrompt({skill:'反转短剧',settings:{duration:8,audio:false}});
  assert.match(store,/用可识别的位置与特色引入/);assert.match(store,/实际素材清单.*controlled-id/);assert.match(store,/25 秒/);assert.match(store,/scene.prompt用简洁英文/);assert.match(store,/不能声称是原录音逐字内容/);assert.match(store,/一次规划请求/);assert.match(store,/不自动修改/);assert.match(story,/给出可回看的线索/);assert.match(story,/成片静音/);assert(!story.includes('npm install'));
});

test('内置编导本地review：只给可解释语速/连续性提示，不改台词、时间线或自动二次请求',()=>{
  const original=plan('image');original.scenes[0].dialogue='这是一段明显超过四秒镜头能够自然读完的很长台词。'.repeat(5);delete original.scenes[0].speaker;delete original.scenes[1].purpose;
  const checked=validateVideoDirectorPlan(original,{assets:[{id:'image',mime:'image/png'}],duration:25}),before=structuredClone(checked),result=reviewDirectorPlan(checked,{skill:'口播带货'});
  assert.equal(result.method,'local-heuristic-review');assert.equal(result.automaticRewrite,false);assert(result.issues.some(item=>item.code==='DIALOGUE_TIME_PRESSURE'));assert(result.issues.some(item=>item.code==='SPEAKER_UNSPECIFIED'));assert(result.issues.some(item=>item.code==='SHOT_PURPOSE_MISSING'));assert.deepEqual(checked,before);
});

test('编导HTTP：视觉成本未核实不能沿用旧固定3分，报价/创建503且零POST零扣分',async t=>{
  const env=await fixture(t);await env.fund();const asset=await env.upload(),body=env.input(asset);
  for(const path of ['/creative/quote','/creative/jobs']){const rejected=await env.call(path,{method:'POST',body:{...body,directorSkill:{id:'forged'},credits:0},status:503});assert.equal(rejected.code,'TEXT_PRICE_UNAVAILABLE');}
  assert.equal(env.state.posts.length,0);assert.equal(await env.balance(),100);assert.deepEqual(await env.call('/creative/jobs'),[]);
});

test('编导HTTP配置gate：缺文字/视觉Key在报价和建任务前503，不静默mock或留收费任务',async t=>{
  const env=await fixture(t,{textKey:'',analysisKey:'',imageKey:''}),asset=await env.upload(),body=env.input(asset);
  for(const path of ['/creative/quote','/creative/jobs']){const rejected=await env.call(path,{method:'POST',body,status:503});assert.equal(rejected.code,'ANALYSIS_NOT_CONFIGURED');}
  assert.deepEqual(await env.call('/creative/jobs'),[]);assert.equal(env.state.posts.length,0);
});

test('编导HTTP：更换视觉账号/模型/接口并重启，也不能绕过未核价gate进入队列',async t=>{
  for(const field of ['analysisKey','analysisModel','analysisBaseUrl']){
    const env=await fixture(t);await env.fund();const asset=await env.upload();
    await env.call('/creative/jobs',{method:'POST',body:env.input(asset),status:503});
    env.config[field]=field==='analysisBaseUrl'?'https://changed.invalid/v1':'changed-'+field;await env.restart();
    for(const path of ['/creative/quote','/creative/jobs'])await env.call(path,{method:'POST',body:env.input(asset),status:503});
    assert.equal(env.state.posts.length,0);assert.equal(await env.balance(),100);assert.deepEqual(await env.call('/creative/jobs'),[]);
  }
});

test('编导HTTP：纯文字可核价，关闭钱包也不把未知视觉成本当免费文字请求',async t=>{
  const env=await fixture(t,{commerce:{billing:{enabled:false}}}),asset=await env.upload(),body=env.input(asset);
  const textQuote=await env.call('/creative/quote',{method:'POST',body:{...body,assetIds:[]}});assert.equal(textQuote.pricing.modelId,'deepseek-flash');assert(textQuote.pricing.totalRmb>0);assert.equal(env.state.posts.length,0);
  for(const path of ['/creative/quote','/creative/jobs']){
    const rejected=await env.call(path,{method:'POST',body,status:503});assert.equal(rejected.code,'TEXT_PRICE_UNAVAILABLE');
  }
  assert.equal(await env.balance(),0);assert.equal(env.state.posts.length,0);assert.deepEqual(await env.call('/creative/jobs'),[]);
});
