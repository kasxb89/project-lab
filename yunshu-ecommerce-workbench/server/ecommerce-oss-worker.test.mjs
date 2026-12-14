import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createEcommerceOssWorker, projectEcommerceOssAsset } from './ecommerce-oss-worker.mjs';

// Only resource projections and HTTP boundaries: no files or test databases.
const id='11111111-1111-4111-8111-111111111111';
const jobId='22222222-2222-4222-8222-222222222222';
const owner='user_33333333-3333-4333-8333-333333333333';
const other='user_44444444-4444-4444-8444-444444444444';
const sha=value=>createHash('sha256').update(value).digest('hex');
const asset=(patch={})=>({id,ownerId:owner,source:'generated',mime:'image/png',name:'商品.png',size:10,...patch});
const row=(patch={})=>({id,owner_id:owner,asset:asset(patch)});
const task=(patch={})=>({kind:'creativeJobs',id:jobId,owner_id:owner,task:{id:jobId,ownerId:owner,status:'succeeded',...patch}});

test('real local edits without model tasks remain eligible; linked tasks must be current and owned',()=>{
  assert.equal(projectEcommerceOssAsset(row()).id,id);
  assert.equal(projectEcommerceOssAsset(row({taskId:jobId}),[task()]).ownerId,owner);
  for(const value of [[],[task({status:'running'})],[task({mode:'mock'})],[{...task(),owner_id:other}],[task(),task()]])
    assert.equal(projectEcommerceOssAsset(row({taskId:jobId}),value),null);
});

test('uploads, extracted frames, archived records, intermediates and explicit mock lineage are not final works',()=>{
  for(const patch of [{source:'upload'},{source:'extracted'},{archived:true},{outputRole:'intermediate'},{mode:'mock'},
    {metadata:{mode:'mock'}},{result:{mode:'mock'}},{ownerId:other},{id:'../escape'},{mime:'text/html'},{size:2**40}])
    assert.equal(projectEcommerceOssAsset(row(patch)),null,JSON.stringify(patch));
});

async function fixture(t,{databaseName='yunshu_ecommerce_workbench',assets=[row()],tasks=[],metadata=null}={}){
  const queries=[],uploads=[];
  const db={async query(sql,args=[]){
    queries.push({sql,args});
    if(sql.startsWith('SELECT current_database()'))return{rows:[{database:databaseName,schema:'public'}]};
    if(sql.includes('pg_try_advisory_lock'))return{rows:[{acquired:true}]};
    if(sql.startsWith('SELECT id,owner_id,'))return{rows:assets.filter(a=>(!sql.includes(' AND id=$1')||a.id===args[0])&&(!sql.includes(' AND owner_id=$2')||a.owner_id===args[1]))};
    if(sql.startsWith('SELECT kind,id,owner_id,'))return{rows:tasks.filter(j=>j.id===args[0]&&j.owner_id===args[1])};
    if(sql.startsWith('SELECT asset_fingerprint,status'))return{rows:metadata?[metadata]:[]};
    return{rows:[]};
  }};
  const store={keyFor:({ownerId,id})=>'synthetic/'+sha(ownerId)+'/'+id,uploadFile:async input=>{uploads.push(input);throw Error('Not expected');}};
  const fs={realpath:async path=>path,lstat:async()=>({isDirectory:()=>true,isFile:()=>true,dev:1,ino:2,size:10,mtimeMs:0,ctimeMs:0})};
  const input={database:db,store,dataDir:'/synthetic-ecommerce-data',token:'synthetic-token-'.repeat(3),fileSystem:fs};
  if(databaseName!=='yunshu_ecommerce_workbench')return{input,queries};
  const worker=await createEcommerceOssWorker(input);t.after(()=>worker.close());
  return{worker,queries,uploads,assets,store};
}

test('an anime or third database is rejected before a metadata table can be created',async t=>{
  const f=await fixture(t,{databaseName:'yunshu_anime'});
  await assert.rejects(createEcommerceOssWorker(f.input),{code:'ECOMMERCE_OSS_DATABASE_SCOPE_INVALID'});
  assert.equal(f.queries.some(q=>q.sql.includes('CREATE TABLE')),false);
});

test('resolver never reveals another owner, removed works, or mock-derived local edits',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.worker.resolve({ownerId:other,namespace:'assets',id}),{status:404});
  await assert.rejects(f.worker.resolve({ownerId:owner,namespace:'outputs',id}),{status:400});
  assert.deepEqual(await f.worker.resolve({ownerId:owner,namespace:'assets',id}),{ready:false});
  f.assets[0].asset.processing={sourceAssetIds:[jobId]};
  f.assets.push({id:jobId,owner_id:owner,asset:{...asset({id:jobId,mode:'mock'})}});
  await assert.rejects(f.worker.resolve({ownerId:owner,namespace:'assets',id}),{status:404});
  f.assets.length=0;
  await assert.rejects(f.worker.resolve({ownerId:owner,namespace:'assets',id}),{status:404});
  assert.equal(f.uploads.length,0);
});

test('private worker HTTP requires its service token and validates each requested source and owner',async t=>{
  const f=await fixture(t),address=await f.worker.listen(0),url='http://127.0.0.1:'+address.port;
  assert.equal((await fetch(url+'/health')).status,401);
  const headers={Authorization:'Bearer '+'synthetic-token-'.repeat(3)};
  const health=await fetch(url+'/health',{headers});assert.equal(health.status,200);
  assert.equal((await health.json()).sourceId,'ecommerce');
  const query=new URLSearchParams({ownerId:other,namespace:'assets',id,sourceId:'ecommerce'});
  assert.equal((await fetch(url+'/resolve?'+query,{headers})).status,404);
  query.set('ownerId',owner);query.set('sourceId','business');
  assert.equal((await fetch(url+'/resolve?'+query,{headers})).status,400);
  assert.equal(f.queries.some(q=>/^\s*(?:UPDATE|DELETE FROM|INSERT INTO) (?:public\.)?resources\b/.test(q.sql)),false);
});
