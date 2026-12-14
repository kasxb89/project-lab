const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('请使用小程序check运行');
const suite=require(path.join(build,'lib/image-set.js')),creation=require(path.join(build,'lib/creation.js')),polling=require(path.join(build,'lib/task-poller.js')),selection=require(path.join(build,'lib/asset-selection.js'));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const model=extra=>({id:'fixture-image',name:'受控图片模型',kind:'image',provider:'fixture',protocol:'poryf',configured:true,executionMode:'live',capabilities:{ratios:['3:4','1:1'],resolutions:['1k','2k'],durations:[],maxImages:5,maxVideos:0,maxAudio:0},...extra});
const asset=(n,extra={})=>({id:id(n),kind:'product',mime:'image/png',name:'商品图'+n,url:'/api/assets/'+id(n)+'/file',size:100,createdAt:'2026-10-27T00:00:00Z',...extra});
const plan=()=>({productName:'受控商品',productDescription:'实拍绿色圆瓶，未知成分待核实',sellingPoints:['已核实的外观特点'],audience:'成年使用者',visualStyle:'白底自然光',identityConstraints:'保留真实瓶型与标签',modules:suite.IMAGE_SET_MODULES.map(name=>({name,prompt:'基于已确认商品事实构图'}))});
const draft=()=>({...suite.blankImageSet(),creation:{...creation.applyModel(suite.blankImageSet().creation,model()),assetIds:[id(1)],assetRoles:{[id(1)]:'product'}}});
const acceptedDraft=()=>{const value={...draft(),plan:plan(),planConfirmed:true};value.analysisFingerprint=suite.imageSetFingerprint(value);return value;};
const quote=extra=>({enabled:true,chargeable:true,credits:4,availableCredits:100,sufficientBalance:true,fingerprint:'f'.repeat(64),...extra});
const task=(tool='image-set',extra={})=>({id:id(tool==='image-plan'?20:30),tool,prompt:'',assetIds:[id(1)],assetRoles:{[id(1)]:'product'},settings:{modelId:model().id,ratio:'3:4',resolution:'1k',imageResolution:'1k',format:'png',quality:'high',language:'中文'},modules:suite.IMAGE_SET_MODULES.map((name,index)=>({name,count:[2,2,1,1,0,0,0,0,0][index]})),imagePlan:tool==='image-set'?plan():undefined,planConfirmed:tool==='image-set',status:'succeeded',progress:100,stage:'受控完成',outputs:tool==='image-set'?[asset(41,{moduleIndex:0,itemIndex:0,module:suite.IMAGE_SET_MODULES[0],source:'generated'})]:[],mode:'live',createdAt:'2026-10-27T00:00:00Z',updatedAt:'2026-10-27T00:00:01Z',metadata:tool==='image-plan'?{imagePlan:plan()}:{},...extra});
function storage(){const values=new Map();return {values,getStorageSync:key=>values.get(key),setStorageSync:(key,value)=>values.set(key,structuredClone(value)),removeStorageSync:key=>values.delete(key)};}
const gate=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const tap=(data={})=>({currentTarget:{dataset:data}});
const input=(field,value)=>({currentTarget:{dataset:{field}},detail:{value}});

test('套图真实契约：九模块0–8/总20、真实商品角色、动态模型、确认前不得生成',()=>{
 const value=draft();
 assert.throws(()=>suite.imageSetInput(value,model(),[asset(1)]),/明确确认/);
 const analysis=suite.imageSetInput(value,model(),[asset(1)],true);assert.equal(analysis.tool,'image-plan');assert.equal(analysis.modules.length,9);assert.equal(analysis.modules[0].count,2);assert.equal(analysis.imagePlan,undefined);
 const ready=acceptedDraft(),generated=suite.imageSetInput(ready,model(),[asset(1)]);assert.equal(generated.tool,'image-set');assert.equal(generated.planConfirmed,true);assert.equal(generated.settings.modelId,model().id);assert.equal(generated.imagePlan.productName,'受控商品');
 for(const counts of [[9,0,0,0,0,0,0,0,0],[8,8,8,0,0,0,0,0,0],Array(9).fill(0),[1,2]])assert.throws(()=>suite.imageSetCounts(counts));
 assert.throws(()=>suite.imageSetInput({...value,creation:{...value.creation,assetRoles:{[id(1)]:'person'}}},model(),[asset(1)],true),/真实商品/);
 assert.throws(()=>suite.imageSetInput(value,model({executionMode:'unavailable'}),[asset(1)],true),/已连接/);
 assert.throws(()=>suite.imageSetInput(value,model(),[asset(1,{archived:true})],true),/失效/);
 assert.throws(()=>suite.checkedImageSetPlan({...plan(),modules:[...plan().modules].reverse()},value.counts),/名称或顺序/);
});

test('套图草稿隔离账号与后台，编辑事实取消确认，素材/数量/参数变化作废原方案',()=>{
 const memory=storage(),ready=acceptedDraft();suite.saveImageSet(memory,'alice',ready);
 assert.equal(suite.loadImageSet(memory,'alice').planConfirmed,true);assert.equal(suite.loadImageSet(memory,'bob').plan,undefined);
 const incomplete={...ready,plan:{...ready.plan,productName:''},planConfirmed:false};suite.saveImageSet(memory,'alice',incomplete);assert.equal(suite.loadImageSet(memory,'alice').plan.productName,'');assert.equal(suite.loadImageSet(memory,'alice').planConfirmed,false);
 const revised=suite.reviseImageSet(ready,{...ready.creation,prompt:'新事实'});assert.equal(revised.plan,undefined);assert.equal(revised.planConfirmed,false);
 assert.equal(suite.reviseImageSet(ready,ready.creation,[1,1,1,1,0,0,0,0,0]).plan,undefined);
 assert.throws(()=>suite.saveImageSet(memory,'../other',ready),/先登录/);
 const configuration=require(path.join(build,'config.js')).config,originalBase=configuration.apiBaseUrl;
 try{configuration.apiBaseUrl='https://first.test';suite.saveImageSet(memory,'alice',ready);configuration.apiBaseUrl='https://second.test';assert.equal(suite.loadImageSet(memory,'alice').plan,undefined);}finally{configuration.apiBaseUrl=originalBase;}
 const first=new suite.ImageSetLedger(memory,'https://first.test'),other=new suite.ImageSetLedger(memory,'https://second.test');
 return first.submit('alice','generate',async()=>task()).then(()=>{assert.equal(first.read('bob','generate'),undefined);assert.equal(other.read('alice','generate'),undefined);});
});

test('套图提交先持久化：双击/断网/损坏记录/回执落盘失败不会重复POST',async()=>{
 const memory=storage(),ledger=new suite.ImageSetLedger(memory,'https://fixture.test'),pending=gate();let posts=0;
 const running=ledger.submit('alice','analysis',()=>{posts++;return pending.promise;});
 await assert.rejects(ledger.submit('alice','analysis',async()=>{posts++;return task('image-plan');}),/已有提交/);assert.equal(posts,1);
 pending.reject(new Error('response lost'));await assert.rejects(running,/response lost/);assert.equal(ledger.read('alice','analysis').state,'unknown');
 await assert.rejects(ledger.submit('alice','analysis',async()=>{posts++;return task('image-plan');}),/已有提交/);assert.equal(posts,1);
 const broken=storage();broken.setStorageSync=()=>{throw new Error('storage blocked');};await assert.rejects(new suite.ImageSetLedger(broken).submit('alice','generate',async()=>{posts++;return task();}),/storage blocked/);assert.equal(posts,1);
 const corrupt=storage();const bad=new suite.ImageSetLedger(corrupt);await bad.submit('alice','generate',async()=>task());corrupt.values.set([...corrupt.values.keys()][0],{version:1,intents:'bad'});assert.throws(()=>bad.read('alice','generate'),/无法确认/);
 const receipts=storage(),write=receipts.setStorageSync;let writes=0;receipts.setStorageSync=(key,value)=>{if(++writes===2)throw new Error('receipt failed');write(key,value);};const receiptLedger=new suite.ImageSetLedger(receipts);
 assert.equal((await receiptLedger.submit('alice','generate',async()=>task())).id,id(30));assert.equal(receiptLedger.read('alice','generate').state,'submitting');
 await assert.rejects(receiptLedger.submit('alice','generate',async()=>{posts++;return task();}),/已有提交/);assert.equal(posts,1);
});

test('套图显式重置后旧POST迟到成功或失败不会覆盖新scope及latest任务',async()=>{
 for(const fail of [false,true]){
  const memory=storage(),ledger=new suite.ImageSetLedger(memory),pending=gate();
  const old=ledger.submit('alice','generate',()=>pending.promise);
  ledger.reset('alice');await ledger.submit('alice','generate',async()=>task('image-set',{id:id(31)}));
  if(fail){pending.reject(new Error('late error'));await assert.rejects(old,/late error/);}else{pending.resolve(task());await old;}
  assert.equal(ledger.read('alice','generate').taskId,id(31));assert.equal(ledger.latest('alice'),id(31));
 }
});

function pageFixture(t,overrides={}){
 const memory=storage(),requests={quote:[],generate:[],modals:[],navigate:[],reads:[],media:[]};let owner='alice',listener,currentTask=task(),definition;
 const native={...memory,showModal:options=>{requests.modals.push(options);options.success({confirm:true,cancel:false});},navigateTo:options=>requests.navigate.push(options.url),switchTab:options=>requests.navigate.push(options.url),previewImage:()=>{},showToast:()=>{}};
 const api={request:async route=>{if(route==='/api/records/role')return[];throw new Error('Unexpected route '+route);},models:async()=>({images:[model()],videos:[]}),assets:async()=>[asset(1)],task:async taskId=>{requests.reads.push(taskId);return currentTask;},quote:async value=>{requests.quote.push(value);return quote();},generate:async value=>{requests.generate.push(value);return task(value.tool);},media:async value=>{requests.media.push(value.id);return '/tmp/'+value.id;},saveToAlbum:async()=>{},...overrides};
 const auth={snapshot:()=>({authenticated:!!owner,ownerId:owner,checking:false,initialized:true}),subscribe:fn=>{listener=fn;fn(auth.snapshot());return()=>{};}};
 vm.runInNewContext(fs.readFileSync(path.join(build,'pages/image-set/image-set.js'),'utf8'),{exports:{},wx:native,Page:value=>{definition=value;},require:name=>{if(name.endsWith('/motion'))return require(path.join(build,'lib/motion.js'));
  if(name.endsWith('/image-preview-queue'))return require(path.join(build,'pages/shared/image-preview-queue.js'));
    if(name.endsWith('/runtime'))return {getAuth:()=>auth,getWorkspace:()=>api,configurationError:()=>''};
  if(name.endsWith('/roles'))return require(path.join(build,'lib/roles.js'));if(name.endsWith('/role-references'))return require(path.join(build,'lib/role-references.js'));if(name.endsWith('/creation'))return creation;if(name.endsWith('/image-set'))return suite;if(name.endsWith('/task-poller'))return polling;if(name.endsWith('/asset-selection'))return selection;throw new Error('Unexpected import '+name);
 },Date,Error,setTimeout,clearTimeout});
 const page={...definition,data:structuredClone(definition.data),setData(value){Object.assign(this.data,value);}};page.onLoad({});page.visible=true;page.catalog={images:[model()],videos:[]};page.allAssets=[asset(1)];page.render(draft());
 t.after(()=>page.onUnload());
 return {page,api,native,memory,requests,setOwner:value=>{owner=value;listener(auth.snapshot());},setTask:value=>{currentTask=value;}};
}

test('真实Page流程：先分析、人工编辑确认、报价确认再全套生成，修改事实后再次确认',async t=>{
 const env=pageFixture(t);
 await env.page.generate();assert.equal(env.requests.generate.length,0);assert.match(env.page.data.error,/明确确认/);
 await env.page.analyze();assert.equal(env.requests.generate.length,1);assert.equal(env.requests.generate[0].tool,'image-plan');assert.equal(env.page.data.draft.planConfirmed,false);assert.equal(env.page.data.draft.plan.productName,'受控商品');
 env.page.changePlan(input('productName','人工核实商品名'));env.page.confirmPlan();assert.equal(env.page.data.draft.planConfirmed,true);
 env.page.changeModulePlan({currentTarget:{dataset:{index:'0'}},detail:{value:'已核实的主视觉构图'}});assert.equal(env.page.data.draft.planConfirmed,false);
 await env.page.generate();assert.equal(env.requests.generate.length,1);
 env.page.confirmPlan();await env.page.generate();assert.equal(env.requests.generate.length,2);const request=env.requests.generate[1];assert.equal(request.tool,'image-set');assert.equal(request.imagePlan.productName,'人工核实商品名');assert.equal(request.imagePlan.modules[0].prompt,'已核实的主视觉构图');assert.equal(request.quoteFingerprint,'f'.repeat(64));assert.equal(request.modules.reduce((sum,item)=>sum+item.count,0),6);
 assert.equal(env.requests.modals.length,2);assert.match(env.requests.modals[1].content,/6张/);await new Promise(resolve=>setImmediate(resolve));assert.equal(env.page.data.outputs[0].path,'/tmp/'+id(41));assert.deepEqual(env.requests.media,[id(41)],'生成回执的图片通过真实媒体入口加载，无额外模型请求');
 await env.page.generate();assert.equal(env.requests.generate.length,2,'已知任务不重复生成');
});

test('模拟分析没有真实方案时不伪造，未确认/坏报价/余额不足/取消时零生成',async t=>{
 const mock=pageFixture(t,{generate:async value=>task(value.tool,{mode:'mock',imagePlan:undefined,metadata:{},text:'mock未调用AI'})});
 await mock.page.analyze();assert.equal(mock.page.data.draft.plan,undefined);assert.match(mock.page.data.error,/本地模拟/);await mock.page.generate();assert.equal(mock.requests.quote.length,1);
 for(const bad of [quote({sufficientBalance:false}),quote({fingerprint:''}),quote({availableCredits:undefined})]){
  const env=pageFixture(t,{quote:async()=>bad});env.page.render(acceptedDraft());await env.page.generate();assert.equal(env.requests.generate.length,0);assert.equal(env.requests.modals.length,0);
 }
 const cancelled=pageFixture(t);cancelled.page.render(acceptedDraft());cancelled.native.showModal=options=>options.success({confirm:false,cancel:true});await cancelled.page.generate();assert.equal(cancelled.requests.generate.length,0);
});

test('分析原价以文字报价为准，图片模型mock不冒充分析模式，真实mock仅按报价reason标识',async t=>{
 const pricing={kind:'text',currency:'CNY',totalRmb:.01,reservedRmb:.02,estimated:true,policyVersion:'deepseek-cny-at-cost-v1',markupRmb:0,inputMode:'prepared-media',imageCount:2,imageInputTokenUpperBound:2048};
 const live=pageFixture(t,{quote:async()=>quote({pricing})});live.page.catalog={images:[model({executionMode:'mock'})],videos:[]};await live.page.analyze();
 assert.equal(live.requests.generate.length,1);assert.match(live.requests.modals[0].content,/素材分析上游原价预算/);assert.match(live.requests.modals[0].content,/输入图片2张/);assert.doesNotMatch(live.requests.modals[0].content,/本地模拟/);
 const mock=pageFixture(t,{quote:async()=>quote({enabled:true,chargeable:false,credits:0,reason:'mock'})});await mock.page.analyze();assert.match(mock.requests.modals[0].content,/本地模拟/);
 const unspecified=pageFixture(t);unspecified.page.catalog={images:[model({executionMode:'mock'})],videos:[]};await unspecified.page.analyze();assert.match(unspecified.requests.modals[0].content,/模式以后台任务记录为准/);assert.doesNotMatch(unspecified.requests.modals[0].content,/本地模拟/);
 const insufficient=pageFixture(t,{quote:async()=>quote({pricing,sufficientBalance:false})});await insufficient.page.analyze();assert.equal(insufficient.requests.generate.length,0);assert.equal(insufficient.requests.modals.length,0);assert.match(insufficient.page.data.error,/积分不足/);
});

test('提交丢失后重开只GET，隐藏/切号拒绝迟到，原账号未知意图保留',async t=>{
 const env=pageFixture(t,{generate:async value=>{env.requests.generate.push(value);throw Object.assign(new Error('network uncertain'),{status:0});}});env.page.render(acceptedDraft());
 await env.page.generate();assert.equal(env.requests.generate.length,1);assert.equal(env.page.data.unknown,true);await env.page.generate();assert.equal(env.requests.generate.length,1);
 env.page.onHide();env.page.visible=true;await env.page.load();assert.equal(env.requests.generate.length,1);assert.equal(env.page.data.unknown,true);
 const pending=gate(),changed=pageFixture(t,{quote:()=>pending.promise});changed.page.render(acceptedDraft());const preparing=changed.page.generate();changed.setOwner('bob');pending.resolve(quote());await preparing;assert.equal(changed.requests.generate.length,0);assert.equal(changed.requests.modals.length,0);
 const awaiting=gate(),entered=gate(),hidden=pageFixture(t,{generate:async value=>{hidden.requests.generate.push(value);entered.resolve();return awaiting.promise;}});hidden.page.render(acceptedDraft());const posting=hidden.page.generate();await entered.promise;hidden.page.onHide();awaiting.resolve(task());await posting;
 assert.equal(hidden.page.data.task,null);assert.equal(hidden.page.ledger.read('alice','generate').state,'known');hidden.page.visible=true;await hidden.page.load();assert.equal(hidden.requests.generate.length,1);assert.equal(hidden.page.data.task.id,id(30));
});

test('逐图编辑沿用原任务事实、模块和参考，仅一张；原图/素材过期和超限拒绝',async t=>{
 const previous=task(),output=previous.outputs[0],request=suite.editImageSetInput(previous,output,'只改为蓝色背景',[model()],[asset(1)]);
 assert.equal(request.sourceImageId,output.id);assert.equal(request.moduleIndex,0);assert.equal(request.itemIndex,0);assert.equal(request.editInstruction,'只改为蓝色背景');assert.equal(request.imagePlan.productName,previous.imagePlan.productName);assert.deepEqual(request.assetIds,[id(1)]);
 assert.throws(()=>suite.editImageSetInput(previous,{...output,id:id(99)},'修改',[model()],[asset(1)]),/请选择此套图/);
 assert.throws(()=>suite.editImageSetInput(previous,output,'修改',[model()],[asset(1,{archived:true})]),/失效/);
 assert.throws(()=>suite.editImageSetInput(previous,output,'修改',[model()],[asset(1),{...output,archived:true}]),/原图已归档/);
 assert.throws(()=>suite.editImageSetInput(previous,output,'修改',[model({capabilities:{...model().capabilities,maxImages:1}})],[asset(1)]),/超过模型/);
 const env=pageFixture(t);env.page.setData({taskId:previous.id});env.page.syncTask(previous);env.page.changeEdit({currentTarget:{dataset:{id:output.id}},detail:{value:'只改蓝底'}});await env.page.edit(tap({id:output.id}));assert.equal(env.requests.generate.length,1);assert.equal(env.requests.generate[0].sourceImageId,output.id);assert.match(env.requests.modals[0].content,/只修改选中的一张/);
});

test('恢复与逐图编辑保留后台中文标准/高/超高画质，禁止静默降为高',()=>{
 for(const [quality,wanted]of [['标准','standard'],['高','high'],['超高','ultra']]){
  const original=task('image-set',{settings:{...task().settings,quality}});
  assert.equal(suite.imageSetFromTask(original,[model()],[asset(1)]).creation.quality,wanted);
  assert.equal(suite.editImageSetInput(original,original.outputs[0],'只改背景',[model()],[asset(1)]).settings.quality,wanted);
 }
 assert.throws(()=>suite.imageSetFromTask(task('image-set',{settings:{...task().settings,quality:'低'}}),[model()],[asset(1)]),/低画质/);
});

test('旧分析页后台期间生成响应写入ledger后，回页读取并显示新生成任务',async t=>{
 const pending=gate(),entered=gate(),env=pageFixture(t,{generate:async value=>{env.requests.generate.push(value);entered.resolve();return pending.promise;}});
 env.page.render(acceptedDraft());env.page.setData({taskId:id(20),task:task('image-plan')});
 const performing=env.page.generate();await entered.promise;env.page.onHide();pending.resolve(task());await performing;
 assert.equal(env.page.data.taskId,id(20));assert.equal(env.page.ledger.latest('alice'),id(30));
 env.page.visible=true;await env.page.load();assert.equal(env.page.data.taskId,id(30));assert.equal(env.page.data.task.tool,'image-set');assert.equal(env.requests.reads.at(-1),id(30));assert.equal(env.requests.generate.length,1);
});

test('从原任务恢复不静默修改历史参数，运行分析返回前后台后只读恢复',async t=>{
 const original=task('image-plan',{status:'running',progress:30,metadata:{}}),env=pageFixture(t);env.setTask(original);env.page.queryTaskId=original.id;await env.page.load();assert.equal(env.page.data.working,true);assert.equal(env.page.restoredTaskId,original.id);env.page.onHide();env.setTask(task('image-plan'));env.page.visible=true;await env.page.load();assert.equal(env.page.data.draft.plan.productName,'受控商品');assert.equal(env.requests.generate.length,0);
 const stale=task('image-set',{settings:{...task().settings,ratio:'16:9'}});assert.throws(()=>suite.imageSetFromTask(stale,[model()],[asset(1)]),/参数/);
 assert.throws(()=>suite.imageSetFromTask(task(),[model()],[asset(1,{archived:true})]),/失效/);
});

test('历史任务素材/参数失效时只读展示，显式新建清掉query避免再次加载旧任务',async t=>{
 const stale=task('image-set',{settings:{...task().settings,ratio:'16:9'}}),env=pageFixture(t);env.setTask(stale);env.page.queryTaskId=stale.id;await env.page.load();
 assert.equal(env.page.data.restorationBlocked,true);assert.equal(env.page.data.task.id,stale.id);await env.page.generate();assert.equal(env.requests.generate.length,0);
 await env.page.newSet();assert.equal(env.page.data.restorationBlocked,false);assert.equal(env.page.queryTaskId,'');assert.equal(env.page.restoredTaskId,'');assert.equal(env.page.data.task,null);assert.equal(env.page.data.draft.plan,undefined);
});

test('套图超过40k的合法输入指纹跨刷新完整保留，超240k整体预算拒绝并保留原稿',()=>{
 const memory=storage(),value=acceptedDraft();value.creation.webDraft={source:'字'.repeat(45000)};value.analysisFingerprint=suite.imageSetFingerprint(value);assert(value.analysisFingerprint.length>40000);suite.saveImageSet(memory,'alice',value);const loaded=suite.loadImageSet(memory,'alice');assert.equal(loaded.analysisFingerprint,value.analysisFingerprint);assert.equal(loaded.planConfirmed,true);
 assert.throws(()=>suite.saveImageSet(memory,'alice',{...value,creation:{...value.creation,webDraft:{source:'字'.repeat(240001)}}}),/保存上限/);assert.equal(suite.loadImageSet(memory,'alice').analysisFingerprint,value.analysisFingerprint);
});
test('跨端套图缺省模型不会默用目录首项，用户明确应用后才调整参数',t=>{
 const env=pageFixture(t),value={...draft(),creation:{...draft().creation,modelId:'',requireModelSelection:true,ratio:'16:9',resolution:'8K'}};env.page.render(value);assert.equal(env.page.data.draft.creation.modelId,'');assert.equal(env.page.data.draft.creation.ratio,'16:9');assert.equal(env.page.data.draft.creation.resolution,'8K');env.page.useCurrentModel();assert.equal(env.page.data.draft.creation.modelId,model().id);assert.equal(env.page.data.draft.creation.requireModelSelection,undefined);
});

test('真实角色档案贯穿套图分析、全套生成、历史恢复及逐图修改，不把合法身份误判为失效',()=>{
 const person=asset(2,{kind:'person'}),role={id:id(70),type:'role',title:'演员',archived:false,data:{authorized:true,imageIds:[person.id,null,null,null,null,null]}},value=acceptedDraft();value.creation={...value.creation,assetIds:[id(1),person.id],assetRoles:{[id(1)]:'product',[person.id]:'person'},roleIds:[role.id]};value.analysisFingerprint=suite.imageSetFingerprint(value);
 const assets=[asset(1),person],analysis=suite.imageSetInput(value,model(),assets,true,[role]),generated=suite.imageSetInput(value,model(),assets,false,[role]);assert.equal(analysis.tool,'image-plan');assert.deepEqual(analysis.roleIds,[role.id]);assert.deepEqual(generated.roleIds,[role.id]);
 const original=task('image-set',{assetIds:value.creation.assetIds,assetRoles:value.creation.assetRoles,roleIds:[role.id]});assert.deepEqual(suite.imageSetFromTask(original,[model()],assets,[role]).creation.roleIds,[role.id]);const edited=suite.editImageSetInput(original,original.outputs[0],'只修改光影',[model()],assets,[role]);assert.deepEqual(edited.roleIds,[role.id]);
 assert.throws(()=>suite.imageSetInput(value,model(),assets,true,[]),/角色/);assert.throws(()=>suite.imageSetInput(value,model(),assets,false,[{...role,data:{...role.data,authorized:false}}]),/授权/);
});


test('套图Page真实首批6张2并发，隐藏保留占用且不派发，返回显示只收当前代结果',async t=>{
 const env=pageFixture(t),pending=[],images=Array.from({length:9},(_,i)=>asset(50+i));let active=0,maximum=0;
 env.api.media=value=>{env.requests.media.push(value.id);active++;maximum=Math.max(maximum,active);const job=gate();pending.push(job);return job.promise.finally(()=>active--);};
 const record=task('image-set',{outputs:images});env.page.syncTask(record);assert.equal(env.requests.media.length,2);env.page.onHide();env.page.visible=true;env.page.syncTask(record);assert.equal(env.requests.media.length,2);
 env.page.onHide();for(const job of pending)job.resolve('/tmp/stale');await new Promise(resolve=>setImmediate(resolve));assert.equal(env.requests.media.length,2);assert(env.page.data.outputs.every(row=>!row.path));
 env.api.media=async value=>{env.requests.media.push(value.id);return '/tmp/'+value.id;};env.page.visible=true;env.page.syncTask(record);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(maximum,2);assert.equal(env.page.data.outputs.filter(row=>row.path).length,6);assert(env.page.data.outputs.slice(6).every(row=>!row.path));assert.equal(env.requests.generate.length+env.requests.modals.length,0);
});
test('套图预览失败保持到明确刷新，原生坏图预览使用refresh且不改编辑指令',async t=>{
 const calls=[],env=pageFixture(t,{media:async(value,options)=>{calls.push(options?.refresh===true);if(calls.length===1)throw new Error('image unavailable');return '/tmp/result-'+calls.length;}}),output=asset(51),record=task('image-set',{outputs:[output]});
 env.page.syncTask(record);await new Promise(resolve=>setImmediate(resolve));env.page.changeEdit({currentTarget:{dataset:{id:output.id}},detail:{value:'保留这个编辑草稿'}});
 env.page.syncTask(record);env.page.onHide();env.page.visible=true;env.page.syncTask(record);await new Promise(resolve=>setImmediate(resolve));assert.equal(calls.length,1);
 await env.page.preview(tap({id:output.id}));assert.equal(calls[1],true);env.page.mediaError(tap({id:output.id,src:'/tmp/result-2'}));env.page.syncTask(record);assert.equal(calls.length,2);await env.page.preview(tap({id:output.id}));assert.equal(calls[2],true);assert.equal(env.page.data.outputs[0].error,'');assert.equal(env.page.data.outputs[0].editInstruction,'保留这个编辑草稿');assert.equal(env.requests.generate.length+env.requests.modals.length,0);
});
