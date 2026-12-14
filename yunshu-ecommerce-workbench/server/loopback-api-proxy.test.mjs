import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createLoopbackApiProxy } from './loopback-api-proxy.mjs';

const listen=server=>new Promise(done=>server.listen(0,'127.0.0.1',()=>done(server.address().port)));
const close=server=>new Promise(done=>{server.close(done);server.closeAllConnections();});
async function fixture(t,handler){let calls=0;const captured=[];const upstream=http.createServer((request,response)=>{calls++;handler(request,response);}),targetPort=await listen(upstream);
 const proxy=createLoopbackApiProxy({requestImpl:(options,callback)=>{assert.equal(options.hostname,'127.0.0.1');assert.equal(options.port,4174);assert.equal(options.agent,false);captured.push(options);return http.request({...options,port:targetPort},callback);}}),port=await listen(proxy);
 t.after(async()=>{await close(proxy);await close(upstream);});return{port,captured,get calls(){return calls;}};
}
const call=(port,{path='/api/test',method='GET',headers={},body}={})=>new Promise((done,reject)=>{const request=http.request({hostname:'127.0.0.1',port,path,method,headers},response=>{const chunks=[];response.on('data',chunk=>chunks.push(chunk));response.on('end',()=>done({status:response.statusCode,headers:response.headers,body:Buffer.concat(chunks)}));response.on('error',reject);});request.on('error',reject);request.end(body);});

test('proxy preserves authentication, body, Range, status and multiple cookies without trusting forwarding or hop headers',async t=>{
 let received;
 const env=await fixture(t,async(request,response)=>{const chunks=[];for await(const chunk of request)chunks.push(chunk);received={method:request.method,url:request.url,headers:request.headers,body:Buffer.concat(chunks)};response.writeHead(206,{'Set-Cookie':['one=1; HttpOnly','two=2; SameSite=Strict'],'Content-Range':'bytes 0-2/10','Content-Type':'application/octet-stream',Connection:'close, x-private-response','X-Private-Response':'remove'});response.end(Buffer.from([0,1,255]));});
 const body=Buffer.from([0,255,13,10]),reply=await call(env.port,{method:'POST',path:'/api/creative/jobs?target=https://ignored.invalid',headers:{Authorization:'Bearer controlled-session',Cookie:'yunshu_identity=controlled-cookie',Range:'bytes=0-2',Origin:'http://localhost:5173','X-Workspace-Owner':'local','X-Client-Source':'miniapp','X-Forwarded-Host':'forged.invalid',Forwarded:'forged','X-Real-IP':'192.0.2.1',Connection:'close, x-private-request','X-Private-Request':'remove'},body});
 assert.equal(env.calls,1);assert.deepEqual(received.body,body);assert.equal(received.headers.authorization,'Bearer controlled-session');assert.equal(received.headers.cookie,'yunshu_identity=controlled-cookie');assert.equal(received.headers.range,'bytes=0-2');assert.equal(received.headers.origin,'http://localhost:5173');assert.equal(received.headers['x-workspace-owner'],'local');
 for(const key of ['forwarded','x-real-ip','x-forwarded-host','x-private-request'])assert.equal(received.headers[key],undefined);
 assert.equal(reply.status,206);assert.deepEqual(reply.body,Buffer.from([0,1,255]));assert.deepEqual(reply.headers['set-cookie'],['one=1; HttpOnly','two=2; SameSite=Strict']);assert.equal(reply.headers['content-range'],'bytes 0-2/10');assert.equal(reply.headers['x-private-response'],undefined);
 assert.equal(env.captured[0].path,'/api/creative/jobs?target=https://ignored.invalid');
});

test('SSE reaches the client before upstream completion and a rejected POST is sent only once with sanitized errors',async t=>{
 let finish;
 const env=await fixture(t,(request,response)=>{if(request.url==='/api/events'){response.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});response.write('data: first\n\n');finish=()=>response.end('data: last\n\n');}else request.socket.destroy(new Error('controlled-private-key-must-not-echo'));});
 const incoming=await new Promise((done,reject)=>{http.get({hostname:'127.0.0.1',port:env.port,path:'/api/events'},done).on('error',reject);});
 const [first]=await once(incoming,'data');assert.match(first.toString(),/data: first/);assert.equal(incoming.complete,false);const ended=once(incoming,'end');incoming.resume();finish();await ended;
 const result=await call(env.port,{path:'/api/creative/jobs',method:'POST',headers:{Authorization:'Bearer controlled-private-token'},body:'{}'});assert.equal(result.status,502);assert.equal(env.calls,2);assert.equal(env.captured.filter(value=>value.method==='POST').length,1);assert.doesNotMatch(result.body.toString(),/controlled-private|Bearer|4174|socket/);
});

test('proxy rejects ambiguous/non-API paths and rebinding Host, and returns redirects without following or changing its fixed target',async t=>{
 const env=await fixture(t,(_request,response)=>{response.writeHead(307,{Location:'https://external.invalid/keep'});response.end();});
 for(const path of ['http://external.invalid/api/test','//external.invalid/api/test','/api/../private','/api/%2e%2e/private','/api/%252fprivate','/api/%5cprivate','/private','/api/test#hidden'])assert.equal((await call(env.port,{path})).status,400,path);
 assert.equal((await call(env.port,{headers:{Host:'external.invalid:'+env.port}})).status,400);assert.equal(env.calls,0);
 const response=await call(env.port);assert.equal(response.status,307);assert.equal(response.headers.location,'https://external.invalid/keep');assert.equal(env.calls,1);
});

test('public case media is readable through the mini entry with HEAD/Range, while source writes and non-media stay blocked',async t=>{
 const bytes=Buffer.from([0,1,2,3,254,255]);
 const env=await fixture(t,(request,response)=>{
   if(request.method==='HEAD'){response.writeHead(200,{'Content-Type':'image/jpeg','Content-Length':bytes.length});response.end();return;}
   assert.equal(request.headers.range,'bytes=1-3');response.writeHead(206,{'Content-Type':'video/mp4','Content-Range':'bytes 1-3/6','Content-Length':3});response.end(bytes.subarray(1,4));
 });
 const head=await call(env.port,{method:'HEAD',path:'/source/case-cover-01.jpg'});
 assert.equal(head.status,200);assert.equal(head.headers['content-type'],'image/jpeg');assert.equal(head.body.length,0);
 const range=await call(env.port,{path:'/source/case-video-01.mp4',headers:{Range:'bytes=1-3'}});
 assert.equal(range.status,206);assert.equal(range.headers['content-range'],'bytes 1-3/6');assert.deepEqual(range.body,bytes.subarray(1,4));
 for(const path of ['/source/cases.json','/source/page.html','/source/.env','/source/nested/file.png','/source/../private.png','/source/%2e%2e/private.png','/source/%252e%252e/private.png','/source/cover.jpg?file=private','/source/%63over.jpg'])
   assert.equal((await call(env.port,{path})).status,400,path);
 for(const method of ['POST','PATCH','DELETE'])assert.equal((await call(env.port,{path:'/source/case-cover-01.jpg',method,body:'blocked'})).status,400,method);
 assert.equal(env.calls,2,'blocked source requests must never reach the backend');
});
