import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentWorkflow, validateAgentPlan } from './agent-workflow.mjs';
import { OwnedMap } from './tenant-context.mjs';
import { compileVideoDirectorPrompt, validateVideoDirectorPlan } from './video-director-plan.mjs';
import { createHash } from 'node:crypto';

const config={textKey:'synthetic-text-key',textBaseUrl:'https://text.invalid/v1',textModel:'synthetic-text-model',imageProvider:'toapis',imageKey:'synthetic-image-key',imageBaseUrl:'https://image.invalid/v1',videoKey:'synthetic-video-key',videoBaseUrl:'https://video.invalid/api/minimax'};
const director=(assetId,duration=6)=>({title:'确认的门店故事',summary:'同一人物进店并展示商品',audioAssetIds:[],subjects:[{id:'visitor',title:'顾客',description:'同一外观与服装',assetIds:[assetId]}],scenes:[{start:0,end:duration/2,title:'进门',description:'顾客推门进入真实门店',dialogue:'先看看这件商品。',speaker:'顾客',camera:'中景跟拍',prompt:'保持同一人物和门店布局',assetIds:[assetId],subjectIds:['visitor']},{start:duration/2,end:duration,title:'展示',description:'同一顾客举起商品',dialogue:'细节就在这里。',speaker:'顾客',camera:'近景',prompt:'展示实际商品外观',assetIds:[assetId],subjectIds:['visitor']}]});
const step=(id,tool,assetIds,dependsOn=[],settings={})=>({id,title:id,tool,prompt:tool==='video'?'按已批准导演稿生成视频':'观察实际素材',assetIds,dependsOn,settings:{duration:6,...settings}});
async function until(check){for(let i=0;i<250;i++){const value=check();if(value)return value;await delay(5);}assert.fail('Agent编导闭环未在期限内完成');}
function fixture(t,knobs={}){
  const raw={records:new Map(),assets:new Map(),creativeJobs:new Map()},store={maps:raw,records:new OwnedMap(raw.records),assets:new OwnedMap(raw.assets),creativeJobs:new OwnedMap(raw.creativeJobs),async persist(){}},asset={id:crypto.randomUUID(),kind:'person',mime:'image/png',name:'已选人物'},extra={id:crypto.randomUUID(),kind:'product',mime:'image/png',name:'新生成商品图'};
  store.assets.set(asset.id,asset);store.assets.set(extra.id,extra);const calls=[],resumes=[],workflows=[];
  const steps=knobs.steps?knobs.steps(asset,extra):[step('director','director',[asset.id]),step('video','video',[asset.id],['director'],{modelId:'minimax-h3',resolution:'480p'})];
  const make=({replacement=false}={})=>{
    const workflow=createAgentWorkflow({store,provider:{info:()=>({mode:'live',imageProvider:'toapis'}),image:{},video:{}},config,pollMs:1,getTask:id=>{const task=(knobs.exposeForeign?raw.creativeJobs:store.creativeJobs).get(id);if(!task)throw Object.assign(new Error('任务不存在'),{status:404,code:'NOT_FOUND'});return task;},
      async startTask(input,onCreated){
        if(replacement)assert.fail('已提交视频恢复不得创建额外远端请求');
        const isPlanner=calls.length===0,task={id:crypto.randomUUID(),tool:input.tool,assetIds:[...input.assetIds],settings:{duration:6,...input.settings},status:knobs.holdVideo&&input.tool==='video'?'running':'succeeded',mode:'live',outputs:[],progress:100,stage:'受控测试'};
        if(isPlanner)task.text=JSON.stringify({summary:'明确使用唯一编导依赖',steps});
        else if(input.tool==='director'){task.metadata={director:director(asset.id)};task.metadata.director.internalCredential='must-strip';task.text=JSON.stringify(task.metadata.director);}
        else if(input.tool==='chat'){task.metadata={director:director(asset.id)};task.text=JSON.stringify(task.metadata.director);}
        else if(input.tool==='image')task.outputs=[extra];
        calls.push({input:structuredClone(input),task});store.creativeJobs.set(task.id,task);onCreated(task);
        if(input.tool==='director')knobs.changeSource?.(task,store,asset,extra);
        return task;
      },
      async cancelTask(id){const task=store.creativeJobs.get(id);task.status='cancelled';task.recovery={available:true,requiresNewSubmissions:false};return task;},
      async resumeTask(id){resumes.push(id);const task=store.creativeJobs.get(id);task.status='succeeded';return task;},
    });workflows.push(workflow);return workflow;
  };
  const workflow=make();t.after(async()=>{for(const current of workflows)await current.close();});
  const create=()=>workflow.create({prompt:'保持人物和门店一致生成视频',assetIds:[asset.id],approvalMode:'auto'});
  return {workflow,store,asset,extra,calls,resumes,make,create};
}

test('Agent导演稿：已完成同会话编导结构原样进入视频请求，严格镜头/主体/对白编译生效且不重复传JSON',async t=>{
  const env=fixture(t),session=await env.create();await until(()=>env.workflow.get(session.id).runs[0].status==='succeeded');
  assert.equal(env.calls.length,3);const input=env.calls[2].input;
  assert.equal(input.tool,'video');assert.equal(input.directorPlan.title,'确认的门店故事');assert.equal(input.directorPlan.internalCredential,undefined);assert.equal(input.directorPlan.scenes[1].start,3);assert.deepEqual(input.directorPlan.scenes[0].assetIds,[env.asset.id]);assert.equal(input.prompt,'按已批准导演稿生成视频');
  const compiled=compileVideoDirectorPrompt(input.directorPlan,{bindings:{references:[{id:env.asset.id,type:'image',nativeLabel:'<Picture 1>',taskRole:'person'}]},end:6,audio:true,language:'中文'});
  assert.match(compiled,/\[Shot 2\] At 00:03\.000/);assert.match(compiled,/<Subject 1>/);assert.match(compiled,/先看看这件商品/);assert.match(compiled,/细节就在这里/);assert.match(compiled,/<Picture 1>/);
  assert.equal(env.calls[1].task.agentSessionId,session.id);assert.equal(env.calls[1].task.agentRunId,session.runs[0].id);
});

test('Agent公开任务只交付H3正式成片，原任务分段和尾帧仍保留用于恢复',async t=>{
 const env=fixture(t),session=await env.create();await until(()=>env.workflow.get(session.id).runs[0].status==='succeeded');
 const task=env.calls.at(-1).task,make=(outputRole,mime)=>({id:crypto.randomUUID(),mime,name:outputRole,outputRole});
 const final=make('final','video/mp4');task.outputs=[make('segment','video/mp4'),make('last-frame','image/png'),final];task.metadata={finalOutputId:final.id};
 assert.deepEqual(env.workflow.get(session.id).runs[0].steps.at(-1).task.outputs,[final]);
 assert.equal(task.outputs.length,3);
});

test('Agent导演稿：不同目标时长、未知引用、归档素材或新增输出参考均在视频派发前明确失败',async t=>{
  const cases=[
    {steps:(asset)=>[step('director','director',[asset.id]),step('video','video',[asset.id],['director'],{duration:8,modelId:'minimax-h3'})]},
    {changeSource:task=>{task.metadata.director.scenes[0].assetIds=[crypto.randomUUID()];}},
    {changeSource:(task,store,asset)=>{store.assets.get(asset.id).archived=true;}},
    {steps:(asset)=>[step('director','director',[asset.id]),step('image','image',[asset.id],[],{modelId:'toapis-image'}),step('video','video',[asset.id],['director','image'],{modelId:'minimax-h3'})]},
  ];
  for(const knobs of cases){const env=fixture(t,knobs),session=await env.create();await until(()=>env.workflow.get(session.id).runs[0].status==='failed');const run=env.workflow.get(session.id).runs[0];assert(env.calls.every(item=>item.input.tool!=='video'));assert(['AGENT_DIRECTOR_PLAN_CHANGED','AGENT_INPUT'].includes(run.errorCode));}
});

test('Agent导演稿：同owner、同会话、同run、真实director类型与元数据缺一不可',async t=>{
  for(const changeSource of [task=>{task.agentSessionId='other-session';},task=>{task.agentRunId='other-run';},task=>{task.ownerId='other-owner';},task=>{task.tool='chat';},task=>{delete task.metadata.director;}]){
    const env=fixture(t,{changeSource,exposeForeign:true}),session=await env.create();await until(()=>env.workflow.get(session.id).runs[0].status==='failed');assert.equal(env.workflow.get(session.id).runs[0].errorCode,'AGENT_DIRECTOR_SOURCE_INVALID');assert.equal(env.calls.length,2);
  }
});

test('Agent导演稿：任意chat JSON及metadata不能冒充确认导演稿，也不跨祖先猜稿',async t=>{
  for(const steps of [asset=>[step('chat','text',[asset.id]),step('video','video',[asset.id],['chat'],{modelId:'minimax-h3'})],asset=>[step('director','director',[asset.id]),step('chat','text',[asset.id],['director']),step('video','video',[asset.id],['chat'],{modelId:'minimax-h3'})]]){
    const env=fixture(t,{steps}),session=await env.create();await until(()=>env.workflow.get(session.id).runs[0].status==='succeeded');assert.equal(env.calls.at(-1).input.directorPlan,undefined);assert(env.calls.at(-1).input.prompt.includes('上游步骤结果'));
  }
  assert.throws(()=>validateAgentPlan({summary:'伪造',steps:[{...step('video','video',[]),directorPlan:{scenes:[]}}]}),{code:'AGENT_PLAN_INVALID'});
});

test('Agent导演稿：多份直接依赖在规划校验时拒绝，不猜最近稿或额外调用编导',async t=>{
  const env=fixture(t,{steps:asset=>[step('first','director',[asset.id]),step('second','director',[asset.id]),step('video','video',[asset.id],['first','second'],{modelId:'minimax-h3'})]}),session=await env.create();
  await until(()=>env.workflow.get(session.id).runs[0].status==='failed');assert.equal(env.workflow.get(session.id).runs[0].errorCode,'AGENT_DIRECTOR_AMBIGUOUS');assert.equal(env.calls.length,1);
});

test('Agent导演稿：视频已提交后恢复只查询原task，原稿后续损坏不会重新解析或新增远端请求',async t=>{
  const env=fixture(t,{holdVideo:true}),session=await env.create();await until(()=>env.calls.length===3);const video=env.calls[2].task;
  await env.workflow.cancel(session.id);await env.workflow.close();env.calls[1].task.metadata.director={invalid:'changed after accepted video'};env.calls[1].task.assetIds=[];
  const replacement=env.make({replacement:true});replacement.recover();await replacement.resume(session.id,{runId:session.runs[0].id});await until(()=>replacement.get(session.id).runs[0].status==='succeeded');
  assert.deepEqual(env.resumes,[video.id]);assert.equal(env.calls.length,3);assert.equal(replacement.get(session.id).runs[0].steps[1].taskId,video.id);
});

function generatedDirectorFixture(t,knobs={}){
 const raw={records:new Map(),assets:new Map(),creativeJobs:new Map()},store={maps:raw,records:new OwnedMap(raw.records),assets:new OwnedMap(raw.assets),creativeJobs:new OwnedMap(raw.creativeJobs),async persist(){await state.onPersist?.();}};
 const originals=Array.from({length:4},(_,index)=>({id:crypto.randomUUID(),mime:'image/png',kind:'product',name:'controlled-source-'+index,width:1024,height:1024}));originals.forEach(asset=>store.assets.set(asset.id,asset));
 const ids=originals.slice(0,3).map(asset=>asset.id),calls=[],quotes=[],workflows=[],state={price:2,videoQuotes:0,onPersist:null};
 const steps=[step('analysis','text',ids),step('product_image','image',[ids[0]],['analysis'],{modelId:'toapis-image'}),step('scene_image','image',ids.slice(1),['analysis'],{modelId:'toapis-image'}),step('director','director',ids,['analysis','product_image','scene_image'],{duration:15}),step('video','video',knobs.omitOriginal?ids.slice(1):knobs.addOriginal?[...ids,originals[3].id]:ids,['director'],{modelId:'ycapi-minimax-h3',duration:15,targetDuration:15,resolution:'2k',providerParams:{mode:'reference',duration:'15',resolution:'2k'}})];
 steps.at(-1).assetRoles={[ids[knobs.omitOriginal?1:0]]:'reference'};
 if(knobs.changeDuration)Object.assign(steps.at(-1).settings,{duration:8,targetDuration:8,providerParams:{mode:'reference',duration:'8',resolution:'2k'}});
 const cfg={...config,ycapi:{apiKey:'controlled-ycapi-key',baseUrl:'https://controlled.invalid'}},hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
 const make=({replacement=false}={})=>{
  const workflow=createAgentWorkflow({store,provider:{info:()=>({mode:'live',imageProvider:'toapis'}),image:{},video:{}},config:cfg,pollMs:1,
   getTask:id=>{const task=raw.creativeJobs.get(id);if(!task)throw Object.assign(new Error('not found'),{status:404});return task;},
   async quoteTask(input){
    const request=structuredClone(input);quotes.push(request);
    if(input.tool==='video'){
     state.videoQuotes++;await state.onVideoQuote?.(request);
     if(knobs.failFirstVideoQuote&&state.videoQuotes===1)throw Object.assign(new Error('controlled pre-video interruption'),{code:'AGENT_DIRECTOR_PLAN_CHANGED',status:409});
    }
    const pricing=input.tool==='video'?{currency:'CNY',totalRmb:state.price,reservedRmb:state.price+.1,estimated:false,outputCount:1,outputDurationSeconds:15,totalOutputSeconds:15,policyVersion:'ycapi-cost-plus-v1'}:undefined;
    const quote={enabled:true,chargeable:true,credits:10,availableCredits:100,sufficientBalance:true,components:[{unit:'task',quantity:1,unitPrice:10,credits:10}],fingerprint:hash({request,price:state.price}),...(pricing?{pricing,requiresConfirmation:true}:{})};
    return {input:request,quote};
   },
   async startTask(input,onCreated){
    if(replacement&&['image','director','chat'].includes(input.tool))assert.fail('恢复不得重新规划、生图或编导');
    const planner=calls.length===0,task={id:crypto.randomUUID(),tool:input.tool,mode:'live',status:'succeeded',progress:100,stage:'controlled-only',assetIds:[...input.assetIds],settings:{...input.settings},assetRoles:{...input.assetRoles},outputs:[]};
    if(planner)task.text=JSON.stringify({summary:'先生成两图，再完整编导并按稿生成15秒视频',steps});
    else if(input.tool==='image'){
     const asset={id:crypto.randomUUID(),taskId:task.id,mime:'image/png',kind:'product',name:'controlled-output',outputRole:'final',width:1024,height:1024};store.assets.set(asset.id,asset);task.outputs=[asset];task.metadata={finalOutputId:asset.id};
    }else if(input.tool==='director'){
     const plan=director(input.assetIds[0],15);plan.subjects[0].assetIds=[...input.assetIds];for(const scene of plan.scenes)scene.assetIds=[...input.assetIds];task.metadata={director:validateVideoDirectorPlan(plan,{assets:input.assetIds.map(id=>store.assets.get(id)),duration:15})};task.text=JSON.stringify(task.metadata.director);
    }else if(input.tool==='video')task.outputs=[];
    else task.text='controlled analysis';
    calls.push({input:structuredClone(input),task});store.creativeJobs.set(task.id,task);onCreated(task);
    if(input.tool==='director')knobs.changeSource?.({task,store,raw,calls,originals});
    return task;
   },async cancelTask(){assert.fail('No automatic cancel expected');},async resumeTask(){assert.fail('No submitted media recovery expected');},
  });workflows.push(workflow);return workflow;
 };
 const workflow=make();t.after(async()=>{for(const item of workflows)await item.close();});
 const create=()=>workflow.create({prompt:'按完整导演稿生成15秒视频',assetIds:(knobs.addOriginal?originals:originals.slice(0,3)).map(asset=>asset.id),approvalMode:'auto'});
 const approve=(session,api=workflow)=>{const run=session.runs[0],pending=run.pendingToolApproval;return api.approve(session.id,{runId:run.id,stage:'tool',stepId:pending.stepId,quoteFingerprint:pending.quoteFingerprint});};
 const advance=async(id,api=workflow)=>{for(let i=0;i<400;i++){const session=api.get(id),run=session.runs[0];if(['failed','succeeded'].includes(run.status)||run.pendingToolApproval?.tool==='video')return session;if(run.status==='awaiting_tool_approval')await approve(session,api);await delay(2);}assert.fail('Controlled generated-director chain timed out');};
 return{store,raw,originals,ids,calls,quotes,state,workflow,create,approve,advance,make};
}

test('Agent导演图链：原3图与已生成2图完整进入H3报价和审批，计划原声明及原稿不被改写',async t=>{
 const env=generatedDirectorFixture(t,{changeSource:({task})=>{task.assetRoles[task.assetIds.at(-1)]='background';}}),session=await env.create(),pending=await env.advance(session.id);
 assert.equal(pending.runs[0].status,'awaiting_tool_approval');assert.equal(pending.runs[0].pendingToolApproval.referenceCount,5);assert.equal(env.calls.filter(call=>call.input.tool==='video').length,0);
 const source=env.calls.find(call=>call.input.tool==='director'),before=structuredClone(source.task.metadata.director),request=env.quotes.find(input=>input.tool==='video');
 assert.deepEqual(request.assetIds,source.input.assetIds);assert.equal(request.assetIds.length,5);assert.equal(request.assetRoles[env.ids[0]],'reference');assert.equal(request.assetRoles[source.task.assetIds.at(-1)],'background');assert.equal(request.settings.targetDuration,15);
 await env.approve(pending);await until(()=>env.workflow.get(session.id).runs[0].status==='succeeded');
 const sent=env.calls.find(call=>call.input.tool==='video').input;assert.deepEqual(sent.assetIds,source.input.assetIds);assert.deepEqual(sent.directorPlan,before);assert.deepEqual(source.task.metadata.director,before);
 assert.deepEqual(env.raw.records.get(session.id).data.runs[0].steps.at(-1).assetIds,env.ids);
});

test('Agent导演图链：不自动补漏选原图、新图或不同时长，已确认原素材边界保持',async t=>{
 for(const knobs of [{omitOriginal:true},{addOriginal:true},{changeDuration:true}]){
  const env=generatedDirectorFixture(t,knobs),session=await env.create(),ended=await env.advance(session.id);
  assert.equal(ended.runs[0].status,'failed');assert.equal(ended.runs[0].errorCode,'AGENT_DIRECTOR_PLAN_CHANGED');assert.equal(env.calls.filter(call=>call.input.tool==='video').length,0);
 }
});

test('Agent导演图链：只继承同属同会话同run最终产物，来源漂移在报价/派发前拒绝',async t=>{
 const mutations=[
  ({calls})=>{calls.find(call=>call.input.tool==='image').task.ownerId='foreign';},
  ({calls})=>{calls.find(call=>call.input.tool==='image').task.agentSessionId='foreign';},
  ({calls})=>{calls.find(call=>call.input.tool==='image').task.agentRunId='foreign';},
  ({calls})=>{calls.find(call=>call.input.tool==='image').task.status='failed';},
  ({store,calls})=>{store.assets.get(calls.find(call=>call.input.tool==='image').task.outputs[0].id).archived=true;},
  ({store,calls})=>{store.assets.get(calls.find(call=>call.input.tool==='image').task.outputs[0].id).taskId=crypto.randomUUID();},
  ({store,calls})=>{store.assets.get(calls.find(call=>call.input.tool==='image').task.outputs[0].id).outputRole='segment';},
  ({task,originals})=>{task.assetIds.push(originals[3].id);task.metadata.director.subjects[0].assetIds.push(originals[3].id);task.metadata.director.scenes[0].assetIds.push(originals[3].id);},
 ];
 for(const changeSource of mutations){const env=generatedDirectorFixture(t,{changeSource}),session=await env.create(),ended=await env.advance(session.id);assert.equal(ended.runs[0].status,'failed');assert.equal(env.quotes.filter(input=>input.tool==='video').length,0);assert.equal(env.calls.filter(call=>call.input.tool==='video').length,0);}
});

test('Agent导演图链：核价等待及最终submitting保存期间来源改变，零视频并清理未提交标记',async t=>{
 for(const phase of ['quote','persist']){
  const env=generatedDirectorFixture(t),session=await env.create();
  if(phase==='quote')env.state.onVideoQuote=()=>{env.calls.find(call=>call.input.tool==='director').task.metadata.director.summary='changed while awaiting quote';};
  else env.state.onPersist=()=>{const run=env.raw.records.get(session.id)?.data.runs[0];if(run?.submitting==='video')env.calls.find(call=>call.input.tool==='director').task.metadata.director.summary='changed while awaiting persist';};
  let ended=await env.advance(session.id);if(phase==='persist'){await env.approve(ended);await until(()=>env.workflow.get(session.id).runs[0].status==='failed');ended=env.workflow.get(session.id);}
  assert.equal(ended.runs[0].status,'failed');assert.equal(ended.runs[0].errorCode,'AGENT_DIRECTOR_SOURCE_CHANGED');assert.equal(env.calls.filter(call=>call.input.tool==='video').length,0);assert.equal(env.raw.records.get(session.id).data.runs[0].submitting,undefined);
 }
});

test('Agent导演图链：重启恢复复用已完成两图及导演，未提交视频重新报价并逐项审批',async t=>{
 const env=generatedDirectorFixture(t,{failFirstVideoQuote:true}),session=await env.create(),ended=await env.advance(session.id);assert.equal(ended.runs[0].status,'failed');
 const sourceTaskIds=env.calls.map(call=>call.task.id),replacement=env.make({replacement:true});await env.workflow.close();replacement.recover();assert.equal(env.calls.filter(call=>call.input.tool==='video').length,0);
 await assert.rejects(replacement.resume(session.id,{runId:session.runs[0].id}),{code:'NEW_SUBMISSIONS_REQUIRED'});
 await replacement.resume(session.id,{runId:session.runs[0].id,allowNewSubmissions:true});const pending=await env.advance(session.id,replacement);
 assert.equal(pending.runs[0].pendingToolApproval.referenceCount,5);assert.equal(env.calls.length,sourceTaskIds.length);assert.equal(env.calls.filter(call=>call.input.tool==='video').length,0);
 await env.approve(pending,replacement);await until(()=>replacement.get(session.id).runs[0].status==='succeeded');assert.deepEqual(env.calls.slice(0,sourceTaskIds.length).map(call=>call.task.id),sourceTaskIds);assert.equal(env.calls.filter(call=>call.input.tool==='video').length,1);
});

test('Agent导演图链：报价必须保留完整素材顺序、导演稿、用途和成片时长',async t=>{
 const mutations=[request=>request.assetIds.pop(),request=>request.assetIds.reverse(),request=>{delete request.directorPlan;},request=>{request.directorPlan.summary='changed quote plan';},request=>{request.settings.targetDuration=8;},request=>{request.assetRoles[request.assetIds[0]]='background';}];
 for(const change of mutations){const env=generatedDirectorFixture(t),session=await env.create();env.state.onVideoQuote=change;const ended=await env.advance(session.id);assert.equal(ended.runs[0].status,'failed');assert.equal(ended.runs[0].errorCode,'AGENT_TOOL_QUOTE_UNAVAILABLE');assert.equal(env.calls.filter(call=>call.input.tool==='video').length,0);}
});

test('Agent导演图链：完整5图重报价涨价后必须再次人工确认，不先提交视频',async t=>{
 const env=generatedDirectorFixture(t),session=await env.create(),first=await env.advance(session.id),fingerprint=first.runs[0].pendingToolApproval.quoteFingerprint;env.state.price=3;
 await assert.rejects(env.approve(first),{code:'AGENT_TOOL_QUOTE_CHANGED'});const pending=env.workflow.get(session.id);assert.equal(pending.runs[0].pendingToolApproval.referenceCount,5);assert.equal(pending.runs[0].pendingToolApproval.quote.pricing.totalRmb,3);assert.notEqual(pending.runs[0].pendingToolApproval.quoteFingerprint,fingerprint);assert.equal(env.calls.filter(call=>call.input.tool==='video').length,0);
 await env.approve(pending);await until(()=>env.workflow.get(session.id).runs[0].status==='succeeded');assert.equal(env.calls.filter(call=>call.input.tool==='video').length,1);
});
