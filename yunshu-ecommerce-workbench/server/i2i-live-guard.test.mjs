import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createI2ILiveGuard, I2I_LIMITS, I2I_UPLOAD_RETRY_GRANT_ID, grantI2IUploadRetry, resolveI2IPublicDns, fetchI2IPinnedHttps } from '../scripts/i2i-live-guard.mjs';
import { createApp } from './app.mjs';
import { findFfmpeg } from './providers/media-files.mjs';

const image={baseUrl:'https://toapis.cn/v1',apiKey:'fixture-only-image-secret'},text={baseUrl:'https://api.deepseek.com',apiKey:'fixture-only-deepseek-secret'};
const uploadUrl=image.baseUrl+'/uploads/images',createUrl=image.baseUrl+'/images/generations',textUrl=text.baseUrl+'/chat/completions';
const reference='https://files.toapis.com/uploads/controlled.png',result='https://files.toapis.com/generated/controlled.png',cdn='https://cdn.example.org/result.png';
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
const completed=(id='task_i2i')=>({id,status:'completed',result:{data:[{url:result}]}});
const post=(body,key=image.apiKey)=>({method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(body)});
const imageBody={model:'gpt-image-2',prompt:'private-mug-instruction',n:1,size:'9:16',resolution:'1k',response_format:'url',reference_images:[reference]};
const textBody={model:'deepseek-flash',max_tokens:4096,stream:false,thinking:{type:'disabled'},messages:[{role:'user',content:'private-text-instruction'}]};
function upload(){const body=new FormData();body.set('file',new Blob([Buffer.from([137,80,78,71])],{type:'image/png'}),'private-source-name.png');return {method:'POST',headers:{Authorization:'Bearer '+image.apiKey},body};}
const publicLookup=async()=>[{address:'93.184.216.34',family:4}];
async function fixture(t){const directory=await mkdtemp(join(tmpdir(),'yunshu-i2i-guard-'));t.after(()=>rm(directory,{recursive:true,force:true}));const ledgerPath=join(directory,'ledger.json');return {directory,ledgerPath,read:async()=>JSON.parse(await readFile(ledgerPath,'utf8')),create:(fetchImpl,extra={})=>createI2ILiveGuard({ledgerPath,image,text,fetchImpl,downloadImpl:fetchImpl,lookupImpl:publicLookup,...extra})};}

function fakeHttpsRequest(handler) {
 return (url,options,callback)=>{
  const request=new EventEmitter();
  request.end=()=>queueMicrotask(async()=>{
   try {
    const result=await handler(new URL(url),options),response=new PassThrough();
    response.statusCode=result.status??200;response.headers=result.headers??{'content-type':'application/json'};
    callback(response);response.end(result.body??JSON.stringify(result.value));
   }catch(error){request.emit('error',error);}
  });
  return request;
 };
}

test('I2I独立额度：一次真实参考上传+1k n1图生图、两次DeepSeek；网络前持久占位并去敏',async t=>{
 const f=await fixture(t);let calls=0;
 const guard=await f.create(async(url,options)=>{calls++;assert.equal((await f.read()).attempts.length,calls);assert.equal(options.redirect,'error');if(String(url)===uploadUrl)return json({success:true,data:{url:reference}});if(String(url)===createUrl)return json({id:'task_i2i',status:'queued'});return json({choices:[{message:{content:'受控回复'}}]});});
 await guard(uploadUrl,upload());await guard(createUrl,post(imageBody));await guard(textUrl,post(textBody,text.apiKey));await guard(new Request(textUrl,post(textBody,text.apiKey)));
 for(const [url,options]of[[uploadUrl,upload()],[createUrl,post(imageBody)],[textUrl,post(textBody,text.apiKey)]])await assert.rejects(guard(url,options),{code:'I2I_LIMIT_EXHAUSTED'});
 assert.equal(calls,4);const ledger=await f.read(),raw=await readFile(f.ledgerPath,'utf8');assert.deepEqual(ledger.limits,I2I_LIMITS);assert.equal(ledger.monetaryBudgetCny,null);assert.equal(ledger.uploads[0].url,reference);assert.equal(ledger.tasks[0].id,'task_i2i');
 for(const privateValue of[image.apiKey,text.apiKey,'private-mug-instruction','private-text-instruction','private-source-name','Authorization','Bearer'])assert(!raw.includes(privateValue));assert.equal((await stat(f.ledgerPath)).mode&0o777,0o600);
});

test('未上传的URL/无图/多图/错误模型或档位与其他计费接口均零网络拒绝',async t=>{
 const f=await fixture(t);let calls=0;const guard=await f.create(async()=>{calls++;return json({});});
 const images=[imageBody,{...imageBody,reference_images:[]},{...imageBody,reference_images:[reference,reference]},{...imageBody,reference_images:['https://foreign.example/input.png']},{...imageBody,resolution:'2k'},{...imageBody,n:2},{...imageBody,model:'other-image'}];
 for(const body of images)await assert.rejects(guard(createUrl,post(body)),{code:'I2I_REQUEST_DENIED'});
 for(const path of['/images/edits','/videos','/v2/video_generation','/uploads/videos','/uploads/audio','/responses'])await assert.rejects(guard(image.baseUrl+path,post(imageBody)),{code:'I2I_REQUEST_DENIED'});
 for(const body of[{...textBody,model:'deepseek-v4-pro'},{...textBody,stream:true},{...textBody,n:2},{...textBody,max_tokens:4097},{...textBody,thinking:{type:'enabled'}},{...textBody,tools:[]}])await assert.rejects(guard(textUrl,post(body,text.apiKey)),{code:'I2I_REQUEST_DENIED'});
 assert.equal(calls,0);assert.equal((await f.read()).attempts.length,0);
});

test('官方Flash视觉仅user内单张内联图，禁止外链、其它消息角色、工具与额外图片',async t=>{
 const f=await fixture(t);let calls=0;const guard=await f.create(async()=>{calls++;return json({choices:[]});});
 const picture={type:'image_url',image_url:{url:'data:image/png;base64,iVBORw==',detail:'low'}},parts=[{type:'text',text:'观察实际图片'},picture];
 for(const messages of[[{role:'system',content:parts}],[{role:'user',content:[...parts,picture]}],[{role:'user',content:[{type:'image_url',image_url:{url:reference}}]}],[{role:'tool',content:'forbidden'}]])await assert.rejects(guard(textUrl,post({...textBody,messages},text.apiKey)),{code:'I2I_REQUEST_DENIED'});
 await guard(textUrl,post({...textBody,response_format:{type:'json_object'},messages:[{role:'system',content:'返回JSON'},{role:'user',content:parts}]},text.apiKey));assert.equal(calls,1);assert.equal((await f.read()).attempts[0].images,1);
});

test('未知POST/HTTP失败不退占位，重新创建guard不重置；损坏/丢失账本与账户漂移均封闭拒绝',async t=>{
 const f=await fixture(t);let calls=0;const first=await f.create(async()=>{calls++;throw new Error(text.apiKey);});
 await assert.rejects(first(textUrl,post(textBody,text.apiKey)),error=>error.code==='I2I_NETWORK_ERROR'&&!String(error).includes(text.apiKey));
 const second=await f.create(async()=>{calls++;return json({error:'known rejection'},422);});await second(textUrl,post(textBody,text.apiKey));await assert.rejects(second(textUrl,post(textBody,text.apiKey)),{code:'I2I_LIMIT_EXHAUSTED'});assert.equal(calls,2);
 await assert.rejects(f.create(async()=>json({}),{text:{...text,apiKey:'different-fixture-secret'}}),{code:'I2I_LEDGER_INVALID'});
 await writeFile(f.ledgerPath,'{broken');await assert.rejects(second(textUrl,post(textBody,text.apiKey)),{code:'I2I_LEDGER_STORAGE'});
 await rm(f.ledgerPath);await assert.rejects(f.create(async()=>{calls++;return json({});}),{code:'I2I_LEDGER_STORAGE'});assert.equal(calls,2);
});

test('并发guard共享账本，20次并发只让两次文字POST通过；预先取消不占额度',async t=>{
 const f=await fixture(t);let calls=0;const fake=async()=>{calls++;return json({});};const[first,second]=await Promise.all([f.create(fake),f.create(fake)]);
 const controller=new AbortController();controller.abort();await assert.rejects(first(textUrl,{...post(textBody,text.apiKey),signal:controller.signal}),{name:'AbortError'});assert.equal((await f.read()).attempts.length,0);
 const results=await Promise.allSettled(Array.from({length:20},(_,i)=>(i%2?first:second)(textUrl,post(textBody,text.apiKey))));assert.equal(results.filter(item=>item.status==='fulfilled').length,2);assert.equal(calls,2);assert(results.filter(item=>item.status==='rejected').every(item=>item.reason.code==='I2I_LIMIT_EXHAUSTED'));
});

test('受限SSE透传不等待流结束，仍只占原一次文本额度并保留4096 token及字段限制', {timeout:5000}, async t=>{
 const f=await fixture(t);let calls=0,closeStream;
 const body={...textBody,stream:true,stream_options:{include_usage:true}};
 const guard=await f.create(async()=>{calls++;return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"受控片段"}}]}\n\n'));closeStream=()=>controller.close();}}),{headers:{'Content-Type':'text/event-stream'}});});
 for(const patch of[{stream:'true'},{stream:true,stream_options:undefined},{stream:true,stream_options:{include_usage:true,extra:true}},{stream:true,stream_options:{include_usage:false}},{stream:false,stream_options:{include_usage:true}},{stream:undefined,stream_options:{include_usage:true}},{max_tokens:4097}])await assert.rejects(guard(textUrl,post({...body,...patch},text.apiKey)),{code:'I2I_REQUEST_DENIED'});
 assert.equal(calls,0);assert.equal((await f.read()).attempts.length,0);
 const response=await guard(textUrl,post(body,text.apiKey));assert.equal(response.headers.get('content-type'),'text/event-stream');
 const reader=response.body.getReader(),chunk=await reader.read();assert.equal(chunk.done,false);assert.match(new TextDecoder().decode(chunk.value),/受控片段/);closeStream();await reader.cancel();
 let ledger=await f.read();assert.equal(ledger.attempts.length,1);assert.equal(ledger.attempts[0].kind,'text');assert.equal(ledger.attempts[0].maxTokens,4096);
 const restarted=await f.create(async()=>{calls++;return json({choices:[]});});await restarted(textUrl,post(textBody,text.apiKey));
 await assert.rejects(restarted(textUrl,post(body,text.apiKey)),{code:'I2I_LIMIT_EXHAUSTED'});ledger=await f.read();assert.equal(ledger.attempts.length,2);assert.equal(calls,2);assert.deepEqual(I2I_LIMITS,{image:1,text:2,imageUpload:1});
});

test('上传/任务/结果/重定向URL持久跨重启，只允许已知任务GET和登记下载，CDN无凭据',async t=>{
 const f=await fixture(t),calls=[];
 const fetchImpl=async(url,options)=>{const address=String(url);calls.push({address,options});if(address===uploadUrl)return json({success:true,data:{url:reference}});if(address===createUrl)return json({id:'task_i2i',status:'queued'});if(address===createUrl+'/task_i2i'){assert.equal(options.redirect,'error');return json(completed());}if(address===result){assert.equal(options.redirect,'manual');assert(!new Headers(options.headers).has('authorization'));return new Response(null,{status:302,headers:{location:cdn}});}if(address===cdn){assert.equal(options.redirect,'manual');assert(!new Headers(options.headers).has('authorization'));return new Response('controlled-download');}assert.fail('Unexpected fake request');};
 const first=await f.create(fetchImpl);await first(uploadUrl,upload());await first(createUrl,post(imageBody));
 const second=await f.create(fetchImpl);await second(createUrl+'/task_i2i',{headers:{Authorization:'Bearer '+image.apiKey}});const downloaded=await second(result);assert.equal(await downloaded.text(),'controlled-download');
 const third=await f.create(fetchImpl);await third(cdn);assert((await f.read()).downloads.some(item=>item.url===cdn));assert.equal(calls.filter(item=>item.options.method==='POST').length,2);
 for(const [url,options]of[[createUrl+'/not-recorded',{headers:{Authorization:'Bearer '+image.apiKey}}],[result,{headers:{Authorization:'Bearer '+image.apiKey}}],['https://foreign.example/unregistered.png',{}],[createUrl+'/task_i2i',{headers:{Authorization:'Bearer '+text.apiKey}}]])await assert.rejects(third(url,options),{code:'I2I_REQUEST_DENIED'});
});

test('CDN每跳验证公网：内网IP、DNS私网、混合DNS、非HTTPS、URL凭据全部在目标网络前拒绝',async t=>{
 for(const target of['https://127.0.0.1/private','https://[::1]/private','https://10.0.0.1/private','https://local.example/private','https://mixed.example/private','http://cdn.example.org/insecure','https://user:password@cdn.example.org/private','https://cdn.example.org/?key='+image.apiKey]){
  const f=await fixture(t),reached=[];const guard=await f.create(async(url,options)=>{const address=String(url);reached.push(address);if(address===uploadUrl)return json({success:true,data:{url:reference}});if(address===createUrl)return json(completed());if(address===result)return new Response(null,{status:302,headers:{location:target}});assert.fail('Redirect target must not be fetched');},{lookupImpl:async host=>host==='local.example'?[{address:'192.168.1.2'}]:host==='mixed.example'?[{address:'93.184.216.34'},{address:'10.0.0.1'}]:publicLookup()});
  await guard(uploadUrl,upload());await guard(createUrl,post(imageBody));await assert.rejects(guard(result),{code:'I2I_PUBLIC_URL_REQUIRED'});assert.equal(reached.length,3);assert.equal((await f.read()).attempts.filter(item=>item.kind==='image').length,1);
 }
});

test('DoH固定公网IP且保持Host/SNI/证书校验，A和AAAA均校验；不使用系统fake-IP',async()=>{
 const calls=[];
 const requestImpl=fakeHttpsRequest((url,options)=>{
  calls.push({url,options});assert.equal(url.hostname,'cloudflare-dns.com');assert.equal(options.headers.Host,'cloudflare-dns.com');
  assert.equal(options.servername,'cloudflare-dns.com');assert.equal(options.rejectUnauthorized,true);assert.equal(options.agent,false);assert.equal(options.autoSelectFamily,false);
  assert.equal(options.headers.accept,'application/dns-json');assert(!('authorization' in options.headers));
  options.lookup('cloudflare-dns.com',{all:true},(error,addresses)=>{assert.ifError(error);assert.deepEqual(addresses,[{address:'1.1.1.1',family:4}]);});
  const type=Number(url.searchParams.get('type'));assert.equal(url.searchParams.get('name'),'files.toapis.com');
  return {value:{Status:0,Question:[{name:'files.toapis.com.',type}],Answer:type===1?[{type:5,data:'cdn.example.org.'},{type:1,data:'93.184.216.34'}]:[{type:28,data:'2606:4700:4700::1111'}]}};
 });
 assert.deepEqual(await resolveI2IPublicDns('files.toapis.com',{requestImpl}),[{address:'93.184.216.34',family:4},{address:'2606:4700:4700::1111',family:6}]);assert.equal(calls.length,2);
 for(const address of['198.18.0.81','10.0.0.1','127.0.0.1','::ffff:198.18.0.81','::ffff:0:c612:51','2001:db8::1']){
  const type=address.includes(':')?28:1;
  await assert.rejects(resolveI2IPublicDns('files.toapis.com',{requestImpl:fakeHttpsRequest(url=>{const queryType=Number(url.searchParams.get('type'));return {value:{Status:0,Question:[{name:'files.toapis.com',type:queryType}],Answer:queryType===type?[{type:queryType,data:address}]:[{type:queryType,data:queryType===1?'93.184.216.34':'2606:4700:4700::1111'}]}};})}),{code:'I2I_PUBLIC_URL_REQUIRED'});
 }
 await assert.rejects(resolveI2IPublicDns('files.toapis.com',{requestImpl:fakeHttpsRequest(url=>({value:{Status:0,Question:[{name:'different.example',type:Number(url.searchParams.get('type'))}],Answer:[]}}))}),{code:'I2I_PUBLIC_URL_REQUIRED'});
 await assert.rejects(resolveI2IPublicDns('files.toapis.com',{requestImpl:fakeHttpsRequest(()=>{throw new Error('controlled TLS failure');})}),/controlled TLS failure/);
});

test('固定下载传输只连接已验IP，TLS仍校验原域名；禁止私网和认证头，无自动redirect',async()=>{
 let calls=0;
 const requestImpl=fakeHttpsRequest((url,options)=>{
  calls++;assert.equal(url.href,cdn);assert.equal(options.servername,'cdn.example.org');assert.equal(options.headers.Host,'cdn.example.org');assert.equal(options.rejectUnauthorized,true);
  assert.equal(options.headers['Accept-Encoding'],'identity');assert(!options.headers['x-secret']);assert(!options.headers.authorization);
  options.lookup('cdn.example.org',{},(error,address,family)=>{assert.ifError(error);assert.equal(address,'93.184.216.34');assert.equal(family,4);});
  return {status:302,headers:{location:'https://127.0.0.1/private'},body:''};
 });
 const response=await fetchI2IPinnedHttps(cdn,{headers:{'X-Secret':'not-forwarded'}},{address:'93.184.216.34',requestImpl});assert.equal(response.status,302);assert.equal(calls,1);
 for(const address of['10.0.0.1','198.18.0.81','::ffff:93.184.216.34'])assert.throws(()=>fetchI2IPinnedHttps(cdn,{}, {address,requestImpl}),{code:'I2I_PUBLIC_URL_REQUIRED'});
 for(const name of['Authorization','Cookie','Proxy-Authorization'])assert.throws(()=>fetchI2IPinnedHttps(cdn,{headers:{[name]:'fixture-secret'}},{address:'93.184.216.34',requestImpl}),{code:'I2I_PUBLIC_URL_REQUIRED'});
 assert.equal(calls,1);
});

test('上传fake-IP拒绝保留占位和安全outcome；operator幂等追加一次，重启并发总上传不超过2且image1/text2不变',async t=>{
 const f=await fixture(t);let calls=0;
 const first=await f.create(async()=>{calls++;return json({success:true,data:{url:reference}});},{lookupImpl:async()=>[{address:'198.18.0.81',family:4},{address:'::ffff:0:c612:51',family:6}]});
 await assert.rejects(first(uploadUrl,upload()),{code:'I2I_PUBLIC_URL_REQUIRED'});
 const initial=await f.read(),attempt=structuredClone(initial.attempts[0]);assert.equal(initial.uploads.length,0);assert.equal(initial.attempts.length,1);assert.deepEqual(attempt.outcome,{at:attempt.outcome.at,state:'guard-rejected',code:'I2I_PUBLIC_URL_REQUIRED',httpStatus:200});
 const beforeGrant=await f.create(async()=>{assert.fail('Restart cannot silently add upload quota');});await assert.rejects(beforeGrant(uploadUrl,upload()),{code:'I2I_LIMIT_EXHAUSTED'});
 await assert.rejects(grantI2IUploadRetry({ledgerPath:f.ledgerPath,grantId:'arbitrary-grant'}),{code:'I2I_GRANT_DENIED'});
 const grants=await Promise.all(Array.from({length:8},()=>grantI2IUploadRetry({ledgerPath:f.ledgerPath,grantId:I2I_UPLOAD_RETRY_GRANT_ID})));
 assert.equal(grants.filter(item=>item.applied).length,1);assert(grants.every(item=>JSON.stringify(item.limits)===JSON.stringify({...I2I_LIMITS,imageUpload:2})));
 const fake=async url=>{calls++;return String(url)===uploadUrl?json({success:true,data:{url:reference}}):String(url)===createUrl?json({id:'only_image',status:'queued'}):json({choices:[]});};
 const [second,third]=await Promise.all([f.create(fake),f.create(fake)]);
 const results=await Promise.allSettled(Array.from({length:10},(_,index)=>(index%2?second:third)(uploadUrl,upload())));assert.equal(results.filter(item=>item.status==='fulfilled').length,1);
 await second(createUrl,post(imageBody));await second(textUrl,post(textBody,text.apiKey));await second(textUrl,post(textBody,text.apiKey));
 for(const [url,options]of[[uploadUrl,upload()],[createUrl,post(imageBody)],[textUrl,post(textBody,text.apiKey)]])await assert.rejects(second(url,options),{code:'I2I_LIMIT_EXHAUSTED'});
 const ledger=await f.read();assert.deepEqual(ledger.attempts[0],attempt);assert.equal(ledger.uploadGrants.length,1);assert.deepEqual(ledger.limits,I2I_LIMITS);assert.equal(ledger.attempts.filter(item=>item.kind==='imageUpload').length,2);assert.equal(ledger.attempts.filter(item=>item.kind==='image').length,1);assert.equal(ledger.attempts.filter(item=>item.kind==='text').length,2);assert.equal(calls,5);
 assert.equal((await grantI2IUploadRetry({ledgerPath:f.ledgerPath,grantId:I2I_UPLOAD_RETRY_GRANT_ID})).applied,false);
 delete ledger.uploadGrants;await writeFile(f.ledgerPath,JSON.stringify(ledger));await assert.rejects(f.create(fake),{code:'I2I_LEDGER_INVALID'});
});

test('signed URL按摘要登记仍可跨重启使用；每个CDN跳绑定已验IP，不把query或错误正文/headers写入outcome',async t=>{
 const f=await fixture(t),signedReference=reference+'?signature=fixture-private-upload-query',signedResult=result+'?signature=fixture-private-output-query',signedCdn=cdn+'?token=fixture-private-cdn-query',downloads=[];
 const fake=async url=>String(url)===uploadUrl?json({success:true,data:{url:signedReference}}):String(url)===createUrl?json({id:'task_i2i',status:'queued'}):json({...completed(),result:{data:[{url:signedResult}]}});
 const options={lookupImpl:async host=>[{address:host==='cdn.example.org'?'93.184.216.35':'93.184.216.34',family:4}],downloadImpl:async(url,request,pin)=>{downloads.push({url,pin});assert.equal(new Headers(request.headers).has('authorization'),false);return url===signedResult?new Response(null,{status:302,headers:{location:signedCdn}}):new Response('controlled download');}};
 const first=await f.create(fake,options);await first(uploadUrl,upload());await first(createUrl,post({...imageBody,reference_images:[signedReference]}));
 const second=await f.create(fake,options);await second(createUrl+'/task_i2i',{headers:{Authorization:'Bearer '+image.apiKey}});assert.equal(await (await second(signedResult)).text(),'controlled download');
 assert.deepEqual(downloads.map(item=>item.pin.address),['93.184.216.34','93.184.216.35']);assert(downloads.every(item=>item.pin.url===item.url));
 const third=await f.create(fake,options);await third(signedCdn);const raw=await readFile(f.ledgerPath,'utf8');
 for(const secret of['fixture-private-upload-query','fixture-private-output-query','fixture-private-cdn-query',image.apiKey,text.apiKey,'Authorization','Bearer'])assert(!raw.includes(secret));
 const known=await fixture(t),knownGuard=await known.create(async()=>json({error:{message:'private-upstream-error-body-'+text.apiKey}},429));await knownGuard(textUrl,post(textBody,text.apiKey));const knownLedger=await known.read();assert.equal(knownLedger.attempts[0].outcome.code,'UPSTREAM_HTTP_ERROR');assert.equal(knownLedger.attempts[0].outcome.httpStatus,429);assert(!(await readFile(known.ledgerPath,'utf8')).includes('private-upstream-error-body'));
 const failed=await fixture(t),failedGuard=await failed.create(async()=>{throw new Error('private-network-error-'+text.apiKey);});await assert.rejects(failedGuard(textUrl,post(textBody,text.apiKey)),{code:'I2I_NETWORK_ERROR'});assert.equal((await failed.read()).attempts[0].outcome.state,'network-error');assert(!(await readFile(failed.ledgerPath,'utf8')).includes('private-network-error'));
});

test('operator迁移兼容原无outcome账本，不新建账本；新未知网络/成功上传均不得冒充该已知失败',async t=>{
 const legacy=await fixture(t);await legacy.create(async()=>json({}));
 await assert.rejects(grantI2IUploadRetry({ledgerPath:legacy.ledgerPath,grantId:I2I_UPLOAD_RETRY_GRANT_ID}),{code:'I2I_GRANT_DENIED'});
 const prior=await legacy.read();prior.attempts.push({id:'original-upload-attempt',at:new Date().toISOString(),kind:'imageUpload',requestHash:'a'.repeat(64),bytes:4,mime:'image/png'});await writeFile(legacy.ledgerPath,JSON.stringify(prior));
 assert.equal((await grantI2IUploadRetry({ledgerPath:legacy.ledgerPath,grantId:I2I_UPLOAD_RETRY_GRANT_ID})).applied,true);assert.deepEqual((await legacy.read()).attempts,prior.attempts);
 const unknown=await fixture(t),unknownGuard=await unknown.create(async()=>{throw new Error('controlled unknown upload');});await assert.rejects(unknownGuard(uploadUrl,upload()),{code:'I2I_NETWORK_ERROR'});await assert.rejects(grantI2IUploadRetry({ledgerPath:unknown.ledgerPath,grantId:I2I_UPLOAD_RETRY_GRANT_ID}),{code:'I2I_GRANT_DENIED'});
 const success=await fixture(t),successGuard=await success.create(async()=>json({success:true,data:{url:reference}}));await successGuard(uploadUrl,upload());await assert.rejects(grantI2IUploadRetry({ledgerPath:success.ledgerPath,grantId:I2I_UPLOAD_RETRY_GRANT_ID}),{code:'I2I_GRANT_DENIED'});
 const absent=join(legacy.directory,'missing-ledger.json');await assert.rejects(grantI2IUploadRetry({ledgerPath:absent,grantId:I2I_UPLOAD_RETRY_GRANT_ID}),{code:'I2I_LEDGER_STORAGE'});
});

test('真实本地HTTP+FFmpeg：image/assetIds上传→reference_images→先持久ID后轮询→本地下载；两种DeepSeek阶段不产媒体，重启隔离保留',async t=>{
 const f=await fixture(t),ffmpeg=await findFfmpeg(),run=promisify(execFile),pictures=[];
 for(const color of['teal','orange']){const path=join(f.directory,color+'.png');await run(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i',`color=c=${color}:s=864x1536`,'-frames:v','1','-y',path]);pictures.push(await readFile(path));}
 let app,base,assetId,posts=0,polls=0,textPosts=0;const workspaceToken='fixture-private-workspace-token-32',ownerId='i2i-acceptance';
 const fake=async(url,options)=>{
  const address=String(url);if(address===uploadUrl){assert.equal(options.body.get('file').type,'image/png');assert((await options.body.get('file').arrayBuffer()).byteLength>0);return json({success:true,data:{url:reference}});}
  if(address===createUrl){posts++;const body=JSON.parse(options.body);assert.deepEqual(body.reference_images,[reference]);assert.equal(body.n,1);assert.equal(body.resolution,'1k');return json({id:'task_i2i',status:'queued'});}
  if(address===createUrl+'/task_i2i'){polls++;const stored=[...app.store.maps.creativeJobs.values()].find(item=>item.tool==='image');assert.equal(stored.checkpoint.taskIds['image:0:0'],'task_i2i','onSubmitted must persist before first poll');return json(completed());}
  if(address===result)return new Response(null,{status:302,headers:{location:cdn}});if(address===cdn)return new Response(pictures[1],{headers:{'Content-Type':'image/png'}});
  if(address===textUrl){textPosts++;const body=JSON.parse(options.body);assert.equal(body.model,'deepseek-flash');assert.deepEqual(body.thinking,{type:'disabled'});const parts=body.messages.flatMap(item=>Array.isArray(item.content)?item.content:[]),visual=parts.filter(item=>item.type==='image_url');
   if(!body.response_format){assert.equal(visual.length,0);return json({choices:[{message:{content:'只依据文字写下的一句展示文案。'},finish_reason:'stop'}]});}
   assert.equal(visual.length,1);assert.match(visual[0].image_url.url,/^data:image\//);const plan={title:'实际图片分镜',summary:'展示杯子外观',visualStyle:'自然光',continuity:'同一白色杯子与手柄',constraints:'不添加人物文字',audioDirections:'静音',audioAssetIds:[],subjects:[{id:'mug',title:'白色杯子',description:'保留参考图杯子形状',assetIds:[assetId]}],scenes:[{start:0,end:4,title:'单镜展示',description:'镜头缓慢靠近杯子',camera:'缓慢推进',prompt:'A slow close-up of the same white ceramic mug.',speaker:'',dialogue:'',assetIds:[assetId]}],notes:[]};return json({choices:[{message:{content:JSON.stringify(plan)},finish_reason:'stop'}]});
  }assert.fail('Only fake upstream endpoints are allowed');
 };
 const boot=async()=>{const guarded=await f.create(fake);app=await createApp({dataDir:f.directory,providerMode:'live',providerConfig:{imageProvider:'toapis',imageBaseUrl:image.baseUrl,imageKey:image.apiKey,imageModel:'gpt-image-2',textBaseUrl:text.baseUrl,textKey:text.apiKey,textModel:'deepseek-flash',analysisBaseUrl:text.baseUrl,analysisKey:text.apiKey,analysisModel:'deepseek-flash',analysisMaxOutputTokens:4096,ffmpegPath:ffmpeg,pollMs:1,timeoutMs:3000},fetchImpl:guarded,sessionConfig:{tokens:[{ownerId,token:workspaceToken}],secret:'fixture-workspace-session-secret-32'}});base='http://127.0.0.1:'+(await app.listen(0)).port;};
 t.after(async()=>{await app?.close();});await boot();
 const call=async(path,body)=>{const response=await fetch(base+'/api'+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+workspaceToken,'X-Workspace-Owner':ownerId,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)}),value=await response.json();assert(response.ok,JSON.stringify(value));return value;};
 const wait=async id=>{for(let i=0;i<300;i++){const task=await call('/creative/jobs/'+id);if(!['queued','running'].includes(task.status)){assert.equal(task.status,'succeeded',task.error);return task;}await delay(10);}assert.fail('Local task timed out');};
 assert.equal((await fetch(base+'/api/assets')).status,401);const form=new FormData();form.set('file',new Blob([pictures[0]],{type:'image/png'}),'synthetic-mug.png');form.set('kind','product');form.set('metadata',JSON.stringify({width:864,height:1536}));const uploaded=await fetch(base+'/api/assets',{method:'POST',headers:{Authorization:'Bearer '+workspaceToken,'X-Workspace-Owner':ownerId},body:form});assert.equal(uploaded.status,201);assetId=(await uploaded.json()).id;
 const imageInput={tool:'image',prompt:'仅把参考图片背景改为赤陶橙色，保留白色杯子和手柄',assetIds:[assetId],assetRoles:{[assetId]:'reference'},settings:{modelId:'toapis-image',ratio:'9:16',imageResolution:'1k',format:'png'}};
 const quote=await call('/creative/quote',imageInput),created=await call('/creative/jobs',{...imageInput,quoteFingerprint:quote.fingerprint}),output=await wait(created.id);assert.equal(posts,1);assert.equal(polls,1);assert.equal(output.mode,'live');assert.equal(output.outputs.length,1);assert.equal(output.metadata.imageProvider,'toapis');assert.deepEqual(await readFile(join(f.directory,'assets',output.outputs[0].id)),pictures[1]);
 const chat=await wait((await call('/creative/jobs',{tool:'chat',prompt:'只写一句文字展示文案',assetIds:[],settings:{}})).id);assert(chat.text);assert.equal(chat.outputs.length,0);
 const director=await wait((await call('/creative/jobs',{tool:'director',prompt:'根据实际图策划4秒单镜头，不生成视频',assetIds:[assetId],settings:{duration:4,ratio:'9:16',audio:false}})).id);assert(director.metadata.director);assert.equal(director.outputs.length,0);assert.equal(textPosts,2);
 await app.close();app=undefined;await boot();assert.equal((await call('/creative/jobs/'+created.id)).outputs[0].id,output.outputs[0].id);assert.equal((await call('/assets')).length,2);assert.equal(posts,1);assert.equal(textPosts,2);assert.equal((await f.read()).downloads.length,2);
});
