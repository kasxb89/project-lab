import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeGeneratedDirectorReferences } from './director-reference-normalization.mjs';
import { validateVideoDirectorPlan, compileVideoDirectorPrompt } from './video-director-plan.mjs';
import { buildVideoReferenceBindings } from './video-reference-bindings.mjs';
import { createCreativeTools } from './creative-tools.mjs';
import { buildDirectorSystemPrompt } from './director-skills.mjs';
import { HappyWanVideoClient } from './providers/happywan.mjs';

const assets=Array.from({length:7},(_,i)=>({id:`82000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`,ownerId:'local',kind:'person',mime:'image/png',name:`实际参考${i+1}.png`,width:64,height:64,size:68}));
const ids=assets.map(asset=>asset.id);
function plan(){return{title:'到店实录',summary:'进店、体验和离店',subjects:[{id:'store',title:'门头',description:'同一真实门店',assetIds:[ids[0]]},{id:'room',title:'理疗室',description:'同一室内空间',assetIds:[ids[1],ids[5]]},{id:'owner',title:'店内老板',description:'同一名真实出镜人物',assetIds:[ids[2],ids[6]]},{id:'hall',title:'店内走廊与前厅',description:'相同门厅布局',assetIds:[ids[3],ids[4]]}],scenes:[[0,5,['store'],[ids[0]]],[5,10,['owner','hall'],[ids[2],ids[3]]],[10,15,['room'],[ids[1],ids[5]]],[15,20,['owner','room'],[ids[1],ids[5]]],[20,25,['owner','hall'],[ids[2],ids[3]]]].map(([start,end,subjectIds,assetIds],i)=>({start,end,title:`镜头${i+1}`,description:'沿用原稿的画面与动作',camera:'原机位与运镜',prompt:'Keep the approved subject and room references.',dialogue:`原台词${i+1}`,assetIds,subjectIds})),notes:[]};}
const options={assets,duration:25};

test('只补齐显式主体定义中的既选图片，修复第4镜并完整覆盖7图，台词/时间轴和原始返回不改写',()=>{
 const input=plan(),original=structuredClone(input);assert.throws(()=>validateVideoDirectorPlan(input,options),/第 4 镜的稳定主体没有绑定/);
 const fixed=normalizeGeneratedDirectorReferences(input,options);assert.deepEqual(input,original);assert(fixed.additions.some(x=>x.sceneIndex===4&&x.subjectId==='owner'));assert.deepEqual(fixed.director.scenes[3].assetIds,[ids[1],ids[5],ids[2],ids[6]]);
 assert(fixed.director.scenes[1].assetIds.includes(ids[4]));assert.deepEqual(fixed.director.scenes.map(s=>[s.start,s.end,s.dialogue,s.description,s.camera,s.prompt]),input.scenes.map(s=>[s.start,s.end,s.dialogue,s.description,s.camera,s.prompt]));
 assert.deepEqual(validateVideoDirectorPlan(fixed.director,options),fixed.director);assert.deepEqual(normalizeGeneratedDirectorReferences(fixed.director,options),{director:fixed.director,additions:[]});
 const bindings=buildVideoReferenceBindings(assets.map(asset=>({...asset,type:'image'})));const prompt=compileVideoDirectorPrompt(fixed.director,{bindings,start:15,end:20});assert.match(prompt,/<Subject 3>/);assert.match(prompt,/<Picture 3>/);assert.match(prompt,/<Picture 7>/);
});

test('不猜无参考创作人物，不补外部/音频/归档素材，不隐藏时间轴、重复ID或未引用素材错误',()=>{
 const cases=[p=>{p.subjects[2].assetIds=['foreign'];},p=>{p.scenes[3].subjectIds=['unknown'];},p=>{p.scenes[4].assetIds.push(ids[3]);},p=>{p.scenes[4].start=21;},p=>{p.subjects[3].assetIds=[ids[3]];},p=>{p.scenes[0].assetIds.push('foreign');}];
 for(const mutate of cases){const value=plan();mutate(value);const before=structuredClone(value);assert.throws(()=>normalizeGeneratedDirectorReferences(value,options),{code:'INVALID_VIDEO_DIRECTOR_PLAN'});assert.deepEqual(value,before);}
 const altered=assets.map(a=>({...a}));altered[6].archived=true;assert.throws(()=>normalizeGeneratedDirectorReferences(plan(),{assets:altered,duration:25}));
 const voice=assets.map(a=>({...a}));voice[6].mime='audio/mpeg';assert.throws(()=>normalizeGeneratedDirectorReferences(plan(),{assets:voice,duration:25}));
});

test('原本有效的稿件不扩写逐镜引用；公开严格校验仍拒绝未绑定稿，不把补齐能力开放给任意视频输入',()=>{
 const value=plan();value.scenes[3].assetIds.push(ids[2],ids[6]);value.scenes[1].assetIds.push(ids[4]);const checked=validateVideoDirectorPlan(value,options),fixed=normalizeGeneratedDirectorReferences(value,options);assert.deepEqual(fixed,{director:checked,additions:[]});assert.throws(()=>validateVideoDirectorPlan(plan(),options));
});

test('旧失败任务的完整文字检查点只本地恢复，零新增模型请求，原始正文与用量证据保持',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'director-reference-recovery-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));let requests=0;const store={assets:new Map(assets.map(a=>[a.id,structuredClone(a)])),persist:async()=>{}};
 const config={textBaseUrl:'https://text-fixture.invalid/v1',textKey:'isolated-reference-normalization-key',textModel:'director-fixture-model',analysisBaseUrl:'https://text-fixture.invalid/v1',analysisKey:'isolated-reference-normalization-key',analysisModel:'director-fixture-model'};
 const provider={info:()=>({mode:'live'}),media:{}};
 const tools=createCreativeTools({store,provider,dataDir,config,prepareMessages:async()=>({content:[],metadata:{images:7,videos:0,audio:0,mediaCount:7,analysisMethod:'isolated-image-fixture'}}),fetchImpl:async()=>{requests++;return Response.json({usage:{prompt_tokens:100,completion_tokens:100,total_tokens:200},choices:[{finish_reason:'stop',message:{content:JSON.stringify(plan())}}]});}});
 const task=tools.validate({tool:'director',prompt:'根据已选参考编写到店实录',assetIds:ids,settings:{duration:25,ratio:'9:16'}}),first=await tools.execute(task);
 assert.equal(requests,1);assert(first.metadata.directorReferenceNormalization.additions.length>0);task.status='failed';task.error='编导稿未通过素材与镜头检查：第 4 镜的稳定主体没有绑定其参考图';task.metadata={textUsage:first.metadata.textUsage};const checkpoint=structuredClone(task.checkpoint);
 const recovery=tools.recoveryInfo(task);assert.equal(recovery.available,true);assert.equal(recovery.requiresNewSubmissions,false);
 const result=await tools.resume(task,{allowNewSubmissions:false});assert.equal(requests,1);assert.equal(result.metadata.recovered,true);assert.equal(result.metadata.directorReferenceNormalization.modelRewrites,0);assert.deepEqual(task.checkpoint.results,checkpoint.results);assert.deepEqual(result.metadata.textUsage,first.metadata.textUsage);assert.deepEqual(JSON.parse(task.checkpoint.results.text.content),plan());assert.equal(result.metadata.director.scenes[3].dialogue,'原台词4');
});

const textOnlyPlan=()=>({title:'六秒白杯展示',summary:'按文字设定展示白色陶瓷杯',constraints:'不增加未确认的品牌或功效',subjects:[{id:'cup',title:'白色陶瓷杯',description:'纯白杯身、弧形把手、无品牌文字，仅为文字创作设定',assetIds:[]}],scenes:[{start:0,end:6,title:'自然光下的白杯',description:'自然光照亮纯白杯身，镜头缓慢推近弧形把手',camera:'单一缓慢推近',prompt:'A white ceramic cup with a curved handle rests on a table in soft daylight. Slowly push toward the unbranded cup.',dialogue:'',assetIds:[],subjectIds:['cup']}],audioAssetIds:[],notes:[]});

test('无素材生成稿仅补缺省空数组，原始返回不变，有图或显式错误引用仍拒绝',()=>{
 const input=textOnlyPlan();input.subjects=[];delete input.scenes[0].assetIds;delete input.scenes[0].subjectIds;
 const before=structuredClone(input),fixed=normalizeGeneratedDirectorReferences(input,{assets:[],duration:6});
 assert.deepEqual(input,before);assert.deepEqual(fixed.director.scenes[0].assetIds,[]);assert.deepEqual(fixed.emptySceneBindings,['director-scene-1']);assert.equal(fixed.director.scenes[0].description,input.scenes[0].description);
 for(const mutate of [p=>p.scenes[0].assetIds=null,p=>p.scenes[0].assetIds=['foreign'],p=>p.scenes[0].start=1,p=>p.scenes[0].subjectIds=['unknown']]){const value=structuredClone(input);mutate(value);assert.throws(()=>normalizeGeneratedDirectorReferences(value,{assets:[],duration:6}),{code:'INVALID_VIDEO_DIRECTOR_PLAN'});}
 assert.throws(()=>normalizeGeneratedDirectorReferences(input,{assets:[assets[0]],duration:6}),{code:'INVALID_VIDEO_DIRECTOR_PLAN'});
});

test('人物A有图而B为文字创作时保留A的真实绑定，不借用A照片给B，不改写剧情或对白',()=>{
 const input=textOnlyPlan();input.subjects.push({id:'actor',title:'有图人物',description:'按所选人物照片',assetIds:[ids[0]]});input.scenes[0].subjectIds.push('actor');input.scenes[0].assetIds.push(ids[0]);
 const before=structuredClone(input),opt={assets:[assets[0]],duration:6};
 const fixed=normalizeGeneratedDirectorReferences(input,opt);
 assert.deepEqual(input,before);assert.deepEqual(fixed.textOnlySubjects,['cup']);assert.deepEqual(fixed.director.subjects.map(s=>s.id),['actor']);assert.deepEqual(fixed.director.scenes[0].subjectIds,['actor']);assert.deepEqual(fixed.director.scenes[0].assetIds,[ids[0]]);
 assert.equal(fixed.director.scenes[0].prompt,input.scenes[0].prompt);assert.equal(fixed.director.scenes[0].description,input.scenes[0].description);assert.match(fixed.director.constraints,/白色陶瓷杯/);assert.deepEqual(validateVideoDirectorPlan(fixed.director,opt),fixed.director);
 for(const mutate of [p=>p.scenes[0].assetIds.push('foreign'),p=>p.scenes[0].subjectIds.push('unknown'),p=>p.scenes[0].start=1,p=>p.subjects.push({...p.subjects[0]})]){const value=structuredClone(input);mutate(value);assert.throws(()=>normalizeGeneratedDirectorReferences(value,opt),{code:'INVALID_VIDEO_DIRECTOR_PLAN'});}
});

test('纯文字编导把无图主体保留为创作设定，原始返回不改，公开参考schema仍严格且文字视频可校验',()=>{
 const input=textOnlyPlan(),before=structuredClone(input),options={assets:[],duration:6};
 assert.throws(()=>validateVideoDirectorPlan(input,options),/每个稳定主体需要至少一张所选参考图/);
 const fixed=normalizeGeneratedDirectorReferences(input,options);
 assert.deepEqual(input,before);assert.deepEqual(fixed.textOnlySubjects,['cup']);assert.deepEqual(fixed.additions,[]);assert.deepEqual(fixed.director.subjects,[]);assert.deepEqual(fixed.director.scenes[0].assetIds,[]);assert.deepEqual(fixed.director.scenes[0].subjectIds,[]);
 assert.match(fixed.director.constraints,/不增加未确认的品牌或功效/);assert.match(fixed.director.constraints,/无参考素材的文字创作设定/);assert.match(fixed.director.constraints,/白色陶瓷杯：纯白杯身、弧形把手/);
 assert.deepEqual(fixed.director.scenes.map(s=>[s.start,s.end,s.description,s.prompt,s.dialogue]),input.scenes.map(s=>[s.start,s.end,s.description,s.prompt,s.dialogue]));
 assert.deepEqual(validateVideoDirectorPlan(fixed.director,options),fixed.director);assert.deepEqual(normalizeGeneratedDirectorReferences(fixed.director,options),{director:fixed.director,additions:[]});
 const bindings=buildVideoReferenceBindings([]),prompt=compileVideoDirectorPrompt(fixed.director,{bindings,audio:false});
 assert.match(prompt,/本次没有参考素材/);assert.match(prompt,/白色陶瓷杯/);assert.match(prompt,/A white ceramic cup/);assert.doesNotMatch(prompt,/<Subject \d+>|<Picture \d+>|由  定义/);
 const client=new HappyWanVideoClient({baseUrl:'https://happywan.fixture.invalid/api/v1',apiKey:'synthetic-pure-text-happywan-key',model:'happywan',fetchImpl:()=>assert.fail('Body validation must not submit any model')});
 const body=client.validateGeneration({content:[{type:'text',text:prompt}],ratio:'16:9',resolution:'480p',duration:6,audio:false});
 assert.equal(body.model,'happywan');assert.equal(body.input.media,undefined);assert.equal(body.input.prompt,prompt);assert.equal(body.parameters.duration,6);
 const system=buildDirectorSystemPrompt({settings:{duration:6,ratio:'16:9',audio:false},assets:[]});assert.match(system,/本次只有文字需求/);assert.match(system,/subjects必须为\[\]/);assert.match(system,/每镜assetIds与subjectIds都必须为\[\]/);
});

test('无素材的概念规范化不接受假图片或未知主体，也不放宽已有参考素材、时间线和重复ID校验',()=>{
 for(const mutate of [p=>p.subjects[0].assetIds.push('invented-image'),p=>p.scenes[0].assetIds.push('invented-image'),p=>p.scenes[0].subjectIds.push('unknown-subject'),p=>p.scenes[0].subjectIds.push('cup'),p=>p.subjects.push({...p.subjects[0]}),p=>p.scenes[0].start=1,p=>p.subjects[0].title='',p=>p.constraints={}]){
  const value=textOnlyPlan();mutate(value);const before=structuredClone(value);assert.throws(()=>normalizeGeneratedDirectorReferences(value,{assets:[],duration:6}),{code:'INVALID_VIDEO_DIRECTOR_PLAN'});assert.deepEqual(value,before);
 }
 assert.throws(()=>normalizeGeneratedDirectorReferences(textOnlyPlan(),{assets:[assets[0]],duration:6}),{code:'INVALID_VIDEO_DIRECTOR_PLAN'});
 assert.throws(()=>normalizeGeneratedDirectorReferences({...textOnlyPlan(),scenes:null},{assets:[],duration:6}),{code:'INVALID_VIDEO_DIRECTOR_PLAN'});
});

test('纯文字编导实发受控返回可保存和应用HappyWan，旧完整检查点恢复不重发也不改原始正文用量',async()=>{
 let requests=0;const nativeRequests=[],raw=textOnlyPlan(),store={assets:new Map(),records:new Map(),creativeJobs:new Map(),async persist(){}};
 const config={textBaseUrl:'https://text.fixture.invalid/v1',textKey:'synthetic-pure-text-only-key',textModel:'verified-text-model',modelRoutes:{happywan:{protocol:'happywan-videos',model:'happywan',baseUrl:'https://happywan.fixture.invalid/api/v1',apiKey:'synthetic-video-only-key'}}};
 const tools=createCreativeTools({store,provider:{info:()=>({mode:'live'}),media:{async ready(){},probeOutput(){assert.fail('The controlled transport stops before any output')},preserveNativeOutput(){assert.fail('No output is written')}}},config,dataDir:'/unused-pure-memory',fetchImpl:async(address,init)=>{
  if(new URL(address).hostname==='happywan.fixture.invalid'){nativeRequests.push(JSON.parse(init.body));return Response.json({code:'InvalidParameter',message:'Controlled transport stop before output'},{status:400});}
  requests++;return Response.json({model:'verified-text-model',usage:{prompt_tokens:100,completion_tokens:70,total_tokens:170},choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(raw)}}]});
 }});
 const task=tools.validate({tool:'director',prompt:'请按文字设定写六秒白色陶瓷杯镜头，不用参考图。',assetIds:[],settings:{modelId:'happywan',duration:6,ratio:'16:9',resolution:'480p',audio:false}});store.creativeJobs.set(task.id,task);
 const first=await tools.execute(task);assert.equal(requests,1);assert.deepEqual(first.metadata.director.subjects,[]);assert.equal(first.metadata.directorTextOnlyNormalization.modelRewrites,0);
 const render=tools.validate({tool:'video',prompt:'执行已确认的白杯导演稿',assetIds:[],directorPlan:first.metadata.director,settings:{modelId:'happywan',duration:6,ratio:'16:9',resolution:'480p',audio:false}});assert.deepEqual(render.directorPlan,first.metadata.director);assert.equal(render.model.protocol,'happywan-videos');
 await assert.rejects(tools.execute(render),{code:'MODEL_REQUEST_FAILED'});assert.equal(nativeRequests.length,1);assert.equal(nativeRequests[0].input.media,undefined);assert.match(nativeRequests[0].input.prompt,/A white ceramic cup/);assert.match(nativeRequests[0].input.prompt,/弧形把手/);assert.match(nativeRequests[0].input.prompt,/本次没有参考素材/);assert.notEqual(nativeRequests[0].input.prompt,'执行已确认的白杯导演稿');
 task.status='failed';task.error='编导稿未通过素材与镜头检查：每个稳定主体需要至少一张所选参考图';const checkpoint=structuredClone(task.checkpoint);assert.equal(tools.recoveryInfo(task).requiresNewSubmissions,false);
 const recovered=await tools.resume(task,{allowNewSubmissions:false});assert.equal(requests,1);assert.equal(recovered.metadata.recovered,true);assert.deepEqual(task.checkpoint.results,checkpoint.results);assert.deepEqual(JSON.parse(task.checkpoint.results.text.content),raw);assert.deepEqual(recovered.metadata.textUsage,first.metadata.textUsage);assert.deepEqual(recovered.metadata.director,first.metadata.director);
});
