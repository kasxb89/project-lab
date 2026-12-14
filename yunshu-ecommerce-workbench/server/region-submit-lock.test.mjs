import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { setTimeout as delay } from 'node:timers/promises';
import { withRegionSubmitLock } from '../src/region-submit-lock.mjs';
import { createRegionCheckpointStorage, createRegionSubmitter } from '../src/image-region-edit.mjs';

const id=()=>crypto.randomUUID();
const storage=()=>{const values=new Map();return{getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value)};};
const quote={fingerprint:'fixture-region-quote',credits:1,sufficientBalance:true};
function httpTabs(factory=new IDBFactory()) {
  return [0,1].map(()=>({navigator:{},indexedDB:factory}));
}

test('HTTP 两个独立标签使用 IndexedDB 真正互斥，锁保持到异步回调完成',async()=>{
  const [tabA,tabB]=httpTabs(),events=[];let release,entered;
  const started=new Promise(resolve=>{entered=resolve;});
  const first=withRegionSubmitLock('same-source',async assertHeld=>{assertHeld();events.push('A-enter');entered();await new Promise(resolve=>{release=resolve;});assertHeld();events.push('A-end');return 12;},tabA);
  await started;
  const second=withRegionSubmitLock('same-source',assertHeld=>{assertHeld();events.push('B-enter');return 34;},tabB);
  await delay(8);assert.deepEqual(events,['A-enter']);release();assert.deepEqual(await Promise.all([first,second]),[12,34]);assert.deepEqual(events,['A-enter','A-end','B-enter']);
});

test('HTTP 交错 autosave/双确认只能 durable claim 一次，迟到草稿不能擦掉 taskId',async()=>{
  const [tabA,tabB]=httpTabs(),local=storage(),key='source-a';
  const state=tab=>createRegionCheckpointStorage({storage:local,key,withLock:(key,callback)=>withRegionSubmitLock(key,callback,tab)});
  const a=state(tabA),b=state(tabB),original={tool:'region-edit',operationId:id(),sourceId:id(),updatedAt:new Date().toISOString()};await a.restore(original);const stale={...a.read(),prompt:'迟到的另一标签草稿'};let posts=0;
  const controller=state=>createRegionSubmitter({quote:async()=>quote,writeIntent:request=>state.claim({...original,submissionIntent:true,request}),generate:async()=>{posts++;await delay(2);return{id:id()};},saveTask:task=>state.patch(original.operationId,{taskId:task.id})});
  const results=await Promise.allSettled([controller(a).submit({prompt:'变成橙色背景'},quote),controller(b).submit({prompt:'变成橙色背景'},quote)]);
  assert.equal(results.filter(value=>value.status==='fulfilled').length,1);assert.equal(posts,1);assert.equal(a.read().submissionIntent,true);assert.ok(a.read().taskId);
  await assert.rejects(b.saveEditing(stale),/已经保存/);assert.ok(b.read().taskId);
});

test('HTTP 新操作的任务 GET 仍持跨标签锁，失败/未知任务不能清除原意图',async()=>{
  const [tabA,tabB]=httpTabs(),local=storage(),key='source-new';
  const a=createRegionCheckpointStorage({storage:local,key,withLock:(key,callback)=>withRegionSubmitLock(key,callback,tabA)}),b=createRegionCheckpointStorage({storage:local,key,withLock:(key,callback)=>withRegionSubmitLock(key,callback,tabB)});
  const original={operationId:id(),sourceId:id(),taskId:id(),submissionIntent:true},next={operationId:id(),sourceId:original.sourceId};await a.restore(original);
  await assert.rejects(a.startNew(original.operationId,next,async taskId=>({id:taskId,status:'failed',billingSubmission:'unknown'})),/未核对/);
  let release,entered;const started=new Promise(resolve=>{entered=resolve;});
  const fresh=a.startNew(original.operationId,next,async taskId=>{entered();await new Promise(resolve=>{release=resolve;});return{id:taskId,status:'succeeded'};});await started;
  const stale=b.saveEditing({...original,submissionIntent:false,taskId:undefined});await delay(5);assert.equal(a.read().operationId,original.operationId);release();await fresh;await assert.rejects(stale,/另一窗口/);assert.equal(a.read().operationId,next.operationId);
});

test('IndexedDB 事务中断后，晚到的 GET 不再有写权限；旧 intent 不得被清除',async()=>{
  const factory=new IDBFactory(),open=factory.open.bind(factory);let captured;
  factory.open=(...args)=>{const request=open(...args);request.addEventListener('success',()=>{const database=request.result,transaction=database.transaction.bind(database);database.transaction=(...args)=>{const value=transaction(...args);captured=value;return value;};});return request;};
  const environment={indexedDB:factory},local=storage(),key='aborted';
  const state=createRegionCheckpointStorage({storage:local,key,withLock:(key,callback)=>withRegionSubmitLock(key,callback,environment)}),original={operationId:id(),sourceId:id(),taskId:id(),submissionIntent:true},next={operationId:id(),sourceId:original.sourceId};await state.restore(original);
  let release,entered;const started=new Promise(resolve=>{entered=resolve;});
  const changing=state.startNew(original.operationId,next,async taskId=>{entered();await new Promise(resolve=>{release=resolve;});return{id:taskId,status:'succeeded'};});await started;
  const rejected=assert.rejects(changing,/中断|读取失败/);captured.abort();await rejected;release();await delay(5);
  assert.equal(state.read().operationId,original.operationId);assert.equal(state.read().submissionIntent,true);
});

test('回调失败释放 IndexedDB 锁，后续标签仍可读取原意图',async()=>{
  const [tabA,tabB]=httpTabs();await assert.rejects(withRegionSubmitLock('same',async()=>{await delay(1);throw new Error('本地持久化失败');},tabA),/持久化失败/);
  assert.equal(await withRegionSubmitLock('same',()=>42,tabB),42);
});

test('优先使用原生 Web Locks；所有安全锁均不可用时明确失败',async()=>{
  let native=0;const environment={navigator:{locks:{async request(key,callback){native++;assert.equal(key,'source');return callback();}}},indexedDB:{open(){assert.fail('HTTPS 原生锁无需 IndexedDB');}}};
  assert.equal(await withRegionSubmitLock('source',assertHeld=>{assertHeld();return'copied';},environment),'copied');assert.equal(native,1);
  await assert.rejects(withRegionSubmitLock('source',()=>assert.fail('无安全锁时不得提交'),{}),/安全提交锁/);
});
