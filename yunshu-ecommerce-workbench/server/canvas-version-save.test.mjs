import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from './app.mjs';

async function fixture(t){
 const dataDir=await mkdtemp(join(tmpdir(),'yunshu-canvas-version-')),tokens={one:'canvas-version-owner-one-token-0001',two:'canvas-version-owner-two-token-0002'};
 const app=await createApp({dataDir,providerMode:'mock',sessionConfig:{tokens:Object.entries(tokens).map(([ownerId,token])=>({ownerId,token})),secret:'canvas-version-test-signing-secret-0000000001'}});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+app.server.address().port;
 const call=async(path,{owner='one',method='GET',body}={})=>{const response=await fetch(base+'/api/records/'+path,{method,headers:{Authorization:'Bearer '+tokens[owner],...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:response.status,value:await response.json()};};
 return {call};
}
test('canvas PATCH：同版本同时保存仅一个成功，另一个409且不覆盖',async t=>{
 const {call}=await fixture(t),created=await call('canvas',{method:'POST',body:{title:'初稿',data:{nodes:[]}}});assert.equal(created.status,201);const {id,updatedAt}=created.value;
 const results=await Promise.all(['甲稿','乙稿'].map(title=>call('canvas/'+id,{method:'PATCH',body:{title,data:{nodes:[],note:title},expectedUpdatedAt:updatedAt}})));
 assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);assert.equal(results.find(x=>x.status===409).value.code,'CANVAS_VERSION_CONFLICT');
 const winner=results.find(x=>x.status===200).value,current=(await call('canvas/'+id)).value;assert.equal(current.title,winner.title);assert.equal(current.data.note,winner.title);assert(Date.parse(current.updatedAt)>Date.parse(updatedAt));
 const stale=await call('canvas/'+id,{method:'PATCH',body:{title:'旧稿覆盖',expectedUpdatedAt:updatedAt}});assert.equal(stale.status,409);assert.equal((await call('canvas/'+id)).value.title,winner.title);
});
test('canvas版本：即使同毫秒提交，updatedAt仍严格单调',async t=>{
 const {call}=await fixture(t),created=(await call('canvas',{method:'POST',body:{title:'初稿',data:{nodes:[]}}})).value;let version=created.updatedAt;const original=Date.now;Date.now=()=>Date.parse(created.updatedAt);
 try{for(let index=0;index<4;index++){const result=await call('canvas/'+created.id,{method:'PATCH',body:{title:'稿'+index,expectedUpdatedAt:version}});assert.equal(result.status,200);assert.equal(Date.parse(result.value.updatedAt),Date.parse(version)+1);version=result.value.updatedAt;}}finally{Date.now=original;}
});
test('canvas版本：归属检查先于版本错误，其他owner不可读取或修改',async t=>{
 const {call}=await fixture(t),created=(await call('canvas',{method:'POST',body:{title:'私有画布',data:{nodes:[]}}})).value;
 const hidden=await call('canvas/'+created.id,{owner:'two',method:'PATCH',body:{title:'越权',expectedUpdatedAt:'bad'}});assert.equal(hidden.status,404);assert.notEqual(hidden.value.code,'CANVAS_VERSION_INVALID');assert.equal((await call('canvas/'+created.id)).value.title,'私有画布');
});
test('canvas版本：无效前提400；旧无前提调用与非canvas记录保持兼容',async t=>{
 const {call}=await fixture(t),created=(await call('canvas',{method:'POST',body:{title:'画布',data:{nodes:[]}}})).value;
 const invalid=await call('canvas/'+created.id,{method:'PATCH',body:{title:'非法覆盖',expectedUpdatedAt:17}});assert.equal(invalid.status,400);assert.equal(invalid.value.code,'CANVAS_VERSION_INVALID');assert.equal((await call('canvas/'+created.id)).value.title,'画布');
 const legacy=await call('canvas/'+created.id,{method:'PATCH',body:{title:'兼容旧客户端'}});assert.equal(legacy.status,200);
 const prompt=(await call('prompt',{method:'POST',body:{title:'提示词',data:{text:'a'}}})).value;
 const nonCanvas=await call('prompt/'+prompt.id,{method:'PATCH',body:{title:'更新提示词',expectedUpdatedAt:'ignored'}});assert.equal(nonCanvas.status,200);assert.equal(nonCanvas.value.title,'更新提示词');
});
