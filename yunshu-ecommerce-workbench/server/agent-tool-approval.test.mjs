import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentWorkflow } from './agent-workflow.mjs';
import { OwnedMap } from './tenant-context.mjs';
import { createApp } from './app.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text=(id='text',dependsOn=[])=>({id,title:'回复文字',tool:'text',prompt:'写实际文案',assetIds:[],dependsOn,settings:{}});
const image=(id='image',dependsOn=[])=>({id,title:'生成图片',tool:'image',prompt:'创建一张杯子图片',assetIds:[],dependsOn,settings:{modelId:'toapis-image',ratio:'1:1',imageResolution:'1k'}});
const video=(id='video',dependsOn=[])=>({id,title:'生成视频',tool:'video',prompt:'创建4秒杯子视频',assetIds:[],dependsOn,settings:{modelId:'minimax-h3',ratio:'9:16',resolution:'480p',duration:4}});
async function until(check){for(let i=0;i<300;i++){const value=await check();if(value){await delay(0);return value;}await delay(2);}assert.fail('受控Agent审批等待超时');}
function fixture(t,{steps=[text(),image('image',['text']),video()],unknown=false,hold=false}={}){
 const raw={records:new Map(),assets:new Map(),creativeJobs:new Map()},store={maps:raw,records:new OwnedMap(raw.records),assets:new OwnedMap(raw.assets),creativeJobs:new OwnedMap(raw.creativeJobs),persist:async()=>{}},calls=[],starts=[],resumes=[],workflows=[];
 const config={textKey:'fixture-tool-private-text',textBaseUrl:'https://text.invalid/v1',imageProvider:'toapis',imageKey:'fixture-tool-private-image',imageBaseUrl:'https://image.invalid/v1',videoKey:'fixture-tool-private-video',videoBaseUrl:'https://video.invalid/api/minimax'};
 const state={price:3,balance:50,enabled:true,quoteGate:null};
 const getTask=id=>{const task=store.creativeJobs.get(id);if(!task)throw Object.assign(new Error('任务不存在'),{status:404});return task;};
 const make=({replacement=false}={})=>{
  const workflow=createAgentWorkflow({store,provider:{info:()=>({mode:'live',imageProvider:'toapis'}),image:{},video:{}},config,pollMs:1,getTask,
   quoteTask:async input=>{
    await state.quoteGate?.();
    const request={...structuredClone(input),settings:{...input.settings,modelId:input.settings.modelId||(input.tool==='image'?'toapis-image':'minimax-h3')}};
    const quote={enabled:state.enabled,chargeable:state.enabled,credits:state.enabled?state.price:0,availableCredits:state.balance,sufficientBalance:state.balance>=state.price,components:state.enabled?[{unit:'task',quantity:1,unitPrice:state.price,credits:state.price,privateKey:'must-not-leak-component-key'}]:[],tool:input.tool,modelId:request.settings.modelId,...(!state.enabled?{reason:'billing_disabled'}:{})};quote.fingerprint=digest({price:state.price,enabled:state.enabled,tool:input.tool});return {input:request,quote};
   },
   startTask:async(input,onCreated)=>{
    if(replacement)assert.fail('查询恢复不得创建新模型任务');starts.push(structuredClone(input));
    if(unknown&&input.tool==='image')throw Object.assign(new Error('受控未知提交'),{code:'NETWORK_ERROR'});
    const planner=input.prompt.startsWith('你是创作工作流规划器。'),task={id:crypto.randomUUID(),tool:input.tool,mode:'live',status:hold&&input.tool==='image'?'running':'succeeded',progress:100,stage:'受控完成',outputs:[],text:planner?JSON.stringify({summary:'真实受控计划',steps}):input.tool==='chat'?'实际已完成文案':undefined};
    store.creativeJobs.set(task.id,task);onCreated(task);calls.push({input:structuredClone(input),task,planner});return task;
   },
   cancelTask:async id=>{const task=getTask(id);task.status='cancelled';task.recovery={available:true,requiresNewSubmissions:false};return task;},
   resumeTask:async(id,allow,fingerprint)=>{resumes.push({id,allow,fingerprint});const task=getTask(id);task.status='succeeded';return task;},
  });workflows.push(workflow);return workflow;
 };
 const workflow=make();t.after(async()=>{for(const item of workflows)await item.close();});
 const pending=async(id,api=workflow)=>until(()=>{const session=api.get(id);return session.runs.at(-1).status==='awaiting_tool_approval'&&session;});
 const approve=(session,api=workflow)=>{const run=session.runs.at(-1),item=run.pendingToolApproval;return api.approve(session.id,{runId:run.id,stage:'tool',stepId:item.stepId,quoteFingerprint:item.quoteFingerprint});};
 return {workflow,store,config,state,calls,starts,resumes,make,pending,approve};
}

test('tools request：planner/纯文字自动，媒体逐步暂停；每次批准仅允许一个实际模型及价格快照',async t=>{
 const f=fixture(t),session=await f.workflow.create({prompt:'先写文案再生图和视频',approvalMode:'request',approvalScope:'tools'});
 let current=await f.pending(session.id),run=current.runs[0],item=run.pendingToolApproval;
 assert.equal(f.calls.length,2);assert.equal(item.stepId,'image');assert.equal(item.modelId,'toapis-image');assert.equal(item.modelName,'GPT Image 2 · ToAPIs');assert.equal(item.settings.imageResolution,'1k');assert.equal(item.quote.credits,3);assert.equal(item.count,1);
 for(const secret of['fixture-tool-private-image','fixture-tool-private-video','must-not-leak-component-key','pendingToolBinding','toolApprovals','inputFingerprint','modelsFingerprint','priceFingerprint'])assert(!JSON.stringify(current).includes(secret));
 await f.approve(current);current=await f.pending(session.id);assert.equal(current.runs[0].pendingToolApproval.stepId,'video');assert.equal(f.starts.filter(input=>input.tool==='image').length,1);assert.equal(f.starts.filter(input=>input.tool==='video').length,0);assert.equal(f.calls.find(call=>call.input.tool==='image').input.quoteFingerprint,digest({price:3,enabled:true,tool:'image'}));
 await f.approve(current);await until(()=>f.workflow.get(session.id).runs[0].status==='succeeded');assert.equal(f.starts.filter(input=>input.tool==='video').length,1);
});

test('tools request纯chat无批准卡直接完成；旧all请求仍需原规划与整轮执行两次批准',async t=>{
 const f=fixture(t,{steps:[text()]});const direct=await f.workflow.create({prompt:'你好',approvalMode:'request',approvalScope:'tools'});await until(()=>f.workflow.get(direct.id).runs[0].status==='succeeded');assert.equal(f.calls.length,2);assert.equal(f.workflow.get(direct.id).runs[0].pendingToolApproval,undefined);
 const legacy=await f.workflow.create({prompt:'旧API行为',approvalMode:'request'});assert.equal(legacy.runs[0].status,'awaiting_plan_approval');assert.equal(legacy.runs[0].approvalScope,undefined);assert.equal(f.calls.length,2);
 await f.workflow.approve(legacy.id,{runId:legacy.runs[0].id,stage:'plan'});await until(()=>f.workflow.get(legacy.id).runs[0].status==='awaiting_approval');assert.equal(f.calls.length,3);
 await f.workflow.approve(legacy.id,{runId:legacy.runs[0].id,stage:'execute'});await until(()=>f.workflow.get(legacy.id).runs[0].status==='succeeded');assert.equal(f.calls.length,4);
});

test('错run/step/fingerprint和额外credits不批准；报价/依赖正文变化强制新指纹，配置漂移零媒体',async t=>{
 const f=fixture(t,{steps:[text(),image('image',['text'])]}),session=await f.workflow.create({prompt:'按文案生成',approvalScope:'tools'});let current=await f.pending(session.id),run=current.runs[0],item=run.pendingToolApproval;
 const body={runId:run.id,stage:'tool',stepId:item.stepId,quoteFingerprint:item.quoteFingerprint};
 for(const patch of[{runId:'stale'},{stepId:'video'},{quoteFingerprint:'0'.repeat(64)}])await assert.rejects(f.workflow.approve(session.id,{...body,...patch}),{code:'AGENT_STALE_APPROVAL'});
 await assert.rejects(f.workflow.approve(session.id,{...body,credits:0}),{code:'AGENT_PLAN_INVALID'});assert.equal(f.starts.filter(input=>input.tool==='image').length,0);
 f.state.price=5;await assert.rejects(f.approve(current),{code:'AGENT_TOOL_QUOTE_CHANGED'});current=f.workflow.get(session.id);assert.equal(current.runs[0].pendingToolApproval.quote.credits,5);assert.notEqual(current.runs[0].pendingToolApproval.quoteFingerprint,item.quoteFingerprint);
 f.calls.find(call=>!call.planner).task.text='依赖文案发生改变';await assert.rejects(f.approve(current),{code:'AGENT_TOOL_QUOTE_CHANGED'});current=f.workflow.get(session.id);
 f.config.imageKey='changed-private-image-key';await assert.rejects(f.approve(current),{code:'AGENT_MODEL_CHANGED'});assert.equal(f.starts.filter(input=>input.tool==='image').length,0);
});

test('余额不足零媒体；同一步并发批准仅一次；批准等待报价期间停止不发送模型',async t=>{
 const f=fixture(t,{steps:[image()]}),session=await f.workflow.create({prompt:'生成图',approvalScope:'tools'});let current=await f.pending(session.id);
 f.state.balance=0;await assert.rejects(f.approve(current),{code:'INSUFFICIENT_CREDITS',status:402});assert.equal(f.starts.filter(input=>input.tool==='image').length,0);
 f.state.balance=50;current=f.workflow.get(session.id);const approvals=await Promise.allSettled([f.approve(current),f.approve(current)]);assert.equal(approvals.filter(item=>item.status==='fulfilled').length,1);await until(()=>f.workflow.get(session.id).runs[0].status==='succeeded');assert.equal(f.starts.filter(input=>input.tool==='image').length,1);
 const stopped=fixture(t,{steps:[image()]}),another=await stopped.workflow.create({prompt:'生成另一图',approvalScope:'tools'}),waiting=await stopped.pending(another.id);let release,entered;const enteredPromise=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);stopped.state.quoteGate=async()=>{entered();await gate;};
 const decision=stopped.approve(waiting);await enteredPromise;await stopped.workflow.cancel(another.id);release();await assert.rejects(decision,{code:'AGENT_STALE_APPROVAL'});assert.equal(stopped.starts.filter(input=>input.tool==='image').length,0);
});

test('拒绝未创建的媒体不POST，后续明确未执行且重启后resume仍不能绕过',async t=>{
 const f=fixture(t,{steps:[image(),text('later',['image'])]}),session=await f.workflow.create({prompt:'做图后写文案',approvalScope:'tools'}),current=await f.pending(session.id),run=current.runs[0],item=run.pendingToolApproval;
 const rejected=await f.workflow.reject(session.id,{runId:run.id,stepId:item.stepId,quoteFingerprint:item.quoteFingerprint});assert.equal(rejected.runs[0].status,'cancelled');assert.equal(rejected.runs[0].errorCode,'AGENT_TOOL_REJECTED');assert.equal(rejected.runs[0].steps[0].approvalStatus,'rejected');assert.match(rejected.runs[0].steps[1].notExecutedReason,/未执行/);assert.equal(f.calls.length,1);
 await assert.rejects(f.workflow.resume(session.id,{runId:run.id,allowNewSubmissions:true}),{code:'AGENT_TOOL_REJECTED'});await f.workflow.close();const replacement=f.make({replacement:true});replacement.recover();await assert.rejects(replacement.resume(session.id,{runId:run.id,allowNewSubmissions:true}),{code:'AGENT_TOOL_REJECTED'});assert.equal(f.starts.length,1);
});

test('待批请求重启不执行；已知ID恢复仅原任务；没有ID的未知提交永久保留提交标记不重发',async t=>{
 const pending=fixture(t,{steps:[image()]}),created=await pending.workflow.create({prompt:'待批',approvalScope:'tools'}),saved=await pending.pending(created.id);await pending.workflow.close();const replacement=pending.make({replacement:true});replacement.recover();assert.equal(replacement.get(created.id).runs[0].pendingToolApproval.quoteFingerprint,saved.runs[0].pendingToolApproval.quoteFingerprint);assert.equal(pending.starts.length,1);
 const known=fixture(t,{steps:[image()],hold:true}),knownSession=await known.workflow.create({prompt:'查询已受理任务',approvalScope:'tools'});await known.approve(await known.pending(knownSession.id));await until(()=>known.calls.length===2);await known.workflow.close();const accepted=known.calls[1].task;accepted.status='failed';accepted.recovery={available:true,requiresNewSubmissions:false};const resumed=known.make({replacement:true});resumed.recover();await resumed.resume(knownSession.id,{runId:knownSession.runs[0].id});await until(()=>resumed.get(knownSession.id).runs[0].status==='succeeded');assert.equal(known.starts.length,2);assert.equal(known.resumes.length,1);assert.equal(known.resumes[0].id,accepted.id);assert.equal(known.resumes[0].allow,false);
 const unknown=fixture(t,{steps:[image()],unknown:true}),unknownSession=await unknown.workflow.create({prompt:'未知提交',approvalScope:'tools'});await unknown.approve(await unknown.pending(unknownSession.id));await until(()=>unknown.workflow.get(unknownSession.id).runs[0].status==='failed');assert.equal(unknown.workflow.get(unknownSession.id).runs[0].submitting,'image');await assert.rejects(unknown.workflow.resume(unknownSession.id,{runId:unknownSession.runs[0].id,allowNewSubmissions:true}),{code:'AMBIGUOUS_UPSTREAM_SUBMISSION'});assert.equal(unknown.starts.filter(input=>input.tool==='image').length,1);
});

test('已有任务确需新提交时resume先回到逐工具确认，新的价格指纹只在再次批准后传给恢复器',async t=>{
 const f=fixture(t,{steps:[image()],hold:true}),session=await f.workflow.create({prompt:'可恢复的受理任务',approvalScope:'tools'});
 await f.approve(await f.pending(session.id));await until(()=>f.calls.length===2);const accepted=f.calls[1].task;await f.workflow.close();accepted.status='failed';accepted.recovery={available:true,requiresNewSubmissions:true};f.state.price=4;
 const replacement=f.make({replacement:true});replacement.recover();await replacement.resume(session.id,{runId:session.runs[0].id,allowNewSubmissions:true});const pending=await f.pending(session.id,replacement);
 assert.equal(f.resumes.length,0);assert.equal(f.starts.length,2);assert.equal(pending.runs[0].pendingToolApproval.quote.credits,4);
 await f.approve(pending,replacement);await until(()=>replacement.get(session.id).runs[0].status==='succeeded');assert.equal(f.resumes.length,1);assert.deepEqual(f.resumes[0],{id:accepted.id,allow:true,fingerprint:digest({price:4,enabled:true,tool:'image'})});assert.equal(f.starts.length,2);
});

test('真实HTTP：新scope自动规划、真实disabled报价、跨owner/报价伪造拒绝，批准只一次媒体POST',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'yunshu-agent-tool-http-')),png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=','base64');let posts=0,texts=0;
 const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}}),tokens={alice:'agent-tools-alice-token-at-least-24',bob:'agent-tools-bob-token-at-least-24'};
 const app=await createApp({dataDir,providerMode:'live',providerConfig:{textKey:'fixture-http-private-text',textBaseUrl:'https://api.deepseek.com',textModel:'deepseek-flash',imageProvider:'toapis',imageKey:'fixture-http-private-image',imageBaseUrl:'https://image.invalid/v1',pollMs:1,commerce:{billing:{enabled:false,prices:[]}}},sessionConfig:{tokens:Object.entries(tokens).map(([ownerId,token])=>({ownerId,token})),secret:'agent-tools-session-secret-at-least-32'},mediaFiles:{async ready(){await mkdir(join(dataDir,'outputs'),{recursive:true});},async download(){return {bytes:png,mime:'image/png'};}},fetchImpl:async(address,options)=>{
  const url=new URL(address);if(url.hostname==='api.deepseek.com'){texts++;return json({model:'deepseek-flash',usage:{prompt_tokens:100,prompt_cache_hit_tokens:20,prompt_cache_miss_tokens:80,completion_tokens:50,total_tokens:150},choices:[{finish_reason:'stop',message:{content:JSON.stringify({summary:'受控真实图片请求',steps:[{...image(),settings:{ratio:'1:1',imageResolution:'1k'}}]})}}]});}assert.equal(url.hostname,'image.invalid');if(options.method==='POST'){posts++;assert.equal(JSON.parse(options.body).model,'gpt-image-2');return json({id:'approved-only-image',status:'queued'});}return json({id:'approved-only-image',status:'completed',result:{data:[{url:'https://output.invalid/image.png'}]}});
 }});const base='http://127.0.0.1:'+(await app.listen(0)).port;t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
 const call=async(path,{body,owner='alice',status=200}={})=>{const response=await fetch(base+'/api/agent/sessions'+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+tokens[owner],...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)}),value=await response.json();assert.equal(response.status,status,JSON.stringify(value));return value;};
 const session=await call('',{body:{prompt:'生成一张杯子图',approvalMode:'request',approvalScope:'tools'},status:201});const pending=await until(async()=>{const value=await call('/'+session.id);return value.runs[0].status==='awaiting_tool_approval'&&value;}),run=pending.runs[0],item=run.pendingToolApproval;
 assert.equal(texts,1);assert.equal(posts,0);assert.equal(item.quote.enabled,false);assert.equal(item.quote.credits,0);assert.equal(item.quote.reason,'billing_disabled');assert.match(item.costNote,/上游服务按实际用量计费/);assert.equal(item.modelId,'toapis-image');assert.equal(item.settings.imageResolution,'1k');
 const body={runId:run.id,stage:'tool',stepId:item.stepId,quoteFingerprint:item.quoteFingerprint};await call('/'+session.id+'/approve',{owner:'bob',body,status:404});await call('/'+session.id+'/approve',{body:{...body,quoteFingerprint:'0'.repeat(64)},status:409});assert.equal(posts,0);
 await call('/'+session.id+'/approve',{body,status:202});await until(async()=>{const value=await call('/'+session.id);return value.runs[0].status==='succeeded';});assert.equal(posts,1);await call('/'+session.id+'/approve',{body,status:409});assert.equal(posts,1);
 const raw=JSON.stringify(await call('/'+session.id));assert(!raw.includes('fixture-http-private-image'));assert(!raw.includes('pendingToolBinding'));assert(!raw.includes('toolApprovals'));
});
