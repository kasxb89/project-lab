import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {Writable} from 'node:stream';
import {createEcommerceOssWorker,projectEcommerceOssAsset} from './ecommerce-oss-worker.mjs';
import {createOssArtifactBridge} from './oss-artifact-bridge.mjs';

// Synthetic PG/OSS transports and in-memory bytes. No database or disk fixtures.
const owner='user_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other='user_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const id='11111111-1111-4111-8111-111111111111';
const token='synthetic-private-worker-token-0123456789';
const origin='https://yunshu-ai.oss-cn-beijing.aliyuncs.com';
const clock=Date.parse('2026-12-11T08:00:00Z');
const hash=value=>createHash('sha256').update(value).digest('hex');
const bytes=Buffer.from('synthetic!'),sha256=hash(bytes);
const identity={ownerId:owner,namespace:'assets',id};
const objectKey='products/synthetic/sources/ecommerce/owners/'+hash(owner)+'/assets/'+id;
const metadata={size:10,mime:'video/mp4',name:'测试成片.mp4',sha256,etag:'"synthetic-etag"'};
const config={mode:'proxy',baseUrl:'http://127.0.0.1:4382',sourceId:'ecommerce',tokenFile:'/synthetic-worker-token',deliveryOrigin:origin};
function signed(disposition='inline'){
  const url=new URL(origin+'/'+objectKey);
  const query={'response-content-disposition':disposition+'; filename="download"; filename*=UTF-8\'\''+encodeURIComponent(metadata.name),'x-oss-signature-version':'OSS4-HMAC-SHA256','x-oss-date':'20261211T080000Z','x-oss-expires':'900','x-oss-credential':'synthetic-access/20261211/cn-beijing/oss/aliyun_v4_request','x-oss-additional-headers':'host','x-oss-signature':'a'.repeat(64)};
  for(const [key,value] of Object.entries(query))url.searchParams.set(key,value);
  return{ready:true,url:url.href,expiresSeconds:900};
}
class Reply extends Writable{
  constructor(){super({autoDestroy:false});this.headersSent=false;this.statusCode=null;this.headers={};this.chunks=[];}
  writeHead(status,headers){assert.equal(this.headersSent,false);this.statusCode=status;this.headers=Object.fromEntries(Object.entries(headers).map(([key,value])=>[key.toLowerCase(),String(value)]));this.headersSent=true;}
  _write(chunk,_encoding,callback){this.chunks.push(Buffer.from(chunk));callback();}
}
const incoming=(method='GET',headers={})=>Object.assign(new EventEmitter(),{method,headers});
function mediaResponse(){return new Response(bytes,{headers:{'content-type':metadata.mime,'content-length':'10','x-artifact-sha256':sha256,etag:metadata.etag}});}
async function workerFixture(t,{mime='video/mp4',ready=true}={}){
  const row={id,owner_id:owner,asset:{id,ownerId:owner,source:'generated',mime,name:metadata.name,size:10}},signatures=[],queries=[];
  const record={asset_fingerprint:hash(JSON.stringify(projectEcommerceOssAsset(row))),status:ready?'archived':'pending',size:10,sha256,mime,name:metadata.name,object_key:objectKey,etag:metadata.etag};
  const rows=[row];
  const database={async query(sql,args=[]){
    queries.push(sql);
    if(sql.startsWith('SELECT current_database()'))return{rows:[{database:'yunshu_ecommerce_workbench',schema:'public'}]};
    if(sql.includes('pg_try_advisory_lock'))return{rows:[{acquired:true}]};
    if(sql.startsWith('SELECT id,owner_id,'))return{rows:rows.filter(value=>value.id===args[0]&&value.owner_id===args[1])};
    if(sql.startsWith('SELECT asset_fingerprint,status'))return{rows:[record]};
    return{rows:[]};
  }};
  const store={keyFor:()=>objectKey,uploadFile:()=>assert.fail('Location cannot upload media'),signedDownload(input){signatures.push(input);return signed(input.disposition).url;}};
  const fileSystem={realpath:async path=>path,lstat:async()=>({isDirectory:()=>true})};
  const worker=await createEcommerceOssWorker({database,store,dataDir:'/synthetic-data',token,fileSystem});
  t.after(()=>worker.close());const address=await worker.listen(0);
  const base='http://127.0.0.1:'+address.port;
  const query=new URLSearchParams({...identity,sourceId:'ecommerce',method:'GET',download:'0'});
  return{worker,store,record,row,rows,signatures,queries,base,query,headers:{Authorization:'Bearer '+token}};
}

test('private location signs only a current owned receipt, preserving GET/HEAD and Range without opening media',async t=>{
  const f=await workerFixture(t);
  assert.equal((await fetch(f.base+'/location?'+f.query)).status,401);assert.equal(f.signatures.length,0);
  for(const method of ['GET','HEAD']){
    f.query.set('method',method);
    const response=await fetch(f.base+'/location?'+f.query,{headers:{...f.headers,Range:'bytes=4-8'}});
    assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
    const result=await response.json();assert.equal(result.ready,true);assert.equal(result.expiresSeconds,900);
    assert.deepEqual(f.signatures.at(-1),{key:objectKey,filename:metadata.name,disposition:'inline',expiresSeconds:900,method});
  }
  assert.equal((await fetch(f.base+'/location?'+f.query,{method:'HEAD',headers:f.headers})).status,405);
  assert.equal(f.queries.some(sql=>/^\s*(?:UPDATE|DELETE FROM|INSERT INTO) (?:public\.)?resources\b/.test(sql)),false);
});

test('inline is video-only, while authenticated image downloads require attachment',async t=>{
  const f=await workerFixture(t,{mime:'image/png'});
  assert.equal((await fetch(f.base+'/location?'+f.query,{headers:f.headers})).status,400);assert.equal(f.signatures.length,0);
  f.query.set('download','1');
  assert.equal((await fetch(f.base+'/location?'+f.query,{headers:f.headers})).status,200);
  assert.equal(f.signatures[0].disposition,'attachment');
});

test('another owner, removed resource, changed fingerprint and unarchived work cannot receive a capability',async t=>{
  const f=await workerFixture(t);f.query.set('ownerId',other);
  assert.equal((await fetch(f.base+'/location?'+f.query,{headers:f.headers})).status,404);
  f.query.set('ownerId',owner);f.record.status='pending';
  assert.deepEqual(await(await fetch(f.base+'/location?'+f.query,{headers:f.headers})).json(),{ready:false});
  f.record.status='archived';f.row.asset.name='changed.mp4';
  assert.deepEqual(await(await fetch(f.base+'/location?'+f.query,{headers:f.headers})).json(),{ready:false});
  f.rows.length=0;assert.equal((await fetch(f.base+'/location?'+f.query,{headers:f.headers})).status,404);
  assert.equal(f.signatures.length,0);
});

test('ordinary display and native downloads redirect without forwarding browser credentials',async()=>{
  for(const [method,download] of [['GET',false],['HEAD',false],['GET',true],['HEAD',true]]){
    const calls=[],bridge=createOssArtifactBridge(config,{token,now:()=>clock,fetchImpl:async(url,init)=>{
      calls.push(url);assert.equal(url.pathname,'/location');assert.equal(url.searchParams.get('method'),method);assert.equal(url.searchParams.get('download'),download?'1':'0');
      assert.deepEqual(init.headers,{Authorization:'Bearer '+token});assert.equal(init.redirect,'error');
      return Response.json(signed(download?'attachment':'inline'));
    }}),response=new Reply(),request=incoming(method,{authorization:'Bearer browser-secret',cookie:'browser-cookie',range:'bytes=4-8'});
    assert.equal(await bridge.redirect(request,response,{...identity,download,display:!download}),true);
    assert.equal(calls.length,1);assert.equal(response.statusCode,307);assert.equal(response.headers.location,signed(download?'attachment':'inline').url);
    assert.equal(response.headers['cache-control'],'private, no-store');assert.equal(response.headers['referrer-policy'],'no-referrer');assert.equal(response.headers['x-yunshu-artifact-storage'],'oss-direct');
    assert.equal(response.chunks.length,0);assert.equal(request.headers.range,'bytes=4-8');assert(!JSON.stringify(response.headers).includes(token));
  }
});

test('default same-origin media and deployments without deliveryOrigin retain the verified proxy',async()=>{
  for(const directConfigured of [true,false]){
    const calls=[],bridge=createOssArtifactBridge({...config,...(!directConfigured?{deliveryOrigin:undefined}:{})},{token,now:()=>clock,fetchImpl:async url=>{
      calls.push(url.pathname);if(url.pathname==='/resolve')return Response.json({ready:true,metadata});if(url.pathname==='/media')return mediaResponse();assert.fail('Default/local media cannot request a direct URL');
    }}),response=new Reply();
    assert.equal(await bridge.redirect(incoming(),response,{...identity,...(!directConfigured?{display:true}:{})}),true);
    assert.deepEqual(calls,['/resolve','/media']);assert.equal(response.statusCode,200);assert.deepEqual(Buffer.concat(response.chunks),bytes);assert.equal(response.headers.location,undefined);
  }
});

test('expired capabilities and signer transport failure fall back before committing a redirect',async()=>{
  for(const failure of ['expired','network']){
    const calls=[],bridge=createOssArtifactBridge(config,{token,now:()=>clock,fetchImpl:async url=>{
      calls.push(url.pathname);
      if(url.pathname==='/location'){
        if(failure==='network')throw Error('synthetic-private-detail');
        const result=signed(),expired=new URL(result.url);expired.searchParams.set('x-oss-date','20261211T070000Z');return Response.json({...result,url:expired.href});
      }
      if(url.pathname==='/resolve')return Response.json({ready:true,metadata});return mediaResponse();
    }}),response=new Reply();
    assert.equal(await bridge.redirect(incoming(),response,{...identity,display:true}),true);assert.deepEqual(calls,['/location','/resolve','/media']);assert.equal(response.statusCode,200);assert.equal(response.headers.location,undefined);assert.deepEqual(Buffer.concat(response.chunks),bytes);
  }
});
