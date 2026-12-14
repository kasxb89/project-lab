import test from 'node:test';
import assert from 'node:assert/strict';
import { createYcapiCatalog } from './ycapi-catalog.mjs';
import { createAgentWorkflow, validateAgentPlan } from './agent-workflow.mjs';
import { OwnedMap } from './tenant-context.mjs';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { buildYcapiParams, validateYcapiSettings, ycapiMaterialRequirements } from '../shared/ycapi-parameters.mjs';
import { applyAgentPreferencesToPlan, validateAgentPreferences } from '../shared/agent-preferences.mjs';
import { canvasTaskInput, canvasStoryModel, nodeInputs, nodeNeedsExecution, selectCanvasModel, validateCanvasGeneration } from '../shared/canvas-workflow.mjs';
import { normalizeModelParameterSettings } from '../shared/model-parameter-settings.mjs';
import { createCreativeTools } from './creative-tools.mjs';
const catalog=createYcapiCatalog({config:{ycapi:{apiKey:'offline-fixture'}}}),models=[...catalog.list().images,...catalog.list().videos];
const plan=(tool,settings={},extra={})=>({summary:'使用所选模型',steps:[{id:'generate',title:'创作',tool,prompt:'白色陶瓷杯，柔和光线',assetIds:[],dependsOn:[],settings,...extra}]});
const image=(id)=>({id,name:id+'.jpg',mime:'image/jpeg',size:1024,width:1024,height:1024,url:'/image.jpg'});
test('Agent accepts each of 62 model schemas, native count and enum values without a shared minimum duration',()=>{
  for(const model of models){
    const params={};if(model.paramSchema.count)params.count=2;
    const result=validateAgentPlan(plan(model.kind,{modelId:model.id,providerParams:params}),[],models).steps[0];
    assert.equal(result.settings.modelId,model.id);if(model.paramSchema.count)assert.equal(result.settings.count,2);
    assert.equal(result.settings.mode,undefined,'mode is kept only in providerParams, not an unrecognized plan field');
    assert.throws(()=>validateAgentPlan(plan(model.kind,{modelId:model.id,providerParams:{baseUrl:'https://bad.test'}}),[],models));
  }
  const short=models.find(model=>model.kind==='video'&&model.capabilities.durations.some(value=>value<4));
  assert.ok(short);const duration=short.capabilities.durations.find(value=>value<4);
  assert.doesNotThrow(()=>validateAgentPlan(plan('video',{modelId:short.id,duration}),[],models));
});
test('H3 Agent preserves director target separately from each upstream segment',()=>{
  const input=plan('video',{modelId:'ycapi-minimax-h3',targetDuration:240,duration:15,providerParams:{mode:'text-to-video',duration:'15'}});
  const step=validateAgentPlan(input,[],models).steps[0];assert.equal(step.settings.targetDuration,240);assert.equal(step.settings.duration,15);assert.equal(step.settings.providerParams.duration,'15');
  assert.throws(()=>validateAgentPlan(plan('video',{modelId:'ycapi-wan-3-0',targetDuration:240}),[],models));
});
test('native preferences preserve exact pixel size/quality/count, explicit native choices win and H3 does not lock an absent mode',()=>{
  const preference={image:{modelIds:['ycapi-gpt-image-2-c'],imageResolution:'1792x1024',quality:'high',count:2}};
  const result=applyAgentPreferencesToPlan(plan('image'),preference,models).steps[0].settings;
  assert.equal(result.providerParams.size,'1792x1024');assert.equal(result.providerParams.count,2);
  const overridden=applyAgentPreferencesToPlan(plan('image',{providerParams:{size:'1024x1792',quality:'low',count:3}}),preference,models).steps[0].settings;
  assert.equal(overridden.providerParams.size,'1024x1792');assert.equal(overridden.providerParams.quality,'low');assert.equal(overridden.providerParams.count,3);
  const h3=applyAgentPreferencesToPlan(plan('video'),{video:{modelIds:['ycapi-minimax-h3'],duration:240}},models);
  assert.equal(h3.steps[0].settings.targetDuration,240);assert.equal(h3.steps[0].settings.duration,15);assert.equal(h3.steps[0].settings.providerParams.mode,undefined);
  assert.equal(validateAgentPlan(h3,[],models).steps[0].settings.providerParams.mode,'text-to-video');
  assert.doesNotThrow(()=>validateAgentPreferences({video:{duration:3}}));
  assert.throws(()=>applyAgentPreferencesToPlan(plan('video'),{video:{modelIds:['ycapi-minimax-h3'],duration:3}},models));
});
test('Canvas model switch preserves long H3 target, native counts and URL tool source requirements',()=>{
  const h3=catalog.get('ycapi-minimax-h3');const selected=selectCanvasModel({id:'n',type:'video',prompt:'白色杯子',settings:{duration:240}},h3);
  assert.equal(selected.settings.targetDuration,240);assert.equal(selected.settings.duration,15);
  const tool=catalog.get('ycapi-aliyun-image-superres'),asset=image('source');
  const node={id:'n',type:'image',assetIds:[asset.id],prompt:'',settings:normalizeModelParameterSettings({},tool)};
  assert.equal(nodeNeedsExecution(node,[asset]),true,'an explicit model makes a no-prompt source upload a generation operation');
  assert.equal(nodeNeedsExecution({...node,settings:{}},[asset]),false,'an ordinary uploaded source remains a source');
  const request=canvasTaskInput(node,[node],[asset],tool);assert.equal(request.tool,'image');assert.deepEqual(request.assetIds,[asset.id]);assert.equal(request.settings.providerParams.upscale_factor,2);
  assert.throws(()=>validateCanvasGeneration({...node,assetIds:[]},tool,[]));
  const avatar=catalog.get('ycapi-kling-avatar');assert.equal(nodeNeedsExecution({type:'video',settings:{modelId:avatar.id},assetIds:['portrait','voice']},[image('portrait'),{id:'voice',mime:'audio/wav'}]),true);
});
test('Canvas accepts the actual 50-reference Seedance 2.5 schema without a hard 40-reference cap',()=>{
  const model=catalog.get('ycapi-seedance-2-5'),assets=[...Array.from({length:30},(_,i)=>image('i'+i)),...Array.from({length:10},(_,i)=>({id:'v'+i,name:'v.mp4',mime:'video/mp4',size:1024,width:1024,height:1024,duration:2,fps:24})),...Array.from({length:10},(_,i)=>({id:'a'+i,name:'a.wav',mime:'audio/wav',size:1024,duration:2}))];
  const settings=normalizeModelParameterSettings({providerParams:{mode:'reference'}},model);
  assert.doesNotThrow(()=>validateCanvasGeneration({type:'video',prompt:'参考这些素材',settings},model,assets));
  assert.throws(()=>validateCanvasGeneration({type:'video',prompt:'参考这些素材',settings},model,[...assets,image('extra')]));
});
test('H3 explicit native duration cannot be silently rewritten into another generation or target',()=>{
 for(const settings of [{providerParams:{duration:'99'}},{duration:8,providerParams:{duration:'5'}},{targetDuration:240,providerParams:{duration:'4'}},{targetDuration:8,duration:5}]){
  assert.throws(()=>validateAgentPlan(plan('video',{modelId:'ycapi-minimax-h3',...settings}),[],models),/duration|单次|时长/);
  assert.throws(()=>applyAgentPreferencesToPlan(plan('video'),{video:{modelIds:['ycapi-minimax-h3'],...settings}},models),/参数|单次|时长/);
 }
});
test('native preference profiles are scoped to one model and never carried into an explicit different route',()=>{
 const pref={image:{modelIds:['ycapi-gpt-image-2'],providerParams:{mode:'image-edit',resolution:'4K',quality:'high',count:3},imageResolution:'4K',quality:'high',count:3}};
 const output=applyAgentPreferencesToPlan(plan('image',{modelId:'ycapi-flux-2',providerParams:{mode:'text-to-image',size:'16:9'}}),pref,models).steps[0].settings;
 assert.equal(output.modelId,'ycapi-flux-2');assert.equal(output.providerParams.size,'16:9');assert.equal(output.providerParams.mode,'text-to-image');assert.equal(output.count,1);assert.equal(output.providerParams.quality,undefined);
 assert.throws(()=>validateAgentPreferences({image:{modelIds:['ycapi-flux-2','ycapi-gpt-image-2'],providerParams:{mode:'image-edit'}}}),/一个明确模型/);
});
test('Canvas uses exact short/long story durations and filters only dependency intermediate outputs',()=>{
 const short=catalog.get('ycapi-grok-imagine-video');
 const duration=short.capabilities.durations.find(value=>value<4);assert.ok(duration);
 assert.equal(canvasStoryModel(duration,{images:[],videos:[catalog.get('ycapi-minimax-h3'),short]}).id,short.id);
 assert.equal(canvasStoryModel(239,{images:[],videos:[short,catalog.get('ycapi-minimax-h3')]}).id,'ycapi-minimax-h3');
 assert.throws(()=>canvasStoryModel(3,{images:[],videos:[catalog.get('ycapi-minimax-h3')]}),/未将原分镜改成其他时长/);
 assert.throws(()=>canvasStoryModel(4.5,{images:[],videos:[short]}),/未改写原分镜时长/);
 const assets=[{id:'segment',mime:'video/mp4',outputRole:'segment'},{id:'frame',mime:'image/jpeg',outputRole:'last-frame'},{id:'final',mime:'video/mp4',outputRole:'final'}];
 const parent={id:'p',title:'H3',assetIds:[],outputIds:['segment','frame','final'],dependencies:[]},consumer={id:'c',assetIds:[],dependencies:['p']};
 assert.deepEqual(nodeInputs(consumer,[parent,consumer],assets).assetIds,['final']);
 assert.deepEqual(nodeInputs({...consumer,assetIds:['segment']},[parent,consumer],assets).assetIds,['segment','final'],'an explicitly selected local clip remains explicit input');
});

test('all 62 native settings survive Agent planning, controlled quote preparation, approval and submitted task args unchanged',async()=>{
 const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
 const wait=async(workflow,id,status)=>{for(let i=0;i<120;i++){const session=workflow.get(id),run=session.runs[0];if(run.status===status)return session;if(run.status==='failed')assert.fail(run.error);await delay(1);}assert.fail('受控 Agent 未完成');};
 for(const model of models){
  const canonical=validateYcapiSettings({prompt:'白色陶瓷杯'},model,{requireAssets:false}),requirements=ycapiMaterialRequirements(model,canonical);
  const assets=Object.entries(requirements).flatMap(([name,field])=>Array.from({length:field.minItems},()=>({id:crypto.randomUUID(),name:name+'.fixture',mime:field.type==='image'?'image/jpeg':field.type==='video'?'video/mp4':'audio/wav',kind:'reference',size:1024,width:1024,height:1024,duration:Math.max(4,field.min_duration_sec||0),fps:24})));
  if(canonical.providerParams.mode==='reference'&&!assets.length)assets.push({...image(crypto.randomUUID()),kind:'reference'});
  const settings={...canonical,modelId:model.id};delete settings.prompt;delete settings.mode;if(model.paramSchema.count){settings.count=2;settings.providerParams.count=2;}
  const raw={records:new Map(),assets:new Map(),creativeJobs:new Map()},store={maps:raw,records:new OwnedMap(raw.records),assets:new OwnedMap(raw.assets),creativeJobs:new OwnedMap(raw.creativeJobs),async persist(){}};
  assets.forEach(asset=>store.assets.set(asset.id,asset));const quoted=[],submitted=[];
  const workflow=createAgentWorkflow({store,config:{textKey:'controlled-no-network',ycapi:{apiKey:'controlled-no-network'}},provider:{info:()=>({mode:'live'}),image:{},video:{}},pollMs:1,getTask:id=>store.creativeJobs.get(id),
   quoteTask:async request=>{const normalized=validateYcapiSettings({...request.settings,prompt:request.prompt},model,{assets:request.assetIds.map(id=>store.assets.get(id))});delete normalized.prompt;delete normalized.mode;const input={...request,settings:normalized};quoted.push(structuredClone(input));return {input,quote:{enabled:false,chargeable:false,credits:0,availableCredits:0,sufficientBalance:true,requiresConfirmation:true,components:[],fingerprint:digest(input),pricing:{currency:'CNY',totalRmb:0.5,reservedRmb:0.5,estimated:false,outputCount:settings.count||1,...(model.kind==='video'?{outputDurationSeconds:normalized.targetDuration??normalized.duration??assets.find(asset=>asset.mime.startsWith('video/')||asset.mime.startsWith('audio/'))?.duration??4,totalOutputSeconds:(normalized.targetDuration??normalized.duration??assets.find(asset=>asset.mime.startsWith('video/')||asset.mime.startsWith('audio/'))?.duration??4)*(settings.count||1)}:{}),policyVersion:'ycapi-cost-plus-v1'}}};},
   startTask:async(request,onCreated)=>{const planning=request.tool==='chat'&&request.prompt.startsWith('你是创作工作流规划器。');const task={id:crypto.randomUUID(),tool:request.tool,status:'succeeded',mode:'live',outputs:[],progress:100,stage:'受控提交',...(planning?{text:JSON.stringify(plan(model.kind,settings,{assetIds:assets.map(asset=>asset.id)}))}:{})};if(!planning)submitted.push(structuredClone(request));store.creativeJobs.set(task.id,task);onCreated(task);return task;}});
  try{const session=await workflow.create({prompt:'使用'+model.id+'进行创作',assetIds:assets.map(asset=>asset.id),approvalMode:'auto'}),pending=await wait(workflow,session.id,'awaiting_tool_approval'),approval=pending.runs[0].pendingToolApproval;await workflow.approve(session.id,{runId:pending.runs[0].id,stage:'tool',stepId:approval.stepId,quoteFingerprint:approval.quoteFingerprint});await wait(workflow,session.id,'succeeded');assert.equal(submitted.length,1,model.id);const {quoteFingerprint,...actual}=submitted[0];assert.equal(quoteFingerprint,digest(quoted.at(-1)),model.id);assert.deepEqual(actual,quoted.at(-1),model.id);assert.equal(actual.settings.providerParams.mode,settings.providerParams.mode,model.id);}finally{await workflow.close();}
 }
});
test('Agent dependencies use only bound final media in source order; text sidecars and foreign-run outputs do not propagate',async()=>{
 for(const foreign of [false,true]){
  const raw={records:new Map(),assets:new Map(),creativeJobs:new Map()},store={maps:raw,records:new OwnedMap(raw.records),assets:new OwnedMap(raw.assets),creativeJobs:new OwnedMap(raw.creativeJobs),async persist(){}},calls=[];let finalId;
  const steps=[{id:'source',title:'完整视频',tool:'video',prompt:'生成完整视频',assetIds:[],dependsOn:[],settings:{modelId:'minimax-h3',resolution:'480p',duration:4}},{id:'explain',title:'分析',tool:'text',prompt:'分析视频',assetIds:[],dependsOn:['source'],settings:{}},{id:'next',title:'后续视频',tool:'video',prompt:'参考完整成片',assetIds:[],dependsOn:['source','explain'],settings:{modelId:'minimax-h3',resolution:'480p',duration:4}}];
  const workflow=createAgentWorkflow({store,config:{textKey:'controlled-no-network',videoKey:'controlled-no-network'},provider:{info:()=>({mode:'live'}),image:{},video:{}},pollMs:1,getTask:id=>store.creativeJobs.get(id),startTask:async(input,onCreated)=>{
   const planner=input.prompt.startsWith('你是创作工作流规划器。'),task={id:crypto.randomUUID(),tool:input.tool,status:'succeeded',mode:'live',outputs:[],progress:100,stage:'受控提交'};
   if(planner)task.text=JSON.stringify({summary:'有序引用完整视频',steps});else if(input.tool==='video'&&!finalId){for(const role of ['segment','last-frame','final']){const asset={id:crypto.randomUUID(),taskId:task.id,name:role,mime:role==='last-frame'?'image/png':'video/mp4',outputRole:role};store.assets.set(asset.id,asset);task.outputs.push(asset);}finalId=task.outputs[2].id;task.metadata={finalOutputId:finalId};}else if(input.tool==='chat'){task.text='仅作为解释文字';const sidecar={id:crypto.randomUUID(),taskId:task.id,name:'文字附带文件.png',mime:'image/png'};store.assets.set(sidecar.id,sidecar);task.outputs=[sidecar];}
   store.creativeJobs.set(task.id,task);onCreated(task);if(foreign&&task.metadata?.finalOutputId)task.agentRunId='another-run';calls.push({input:structuredClone(input),task});return task;
  }});
  try{const session=await workflow.create({prompt:'生成视频后分析并引用成片',approvalMode:'auto'});let run;for(let i=0;i<200;i++){run=workflow.get(session.id).runs[0];if(['succeeded','failed'].includes(run.status))break;await delay(1);}if(foreign){assert.equal(run.status,'failed');assert.equal(run.errorCode,'AGENT_DEPENDENCY_CHANGED');assert.equal(calls.length,2);}else{assert.equal(run.status,'succeeded',run.error);assert.deepEqual(calls.filter(call=>!call.input.prompt.startsWith('你是创作工作流规划器。')).slice(1).map(call=>call.input.assetIds),[[finalId],[finalId]]);}}finally{await workflow.close();}
 }
});
test('actual Creative parse allows empty-prompt MJ fusion and validates H3 director projects per request without any upstream calls',()=>{
 const assets=Array.from({length:12},()=>({...image(crypto.randomUUID()),kind:'reference'})),store={assets:new Map(assets.map(asset=>[asset.id,asset])),async persist(){}};
 const tools=createCreativeTools({store,dataDir:'/unused-controlled-directory',config:{ycapi:{apiKey:'controlled-no-network'}},provider:{info:()=>({mode:'live'}),image:{},video:{}},fetchImpl:()=>assert.fail('parse must not upload, estimate or generate')});
 const mj={tool:'image',prompt:'',assetIds:assets.slice(0,2).map(asset=>asset.id),settings:{modelId:'ycapi-mj_imagine',providerParams:{mode:'multi-reference'}}};
 assert.equal(tools.validate(mj).prompt,'');assert.throws(()=>tools.validate({...mj,assetIds:[assets[0].id]}),/2–4/);assert.throws(()=>tools.validate({...mj,settings:{modelId:'ycapi-mj_imagine',providerParams:{mode:'text-to-image'}}}),/提示词/);
 assert.equal(validateAgentPlan(plan('image',mj.settings,{prompt:'',assetIds:mj.assetIds}),mj.assetIds,models).steps[0].prompt,'');
 const directorPlan={title:'十二镜',summary:'每个镜头使用各自图片',audioAssetIds:[],subjects:[],scenes:assets.map((asset,index)=>({start:index*15,end:(index+1)*15,title:'镜头'+index,description:'展示本镜素材',prompt:'保持本镜主体',dialogue:'',camera:'中景',assetIds:[asset.id],subjectIds:[]}))};
 const input={tool:'video',prompt:'按确认稿生成',assetIds:assets.map(asset=>asset.id),settings:{modelId:'ycapi-minimax-h3',targetDuration:180,duration:15,providerParams:{mode:'reference',duration:'15',resolution:'2k',count:1}},directorPlan};
 const checked=tools.validate(input);assert.equal(checked.assetIds.length,12);assert.equal(checked.settings.targetDuration,180);assert.equal(checked.directorPlan.scenes.length,12);
 const excessive=structuredClone(input);excessive.directorPlan.scenes[0].assetIds=assets.slice(0,10).map(asset=>asset.id);assert.throws(()=>tools.validate(excessive),/9|素材/);
});

function mjAgentFixture(t,{hold=false,dropQuotedRoles=false}={}){
 const raw={records:new Map(),assets:new Map(),creativeJobs:new Map()},store={maps:raw,records:new OwnedMap(raw.records),assets:new OwnedMap(raw.assets),creativeJobs:new OwnedMap(raw.creativeJobs),async persist(){}};
 const assets=Array.from({length:6},()=>({...image(crypto.randomUUID()),kind:'reference'}));assets.forEach(asset=>store.assets.set(asset.id,asset));
 const assetRoles={[assets[4].id]:'character-reference',[assets[5].id]:'style-reference'},settings={modelId:'ycapi-mj_imagine',providerParams:{mode:'text-to-image',version:'6',count:1}};
 const requestPlan=plan('image',settings,{assetIds:assets.map(asset=>asset.id),assetRoles}),starts=[],quotes=[],resumes=[],instances=[];
 const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
 const native=input=>buildYcapiParams({model:catalog.get('ycapi-mj_imagine'),settings:input.settings,prompt:input.prompt,assets:input.assetIds.map(id=>store.assets.get(id)),assetRoles:input.assetRoles,referenceUrls:Object.fromEntries(assets.map(asset=>[asset.id,'https://owned-fixture.invalid/'+asset.id+'.jpg']))});
 const make=(replacement=false)=>{
  const workflow=createAgentWorkflow({store,config:{textKey:'controlled-no-network',ycapi:{apiKey:'controlled-no-network'}},provider:{info:()=>({mode:'live'}),image:{},video:{}},pollMs:1,getTask:id=>store.creativeJobs.get(id),
   quoteTask:async request=>{if(replacement)assert.fail('query-only restore must not quote');const normalized=validateYcapiSettings({...request.settings,prompt:request.prompt},catalog.get('ycapi-mj_imagine'),{assets:request.assetIds.map(id=>store.assets.get(id)),assetRoles:request.assetRoles});delete normalized.prompt;delete normalized.mode;const input={...request,settings:normalized};quotes.push({input:structuredClone(input),native:native(input)});const quoted=dropQuotedRoles?{...input,assetRoles:undefined}:input;return{input:quoted,quote:{enabled:false,chargeable:false,credits:0,availableCredits:0,sufficientBalance:true,components:[],requiresConfirmation:true,fingerprint:hash(quoted),pricing:{currency:'CNY',totalRmb:.33,reservedRmb:.33,estimated:false,outputCount:1,policyVersion:'ycapi-cost-plus-v1'}}};},
   startTask:async(input,onCreated)=>{if(replacement)assert.fail('query-only restore must not submit');const planning=input.tool==='chat',task={id:crypto.randomUUID(),tool:input.tool,mode:'live',status:!planning&&hold?'running':'succeeded',outputs:[],progress:100,stage:'受控提交',...(planning?{text:JSON.stringify(requestPlan)}:{})};starts.push({input:structuredClone(input),task,...(!planning?{native:native(input)}:{})});store.creativeJobs.set(task.id,task);onCreated(task);return task;},
   cancelTask:async id=>{const task=store.creativeJobs.get(id);task.status='cancelled';task.recovery={available:true,requiresNewSubmissions:false};return task;},resumeTask:async(id,allow)=>{resumes.push({id,allow});const task=store.creativeJobs.get(id);task.status='succeeded';return task;}});
  instances.push(workflow);return workflow;
 };
 const workflow=make();t.after(async()=>{for(const instance of instances)await instance.close();});
 const wait=async(status,sessionId)=>{for(let i=0;i<180;i++){const result=workflow.get(sessionId),run=result.runs[0];if(run.status===status)return result;if(run.status==='failed'&&status!=='failed')assert.fail(run.error);await delay(1);}assert.fail('MJ Agent fixture timeout');};
 const create=()=>workflow.create({prompt:'MJ v6，四张普通参考图，加角色参考和风格参考',assetIds:assets.map(asset=>asset.id),approvalMode:'auto'});
 const approve=(session,api=workflow)=>{const run=session.runs[0],pending=run.pendingToolApproval;return api.approve(session.id,{runId:run.id,stage:'tool',stepId:pending.stepId,quoteFingerprint:pending.quoteFingerprint});};
 return{store,assets,assetRoles,settings,requestPlan,starts,quotes,resumes,workflow,make,wait,create,approve};
}
test('Agent MJ accepts four ordinary images plus owned cref/sref, preserving roles, image order and quote-to-submit params',async t=>{
 const f=mjAgentFixture(t),session=await f.create(),pending=await f.wait('awaiting_tool_approval',session.id);
 assert.equal(pending.runs[0].pendingToolApproval.referenceCount,6);assert.deepEqual(pending.runs[0].pendingToolApproval.assetRoles,f.assetRoles);assert.equal(f.starts.length,1);
 const native=f.quotes.at(-1).native;assert.equal(native.images.length,4);assert.deepEqual(native.images,f.assets.slice(0,4).map(asset=>'https://owned-fixture.invalid/'+asset.id+'.jpg'));assert.equal(native.cref,'https://owned-fixture.invalid/'+f.assets[4].id+'.jpg');assert.equal(native.sref,'https://owned-fixture.invalid/'+f.assets[5].id+'.jpg');
 await f.approve(pending);await f.wait('succeeded',session.id);assert.equal(f.starts.length,2);assert.deepEqual(f.starts[1].native,f.quotes.at(-1).native);assert.deepEqual(f.starts[1].input.assetRoles,f.assetRoles);
});
test('MJ material role changes require a fresh approval even when CNY price and reference count stay equal',async t=>{
 const f=mjAgentFixture(t),session=await f.create(),pending=await f.wait('awaiting_tool_approval',session.id),original=pending.runs[0].pendingToolApproval;
 const internal=f.store.records.get(session.id).data.runs[0];internal.steps[0].assetRoles={[f.assets[4].id]:'style-reference',[f.assets[5].id]:'character-reference'};
 await assert.rejects(f.approve(pending),{code:'AGENT_TOOL_QUOTE_CHANGED',status:409});assert.equal(f.starts.length,1);
 const changed=f.workflow.get(session.id);assert.notEqual(changed.runs[0].pendingToolApproval.quoteFingerprint,original.quoteFingerprint);assert.equal(changed.runs[0].pendingToolApproval.quote.pricing.totalRmb,original.quote.pricing.totalRmb);
 await f.approve(changed);await f.wait('succeeded',session.id);assert.equal(f.starts[1].native.cref,'https://owned-fixture.invalid/'+f.assets[5].id+'.jpg');assert.equal(f.starts[1].native.sref,'https://owned-fixture.invalid/'+f.assets[4].id+'.jpg');
});
test('Agent plan rejects raw URLs, unsupported roles/modes/versions and non-image MJ reference bindings',()=>{
 const images=Array.from({length:6},()=>image(crypto.randomUUID())),ids=images.map(asset=>asset.id),settings={modelId:'ycapi-mj_imagine',providerParams:{mode:'text-to-image',version:'6'}};
 const valid=roles=>plan('image',settings,{assetIds:ids,assetRoles:roles});const options={assets:images};
 assert.equal(validateAgentPlan(valid({[ids[4]]:'character-reference',[ids[5]]:'style-reference'}),ids,models,[],options).steps[0].assetRoles[ids[4]],'character-reference');
 for(const invalid of [null,{['https://bad.invalid/photo.png']:'style-reference'},{[crypto.randomUUID()]:'style-reference'},{[ids[0]]:'cref'},{[ids[0]]:'character-reference',[ids[1]]:'character-reference'}])assert.throws(()=>validateAgentPlan(valid(invalid),ids,models,[],options));
 assert.throws(()=>validateAgentPlan(valid({[ids[0]]:'character-reference'}),ids,models,[],{assets:[{...images[0],mime:'video/mp4'}]}),/图片/);
 for(const params of [{mode:'text-to-image',version:'7'},{mode:'multi-reference',version:'6'}])assert.throws(()=>validateAgentPlan({...valid({[ids[0]]:'character-reference'}),steps:[{...valid({[ids[0]]:'character-reference'}).steps[0],settings:{modelId:'ycapi-mj_imagine',providerParams:params}}]},ids,models,[],options));
});
test('a quote cannot discard explicit MJ asset roles, and foreign/archived bindings never reach submission',async t=>{
 const dropped=mjAgentFixture(t,{dropQuotedRoles:true}),session=await dropped.create(),failed=await dropped.wait('failed',session.id);assert.equal(failed.runs[0].errorCode,'AGENT_TOOL_QUOTE_UNAVAILABLE');assert.equal(dropped.starts.length,1);
 for(const change of [asset=>{asset.ownerId='foreign';},asset=>{asset.archived=true;}]){const f=mjAgentFixture(t),s=await f.create(),pending=await f.wait('awaiting_tool_approval',s.id);change(f.store.assets.get(f.assets[4].id));await assert.rejects(f.approve(pending));assert.equal(f.starts.length,1);}
});
test('accepted MJ task query-only recovery keeps its original role/quote snapshot and never re-quotes or re-submits',async t=>{
 const f=mjAgentFixture(t,{hold:true}),session=await f.create(),pending=await f.wait('awaiting_tool_approval',session.id);await f.approve(pending);for(let i=0;i<120&&f.starts.length<2;i++)await delay(1);assert.equal(f.starts.length,2);const original=f.starts[1];
 await f.workflow.cancel(session.id);await f.workflow.close();f.store.assets.get(f.assets[4].id).archived=true;f.store.records.get(session.id).data.runs[0].steps[0].assetRoles={[f.assets[4].id]:'invalid-after-submission'};
 const replacement=f.make(true);replacement.recover();await replacement.resume(session.id,{runId:session.runs[0].id});for(let i=0;i<120&&replacement.get(session.id).runs[0].status!=='succeeded';i++)await delay(1);assert.equal(replacement.get(session.id).runs[0].status,'succeeded');assert.deepEqual(f.resumes,[{id:original.task.id,allow:false}]);assert.equal(f.starts.length,2);assert.deepEqual(original.input.assetRoles,f.assetRoles);
});
