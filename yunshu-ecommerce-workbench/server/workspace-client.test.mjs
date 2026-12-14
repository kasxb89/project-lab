import test from 'node:test';
import assert from 'node:assert/strict';

const client=()=>import('../src/workspace-client.mjs?test='+crypto.randomUUID());
test('两账号浏览器备份及首页材料交接使用独立命名空间，local旧稿保持可读',async()=>{
 const local=await client(),a=await client(),b=await client();local.initializeWorkspaceClient('local');a.initializeWorkspaceClient('user_a');b.initializeWorkspaceClient('user_b');
 const storage=new Map();for(const module of [local,a,b])for(const key of ['creation.draft.video','processing.draft./editor','replica.initialAssets','agentCloud.draft'])storage.set(module.workspaceStorageKey(key),module===local?'local':module===a?'A':'B');
 for(const key of ['creation.draft.video','processing.draft./editor','replica.initialAssets','agentCloud.draft']){assert.equal(storage.get(local.workspaceStorageKey(key)),'local');assert.equal(storage.get(a.workspaceStorageKey(key)),'A');assert.equal(storage.get(b.workspaceStorageKey(key)),'B');assert.equal(local.workspaceStorageKey(key),key);}
});
test('旧页延迟写保留原工作区验证头，不能跟随新登录会话切换',async t=>{
 const previous=globalThis.fetch;const requests=[];globalThis.fetch=async(path,options)=>{requests.push({path,options});return new Response('{}');};t.after(()=>globalThis.fetch=previous);
 const old=await client(),fresh=await client();old.initializeWorkspaceClient('user_a');fresh.initializeWorkspaceClient('user_b');
 assert.throws(()=>old.initializeWorkspaceClient('user_b'),/不能切换/);
 await fresh.workspaceFetch('/api/records/draft',{method:'POST',body:'{}'});await old.workspaceFetch('/api/records/draft',{method:'POST',body:'{}',headers:{'Content-Type':'application/json','X-Workspace-Owner':'user_b'}});
 assert.equal(requests[0].options.headers.get('X-Workspace-Owner'),'user_b');assert.equal(requests[1].options.headers.get('X-Workspace-Owner'),'user_a');assert.equal(requests[1].options.headers.get('Content-Type'),'application/json');assert.equal(requests[1].options.credentials,'same-origin');
});
