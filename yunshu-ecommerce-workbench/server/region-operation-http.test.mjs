import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { deflateSync } from 'node:zlib';

function fixturePng() {
  const crc=buffer=>{let value=0xffffffff;for(const byte of buffer){value^=byte;for(let bit=0;bit<8;bit++)value=value&1?value>>>1^0xedb88320:value>>>1;}return(value^0xffffffff)>>>0;};
  const chunk=(type,data)=>{const name=Buffer.from(type),size=Buffer.alloc(4),checksum=Buffer.alloc(4);size.writeUInt32BE(data.length);checksum.writeUInt32BE(crc(Buffer.concat([name,data])));return Buffer.concat([size,name,data,checksum]);};
  const header=Buffer.alloc(13);header.writeUInt32BE(1);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.from([0,20,40,60,255]))),chunk('IEND',Buffer.alloc(0))]);
}

// This suite runs against an isolated mock app. Its fetch implementation rejects
// every attempted upstream call; it never reads project credentials or live data.
test('HTTP 并发提交、只读操作查询、未知结果和重启均绑定原任务且不重计费',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-region-http-idempotency-'));let app,base,upstreamCalls=0;
  const start=async()=>{app=await createApp({dataDir,providerMode:'mock',stepMs:0,fetchImpl:async()=>{upstreamCalls++;throw new Error('此测试禁止任何上游调用');}});base='http://127.0.0.1:'+(await app.listen(0)).port;};
  await start();t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  const call=async(path,{body,status=200}={})=>{const response=await fetch(base+'/api'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const value=await response.json();assert.equal(response.status,status,JSON.stringify(value));return value;};
  const sourceId=crypto.randomUUID(),operationId=crypto.randomUUID(),bytes=fixturePng();
  await writeFile(join(dataDir,'assets',sourceId),bytes);app.store.assets.set(sourceId,{id:sourceId,kind:'product',name:'isolated-fixture.png',mime:'image/png',url:'/api/assets/'+sourceId+'/file',size:bytes.length,width:1,height:1,createdAt:new Date().toISOString()});await app.store.persist();
  const input={tool:'image',prompt:'把背景改为绿色',assetIds:[sourceId],regionEdit:{sourceId},regionOperationId:operationId,settings:{ratio:'auto',imageResolution:'1k',format:'png'}};
  const tasks=await Promise.all(Array.from({length:8},()=>call('/creative/jobs',{body:input,status:202})));
  assert.equal(new Set(tasks.map(task=>task.id)).size,1);assert.equal(app.store.creativeJobs.size,1);const taskId=tasks[0].id;
  let task;for(let attempt=0;attempt<100;attempt++){task=await call('/creative/jobs/'+taskId);if(['failed','succeeded','cancelled'].includes(task.status))break;await delay(10);}
  assert(['failed','succeeded','cancelled'].includes(task.status));
  const found=await call('/creative/region-operations/'+operationId);assert.equal(found.id,taskId);assert.equal(found.regionOperationId,operationId);assert.equal(found.regionOperationFingerprint,undefined);
  const conflict=await call('/creative/jobs',{body:{...input,prompt:'另一个费用请求'},status:409});assert.equal(conflict.code,'REGION_OPERATION_CONFLICT');
  app.store.creativeJobs.get(taskId).status='failed';await app.store.persist();
  const retry=await call('/creative/jobs/'+taskId+'/retry',{body:{},status:409});assert.equal(retry.code,'REGION_OPERATION_NEW_REQUIRED');
  await call('/creative/region-operations/'+crypto.randomUUID(),{status:404});
  const stored=app.store.creativeJobs.get(taskId);Object.assign(stored,{status:'failed',billingSubmission:'unknown',checkpoint:{pending:{'image:0:0':true}}});await app.store.persist();
  await app.close();await start();
  const reloaded=await call('/creative/region-operations/'+operationId);assert.equal(reloaded.id,taskId);assert.equal(reloaded.billingSubmission,'unknown');
  const duplicate=await call('/creative/jobs',{body:input,status:202});assert.equal(duplicate.id,taskId);assert.equal(duplicate.billingSubmission,'unknown');assert.equal(app.store.creativeJobs.size,1);assert.equal(upstreamCalls,0);
});
