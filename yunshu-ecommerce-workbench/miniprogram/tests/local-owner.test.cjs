const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use miniprogram/scripts/check.mjs');
const lib=name=>require(path.join(build,'lib',name+'.js'));
const creation=lib('creation'),imageSet=lib('image-set'),agent=lib('agent'),director=lib('director'),workbench=lib('workbench'),clone=lib('clone'),processing=lib('processing'),selection=lib('asset-selection');
const {SessionStore}=lib('session'),{HttpClient}=lib('http');
const base='http://127.0.0.1:4183',id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const memory=()=>{const values=new Map();return{values,getStorageSync:key=>values.get(key),setStorageSync:(key,value)=>values.set(key,structuredClone(value)),removeStorageSync:key=>values.delete(key)};};

test('all 15 owner-scoped helpers accept authenticated canonical local while empty, anonymous and malformed owners remain blocked',()=>{
 const cache=memory(),readers={
  creation:owner=>creation.loadCreation(cache,owner,'image'),selection:owner=>selection.readAssetSelection(cache,owner),clone:owner=>clone.loadClone(cache,owner),processing:owner=>processing.loadProcessing(cache,owner,'quality'),
  imageSet:owner=>imageSet.loadImageSet(cache,owner),director:owner=>new director.DirectorStore(cache,base).load(owner),agent:owner=>new agent.AgentStorage(cache,base).load(owner),workbench:owner=>new workbench.WorkbenchStore(cache,base).draft(owner),
  canvas:owner=>new (lib('canvas').CanvasLocalStore)(cache,base).load(owner,id(1)),canvasRuntime:owner=>new (lib('canvas-runtime').CanvasRuntimeStore)(cache,base).composer(owner,id(1),'chat'),
  region:owner=>new (lib('region').RegionStore)(cache,base).read(owner,id(1)),roles:owner=>new (lib('roles').RoleLocalStore)(cache,base).draft(owner,'role'),
  account:owner=>new (lib('account').AccountStore)(cache,base).read(owner,'redeem'),canvasTransfer:owner=>new (lib('canvas-transfer').CanvasTransferStore)(cache,base).read(owner,id(1),'node'),exampleTransfer:owner=>new (lib('example-transfer').ExampleTransferStore)(cache,base).read(owner),
 };
 assert.equal(Object.keys(readers).length,15);
 for(const[name,read]of Object.entries(readers)){assert.doesNotThrow(()=>read('local'),name);for(const owner of ['', 'anonymous','../other'])assert.throws(()=>read(owner),undefined,name+':'+owner);}
 assert.equal(cache.values.size,0,'reads do not fabricate a login, record or network action');
});

test('a valid local session retains bearer/owner assertions; no session still rejects before HTTP',async()=>{
 const cache=memory(),sessions=new SessionStore(cache,base),calls=[];
 const platform={request:options=>{calls.push(options);options.success({statusCode:200,data:{balance:4000}});}},http=new HttpClient(platform,base,sessions);
 await assert.rejects(http.request('/api/account/summary'),/登录/);assert.equal(calls.length,0);
 sessions.save({ownerId:'local',token:'ysmp_'+'a'.repeat(43),expiresAt:new Date(Date.now()+60000).toISOString()});
 const owner=sessions.get().ownerId,result=await http.request('/api/account/summary');assert.equal(result.balance,4000);assert.equal(owner,'local');assert.equal(calls.length,1);assert.equal(calls[0].header.Authorization,'Bearer ysmp_'+'a'.repeat(43));assert.equal(calls[0].header['X-Workspace-Owner'],'local');assert.equal(calls[0].header['X-Client-Source'],undefined);
 assert.equal(new SessionStore(cache,'http://127.0.0.1:4174').get(),undefined,'sessions remain API scoped');
});

test('authenticated local drafts round-trip without sharing another owner or another API workspace',()=>{
 const cache=memory(),owner='local';
 creation.saveCreation(cache,owner,{...creation.blankCreation('image'),prompt:'local image'});assert.equal(creation.loadCreation(cache,owner,'image').prompt,'local image');assert.equal(creation.loadCreation(cache,'other','image').prompt,'');
 imageSet.saveImageSet(cache,owner,{...imageSet.blankImageSet(),creation:{...creation.blankCreation('image'),prompt:'local product'}});assert.equal(imageSet.loadImageSet(cache,owner).creation.prompt,'local product');
 clone.saveClone(cache,owner,{...clone.blankClone(),prompt:'local clone'});assert.equal(clone.loadClone(cache,owner).prompt,'local clone');
 processing.saveProcessing(cache,owner,processing.blankProcessing('quality'));assert.equal(processing.loadProcessing(cache,owner,'quality').tool,'quality');
 const agentStore=new agent.AgentStorage(cache,base),draft={...agent.blankAgentComposer(),prompt:'local agent'};agentStore.save(owner,'',draft);assert.equal(agentStore.load(owner).prompt,draft.prompt);assert.equal(agentStore.load('other').prompt,'');assert.equal(new agent.AgentStorage(cache,'https://other.example').load(owner).prompt,'');
 const directorStore=new director.DirectorStore(cache,base);directorStore.save(owner,{...director.blankDirector(),prompt:'local director'});assert.equal(directorStore.load(owner).prompt,'local director');
 const workStore=new workbench.WorkbenchStore(cache,base),project=workbench.newWorkProject();workStore.save(owner,project);assert.deepEqual(workStore.draft(owner),project);assert.equal(workStore.draft('other'),undefined);
 selection.writeAssetSelection(cache,owner,{assetIds:[id(1)],assetRoles:{[id(1)]:'product'}});assert.deepEqual(selection.readAssetSelection(cache,owner).assetIds,[id(1)]);assert.deepEqual(selection.readAssetSelection(cache,'other').assetIds,[]);
});

test('local submission intents remain durable and prevent duplicate posts and stale receipt adoption',async()=>{
 const cache=memory(),owner='local',task={id:id(10),tool:'image',status:'queued',outputs:[],mode:'mock'};let calls=0;
 const result=await creation.submitCreation(cache,owner,{tool:'image',prompt:'controlled',assetIds:[],settings:{}},async()=>{calls++;return task;});assert.equal(result.id,id(10));assert.equal(creation.readSubmission(cache,owner,'image').state,'known');await assert.rejects(creation.submitCreation(cache,owner,{tool:'image'},async()=>{calls++;return task;}),/已有/);assert.equal(calls,1);assert.equal(creation.readSubmission(cache,'other','image'),undefined);
 const runtime=new (lib('canvas-runtime').CanvasRuntimeStore)(cache,base),input={tool:'chat',prompt:'controlled',assetIds:[],messages:[],settings:{}},intent=runtime.reserveChat(owner,id(1),'chat','controlled',input);assert.throws(()=>runtime.reserveChat(owner,id(1),'chat','duplicate',input),/已有/);assert.equal(runtime.chatReceipt(owner,id(1),intent,{...task,tool:'chat'}),true);assert.equal(runtime.chatReceipt(owner,id(1),intent),false);assert.equal(runtime.chat(owner,id(1),'chat').state,'known');assert.equal(runtime.chat('other',id(1),'chat'),undefined);
});

test('actual TypeScript AuthClient accepts a verified local WeChat login, restores profile and previews media with the same authenticated owner',async()=>{
 const cache=memory(),calls=[],downloads=[],token='ysmp_'+'b'.repeat(43),expiresAt=new Date(Date.now()+60000).toISOString(),oldDraftKey='old-owner-draft';cache.setStorageSync(oldDraftKey,{ownerId:'user_old',prompt:'do not migrate or delete'});
 const platform={...cache,login:options=>options.success({code:'controlled-wechat-code'}),request:options=>{calls.push(options);const pathname=new URL(options.url).pathname;if(pathname==='/api/auth/wechat/login'){assert.deepEqual(options.data,{code:'controlled-wechat-code',agreementAccepted:true});options.success({statusCode:200,data:{authenticated:true,tokenType:'Bearer',token,ownerId:'local',expiresAt}});}else{assert.equal(options.header.Authorization,'Bearer '+token);assert.equal(options.header['X-Workspace-Owner'],'local');options.success({statusCode:200,data:pathname==='/api/auth/status'?{configured:false,authenticated:true,ownerId:'local',wechat:{configured:true}}:{authenticated:true,ownerId:'local',contacts:{wechat:{bound:true}}}});}},downloadFile:options=>{downloads.push(options);options.success({statusCode:200,tempFilePath:'/controlled-local-preview.png'});}};
 const sessions=new SessionStore(platform,base),http=new HttpClient(platform,base,sessions),{AuthClient}=lib('auth'),auth=new AuthClient(platform,http,sessions);await auth.login(true);assert.equal(auth.snapshot().authenticated,true);assert.equal(auth.snapshot().ownerId,'local');
 const restored=new AuthClient(platform,http,sessions);await restored.restore();assert.equal(restored.snapshot().authenticated,true);assert.equal(restored.snapshot().ownerId,'local');assert.equal(restored.snapshot().wechatConfigured,true);
 creation.saveCreation(platform,restored.snapshot().ownerId,{...creation.blankCreation('image'),prompt:'fresh local draft'});assert.equal(creation.loadCreation(platform,'local','image').prompt,'fresh local draft');assert.deepEqual(cache.getStorageSync(oldDraftKey),{ownerId:'user_old',prompt:'do not migrate or delete'});
 const workspace=new (lib('workspace').WorkspaceApi)(platform,http,sessions,base),preview=await workspace.media({id:id(1),url:'/api/assets/'+id(1)+'/file',mime:'image/png'});assert.equal(preview,'/controlled-local-preview.png');assert.equal(downloads.length,1);assert.equal(downloads[0].header.Authorization,'Bearer '+token);assert.equal(downloads[0].header['X-Workspace-Owner'],'local');assert.equal(calls.filter(value=>value.method==='POST').length,1,'only the controlled authentication POST; no generation call');
});
