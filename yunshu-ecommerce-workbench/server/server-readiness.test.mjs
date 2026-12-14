import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store, readStoreSnapshot } from './store.mjs';
import { withOwner, currentOwner, withContext, currentClientSource } from './tenant-context.mjs';
import { TaskQueue } from './task-queue.mjs';
import { createApp } from './app.mjs';
import { DEFAULT_SETTINGS, DEFAULT_OPTIONS } from './validation.mjs';

const tokenA='a'.repeat(32), tokenB='b'.repeat(32);
const sessionConfig={tokens:[{ownerId:'alice',token:tokenA},{ownerId:'bob',token:tokenB}],secret:'s'.repeat(40),allowedOrigins:['https://video.example.test'],secureCookie:true};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=','base64');
const video=Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypisom'),Buffer.alloc(100)]);
async function setup(t,options={}) {
  const dataDir=await mkdtemp(join(tmpdir(),'reframe-server-'));
  const app=await createApp({dataDir,providerMode:'mock',stepMs:1,sessionConfig,...options}); const {port}=await app.listen(0);
  const base=`http://127.0.0.1:${port}`;
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  const call=async(path,{token=tokenA,method='GET',body,status=200,headers={}}={})=>{
    const response=await fetch(base+path,{method,headers:{...(token?{Authorization:`Bearer ${token}`}:{ }),...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},body:body!==undefined?JSON.stringify(body):undefined});
    const value=await response.json();assert.equal(response.status,status,JSON.stringify(value));return value;
  };
  const upload=async(kind,token=tokenA)=>{
    const form=new FormData();form.append('kind',kind);form.append('file',new Blob([kind==='reference'?video:png],{type:kind==='reference'?'video/mp4':'image/png'}),'fixture');
    const response=await fetch(base+'/api/assets',{method:'POST',headers:{Authorization:`Bearer ${token}`},body:form});assert.equal(response.status,201);return response.json();
  };
  return {app,dataDir,base,call,upload};
}

test('SQLite 首次迁移、资源归属、重启权威存储及单实例锁',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'reframe-sqlite-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  await writeFile(join(dataDir,'store.json'),JSON.stringify({assets:[{id:'old',kind:'person',name:'历史人物',createdAt:new Date().toISOString()}],jobs:[],projects:[]}));
  const store=new Store(dataDir);await store.init();assert.equal(store.assets.get('old').ownerId,'local');
  await withOwner('alice',async()=>{assert.equal(store.assets.get('old'),undefined);store.assets.set('new',{id:'new',kind:'person'});await store.persist();});
  assert.equal(store.assets.get('new'),undefined);assert.equal(readStoreSnapshot(dataDir).assets.length,2);
  const second=new Store(dataDir);await assert.rejects(second.init(),/仅支持单实例/);await second.close();
  await store.close();await writeFile(join(dataDir,'store.json'),JSON.stringify({assets:[],jobs:[],projects:[]}));
  const restarted=new Store(dataDir);await restarted.init();assert.equal(restarted.assets.get('old').name,'历史人物');
  await withOwner('alice',()=>assert.equal(restarted.assets.get('new').ownerId,'alice'));await restarted.close();
});

test('SQLite 事务写入失败不会覆盖上次持久快照，下一次可继续保存',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'reframe-transaction-'));const store=new Store(dataDir);await store.init();
  t.after(async()=>{await store.close();await rm(dataDir,{recursive:true,force:true});});
  store.assets.set('a',{id:'a',kind:'person',name:'已保存'});await store.persist();
  const broken={id:'b',kind:'person'};broken.self=broken;store.assets.set('b',broken);await assert.rejects(store.persist(),/circular/i);
  assert.deepEqual(readStoreSnapshot(dataDir).assets.map(a=>a.id),['a']);store.assets.delete('b');store.assets.get('a').name='修复后';await store.persist();assert.equal(readStoreSnapshot(dataDir).assets[0].name,'修复后');
});

test('共用队列限制并发并保持各工作区身份，停止不启动待执行任务',async()=>{
  const queue=new TaskQueue({concurrency:1});let release;const gate=new Promise(done=>{release=done;});const owners=[];
  const first=withOwner('alice',()=>queue.enqueue('first',async()=>{owners.push(currentOwner());await gate;owners.push(currentOwner());}));
  const second=withOwner('bob',()=>queue.enqueue('second',()=>owners.push(currentOwner())));
  await delay(5);assert.deepEqual(owners,['alice']);assert.deepEqual(queue.info(),{concurrency:1,active:1,queued:1});
  const closing=queue.close();release();await Promise.all([first,second,closing]);assert.deepEqual(owners,['alice','alice']);
});

test('队列执行结束后立即恢复同一任务 ID 不会与旧执行句柄冲突',async()=>{
  const queue=new TaskQueue({concurrency:1});
  assert.equal(await queue.enqueue('same-task',()=>1),1);
  assert.equal(await queue.enqueue('same-task',()=>2),2);
  await queue.close();
});

test('受控 session 拒绝无凭证及伪造 userId，同域媒体使用签名 HttpOnly cookie',async t=>{
  const env=await setup(t);await env.call('/api/health',{token:null});
  await env.call('/api/assets',{token:null,headers:{'X-User-Id':'alice'},status:401});await env.call('/api/projects',{token:'wrong',status:401});
  const response=await fetch(env.base+'/api/session',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://video.example.test'},body:JSON.stringify({token:tokenA})});assert.equal(response.status,200);
  const setCookie=response.headers.get('set-cookie');assert.match(setCookie,/HttpOnly/);assert.match(setCookie,/SameSite=Strict/);assert.match(setCookie,/Secure/);const cookie=setCookie.split(';')[0];
  assert.equal((await env.call('/api/session',{token:null,headers:{Cookie:cookie}})).ownerId,'alice');await env.call('/api/session',{token:null,headers:{Cookie:cookie+'broken'},status:401});
  await env.call('/api/projects',{headers:{Origin:'https://attacker.example'},status:403});
  const asset=await env.upload('person');const media=await fetch(env.base+asset.url,{headers:{Cookie:cookie,Range:'bytes=0-7'}});assert.equal(media.status,206);assert.equal((await media.arrayBuffer()).byteLength,8);
  assert.equal((await fetch(env.base+asset.url,{headers:{Authorization:`Bearer ${tokenB}`}})).status,404);
});

test('后台隔离素材、项目、角色、任务、引用、音色和生成媒体，输入文字不能伪造产物归属',async t=>{
  const env=await setup(t);const a=await env.upload('person');const b=await env.upload('person',tokenB);
  assert.deepEqual((await env.call('/api/assets')).map(x=>x.id),[a.id]);assert.deepEqual((await env.call('/api/assets',{token:tokenB})).map(x=>x.id),[b.id]);
  const role=await env.call('/api/records/role',{method:'POST',body:{title:'A角色',data:{imageIds:[a.id,null,''],authorized:true}},status:201});
  await env.call('/api/records/role/'+role.id,{token:tokenB,status:404});
  await env.call('/api/records/role',{token:tokenB,method:'POST',body:{data:{imageIds:[a.id]}},status:400});
  await env.call('/api/records/role',{method:'POST',body:{data:{voice:{id:'foreign-voice'}}},status:400});
  await env.call('/api/records/role/'+role.id,{method:'PATCH',body:{data:{...role.data,voice:{id:'foreign-voice'}}},status:400});
  const project=await env.call('/api/projects',{method:'POST',body:{assetIds:[a.id]},status:201});
  await env.call('/api/projects/'+project.id,{token:tokenB,status:404});await env.call('/api/projects',{token:tokenB,method:'POST',body:{assetIds:[a.id]},status:400});
  await env.call('/api/projects',{token:tokenB,method:'POST',body:{roleIds:[role.id]},status:400});
  const output='/api/outputs/'+crypto.randomUUID()+'.png';await mkdir(join(env.dataDir,'outputs'),{recursive:true});await writeFile(join(env.dataDir,'outputs',output.split('/').pop()),png);
  await withOwner('alice',async()=>{env.app.store.jobs.set('saved-output',{id:'saved-output',status:'succeeded',createdAt:new Date().toISOString(),result:{imageUrl:output},events:[]});await env.app.store.persist();});
  assert.equal((await fetch(env.base+output,{headers:{Authorization:`Bearer ${tokenA}`}})).status,200);
  assert.equal((await fetch(env.base+output,{headers:{Authorization:`Bearer ${tokenB}`}})).status,404);
  await env.call('/api/projects',{token:tokenB,method:'POST',body:{instruction:output},status:201});assert.equal((await fetch(env.base+output,{headers:{Authorization:`Bearer ${tokenB}`}})).status,404);
  await env.call('/api/jobs/saved-output',{token:tokenB,status:404});assert.equal((await env.call('/api/jobs',{token:tokenB})).length,0);
});

test('重启执行未启动的持久任务，已运行任务保留 checkpoint 并且不自动重新提交',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'reframe-recovery-'));const store=new Store(dataDir);await store.init();const createdAt=new Date().toISOString();
  await withOwner('alice',async()=>{
    const reference={id:crypto.randomUUID(),kind:'reference',name:'视频',mime:'video/mp4',url:'/api/assets/source/file',duration:12,createdAt};store.assets.set(reference.id,reference);await writeFile(join(dataDir,'assets',reference.id),video);
    for(const status of ['queued','running']) {
      const project={id:crypto.randomUUID(),title:status,referenceId:reference.id,assetIds:[],frameIds:[],instruction:'',status:'analyzing',settings:structuredClone(DEFAULT_SETTINGS),options:structuredClone(DEFAULT_OPTIONS),createdAt,updatedAt:createdAt};store.projects.set(project.id,project);
      store.jobs.set(status,{id:status,projectId:project.id,kind:'analysis',mode:'mock',status,progress:0,events:[],createdAt,updatedAt:createdAt,snapshot:structuredClone(project),...(status==='running'?{checkpoint:{videoTaskId:'confirmed-paid-task'}}:{})});
    }await store.persist();
  });await store.close();
  const app=await createApp({dataDir,providerMode:'mock',stepMs:1,sessionConfig});const {port}=await app.listen(0);t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  for(let i=0;i<100;i++){const state=await (await fetch(`http://127.0.0.1:${port}/api/jobs/queued`,{headers:{Authorization:`Bearer ${tokenA}`}})).json();if(state.status==='succeeded')break;await delay(5);}
  await withOwner('alice',()=>{assert.equal(app.store.jobs.get('queued').status,'succeeded');assert.equal(app.store.jobs.get('running').status,'failed');assert.equal(app.store.jobs.get('running').checkpoint.videoTaskId,'confirmed-paid-task');});
});


for (const ownerId of ['shared-owner', 'another-owner']) test(`queued client source remains miniapp behind web work for ${ownerId}`, async () => {
  const queue = new TaskQueue({ concurrency: 1 });
  let release, began;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { began = resolve; });
  const seen = [];
  const first = withContext({ ownerId: 'shared-owner', clientSource: 'web' }, () => queue.enqueue('source-web', async () => {
    seen.push([currentOwner(), currentClientSource()]); began(); await gate;
    assert.deepEqual([currentOwner(), currentClientSource()], ['shared-owner', 'web']);
  }));
  await started;
  const second = withContext({ ownerId, clientSource: 'miniapp' }, () => queue.enqueue('source-miniapp', async () => {
    await Promise.resolve(); seen.push([currentOwner(), currentClientSource()]);
  }));
  assert.deepEqual(queue.info(), { concurrency: 1, active: 1, queued: 1 });
  release(); await Promise.all([first, second]); await queue.close();
  assert.deepEqual(seen, [['shared-owner', 'web'], [ownerId, 'miniapp']]);
  assert.equal(currentOwner(), 'local'); assert.equal(currentClientSource(), 'unknown');
});
