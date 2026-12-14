import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createEcommerceOssWorker} from './ecommerce-oss-worker.mjs';

// In-memory PG contract and filesystem metadata only; no DB, files or OSS calls.
const owner='user_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const id1='11111111-1111-4111-8111-111111111111',id2='22222222-2222-4222-8222-222222222222';
const digest=createHash('sha256').update('synthetic!').digest('hex');
const row=id=>({id,owner_id:owner,asset:{id,ownerId:owner,source:'generated',mime:'video/mp4',name:'成片.mp4',size:10,createdAt:'2026-12-11T00:00:00.000Z'}});
const recordKey=(ownerId,id)=>ownerId+':'+id;
async function fixture(t,{rows=[row(id1)],limit=1,uploadFailure=false}={}){
  let clock=Date.parse('2026-12-11T00:00:01Z'),locked=false,ticks=0;
  const metadata=new Map(),queries=[],uploads=[];
  const db={async query(sql,args=[]){
    queries.push(sql);
    if(sql.startsWith('SELECT current_database()'))return{rows:[{database:'yunshu_ecommerce_workbench',schema:'public'}]};
    if(sql.includes('pg_try_advisory_lock')){const acquired=!locked;locked=true;return{rows:[{acquired}]};}
    if(sql.includes('pg_advisory_unlock')){locked=false;return{rows:[{released:true}]};}
    if(sql.startsWith('CREATE TABLE'))return{rows:[]};
    if(sql.startsWith('SELECT id,owner_id,')){
      let result=rows.filter(item=>sql.includes('ORDER BY id')?item.id>args[0]:item.id===args[0]&&(!args[1]||item.owner_id===args[1]));
      if(sql.includes('ORDER BY id'))result=result.sort((a,b)=>a.id.localeCompare(b.id)).slice(0,args[1]);
      return{rows:structuredClone(result)};
    }
    if(sql.startsWith('SELECT kind,id,owner_id,'))return{rows:[]};
    if(sql.startsWith('INSERT INTO public.ecommerce_oss_artifacts')){
      const key=recordKey(args[0],args[1]),old=metadata.get(key);
      if(!old||old.asset_fingerprint!==args[3]||old.status==='unavailable')metadata.set(key,{...old,owner_id:args[0],resource_id:args[1],source_id:args[2],asset_fingerprint:args[3],name:args[4],mime:args[5],size:args[6],status:'pending',attempts:old?.attempts||0,updated_at:++ticks});
      return{rows:[]};
    }
    if(sql.startsWith('SELECT owner_id,resource_id,'))return{rows:structuredClone([...metadata.values()].filter(value=>['pending','failed'].includes(value.status)&&(!value.next_retry_at||Date.parse(value.next_retry_at)<=clock)).sort((a,b)=>a.updated_at-b.updated_at).slice(0,args[1]))};
    if(sql.startsWith('SELECT asset_fingerprint,status'))return{rows:metadata.has(recordKey(args[0],args[1]))?[structuredClone(metadata.get(recordKey(args[0],args[1])))]:[]};
    if(sql.startsWith('SELECT status,count(*)')){
      const result={};for(const value of metadata.values())result[value.status]=(result[value.status]||0)+1;
      return{rows:Object.entries(result).map(([status,count])=>({status,count:String(count)}))};
    }
    if(sql.startsWith('UPDATE public.ecommerce_oss_artifacts')){
      if(sql.includes("error_code='ARCHIVE_INTERRUPTED'"))return{rows:[]};
      const value=metadata.get(recordKey(args[0],args[1]));assert(value);
      if(sql.includes("SET status='archiving'")){value.status='archiving';value.attempts++;value.next_retry_at=null;}
      else if(sql.includes("SET status='archived'"))Object.assign(value,{status:'archived',size:args[3],sha256:args[4],object_key:args[5],etag:args[6],version_id:args[7],archived_at:args[8],next_retry_at:null,error_code:null});
      else if(sql.includes("SET status='failed'"))Object.assign(value,{status:'failed',error_code:args[3],next_retry_at:args[4]});
      else if(sql.includes("SET status='unavailable'"))Object.assign(value,{status:'unavailable'});
      else assert.fail('Unexpected metadata update');
      value.updated_at=++ticks;return{rows:[]};
    }
    assert.fail('Unexpected query in in-memory PG fixture: '+sql.slice(0,80));
  }};
  const store={keyFor:({sourceId,ownerId,id})=>`${sourceId}/${ownerId}/assets/${id}`,async uploadFile(input){uploads.push(input);if(uploadFailure)throw Error('Synthetic upload failed');return{key:this.keyFor(input),size:10,mime:input.mime,sha256:digest,etag:'"synthetic-etag"',archivedAt:new Date(clock).toISOString()};}};
  const fileSystem={realpath:async value=>value,lstat:async path=>({isDirectory:()=>!path.endsWith(id1)&&!path.endsWith(id2),isFile:()=>path.endsWith(id1)||path.endsWith(id2),dev:1,ino:2,size:10,mtimeMs:0,ctimeMs:0})};
  const input={database:db,store,dataDir:'/synthetic-owned-data',token:'synthetic-worker-token-'.repeat(2),scanLimit:1,maxUploadsPerScan:limit,now:()=>clock,fileSystem};
  const worker=await createEcommerceOssWorker(input);t.after(()=>worker.close());
  return{worker,rows,metadata,queries,uploads,input,advance(ms){clock+=ms;},allowUploads(){uploadFailure=false;}};
}

test('historical keyset discovery archives final works and repeated sweeps do not upload them again',async t=>{
  const f=await fixture(t,{rows:[row(id1),row(id2)]});
  await f.worker.scanOnce();assert.equal(f.uploads.length,1);
  await f.worker.scanOnce();assert.equal(f.uploads.length,2);
  await f.worker.scanOnce();await f.worker.scanOnce();
  assert.equal(f.uploads.length,2);assert.equal(f.worker.health().queue.archived,2);
  const resolved=await f.worker.resolve({ownerId:owner,namespace:'assets',id:id1});
  assert.equal(resolved.ready,true);assert.equal(resolved.metadata.sha256,digest);
  assert.equal(f.uploads[0].filePath,'/synthetic-owned-data/assets/'+id1);
  assert.equal(f.queries.some(sql=>/^\s*(?:UPDATE|DELETE FROM|INSERT INTO) (?:public\.)?resources\b/.test(sql)),false);
});

test('an uploaded artifact becomes unreadable immediately when its current PG resource disappears',async t=>{
  const f=await fixture(t);await f.worker.scanOnce();
  f.rows.length=0;
  await assert.rejects(f.worker.resolve({ownerId:owner,namespace:'assets',id:id1}),{status:404});
  assert.equal(f.metadata.size,1,'Archive receipts are retained, not deleted');assert.equal(f.uploads.length,1);
});

test('failed uploads retain their record and retry only after backoff without changing resources',async t=>{
  const f=await fixture(t,{uploadFailure:true});await f.worker.scanOnce();
  assert.equal(f.uploads.length,1);assert.equal(f.worker.health().queue.failed,1);
  await f.worker.scanOnce();assert.equal(f.uploads.length,1);
  f.advance(30001);f.allowUploads();await f.worker.scanOnce();
  assert.equal(f.uploads.length,2);assert.equal(f.worker.health().queue.archived,1);
});

test('the PG advisory lock prevents a second worker on the same isolated source',async t=>{
  const f=await fixture(t);
  await assert.rejects(createEcommerceOssWorker(f.input),{code:'ECOMMERCE_OSS_ALREADY_RUNNING'});
});
