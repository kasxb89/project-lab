import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.mjs';
import { withOwner } from './tenant-context.mjs';
import { createCommerce } from './commerce.mjs';

async function fixture(t, prices = [{tool:'image',unit:'task',credits:3}]) {
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-credit-lifecycle-')),config={billing:{enabled:true,prices},redeemCodes:[{id:'lifecycle',codeHash:createHash('sha256').update('LIFECYCLE-CARD').digest('hex'),credits:10,days:30}]};
  let store=new Store(dataDir);await store.init();let commerce=createCommerce({store,config});
  t.after(async()=>{await store.close();await rm(dataDir,{recursive:true,force:true});});
  const own=work=>withOwner('alice',work);
  await own(()=>commerce.redeem({code:'LIFECYCLE-CARD'}));
  return{own,get store(){return store;},get commerce(){return commerce;},async restart(){await store.close();store=new Store(dataDir);await store.init();commerce=createCommerce({store,config});}};
}
const task=()=>({id:crypto.randomUUID(),tool:'image',mode:'live',settings:{},status:'queued',outputs:[],billingSubmission:'none',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});

test('重启结算：未知提交标为待核对，确定未提交可退，已保存成功不重复消费',async t=>{
  for(const state of ['unknown','none','succeeded']){
    const env=await fixture(t),job=task();await env.own(()=>env.commerce.reserveTask(job,{collection:'creativeJobs'}));
    job.status=state==='succeeded'?'succeeded':'running';job.billingSubmission=state==='succeeded'?'submitted':state;await env.own(()=>env.store.persist());await env.restart();
    const summary=await env.own(()=>env.commerce.summary()),reservation=(await env.own(()=>env.commerce.reservations()))[0];
    assert.equal(reservation.status,state==='unknown'?'review':state==='none'?'refunded':'settled');assert.equal(summary.balance,state==='none'?10:7);
    assert.equal(summary.reviewCredits,state==='unknown'?3:0);assert.equal((await env.own(()=>env.commerce.summary())).balance,summary.balance);
  }
});

test('结算持久化失败还原任务费用镜像及账本，原幂等键可安全重投',async t=>{
  const env=await fixture(t),job=task();const reserved=await env.own(()=>env.commerce.reserveTask(job,{collection:'creativeJobs'}));job.status='failed';job.billingSubmission='unknown';await env.own(()=>env.commerce.finishTask(job));
  const persist=env.store.persist.bind(env.store);let failed=false;env.store.persist=async()=>{if(!failed){failed=true;throw new Error('controlled settlement persistence failure');}return persist();};
  const settlement={reservationId:reserved.id,taskId:job.id,actualCredits:1,idempotencyKey:crypto.randomUUID()};await assert.rejects(env.own(()=>env.commerce.settleTask(settlement)));
  assert.equal((await env.own(()=>env.commerce.summary())).balance,7);assert.equal(job.billing.status,'review');assert.equal(job.billing.actualCredits,undefined);
  await env.own(()=>env.commerce.settleTask(settlement));assert.equal((await env.own(()=>env.commerce.summary())).balance,9);assert.equal(job.billing.status,'settled');
  assert.equal((await env.own(()=>env.commerce.ledger())).filter(item=>item.type==='refund').length,1);
});

test('组合计价：真实imageCount与目标秒数分别计价到百分之一积分，旧报价不能提交新数量',async t=>{
  const env=await fixture(t,[{tool:'workbench-generation',unit:'image',credits:2.55},{tool:'workbench-generation',unit:'second',credits:0.29}]);
  const job={...task(),tool:'workbench-generation',imageCount:2,settings:{modelId:'configured-image+video',duration:12.5},credits:0};
  const quote=await env.own(()=>env.commerce.quoteTask(job));assert.equal(quote.credits,8.73);assert.deepEqual(quote.components.map(item=>item.credits),[5.1,3.63]);
  job.settings.duration=13;await assert.rejects(env.own(()=>env.commerce.reserveTask(job,{collection:'jobs',expectedQuoteFingerprint:quote.fingerprint})),{code:'CREDIT_QUOTE_CHANGED'});
  assert.equal((await env.own(()=>env.commerce.summary())).balance,10);assert.equal(env.store.maps.jobs.size,0);
});

test('工作台真实提交边界：tracked none可排除本地pending及复用产物，旧checkpoint与明确ID仍保守核对',async t=>{
  const cases=[
    {tracked:true,submission:'none',checkpoint:{imagePending:['scene-1'],staged:{imagePending:['scene-2']}},sceneOutputs:{cached:{imageUrl:'/api/outputs/cached.png'}},expected:'refunded'},
    {tracked:false,submission:'none',checkpoint:{imagePending:['scene-1']},expected:'review'},
    {tracked:true,submission:'none',checkpoint:{staged:{imageTasks:{'scene-1':'confirmed-upstream-id'}}},expected:'review'},
    {tracked:true,submission:'unknown',checkpoint:{},expected:'review'},
  ];
  for(const item of cases){
    const env=await fixture(t,[{tool:'workbench-generation',unit:'task',credits:3}]),job={...task(),tool:'workbench-generation',billingSubmissionTracked:item.tracked,billingSubmission:item.submission,checkpoint:item.checkpoint,sceneOutputs:item.sceneOutputs};
    await env.own(()=>env.commerce.reserveTask(job,{collection:'jobs'}));job.status='failed';const settled=await env.own(()=>env.commerce.finishTask(job));
    assert.equal(settled.status,item.expected);assert.equal((await env.own(()=>env.commerce.summary())).balance,item.expected==='refunded'?10:7);
  }
});
