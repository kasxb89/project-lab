import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createRegionOperations } from './region-operation.mjs';
import { Store } from './store.mjs';
import { OwnedMap, withOwner } from './tenant-context.mjs';

const id = () => crypto.randomUUID();
const draft = () => ({tool:'image',prompt:'保留杯身，背景改为橙色',assetIds:[id()],settings:{ratio:'auto',format:'png',imageResolution:'1k'},regionEdit:{sourceId:id()},modelBinding:'fixture-model-binding'});
function memory() { return {creativeJobs:new OwnedMap(new Map())}; }

test('20 个相同 operationId 的并发创建只执行一次预检、创建和计费入口', async () => {
  const store=memory(),operations=createRegionOperations({store}),operationId=id(),input=draft();let starts=0;
  const create=async identity=>{starts++;await delay(5);const task={...input,...identity,id:id(),status:'running',billingSubmission:'unknown'};store.creativeJobs.set(task.id,task);return task;};
  const results=await Promise.all(Array.from({length:20},()=>operations.start(operationId,structuredClone(input),create)));
  assert.equal(starts,1);assert.equal(new Set(results.map(task=>task.id)).size,1);assert.equal(store.creativeJobs.size,1);
  assert.equal(results[0].regionOperationId,operationId);assert.equal(results[0].billingSubmission,'unknown');
});

test('进行中与已存盘的同 operationId 不允许绑定另一组图片、提示词或模型',async()=>{
  const store=memory(),operations=createRegionOperations({store}),operationId=id(),input=draft();let release;
  const pending=operations.start(operationId,input,async identity=>{await new Promise(resolve=>{release=resolve;});const task={...input,...identity,id:id()};store.creativeJobs.set(task.id,task);return task;});await delay(0);
  for(const changed of [{...input,prompt:'另一个收费请求'},{...input,assetIds:[id()]},{...input,modelBinding:'changed-model'}])await assert.rejects(operations.start(operationId,changed,()=>assert.fail('不得创建另一个任务')),{code:'REGION_OPERATION_CONFLICT'});
  release();const original=await pending;
  await assert.rejects(operations.start(operationId,{...input,regionEdit:{sourceId:id()}},()=>assert.fail('不得创建另一个任务')),{code:'REGION_OPERATION_CONFLICT'});
  assert.equal(operations.find(operationId).id,original.id);
});

test('任务已计费但响应丢失，Store 重启后只能找回原任务，不再进入创建/模型入口',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-region-operation-'));let store=new Store(dataDir);await store.init();
  t.after(async()=>{await store.close();await rm(dataDir,{recursive:true,force:true});});
  const input=draft(),operationId=id(),operations=createRegionOperations({store});let posts=0;
  const original=await operations.start(operationId,input,async identity=>{const task={...input,...identity,id:id(),status:'running',billingSubmission:'unknown',checkpoint:{pending:{'image:0:0':true}},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};store.creativeJobs.set(task.id,task);await store.persist();posts++;return task;});
  await store.close();store=new Store(dataDir);await store.init();const reloaded=createRegionOperations({store});
  const found=reloaded.find(operationId);assert.equal(found.id,original.id);assert.equal(found.status,'failed');assert.equal(found.billingSubmission,'unknown');
  const recovered=await reloaded.start(operationId,input,()=>assert.fail('重载不得重新创建收费任务'));assert.equal(recovered.id,original.id);assert.equal(posts,1);
});

test('相同操作标识按验证后的工作区隔离，查询不会泄漏其他用户任务',async()=>{
  const store=memory(),operations=createRegionOperations({store}),operationId=id(),input=draft();
  const create=identity=>{const task={...input,...identity,id:id()};store.creativeJobs.set(task.id,task);return task;};
  const first=await withOwner('owner_a',()=>operations.start(operationId,input,create));
  await withOwner('owner_b',async()=>{assert.equal(operations.find(operationId),undefined);const second=await operations.start(operationId,input,create);assert.notEqual(second.id,first.id);assert.equal(operations.find(operationId).id,second.id);});
  withOwner('owner_a',()=>assert.equal(operations.find(operationId).id,first.id));
});

test('确定未创建的校验失败可再次校验；已建立任务后抛错则仍固定原任务',async()=>{
  const store=memory(),operations=createRegionOperations({store}),input=draft(),operationId=id();
  await assert.rejects(operations.start(operationId,input,async()=>{throw new Error('本地预检失败，未创建');}),/本地预检/);
  await assert.rejects(operations.start(operationId,input,async identity=>{const task={...input,...identity,id:id(),status:'queued'};store.creativeJobs.set(task.id,task);throw new Error('客户端响应断开');}),/响应断开/);
  const found=await operations.start(operationId,input,()=>assert.fail('已有创建记录不能再次创建'));assert.equal(found.id,operations.find(operationId).id);
});

test('非法标识与非精修请求不获得幂等别名；普通创作仍按原流程执行',async()=>{
  const operations=createRegionOperations({store:memory()}),input=draft();
  for(const operationId of ['',null,'not-an-operation'])await assert.rejects(operations.start(operationId,input,()=>assert.fail('不得创建')),{code:'REGION_OPERATION_INVALID'});
  await assert.rejects(operations.start(id(),{...input,regionEdit:undefined},()=>assert.fail('不得创建')),{code:'REGION_OPERATION_INVALID'});
  let created=0;await operations.start(undefined,input,()=>{created++;return{id:id()};});assert.equal(created,1);
});

test('相同归一化输入的对象字段顺序与报价标识变化不会新建任务',async()=>{
  const store=memory(),operations=createRegionOperations({store}),operationId=id(),input=draft();let created=0;
  const create=identity=>{created++;const task={...input,...identity,id:id()};store.creativeJobs.set(task.id,task);return task;};
  const original=await operations.start(operationId,input,create);
  const next={...input,settings:{imageResolution:'1k',format:'png',ratio:'auto'},quoteFingerprint:'changed-valid-quote',id:id(),updatedAt:new Date().toISOString()};
  const duplicate=await operations.start(operationId,next,create);assert.equal(duplicate.id,original.id);assert.equal(created,1);
});
