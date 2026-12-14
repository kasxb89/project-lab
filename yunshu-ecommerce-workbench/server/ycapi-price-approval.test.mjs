import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentWorkflow } from './agent-workflow.mjs';
import { OwnedMap } from './tenant-context.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const source={tool:'image',prompt:'生成一个白色陶瓷杯',assetIds:[],settings:{modelId:'ycapi-gpt-image-2',providerParams:{mode:'text-to-image',aspect_ratio:'1:1',resolution:'1K',quality:'high',output_format:'png',count:1}}};
const pricing=()=>({currency:'CNY',totalRmb:0.33,reservedRmb:0.33,estimated:false,outputCount:1,policyVersion:'ycapi-cost-plus-v1'});
async function until(work){for(let index=0;index<250;index++){const result=work();if(result)return result;await delay(2);}assert.fail('受控人民币审批未进入预期状态');}
function fixture(t,price=pricing()){
  const maps={records:new Map(),assets:new Map(),creativeJobs:new Map()},store={maps,records:new OwnedMap(maps.records),assets:new OwnedMap(maps.assets),creativeJobs:new OwnedMap(maps.creativeJobs),async persist(){}},starts=[];
  const state={pricing:price,checkedAt:'initial',quotedFingerprints:[]};
  const workflow=createAgentWorkflow({store,config:{textKey:'controlled-local-text',ycapi:{apiKey:'controlled-no-network-ycapi'}},provider:{info:()=>({mode:'live',imageProvider:'toapis'}),image:{},video:{}},pollMs:1,getTask:id=>store.creativeJobs.get(id),
    quoteTask:async input=>{state.quotedFingerprints.push(digest(input));return {input,quote:{enabled:false,chargeable:false,credits:0,availableCredits:0,sufficientBalance:true,components:[],requiresConfirmation:true,fingerprint:digest(input),...(state.pricing===undefined?{}:{pricing:{...state.pricing,checkedAt:state.checkedAt}})}};},
    startTask:async(input,onCreated)=>{starts.push(structuredClone(input));const planner=input.prompt.startsWith('你是创作工作流规划器。'),task={id:crypto.randomUUID(),tool:input.tool,status:'succeeded',mode:'live',progress:100,outputs:[],text:planner?JSON.stringify({summary:'受控真实参数计划',steps:[{id:'image',title:'制作白杯图',...source,dependsOn:[]}]}):undefined};store.creativeJobs.set(task.id,task);onCreated(task);return task;},
  });
  t.after(()=>workflow.close());
  const create=()=>workflow.create({prompt:'生成杯子图片',approvalMode:'auto',approvalScope:'all'});
  const pending=id=>until(()=>{const value=workflow.get(id);return ['awaiting_tool_approval','failed'].includes(value.runs[0].status)&&value;});
  const approve=session=>{const run=session.runs[0],item=run.pendingToolApproval;return workflow.approve(session.id,{runId:run.id,stage:'tool',stepId:item.stepId,quoteFingerprint:item.quoteFingerprint});};
  return {workflow,state,starts,create,pending,approve};
}

test('YCAPI Agent的缺失、错误货币或无效输出价格不形成批准卡、更不发送媒体',async t=>{
  for(const value of [undefined,{...pricing(),currency:'USD'},{...pricing(),reservedRmb:0},{...pricing(),estimated:undefined},{...pricing(),outputCount:0},{...pricing(),outputDurationSeconds:5,totalOutputSeconds:5}]){
    const f=fixture(t);f.state.pricing=value;const session=await f.create(),result=await f.pending(session.id),run=result.runs[0];
    assert.equal(run.status,'failed');assert.equal(run.errorCode,'AGENT_TOOL_QUOTE_UNAVAILABLE');assert.equal(run.pendingToolApproval,undefined);assert.equal(f.starts.length,1);assert.equal(f.starts[0].tool,'chat');
  }
});

test('积分为0时人民币金额变化仍重新确认，查询时钟变化不会循环确认，最终带原服务端价格指纹',async t=>{
  const f=fixture(t),session=await f.create(),initial=await f.pending(session.id),first=initial.runs[0].pendingToolApproval;
  assert.equal(first.quote.credits,0);assert.equal(first.quote.pricing.totalRmb,0.33);
  // Deliberately keep the transport fingerprint fixed: the binding also checks
  // the canonical visible retail fields before approving this exact request.
  f.state.pricing={...pricing(),totalRmb:0.43,reservedRmb:0.43};
  await assert.rejects(f.approve(initial),{code:'AGENT_TOOL_QUOTE_CHANGED'});assert.equal(f.starts.length,1);
  const changed=f.workflow.get(session.id),second=changed.runs[0].pendingToolApproval;assert.equal(second.quote.pricing.totalRmb,0.43);assert.notEqual(second.quoteFingerprint,first.quoteFingerprint);
  f.state.checkedAt='later-transport-clock';await f.approve(changed);
  await until(()=>f.workflow.get(session.id).runs[0].status==='succeeded');assert.equal(f.starts.length,2);assert.match(f.starts[1].quoteFingerprint,/^[a-f0-9]{64}$/);assert.equal(f.starts[1].quoteFingerprint,f.state.quotedFingerprints.at(-1));
});
