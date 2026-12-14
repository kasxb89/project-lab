import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentWorkflow, validateAgentPlan } from './agent-workflow.mjs';
import { OwnedMap } from './tenant-context.mjs';

const step=(id='image',modelId='toapis-image')=>({id,title:'生成图片',tool:'image',prompt:'保留商品外观',assetIds:[],dependsOn:[],settings:{ratio:'1:1',modelId}});
const plan=(steps=[step()])=>({summary:'使用已配置模型',steps});
const config={textKey:'synthetic-text-key',textBaseUrl:'https://text.invalid/v1',textModel:'verified-text-model',imageProvider:'toapis',imageKey:'synthetic-image-key',imageBaseUrl:'https://image.invalid/v1',imageModel:'gpt-image-2',videoKey:'synthetic-video-key',videoBaseUrl:'https://video.invalid/api/minimax',videoModel:'MiniMax-H3'};
async function until(check){for(let i=0;i<200;i++){const value=check();if(value)return value;await delay(5);}assert.fail('Agent模型专项等待超时');}
function fixture(t,{value=plan(),mode='live',hold=false}={}){
  const raw={records:new Map(),assets:new Map(),creativeJobs:new Map()},store={maps:raw,records:new OwnedMap(raw.records),assets:new OwnedMap(raw.assets),creativeJobs:new OwnedMap(raw.creativeJobs),async persist(){}},calls=[],resumes=[],workflows=[];
  const make=(nextConfig=config,{replacement=false}={})=>{
    const workflow=createAgentWorkflow({store,provider:{info:()=>({mode,imageProvider:'toapis'}),image:{},video:{}},config:nextConfig,pollMs:1,getTask:id=>store.creativeJobs.get(id),
      async startTask(input,onCreated){if(replacement)assert.fail('恢复旧任务不得创建新模型请求');const task={id:crypto.randomUUID(),tool:input.tool,status:hold&&calls.length>0?'running':'succeeded',outputs:[],mode,progress:100,stage:'受控测试',...(calls.length===0?{text:JSON.stringify(value)}:{})};calls.push({input,task});store.creativeJobs.set(task.id,task);onCreated(task);return task;},
      async cancelTask(id){const task=store.creativeJobs.get(id);task.status='cancelled';task.recovery={available:true,requiresNewSubmissions:false};return task;},
      async resumeTask(id,allow){resumes.push({id,allow});const task=store.creativeJobs.get(id);task.status='succeeded';return task;},
    });workflows.push(workflow);return workflow;
  };
  const workflow=make();t.after(async()=>{for(const item of workflows)await item.close();});return {store,workflow,calls,resumes,make};
}

test('Agent 可用模型：live规划只收到可执行ToAPIs/H3，随后批准使用准确模型ID',async t=>{
  const env=fixture(t),session=await env.workflow.create({prompt:'生成一张图片',approvalMode:'request'});assert.equal(env.calls.length,0);
  await env.workflow.approve(session.id,{runId:session.runs[0].id,stage:'plan'});await until(()=>env.workflow.get(session.id).runs[0].status==='awaiting_approval');
  const prompt=env.calls[0].input.prompt,models=JSON.parse(prompt.split('当前模型目录及原生参数：')[1].split('\n')[0]).models;
  assert.deepEqual(models.map(item=>item[0]),['toapis-image','minimax-h3']);assert.deepEqual(models.map(item=>item[1]),['image','video']);
  assert.equal(env.workflow.get(session.id).runs[0].steps[0].settings.modelId,'toapis-image');assert.equal(env.calls.length,1);
  await env.workflow.approve(session.id,{runId:session.runs[0].id,stage:'execute'});await until(()=>env.workflow.get(session.id).runs[0].status==='succeeded');assert.equal(env.calls[1].input.settings.modelId,'toapis-image');
});

test('Agent 可用模型：不遵循目录的规划模型被尽早拒绝，不能批准未配置Seedance执行',async t=>{
  const env=fixture(t,{value:plan([{...step('video','seedance-2.5'),tool:'video'}])}),session=await env.workflow.create({prompt:'生成视频',approvalMode:'auto'});
  await until(()=>env.workflow.get(session.id).runs[0].status==='failed');assert.equal(env.calls.length,1);assert.equal(env.workflow.get(session.id).runs[0].errorCode,'AGENT_PLAN_INVALID');assert.equal(env.workflow.get(session.id).runs[0].steps.length,0);
  assert.throws(()=>validateAgentPlan(plan(),[],[{id:'toapis-image',kind:'image',executionMode:'unavailable'}]),{code:'AGENT_MODEL_UNAVAILABLE',status:503});
});

test('Agent 可用模型：mock显式模型仍可规划并演示，不假装为live',async t=>{
  assert.equal(validateAgentPlan(plan([step('image','lc-image-2.5-pro')]),[],[{id:'lc-image-2.5-pro',kind:'image',executionMode:'mock'}]).steps[0].settings.modelId,'lc-image-2.5-pro');
  const env=fixture(t,{mode:'mock'}),session=await env.workflow.create({prompt:'演示生成图片',approvalMode:'auto'});await until(()=>env.workflow.get(session.id).runs[0].status==='succeeded');assert(env.calls.every(item=>item.task.mode==='mock'));
});

test('Agent 恢复：所有已提交步骤只查原任务时，后期目录/凭据漂移不阻断也不新建',async t=>{
  const env=fixture(t,{hold:true}),session=await env.workflow.create({prompt:'生成图片',approvalMode:'auto'});await until(()=>env.calls.length===2);const accepted=env.calls[1].task;
  await env.workflow.cancel(session.id);await env.workflow.close();
  const replacement=env.make({...config,imageKey:'',imageBaseUrl:'https://changed.invalid/v1'},{replacement:true});replacement.recover();
  await replacement.resume(session.id,{runId:session.runs[0].id});await until(()=>replacement.get(session.id).runs[0].status==='succeeded');
  assert.deepEqual(env.resumes,[{id:accepted.id,allow:false}]);assert.equal(env.calls.length,2);assert.equal(replacement.get(session.id).runs[0].steps[0].taskId,accepted.id);
});

test('Agent 恢复：尚有未提交步骤或旧步骤需新提交时，漂移仍在任何新请求前拒绝',async t=>{
  for(const moreSteps of [true,false]){
    const env=fixture(t,{hold:true,value:plan(moreSteps?[step(),{...step('next'),dependsOn:['image']}]:[step()])}),session=await env.workflow.create({prompt:'生成图片',approvalMode:'auto'});await until(()=>env.calls.length===2);
    await env.workflow.cancel(session.id);await env.workflow.close();
    if(!moreSteps)env.calls[1].task.recovery={available:true,requiresNewSubmissions:true};
    const replacement=env.make({...config,imageKey:'changed-key'},{replacement:true});
    await assert.rejects(replacement.resume(session.id,{runId:session.runs[0].id,allowNewSubmissions:true}),{code:'AGENT_MODEL_CHANGED',status:409});assert.equal(env.calls.length,2);assert.equal(env.resumes.length,0);
  }
});
