import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.mjs';

async function fixture(t) {
 const dataDir=await mkdtemp(join(tmpdir(),'yunshu-agent-rename-'));
 const tokens={alice:'agent-rename-alice-token-at-least-24',bob:'agent-rename-bob-token-at-least-24'};
 let app,base,requests=0;
 const options={dataDir,providerMode:'live',providerConfig:{textBaseUrl:'https://agent-rename.invalid/v1',textModel:'fixture-only',textKey:'fixture-private-key'},sessionConfig:{tokens:Object.entries(tokens).map(([ownerId,token])=>({ownerId,token})),secret:'agent-rename-fixture-session-secret-32'},fetchImpl:async()=>{requests++;assert.fail('会话重命名不得触发任何模型请求');}};
 const boot=async()=>{app=await createApp(options);base='http://127.0.0.1:'+(await app.listen(0)).port;};await boot();
 t.after(async()=>{await app?.close();await rm(dataDir,{recursive:true,force:true});});
 const call=async(path,{method='GET',body,owner='alice',expected=200,headers={}}={})=>{
  const response=await fetch(base+'/api/agent/sessions'+path,{method,headers:{Authorization:'Bearer '+tokens[owner],...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)}),value=await response.json();assert.equal(response.status,expected,JSON.stringify(value));return value;
 };
 return {call,get requests(){return requests;},get app(){return app;},restart:async()=>{await app.close();await boot();}};
}

test('Agent真实HTTP重命名trim标题并返回完整view，保留run与时间，重启后保持；无模型请求',async t=>{
 const f=await fixture(t),session=await f.call('',{method:'POST',body:{prompt:'原始用户想法',approvalMode:'request'},expected:201}),originalRuns=structuredClone(session.runs);
 const renamed=await f.call('/'+session.id,{method:'PATCH',body:{title:'  杯子广告方案  '}});
 assert.equal(renamed.id,session.id);assert.equal(renamed.title,'杯子广告方案');assert.equal(renamed.createdAt,session.createdAt);assert(Number.isFinite(Date.parse(renamed.updatedAt)));assert.deepEqual(renamed.runs,originalRuns);
 assert.equal((await f.call('')).find(item=>item.id===session.id).title,'杯子广告方案');assert.equal((await f.call('/'+session.id)).title,'杯子广告方案');assert.equal(f.app.store.maps.creativeJobs.size,0);assert.equal(f.requests,0);
 await f.restart();const restored=await f.call('/'+session.id);assert.equal(restored.title,'杯子广告方案');assert.deepEqual(restored.runs,originalRuns);assert.equal(f.requests,0);
 const sixty='字'.repeat(60);assert.equal((await f.call('/'+session.id,{method:'PATCH',body:{title:' '+sixty+' '}})).title,sixty);
});

test('非法title/额外字段不能修改runs、owner或状态，归档与跨owner均404',async t=>{
 const f=await fixture(t),session=await f.call('',{method:'POST',body:{prompt:'保留的会话',approvalMode:'request'},expected:201});
 for(const body of[{},null,[],{title:''},{title:' \n\t '},{title:123},{title:'字'.repeat(61)},{title:'伪造',ownerId:'bob'},{title:'伪造',runs:[]},{title:'伪造',status:'succeeded'},{title:'伪造',archived:true},JSON.parse('{"title":"伪造","__proto__":{"ownerId":"bob"}}')])await f.call('/'+session.id,{method:'PATCH',body,expected:400});
 assert.equal((await f.call('/'+session.id)).title,session.title);assert.deepEqual((await f.call('/'+session.id)).runs,session.runs);
 await f.call('/'+session.id,{method:'PATCH',owner:'bob',body:{title:'跨账户改名'},expected:404});
 const spoof=await f.call('/'+session.id,{method:'PATCH',owner:'bob',headers:{'X-Workspace-Owner':'alice'},body:{title:'伪造账户header'},expected:409});assert.equal(spoof.code,'WORKSPACE_CHANGED');
 await f.call('/'+session.id,{owner:'bob',expected:404});assert.deepEqual(await f.call('',{owner:'bob'}),[]);
 const own=await f.call('',{method:'POST',owner:'bob',body:{prompt:'Bob会话',approvalMode:'request'},expected:201});assert.equal((await f.call('/'+own.id,{method:'PATCH',owner:'bob',body:{title:'Bob新标题'}})).title,'Bob新标题');assert.equal((await f.call('/'+session.id)).title,session.title);
 await f.call('/'+session.id+'/cancel',{method:'POST',expected:202});await f.call('/'+session.id,{method:'DELETE'});const result=await f.call('/'+session.id,{method:'PATCH',body:{title:'改归档'},expected:404});assert.equal(result.code,'NOT_FOUND');assert.equal(f.requests,0);assert.equal(f.app.store.maps.creativeJobs.size,0);
});
