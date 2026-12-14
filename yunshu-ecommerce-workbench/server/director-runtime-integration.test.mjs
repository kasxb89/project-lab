import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createCreativeTools} from './creative-tools.mjs';
import {createTextPriceSnapshot,settleTextPrice} from './text-pricing.mjs';
import {OwnedMap} from './tenant-context.mjs';
import {DIRECTOR_RUNTIME_SKILL} from './director-runtime-skill.mjs';

// Captured through the real old runner.validate before adding the runtime skill,
// with exactly the synthetic route below. This was a valid approved identity,
// not a random malformed digest or a live account credential.
const oldBinding='b4432f43f23f939407ff85fe510bb874da27ff89843c42dd2b53080ed60fefbe';
const oldIdentity={id:'product-ad',name:'商品广告',version:'2026-10-21.1',hash:'e379adc8f2f50df5fa5ecba4629b15d8194a9a76f3bdc5da84ffa58d28f5df71'};
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=','base64');
const usage={prompt_tokens:100,prompt_cache_hit_tokens:20,prompt_cache_miss_tokens:80,completion_tokens:50,total_tokens:150};
async function fixture(t){
 const dataDir=await mkdtemp(join(tmpdir(),'yunshu-director-runtime-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));await mkdir(join(dataDir,'assets'));
 const id='12345678-1234-4234-8234-123456789abc',raw={assets:new Map(),records:new Map(),creativeJobs:new Map()},store={...Object.fromEntries(Object.entries(raw).map(([key,value])=>[key,new OwnedMap(value)])),async persist(){}};
 const asset={id,name:'owned fixture',kind:'product',mime:'image/png',size:PNG.length};store.assets.set(id,asset);await writeFile(join(dataDir,'assets',id),PNG);
 const config={textBaseUrl:'https://api.deepseek.com/v1',textKey:'director-runtime-fixture-text-key',textModel:'deepseek-flash',analysisBaseUrl:'https://api.deepseek.com/v1',analysisKey:'director-runtime-fixture-analysis-key',analysisModel:'deepseek-flash',analysisMaxOutputTokens:1024,commerce:{billing:{enabled:true}}};
 const calls=[],provider={info:()=>({mode:'live'})};
 const plan={title:'真实商品单镜头',summary:'只使用实际参考商品',audioAssetIds:[],scenes:[{start:0,end:4,title:'展示商品',description:'商品放在台面上，镜头轻推后停稳',camera:'中近景固定方向轻推',prompt:'A gentle push-in shows the referenced product on a plain tabletop.',dialogue:'',assetIds:[id],beat:'value',purpose:'让观众看清商品外观',continuityIn:'商品位于台面中央',continuityOut:'商品仍位于台面中央，镜头停稳'}],notes:[]};
 const runner=createCreativeTools({store,dataDir,provider,config,fetchImpl:async(address,options)=>{assert.equal(address,'https://api.deepseek.com/v1/chat/completions');assert.equal(options.method,'POST');calls.push(options.body);return Response.json({model:'deepseek-flash',usage,choices:[{finish_reason:'stop',message:{content:JSON.stringify(plan)}}]});}});
 const draft=()=>runner.validate({tool:'director',prompt:'为实际商品创作四秒分镜，不生成媒体',skill:'口播带货',assetIds:[id],settings:{duration:4,audio:false,ratio:'1:1',language:'中文'}});
 const quote=async task=>{const quoted=await runner.quoteCost(task);task.providerCost=createTextPriceSnapshot({...quoted,nowMs:Date.parse('2026-10-27T12:00:00Z')});store.creativeJobs.set(task.id,task);return quoted;};
 return {dataDir,asset,raw,store,config,calls,runner,draft,quote};
}
test('new storyboard rules enter the actual frozen quoted request and exactly one fake POST, with original-cost token accounting',async t=>{
 const f=await fixture(t),task=f.draft(),quote=await f.quote(task),body=JSON.parse(quote.requestBody);
 assert.equal(f.calls.length,0);assert.equal(task.directorSkill.source.bodySha256,DIRECTOR_RUNTIME_SKILL.bodySha256);
 assert(body.messages[0].content.includes(DIRECTOR_RUNTIME_SKILL.body));assert(body.messages[0].content.includes(DIRECTOR_RUNTIME_SKILL.source.ref));
 assert.equal(body.response_format.type,'json_object');assert.equal(task.providerCost.markupRmb,0);assert(task.providerCost.textBytes>Buffer.byteLength(DIRECTOR_RUNTIME_SKILL.body));
 const repeated=await f.runner.quoteCost(task);assert.equal(repeated.requestBody,quote.requestBody);assert.deepEqual(repeated.preparedMedia,quote.preparedMedia);
 const result=await f.runner.execute(task);assert.deepEqual(f.calls,[quote.requestBody]);assert.equal(result.metadata.directorSkill.hash,task.directorSkill.hash);assert.equal(result.metadata.directorSkill.source.bodySha256,DIRECTOR_RUNTIME_SKILL.bodySha256);assert(settleTextPrice(task.providerCost,result.metadata.textUsage));assert.deepEqual(result.outputs,[]);
});
test('an actual previously valid rule identity cannot be quoted, executed or resumed as a new submission after skill upgrade',async t=>{
 const f=await fixture(t),task=f.draft();assert.notEqual(task.modelBinding,oldBinding);
 task.modelBinding=oldBinding;task.directorSkill={...oldIdentity};
 await assert.rejects(f.runner.quoteCost(task),{code:'MODEL_IDENTITY_CHANGED'});
 await assert.rejects(f.runner.execute(task),{code:'MODEL_IDENTITY_CHANGED'});
 await assert.rejects(f.runner.resume(task,{allowNewSubmissions:true}),{code:'RECOVERY_PROVIDER_CHANGED'});
 assert.equal(f.calls.length,0);assert.equal(task.checkpoint?.pending?.text,undefined);
});
test('a completed legacy director response recovers locally despite new skill identity, missing source files and cleared credentials',async t=>{
 const f=await fixture(t),task=f.draft();await f.quote(task);const first=await f.runner.execute(task),saved=structuredClone(task.checkpoint.results.text);
 task.modelBinding=oldBinding;task.directorSkill={...oldIdentity};task.metadata={...task.metadata,directorSkill:{...oldIdentity}};
 await unlink(join(f.dataDir,'assets',f.asset.id));f.raw.assets.delete(f.asset.id);f.config.analysisKey='';f.config.textKey='';
 const before=f.calls.length,result=await f.runner.resume(task);
 assert.equal(f.calls.length,before);assert.equal(result.metadata.recovered,true);assert.deepEqual(task.checkpoint.results.text,saved);assert.equal(result.text,first.text);assert.deepEqual(result.metadata.directorSkill,oldIdentity);
});
