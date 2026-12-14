import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from './store.mjs';
import { withOwner } from './tenant-context.mjs';
import { TaskQueue } from './task-queue.mjs';
import { createCommerce } from './commerce.mjs';
import { createSpeechRoutes } from './speech-routes.mjs';

const card = 'speech-billing-test-funds';
const wav = Buffer.alloc(48); wav.write('RIFF'); wav.writeUInt32LE(40,4); wav.write('WAVEfmt ',8); wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22); wav.writeUInt32LE(24000,24); wav.writeUInt32LE(48000,28); wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34); wav.write('data',36); wav.writeUInt32LE(4,40);

async function fixture(t, { cloud = true, prices = [{ tool: 'speech', unit: 'task', credits: 7 }], holdQueue = false, loseResult = false } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(),'yunshu-speech-billing-')), store = new Store(dataDir); await store.init();
  const commerce = createCommerce({store,config:{billing:{enabled:true,prices},redeemCodes:[{id:'speech-funds',codeHash:createHash('sha256').update(card.toUpperCase()).digest('hex'),credits:10,days:30}]}});
  const state = { generations:0,clones:0 }, queue = new TaskQueue({concurrency:1}); if(holdQueue)queue.pump=()=>{};
  const provider = {speech:{info:()=>({provider:cloud?'minimax':'qwen-local',model:'controlled-speech-model',paid:cloud,configured:true}),async generate(){state.generations++;if(loseResult)throw new Error('accepted then connection lost');return{bytes:wav,provider:'controlled',model:'controlled-speech-model'};},async createVoice(){state.clones++;if(loseResult)throw new Error('accepted then connection lost');return{id:'controlled-new-voice',provider:'controlled',model:'controlled-speech-model'};}},media:{async ready(){},async duration(asset){return asset.name==='生成配音'?2:10;},async converted(){return wav;}}};
  const role = {id:crypto.randomUUID(),type:'role',title:'计费角色',data:{authorized:true,audioId:crypto.randomUUID(),voice:{id:'controlled-voice',model:'controlled-speech-model'}},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
  await withOwner('alice',async()=>{store.records.set(role.id,role);store.assets.set(role.data.audioId,{id:role.data.audioId,name:'reference.wav',mime:'audio/wav',kind:'audio'});await store.persist();});
  const json=(response,value,status=200)=>{response.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(value));};
  const readJson=async request=>{const chunks=[];for await(const chunk of request)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString()||'{}');await state.afterReadJson?.(request,body);return body;};
  const routes=createSpeechRoutes({store,provider,dataDir,readJson,json,queue,commerce});
  const server=http.createServer(async(request,response)=>withOwner(request.headers.authorization==='Bearer bob'?'bob':'alice',async()=>{try{if(!await routes.handle(request,response,new URL(request.url,'http://localhost').pathname,request.method))json(response,{},404);}catch(error){json(response,{error:error.message,code:error.code},error.status||500);}}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{routes.close();await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});await store.close();await rm(dataDir,{recursive:true,force:true});});
  const call=async(path,{body={},status=200,owner='alice'}={})=>{const response=await fetch(base+path,{method:'POST',headers:{Authorization:'Bearer '+owner,'Content-Type':'application/json'},body:JSON.stringify(body)});const value=await response.json();assert.equal(response.status,status,JSON.stringify(value));return value;};
  return{store,commerce,state,role,queue,provider,call,own:work=>withOwner('alice',work),fund:()=>withOwner('alice',()=>commerce.redeem({code:card})),async wait(id){for(let i=0;i<200;i++){const task=await withOwner('alice',()=>store.creativeJobs.get(id));if(!['queued','running'].includes(task.status))return task;await delay(5);}assert.fail('speech task did not settle');}};
}

test('音色版本在读取body后和预占前重核，换录音或版本不扣积分不克隆',async t=>{
 const env=await fixture(t,{prices:[{tool:'voice-clone',unit:'task',credits:4}]});delete env.role.data.voice;await env.fund();const original='2026-10-27T00:00:00.000Z';env.role.updatedAt=original;
 const body={referenceText:'原录音逐字稿',authorizationConfirmed:true,expectedUpdatedAt:original};
 env.state.afterReadJson=()=>{env.role.updatedAt='2026-10-27T00:00:01.000Z';};await env.call(`/api/roles/${env.role.id}/voice/quote`,{body,status:409});env.state.afterReadJson=null;
 env.role.updatedAt=original;const quote=await env.call(`/api/roles/${env.role.id}/voice/quote`,{body});env.role.updatedAt='2026-10-27T00:00:02.000Z';await env.call(`/api/roles/${env.role.id}/voice`,{body:{...body,quoteFingerprint:quote.fingerprint},status:409});
 env.role.updatedAt=original;const converted=env.provider.media.converted;env.provider.media.converted=async()=>{env.role.updatedAt='2026-10-27T00:00:03.000Z';return converted();};await env.call(`/api/roles/${env.role.id}/voice`,{body:{...body,quoteFingerprint:quote.fingerprint},status:409});env.provider.media.converted=converted;
 assert.equal(env.state.clones,0);assert.equal((await env.own(()=>env.commerce.summary())).balance,10);assert.deepEqual(await env.own(()=>env.commerce.reservations()),[]);
 const freshBody={...body,expectedUpdatedAt:env.role.updatedAt},freshQuote=await env.call(`/api/roles/${env.role.id}/voice/quote`,{body:freshBody});await env.call(`/api/roles/${env.role.id}/voice`,{body:{...freshBody,quoteFingerprint:freshQuote.fingerprint},status:201});assert.equal(env.state.clones,1);assert.equal((await env.own(()=>env.commerce.summary())).balance,6);
});

test('项目配音版本在body后及预占提交时重核，同价改对白不启动且余额原样保留',async t=>{
 const env=await fixture(t);await env.fund();const original='2026-10-27T00:00:00.000Z',project={id:crypto.randomUUID(),updatedAt:original,speech:{enabled:true,roleId:env.role.id},settings:{audio:true},analysis:{scenes:[{id:'scene',title:'镜头',dialogue:'原对白',start:0,end:1}]}};await env.own(async()=>{env.store.projects.set(project.id,project);await env.store.persist();});const body={language:'Chinese',expectedUpdatedAt:original};
 env.state.afterReadJson=()=>{project.updatedAt='2026-10-27T00:00:01.000Z';project.analysis.scenes[0].dialogue='新对白';};await env.call(`/api/projects/${project.id}/speech/quote`,{body,status:409});env.state.afterReadJson=null;project.updatedAt=original;
 const quote=await env.call(`/api/projects/${project.id}/speech/quote`,{body});project.updatedAt='2026-10-27T00:00:02.000Z';await env.call(`/api/projects/${project.id}/speech`,{body:{...body,quoteFingerprint:quote.fingerprint},status:409});project.updatedAt=original;
 const reserve=env.commerce.reserveTask;env.commerce.reserveTask=async(task,options)=>{project.updatedAt='2026-10-27T00:00:03.000Z';return reserve(task,options);};await env.call(`/api/projects/${project.id}/speech`,{body:{...body,quoteFingerprint:quote.fingerprint},status:409});env.commerce.reserveTask=reserve;
 assert.equal(env.state.generations,0);assert.equal((await env.own(()=>env.commerce.summary())).balance,10);assert.deepEqual(await env.own(()=>env.commerce.reservations()),[]);
 project.analysis.scenes[0].end=3;const freshBody={...body,expectedUpdatedAt:project.updatedAt},freshQuote=await env.call(`/api/projects/${project.id}/speech/quote`,{body:freshBody}),task=await env.call(`/api/projects/${project.id}/speech`,{body:{...freshBody,quoteFingerprint:freshQuote.fingerprint},status:202});assert.equal((await env.wait(task.id)).status,'succeeded');assert.equal(env.state.generations,1);assert.equal((await env.own(()=>env.commerce.summary())).balance,3);
});

test('云端声音在生成前校验价目表和余额，报价不调用模型，成功只消费一次',async t=>{
  const missing=await fixture(t,{prices:[]});await missing.call(`/api/roles/${missing.role.id}/speech`,{body:{text:'你好'},status:503});assert.equal(missing.state.generations,0);
  const env=await fixture(t);const quote=await env.call(`/api/roles/${env.role.id}/speech/quote`,{body:{text:'确认口播'}});assert.equal(quote.credits,7);assert.equal(env.state.generations,0);
  await env.call(`/api/roles/${env.role.id}/speech`,{body:{text:'确认口播',credits:0},status:402});assert.equal(env.state.generations,0);await env.fund();
  const job=await env.call(`/api/roles/${env.role.id}/speech`,{body:{text:'确认口播',quoteFingerprint:quote.fingerprint},status:202});assert.equal((await env.wait(job.id)).status,'succeeded');assert.equal(env.state.generations,1);assert.equal((await env.own(()=>env.commerce.summary())).balance,3);
  await env.call(`/api/roles/${env.role.id}/speech`,{body:{text:'不能借用别人音色'},owner:'bob',status:404});
});

test('本地声音默认免费，只有显式本地价格才预占；排队取消可全退',async t=>{
  const local=await fixture(t,{cloud:false,prices:[]});const job=await local.call(`/api/roles/${local.role.id}/speech`,{body:{text:'本地默认免费'},status:202});assert.equal((await local.wait(job.id)).status,'succeeded');assert.deepEqual(await local.own(()=>local.commerce.reservations()),[]);
  const env=await fixture(t,{cloud:false,holdQueue:true});await env.fund();const held=await env.call(`/api/roles/${env.role.id}/speech`,{body:{text:'本地明确配置价格'},status:202});assert.equal((await env.own(()=>env.commerce.summary())).balance,3);
  await env.call(`/api/creative/jobs/${held.id}/cancel`);assert.equal(env.state.generations,0);assert.equal((await env.own(()=>env.commerce.summary())).balance,10);
});

test('云端声音未知提交保留预占且禁止重试，不能把请求丢失当成免费失败',async t=>{
  const env=await fixture(t,{loseResult:true});await env.fund();const job=await env.call(`/api/roles/${env.role.id}/speech`,{body:{text:'未知提交'},status:202});const failed=await env.wait(job.id);assert.equal(failed.status,'failed');
  assert.equal((await env.own(()=>env.commerce.summary())).balance,3);assert.equal((await env.own(()=>env.commerce.reservations()))[0].status,'review');
  await env.call(`/api/creative/jobs/${job.id}/retry`,{status:409});assert.equal(env.state.generations,1);
});

test('云端音色创建也须独立价格和预占，未知创建不再次请求',async t=>{
  const env=await fixture(t,{prices:[{tool:'voice-clone',unit:'task',credits:4}],loseResult:true});delete env.role.data.voice;
  await env.call(`/api/roles/${env.role.id}/voice`,{body:{referenceText:'对应参考录音',authorizationConfirmed:true},status:402});assert.equal(env.state.clones,0);await env.fund();
  const quote=await env.call(`/api/roles/${env.role.id}/voice/quote`,{body:{referenceText:'对应参考录音',authorizationConfirmed:true}});assert.equal(quote.credits,4);
  await env.call(`/api/roles/${env.role.id}/voice`,{body:{referenceText:'对应参考录音',authorizationConfirmed:true,quoteFingerprint:quote.fingerprint},status:503});assert.equal(env.state.clones,1);assert.equal((await env.own(()=>env.commerce.summary())).balance,6);assert.equal((await env.own(()=>env.commerce.reservations()))[0].status,'review');
  await env.call(`/api/roles/${env.role.id}/voice`,{body:{referenceText:'对应参考录音',authorizationConfirmed:true},status:409});assert.equal(env.state.clones,1);
});
