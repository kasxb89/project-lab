import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.mjs';
import { createCreationContentProxy, creationContentConfigFromEnv } from './creation-content-proxy.mjs';

const id = 'cc_' + 'a'.repeat(64), assetPath = '/api/creation/assets/' + id;
const png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.from('controlled-public-image-body')]);
const video = Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypmp42'),Buffer.from('controlled-public-video-body')]);
const mode = {promptPlaceholder:{zh:'后台输入提示'},title:{zh:'后台标题'},description:{zh:'后台描述'},categories:[],templates:[],presets:[]};
const document = {success:true,message:'',data:{schemaVersion:1,revision:'controlled-revision',image:mode,video:mode}};
const listen = server => new Promise(done => server.listen(0,'127.0.0.1',()=>done(server.address().port)));
const close = server => new Promise(done => {server.close(done);server.closeAllConnections();});
async function fixture(t, handler, {configured=true, fetchOverride, timeoutMs}={}) {
  const seen=[];
  const upstream=http.createServer((request,response)=>{seen.push({path:request.url,method:request.method,headers:request.headers});handler(request,response);});
  const port=await listen(upstream),base='http://127.0.0.1:'+port;
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-public-content-'));
  const transport=fetchOverride||((address,options)=>{assert.equal(new URL(address).origin,base,'external requests forbidden');assert.equal(options.redirect,'error');return fetch(address,options);});
  const app=await createApp({dataDir,ossArtifactBridge:null,providerMode:'mock',stepMs:0,fetchImpl:transport,sessionConfig:{tokens:[{ownerId:'controlled-public-content',token:'controlled-workspace-secret'}],secret:'controlled-public-content-session-secret'},providerConfig:configured?{creationContent:{baseUrl:base+'/harness',...(timeoutMs?{timeoutMs}: {})}}:{}});
  await app.listen(0);
  t.after(async()=>{await app.close();await close(upstream);await rm(dataDir,{recursive:true,force:true});});
  return {app,seen,base:'http://127.0.0.1:'+app.server.address().port};
}
function request(base,{path='/api/creation/content',method='GET',headers={},body}={}) {
  const target=new URL(base);
  if (body !== undefined) headers = {'Content-Length':Buffer.byteLength(body),...headers};
  return new Promise((done,reject)=>{const req=http.request({hostname:target.hostname,port:target.port,path,method,headers},res=>{const parts=[];res.on('data',chunk=>parts.push(chunk));res.on('end',()=>done({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts)}));res.on('error',reject);});req.on('error',reject);req.end(body);});
}
const reply=(response,{mime='image/png',body=png,status=200,headers={}}={})=>{response.writeHead(status,{'Content-Type':mime,'Content-Length':body.length,ETag:'"'+id+'"','Cache-Control':'public, max-age=31536000, immutable',...headers});response.end(body);};

test('published content is public, retains the Go envelope and never forwards workspace credentials',async t=>{
  const f=await fixture(t,(_req,res)=>{const bytes=Buffer.from(JSON.stringify(document));reply(res,{mime:'application/json; charset=utf-8',body:bytes,headers:{'Set-Cookie':'private-admin=must-not-forward','X-Admin-Secret':'must-not-forward'}});});
  const result=await request(f.base,{headers:{Authorization:'Bearer controlled-workspace-secret',Cookie:'private-cookie=controlled','X-Workspace-Owner':'controlled-public-content','X-Forwarded-Host':'external.invalid',Origin:f.base}});
  assert.equal(result.status,200);assert.deepEqual(JSON.parse(result.body),document);assert.equal(result.headers['cache-control'],'no-cache');assert.equal(result.headers['x-content-type-options'],'nosniff');
  assert.equal(f.seen.length,1);assert.equal(f.seen[0].path,'/harness/api/creation/content');assert.equal(f.seen[0].headers['accept-encoding'],'identity');
  for(const key of ['authorization','cookie','x-workspace-owner','x-forwarded-host','origin'])assert.equal(f.seen[0].headers[key],undefined,key);
  assert.equal(result.headers['set-cookie'],undefined);assert.equal(result.headers['x-admin-secret'],undefined);
  assert.equal((await request(f.base,{path:'/api/assets'})).status,401,'private workspace API still requires its normal authentication');
  assert.equal(f.app.store.maps.assets.size,0);assert.equal(f.app.store.maps.creativeJobs.size,0);
});

test('CMS image/media GET and HEAD preserve immutable identity without response cookies or HTML',async t=>{
  const f=await fixture(t,(req,res)=>reply(res,{body:png,headers:{'Last-Modified':'Wed, 28 Oct 2026 00:00:00 GMT','Set-Cookie':'admin=blocked'}}));
  const result=await request(f.base,{path:assetPath});assert.equal(result.status,200);assert.deepEqual(result.body,png);assert.equal(result.headers.etag,'"'+id+'"');assert.equal(result.headers['cache-control'],'public, max-age=31536000, immutable');assert.equal(result.headers['accept-ranges'],'bytes');assert.equal(result.headers['set-cookie'],undefined);
  const head=await request(f.base,{path:assetPath,method:'HEAD'});assert.equal(head.status,200);assert.equal(Number(head.headers['content-length']),png.length);assert.equal(head.headers['content-type'],'image/png');assert.equal(head.body.length,0);assert.equal(f.seen[1].method,'HEAD');
});

test('video ranges, conditional 304 and 416 survive the same-origin public media boundary',async t=>{
  const f=await fixture(t,(req,res)=>{
    if(req.headers['if-none-match']){res.writeHead(304,{ETag:'"'+id+'"'});res.end();return;}
    if(req.headers.range==='bytes=900-'){res.writeHead(416,{'Content-Range':'bytes */'+video.length});res.end('private upstream error must not leak');return;}
    const start=req.headers.range==='bytes=-4'?video.length-4:4,end=req.headers.range==='bytes=-4'?video.length-1:11;
    reply(res,{mime:'video/mp4',status:206,body:video.subarray(start,end+1),headers:{'Content-Range':`bytes ${start}-${end}/${video.length}`}});
  });
  const partial=await request(f.base,{path:assetPath,headers:{Range:'bytes=4-11','If-Range':'"'+id+'"'}});assert.equal(partial.status,206);assert.deepEqual(partial.body,video.subarray(4,12));assert.equal(partial.headers['content-range'],`bytes 4-11/${video.length}`);assert.equal(f.seen[0].headers['if-range'],'"'+id+'"');
  const suffix=await request(f.base,{path:assetPath,headers:{Range:'bytes=-4'}});assert.equal(suffix.status,206);assert.deepEqual(suffix.body,video.subarray(-4));
  const cached=await request(f.base,{path:assetPath,headers:{'If-None-Match':'"'+id+'"'}});assert.equal(cached.status,304);assert.equal(cached.headers.etag,'"'+id+'"');assert.equal(cached.body.length,0);
  const invalid=await request(f.base,{path:assetPath,headers:{Range:'bytes=900-'}});assert.equal(invalid.status,416);assert.equal(invalid.headers['content-range'],'bytes */'+video.length);assert.doesNotMatch(invalid.body.toString(),/private upstream/);
});

test('no query, encoded path, administrative write, client URL or malformed range can reach the Go target',async t=>{
  const f=await fixture(t,(_req,res)=>reply(res));
  const paths=['/api/creation/content?target=https://external.invalid','/api/creation/content?','/api/creation/%63ontent','/api/creation/content#x','/api/creation/admin/content',assetPath+'?token=private',assetPath+'/', '/api/creation/assets/cc_BAD','/api/creation/assets/%63c_'+ 'a'.repeat(64),'/api/creation/assets/'+id+'%2fprivate'];
  for(const path of paths)assert.equal((await request(f.base,{path})).status,400,path);
  for(const method of ['POST','PUT','PATCH','DELETE','OPTIONS'])assert.equal((await request(f.base,{method,body:'{}'})).status,405,method);
  for(const range of ['items=1-3','bytes=0-1,2-3','bytes=3-2','bytes=-0','bytes=9007199254740992-'])assert.equal((await request(f.base,{path:assetPath,headers:{Range:range}})).status,400,range);
  assert.equal((await request(f.base,{path:assetPath,headers:{'If-None-Match':'private-credential'}})).status,400);
  assert.equal(f.seen.length,0);
});

test('unconfigured service, upstream errors, invalid JSON/MIME/size and redirects are sanitized',async t=>{
  const missing=await fixture(t,(_req,res)=>reply(res),{configured:false});assert.equal((await request(missing.base)).status,503);assert.equal(missing.seen.length,0);
  const cases=[
    {status:302,headers:{Location:'https://external.invalid/private-token'}},
    {status:500,body:Buffer.from('private-provider-key')},
    {mime:'text/html',body:Buffer.from('<script>private</script>')},
    {mime:'application/json',body:Buffer.from('{"success":false,"message":"private-key"}')},
    {mime:'application/json',body:Buffer.from('{"success":true,"data":{"schemaVersion":2}}')},
    {mime:'application/json',body:Buffer.from('{invalid JSON')},
    {mime:'application/json',body:Buffer.from('x'),headers:{'Content-Length':4*1024*1024+1}},
  ];
  for(const item of cases){const f=await fixture(t,(_req,res)=>reply(res,item));const result=await request(f.base);assert.equal(result.status,502,JSON.stringify(item));assert.doesNotMatch(result.body.toString(),/private|external\.invalid|4174|harness|socket/);}
});

test('media MIME, signature, length and returned range must match the actual allowed file response',async t=>{
  for(const item of [
    {mime:'image/svg+xml',body:Buffer.from('<svg/>')},
    {mime:'image/png',body:Buffer.from('<html>private</html>')},
    {mime:'video/mp4',body:video,headers:{'Content-Length':100*1024*1024+1}},
    {mime:'image/png',body:png,headers:{'Content-Length':10*1024*1024+1}},
    {mime:'video/mp4',status:206,body:video.subarray(0,4),headers:{'Content-Range':`bytes 0-3/${video.length}`}},
  ]){const f=await fixture(t,(_req,res)=>reply(res,item));const result=await request(f.base,{path:assetPath,headers:item.status===206?{Range:'bytes=4-7'}:{}});assert.equal(result.status,502);}
  const notFound=await fixture(t,(_req,res)=>{res.writeHead(404);res.end('private path');});const result=await request(notFound.base,{path:assetPath});assert.equal(result.status,404);assert.doesNotMatch(result.body.toString(),/private path/);
});

test('public video streams before completion and disconnect cancels upstream without retry',async t=>{
  let finish,closed=false,calls=0;
  const f=await fixture(t,(req,res)=>{calls++;res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':video.length,ETag:'"'+id+'"'});res.write(video.subarray(0,16));finish=()=>res.end(video.subarray(16));res.once('close',()=>{closed=true;});});
  const incoming=await new Promise((done,reject)=>{http.get(f.base+assetPath,done).on('error',reject);});
  const first=await new Promise(done=>incoming.once('data',done));assert.deepEqual(first,video.subarray(0,16));assert.equal(incoming.complete,false);
  incoming.destroy();
  for(let i=0;i<30&&!closed;i++)await new Promise(done=>setTimeout(done,5));
  assert.equal(closed,true);assert.equal(calls,1);finish();
});

test('truncated/oversized JSON and a stalled content response never become a successful document',async t=>{
  const oversized=await fixture(t,(_req,res)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end('x'.repeat(4*1024*1024+1));});
  assert.equal((await request(oversized.base)).status,502);
  const stalled=await fixture(t,(_req,res)=>{res.writeHead(200,{'Content-Type':'application/json','Content-Length':100});res.write('{');},{timeoutMs:100});
  const response=await request(stalled.base);assert.equal(response.status,502);assert.equal(stalled.seen.length,1);assert.doesNotMatch(response.body.toString(),/timeout|socket|private|127\.0\.0\.1/);
});

test('only operator configuration selects a credential-free fixed upstream and default is the Go local service',()=>{
  assert.deepEqual(creationContentConfigFromEnv({}),{baseUrl:'http://127.0.0.1:4181'});
  assert.deepEqual(creationContentConfigFromEnv({CREATION_CONTENT_BASE_URL:'https://cms.example/harness',PAYMENT_BRIDGE_KEY:'not-content'}),{baseUrl:'https://cms.example/harness'});
  for(const baseUrl of ['file:///private','https://user:secret@cms.example','https://cms.example?key=private','https://cms.example?','https://cms.example#','https://cms.example#x','https://cms.example/harness/../private','https://cms.example/%2fprivate','https://cms.example/\\private'])assert.throws(()=>createCreationContentProxy({config:{baseUrl}}),/配置无效/);
});
