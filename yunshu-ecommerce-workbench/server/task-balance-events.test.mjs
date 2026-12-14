import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskBalanceObserver } from '../src/task-balance-events.mjs';
import { workspaceApi, workspaceRequest, WorkspaceRequestError } from '../src/workspace-api.ts';
import { initializeWorkspaceClient } from '../src/workspace-client.mjs';

const billing=(status='reserved',patch={})=>({reservationId:'reservation-one',taskId:'task-one',status,quotedCredits:30,reservedCredits:30,...patch});
const task=(patch={})=>({id:'task-one',tool:'video',mode:'live',status:'queued',outputs:[],progress:0,updatedAt:'2026-10-21T01:00:00.000Z',billing:billing(),...patch});

test('任务余额：创建/取消/退款与实际时长退差只根据服务端状态通知，不计算客户端余额',()=>{
  let events=0;const observe=createTaskBalanceObserver(()=>events++);
  assert.equal(observe(task()),true);assert.equal(events,1);
  assert.equal(observe(task()),false);
  assert.equal(observe(task({status:'running',progress:10})),true);
  assert.equal(observe(task({status:'running',progress:80,stage:'只更新进度',billing:billing('reserved',{updatedAt:'new-timestamp'})})),false);
  assert.equal(observe(task({status:'succeeded',billing:billing('reserved')})),true);
  // Completion and the later financial commit can be observed separately.
  assert.equal(observe(task({status:'succeeded',billing:billing('settled',{actualCredits:6})})),true);
  assert.equal(observe(task({status:'succeeded',billing:billing('settled',{actualCredits:6,updatedAt:'another-timestamp'})})),false);
  assert.equal(events,4);
  const cancelled=task({id:'cancelled-task',status:'cancelled',billing:billing('review')});observe(cancelled);
  assert.equal(observe({...cancelled,billing:billing('refunded',{actualCredits:0})}),true);assert.equal(events,6);
});

test('任务余额：事件触发立即或异步重读 tasks 不递归；批量任务每响应仅一条通知',async()=>{
  const payload=[task(),task({id:'task-two'})];let events=0,reads=0;
  const observe=createTaskBalanceObserver(()=>{events++;assert(events<3,'不能形成余额事件与任务读取循环');reads++;observe(payload);void Promise.resolve().then(()=>{reads++;observe(payload);});});
  assert.equal(observe(payload),true);await Promise.resolve();assert.equal(events,1);assert.equal(reads,2);
  assert.equal(observe([...payload].reverse()),false);
});

test('任务余额：Agent 精简任务不抹掉已知计费；原角色注册按自己的状态去重',()=>{
  let events=0;const observe=createTaskBalanceObserver(()=>events++);
  observe(task({status:'running'}));
  const agent={runs:[{steps:[{task:{id:'task-one',tool:'video',status:'running',outputs:[],progress:20}}]}]};
  assert.equal(observe(agent),false);
  agent.runs[0].steps[0].task.status='succeeded';assert.equal(observe(agent),true);
  assert.equal(observe(task({status:'succeeded',billing:billing('settled',{actualCredits:6})})),true);
  assert.equal(observe(agent),false);
  const registration={id:'task-one',roleId:'role-one',clientRequestId:'original-request',status:'processing',billing:billing()};
  assert.equal(observe(registration),true);assert.equal(observe(registration),false);
  assert.equal(observe(agent),false);
  assert.equal(observe({...registration,status:'failed',billing:billing('refunded',{actualCredits:0})}),true);
  assert.equal(events,5);
});

test('任务余额：旧响应不会覆盖已知较新状态，不同 owner 的首次读取独立通知',()=>{
  let events=0;const observe=createTaskBalanceObserver(()=>events++);
  observe(task({status:'succeeded',updatedAt:'2026-10-21T01:00:03.000Z',billing:billing('settled',{actualCredits:6})}),'owner-a');
  assert.equal(observe(task({status:'running',updatedAt:'2026-10-21T01:00:01.000Z'}),'owner-a'),false);
  assert.equal(observe(task({status:'succeeded',updatedAt:'2026-10-21T01:00:03.000Z',billing:billing('settled',{actualCredits:6})}),'owner-a'),false);
  assert.equal(observe(task(),'owner-b'),true);assert.equal(events,2);
});

test('任务余额：大历史列表不因缓存淘汰在每次轮询重新发事件，非任务响应忽略',()=>{
  let events=0;const observe=createTaskBalanceObserver(()=>events++),history=Array.from({length:5000},(_,index)=>task({id:'historical-'+index,status:'succeeded'}));
  observe(history);assert.equal(observe(history),false);assert.equal(observe([...history].reverse()),false);assert.equal(events,1);
  for(const response of [{id:'profile',type:'profile',data:{status:'failed'}},{tool:'video',credits:30,status:'settled'},{id:'image',kind:'product',mime:'image/png'},null])assert.equal(observe(response),false);
  assert.equal(events,1);
});

initializeWorkspaceClient('task-balance-test-owner');
test('工作区客户端：真实成功响应观察覆盖创建/单查/列表/取消，错误不触发且保留原错误类型',async t=>{
  const beforeFetch=globalThis.fetch,beforeWindow=globalThis.window,target=new EventTarget();globalThis.window=target;
  let events=0;target.addEventListener('account:balance-changed',()=>events++);const calls=[];
  let current=task({id:'http-task-one'}),failure=false;
  globalThis.fetch=async(path,init)=>{calls.push({path,init});return failure?Response.json({error:'余额不足',code:'INSUFFICIENT_CREDITS'},{status:402}):Response.json(path==='/api/creative/jobs'&&!init.method?[current]:current);};
  t.after(()=>{globalThis.fetch=beforeFetch;if(beforeWindow===undefined)delete globalThis.window;else globalThis.window=beforeWindow;});
  await workspaceApi.generate({tool:'video'});assert.equal(events,1);
  await workspaceApi.task(current.id);await workspaceApi.tasks();assert.equal(events,1);
  current={...current,status:'cancelled',billing:billing('reserved')};await workspaceApi.cancel(current.id);assert.equal(events,2);
  current={...current,billing:billing('refunded',{actualCredits:0})};await workspaceApi.tasks();assert.equal(events,3);
  await workspaceApi.tasks();assert.equal(events,3);
  failure=true;await assert.rejects(workspaceRequest('/api/creative/jobs',{method:'POST',body:'{}'}),error=>error instanceof WorkspaceRequestError&&error.status===402&&error.code==='INSUFFICIENT_CREDITS');assert.equal(events,3);
  for(const {init}of calls){assert.equal(init.headers.get('X-Workspace-Owner'),'task-balance-test-owner');assert.equal(init.credentials,'same-origin');}
});
