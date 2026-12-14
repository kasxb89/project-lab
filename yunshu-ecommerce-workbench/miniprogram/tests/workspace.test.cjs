const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const fs=require('node:fs/promises');
const os=require('node:os');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;
if(!build)throw new Error('请使用miniprogram/scripts/check.mjs运行');
const {SessionStore}=require(path.join(build,'lib/session.js'));
const {HttpClient}=require(path.join(build,'lib/http.js'));
const {WorkspaceApi,protectedMediaPath}=require(path.join(build,'lib/workspace.js'));
const id='00000000-0000-4000-8000-000000000001';
const session=letter=>({token:'ysmp_'+letter.repeat(43),ownerId:'user_'+letter,expiresAt:new Date(Date.now()+86400000).toISOString()});
function fixture(extra={}){
 const cache=new Map();let invalidated=0;
 const platform={getStorageSync:key=>cache.get(key),setStorageSync:(key,value)=>cache.set(key,value),removeStorageSync:key=>cache.delete(key),...extra};
 const sessions=new SessionStore(platform,'https://video.example.test');
 const http=new HttpClient(platform,'https://video.example.test',sessions,15000,()=>invalidated++);
 const api=new WorkspaceApi(platform,http,sessions,'https://video.example.test',()=>invalidated++);
 return {platform,sessions,http,api,invalidated:()=>invalidated};
}
test('上传使用固定后台multipart与会话头；401非JSON仍撤销旧会话且不重发',async()=>{
 let upload,progress;const env=fixture({uploadFile:options=>{upload=options;return{onProgressUpdate:callback=>{progress=callback;}};}});
 env.sessions.save(session('a'));
 let lastProgress=0;const promise=env.api.upload('wxfile://tmp/photo.png','product',{width:1},value=>{lastProgress=value;});
 assert.equal(upload.url,'https://video.example.test/api/assets');assert.equal(upload.name,'file');
 assert.equal(upload.header.Authorization,'Bearer '+session('a').token);assert.equal(upload.header['Content-Type'],undefined);
 assert.deepEqual(upload.formData,{kind:'product',metadata:'{"width":1}'});progress({progress:40});assert.equal(lastProgress,40);
 upload.success({statusCode:401,data:'not-json'});await assert.rejects(promise,error=>error.status===401);
 assert.equal(env.sessions.get(),undefined);assert.equal(env.invalidated(),1);
});
test('中性图片上传按image发送，人物专用上传保留person，不从MIME或名称推断用途',async()=>{
 for(const kind of ['image','person']){
  let upload;const env=fixture({uploadFile:options=>{upload=options;return{};}});env.sessions.save(session('a'));
  const pending=env.api.upload('wxfile://ordinary-photo.png',kind,{width:640,height:480});
  assert.equal(upload.formData.kind,kind);assert.equal(upload.formData.metadata,'{"width":640,"height":480}');
  const result={id,kind,name:'照片.png',mime:'image/png',url:'/api/assets/'+id+'/file',size:100};
  upload.success({statusCode:201,data:JSON.stringify(result)});assert.equal((await pending).kind,kind);
 }
});
test('私有媒体只向同后台发送鉴权，下载合并且迟到结果不能串到另一账号',async()=>{
 let download,calls=0;const env=fixture({downloadFile:options=>{calls++;download=options;}});
 env.sessions.save(session('a'));const asset={id,url:'/api/assets/'+id+'/file',mime:'image/png'};
 const first=env.api.media(asset);assert.equal(env.api.media(asset),first);assert.equal(calls,1);
 assert.equal(download.url.includes(session('a').token),false);assert.equal(download.header['X-Workspace-Owner'],'user_a');
 env.sessions.save(session('b'));download.success({statusCode:200,tempFilePath:'wxfile://old-private.png'});
 await assert.rejects(first,error=>error.code==='WORKSPACE_CHANGED');assert.equal(env.sessions.get().ownerId,'user_b');
 await assert.rejects(env.api.media({...asset,url:'https://untrusted.example/'+id}),/地址/);assert.equal(calls,1);
 assert.throws(()=>protectedMediaPath('https://video.example.test.attacker/api/assets/'+id+'/file','https://video.example.test'),/地址/);
});
test('JSON业务的迟到成功拒绝交给新账号，不清除新会话',async()=>{
 let pending;const env=fixture({request:options=>{pending=options;}});env.sessions.save(session('a'));
 const task=env.api.tasks();env.sessions.save(session('b'));pending.success({statusCode:200,data:[{id}]});
 await assert.rejects(task,error=>error.code==='WORKSPACE_CHANGED');assert.equal(env.sessions.get().ownerId,'user_b');
});
test('显式重试刷新同源媒体临时路径，默认缓存与鉴权去重保持，非法地址不下载',async()=>{
 const downloads=[],env=fixture({downloadFile:value=>downloads.push(value)});env.sessions.save(session('a'));
 const asset={id,url:'/api/assets/'+id+'/file',mime:'image/png'};
 const first=env.api.media(asset);downloads[0].success({statusCode:200,tempFilePath:'wxfile://old-image.png'});assert.equal(await first,'wxfile://old-image.png');
 assert.equal(await env.api.media(asset),'wxfile://old-image.png');assert.equal(downloads.length,1);
 const retry=env.api.media(asset,{refresh:true});assert.equal(downloads.length,2);assert.equal(env.api.media(asset),retry);
 assert.equal(downloads[1].url,'https://video.example.test/api/assets/'+id+'/file');assert.equal(downloads[1].url.includes(session('a').token),false);assert.equal(downloads[1].header.Authorization,'Bearer '+session('a').token);
 downloads[1].success({statusCode:200,tempFilePath:'wxfile://new-image.png'});assert.equal(await retry,'wxfile://new-image.png');assert.equal(await env.api.media(asset),'wxfile://new-image.png');
 await assert.rejects(env.api.media({...asset,url:'https://outside.example/image.png'},{refresh:true}),/地址/);assert.equal(downloads.length,2);
});
test('真实HTTP与受控图片上游闭环：微信身份、上传、报价、生成与私有成品下载',async t=>{
 const {createApp}=await import(pathToFileURL(path.resolve(__dirname,'../../server/app.mjs')).href);
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'yunshu-mini-business-'));
 const fixturePng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGElEQVQokWPQTvAlCTGMakgYDSXt4Zo0ALRm2AFxXeWTAAAAAElFTkSuQmCC','base64');let imagePosts=0;
 const app=await createApp({dataDir:directory,providerMode:'live',stepMs:0,identityRequired:true,
  providerConfig:{imageProvider:'poryf',imageBaseUrl:'https://token.poryf.com/v1',imageKey:'mini-fixture-only-provider-key',imageModel:'gpt-image-2'},
  identityConfig:{secret:'mini-business-fixture-secret-at-least-32-characters',wechat:{appId:'wx0123456789abcdef',appSecret:'0123456789abcdef0123456789abcdef'}},
  fetchImpl:async(address,options={})=>{const url=new URL(String(address));if(url.origin==='https://api.weixin.qq.com')return new Response(JSON.stringify({openid:'o_mini_fixture',session_key:'fixture-only-session-key'}));assert.equal(url.href,'https://token.poryf.com/v1/images/edits');assert.equal(options.method,'POST');imagePosts++;return new Response(JSON.stringify({data:[{b64_json:fixturePng.toString('base64')}]}));}});
 t.after(async()=>{await app.close();await fs.rm(directory,{recursive:true,force:true});});
 const port=(await app.listen(0)).port,base='http://127.0.0.1:'+port;
 const loginResponse=await fetch(base+'/api/auth/wechat/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:'fresh-mini-fixture-code',agreementAccepted:true})});
 assert.equal(loginResponse.status,200);const login=await loginResponse.json(),memory=new Map();let downloads=0;
 const platform={getStorageSync:key=>memory.get(key),setStorageSync:(key,value)=>memory.set(key,value),removeStorageSync:key=>memory.delete(key),
  request:options=>{void fetch(options.url,{method:options.method,headers:options.header,...(options.data===undefined?{}:{body:JSON.stringify(options.data)})}).then(async result=>options.success({statusCode:result.status,data:await result.json()})).catch(()=>options.fail({}));},
  uploadFile:options=>{void(async()=>{const form=new FormData();for(const [key,value]of Object.entries(options.formData))form.set(key,value);form.set('file',new Blob([await fs.readFile(options.filePath)],{type:'image/png'}),'fixture.png');const result=await fetch(options.url,{method:'POST',headers:options.header,body:form});options.success({statusCode:result.status,data:await result.text()});})().catch(()=>options.fail({}));return{};},
  downloadFile:options=>{downloads++;void fetch(options.url,{headers:options.header}).then(async result=>{const target=path.join(directory,'downloaded-output.png');await fs.writeFile(target,Buffer.from(await result.arrayBuffer()));options.success({statusCode:result.status,tempFilePath:target});}).catch(()=>options.fail({}));}};
 const sessions=new SessionStore(platform,base);sessions.save(login);const http=new HttpClient(platform,base,sessions),api=new WorkspaceApi(platform,http,sessions,base);
 const source=path.join(directory,'fixture.png');await fs.writeFile(source,fixturePng);
 const uploaded=await api.upload(source,'product',{width:16,height:16});assert.equal((await api.assets())[0].id,uploaded.id);
 await api.updateAsset(uploaded.id,{name:'小程序商品参考'});assert.equal((await api.assets())[0].name,'小程序商品参考');
 const catalog=await api.models(),model=catalog.images.find(value=>value.id==='poryf-image');assert.equal(model.executionMode,'live');
 const input={tool:'image',prompt:'白色背景的商品参考图',assetIds:[uploaded.id],assetRoles:{[uploaded.id]:'product'},settings:{modelId:model.id,ratio:model.capabilities.ratios[0],resolution:model.capabilities.resolutions[0],imageResolution:model.capabilities.resolutions[0].toLowerCase(),quality:'high',format:'png',language:'中文'}};
 const quote=await api.quote(input);assert.equal(typeof quote.fingerprint,'string');assert.equal(quote.credits,0);
 const created=await api.generate({...input,quoteFingerprint:quote.fingerprint});let done=await api.task(created.id);
 for(let i=0;i<50&&['queued','running'].includes(done.status);i++){await new Promise(resolve=>setTimeout(resolve,10));done=await api.task(created.id);}
 assert.equal(done.status,'succeeded',done.error);assert.equal(done.mode,'live');assert(done.outputs.length>0);assert.equal(imagePosts,1);assert.equal((await api.tasks())[0].id,created.id);
 const local=await api.media(done.outputs[0]);assert((await fs.stat(local)).size>0);assert.equal(downloads,1);
 assert.equal(await api.media(done.outputs[0]),local);assert.equal(downloads,1);
});
