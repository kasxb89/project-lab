const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const build = process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;
if (!build) throw new Error('Use miniprogram/scripts/check.mjs');
const {blankCreation} = require(path.join(build,'lib/creation.js'));
test('原生创作页恢复和切换模型保留失效参数，只有明确应用支持参数才调整',()=>{
 const runtimePath=require.resolve(path.join(build,'lib/runtime.js')),pagePath=require.resolve(path.join(build,'pages/create/create.js'));
 const savedRuntime=require.cache[runtimePath],savedPage=global.Page,savedWx=global.wx;
 const memory=new Map();let definition;
 global.wx={getStorageSync:key=>memory.get(key),setStorageSync:(key,value)=>memory.set(key,value),removeStorageSync:key=>memory.delete(key)};
 global.Page=value=>{definition=value;};
 require.cache[runtimePath]={id:runtimePath,filename:runtimePath,loaded:true,exports:{configurationError:()=>'',getAuth:()=>({snapshot:()=>({ownerId:'user_a',authenticated:true})})}};
 try{
  delete require.cache[pagePath];require(pagePath);
  const page={...definition,data:structuredClone(definition.data),setData(value){Object.assign(this.data,value);}};
  page.owner='user_a';
  const model={id:'current',name:'当前模型',kind:'video',executionMode:'mock',capabilities:{ratios:['9:16'],resolutions:['480p'],durations:[6,60],maxImages:9,maxVideos:3,maxAudio:3}};
  page.catalog={images:[],videos:[model]};
  const original={...blankCreation('video'),modelId:'removed-model',duration:240,prompt:'保留原创意'};
  page.update(original);
  assert.equal(page.data.draft.modelId,'removed-model');assert.equal(page.data.draft.duration,240);assert.equal(page.data.unavailable,true);
  page.update({...original,modelId:'current'});
  assert.equal(page.data.draft.duration,240);assert.equal(page.data.modelState,'参数需重选');assert.equal(page.data.unavailable,true);
  page.changeModel({detail:{value:'0'}});
  assert.equal(page.data.draft.duration,240);assert.equal(page.data.unavailable,true);
  page.reselectParameters();
  assert.equal(page.data.draft.modelId,'current');assert.equal(page.data.draft.duration,60);assert.equal(page.data.unavailable,false);
  assert.equal(page.data.draft.prompt,'保留原创意');
 }finally{
  if(savedRuntime)require.cache[runtimePath]=savedRuntime;else delete require.cache[runtimePath];
  delete require.cache[pagePath];global.Page=savedPage;global.wx=savedWx;
 }
});

test('完整交接稿可明确继续新操作，也有独立空白入口，清空不触发生成',async t=>{
 const runtimePath=require.resolve(path.join(build,'lib/runtime.js')),pagePath=require.resolve(path.join(build,'pages/create/create.js')),previous=require.cache[runtimePath],oldPage=global.Page,oldWx=global.wx,memory=new Map();let definition;
 global.wx={getStorageSync:key=>memory.get(key),setStorageSync:(key,value)=>memory.set(key,structuredClone(value)),removeStorageSync:key=>memory.delete(key),showModal:options=>options.success({confirm:true,cancel:false})};global.Page=value=>{definition=value;};require.cache[runtimePath]={id:runtimePath,filename:runtimePath,loaded:true,exports:{configurationError:()=>'',getAuth:()=>({snapshot:()=>({ownerId:'user_a',authenticated:true})})}};delete require.cache[pagePath];require(pagePath);
 const page={...definition,data:structuredClone(definition.data),setData(value){Object.assign(this.data,value);}};page.owner='user_a';page.visible=true;page.catalog={images:[],videos:[{id:'current',name:'当前模型',kind:'video',executionMode:'mock',capabilities:{ratios:['9:16'],resolutions:['480p'],durations:[6],maxImages:9,maxVideos:3,maxAudio:3}}]};page.update({...blankCreation('video'),modelId:'current',prompt:'完整原稿',webDraft:{tool:'video',prompt:'完整原稿'}});
 t.after(()=>{if(previous)require.cache[runtimePath]=previous;else delete require.cache[runtimePath];delete require.cache[pagePath];global.Page=oldPage;global.wx=oldWx;});
 await page.newCreation();assert.equal(page.data.draft.prompt,'完整原稿');assert(page.data.draft.webDraft);await page.newCreation({currentTarget:{dataset:{blank:'1'}}});assert.equal(page.data.draft.prompt,'');assert.equal(page.data.draft.webDraft,undefined);assert.deepEqual(page.data.draft.assetIds,[]);
});

const fs=require('node:fs'),vm=require('node:vm'),creation=require(path.join(build,'lib/creation.js')),handoff=require(path.join(build,'lib/creation-handoff.js')),director=require(path.join(build,'lib/director.js')),config=require(path.join(build,'config.js')).config;
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const reference=n=>({id:id(n),kind:n===1?'person':'reference',mime:'image/png',name:'完整素材'+n,url:'/api/assets/'+id(n)+'/file',size:100,createdAt:''});
const script=()=>({title:'原30秒故事',summary:'原叙事不改',notes:['保持两人'],subjects:[{id:'actor',title:'原人物',description:'原身份',assetIds:[id(1)]}],scenes:[{id:'shot',start:0,end:30,duration:30,title:'原镜头',description:'保留原动作',dialogue:'',camera:'原机位',prompt:'原执行指令',assetIds:[id(1),id(2)],supportingAssetIds:[id(2)],subjectIds:['actor'],speaker:'原人物',purpose:'原叙事目的',continuityIn:'原入镜',continuityOut:'原衔接'}]});
const video=(extra={})=>({id:'original',name:'原30秒模型',kind:'video',provider:'fixture',protocol:'openai-videos',executionMode:'live',capabilities:{ratios:['16:9'],resolutions:['480p'],durations:[6,30],maxImages:9,maxVideos:0,maxAudio:0,maxGenerationDuration:30},...extra});
function actualPage(t,{models=[video()],initial={},...overrides}={}){
 const values=new Map(),calls={quote:[],post:[],modal:[],navigate:[],tabs:[]};let owner='alice',listener,definition;
 const native={getStorageSync:key=>values.get(key),setStorageSync:(key,value)=>values.set(key,structuredClone(value)),removeStorageSync:key=>values.delete(key),showModal:options=>{calls.modal.push(options);options.success({confirm:true,cancel:false});},navigateTo:value=>calls.navigate.push(value.url),switchTab:value=>calls.tabs.push(value.url)};
 const assets=[reference(1),reference(2)],api={models:async()=>({images:[],videos:models}),assets:async()=>assets,request:async()=>[],quote:async value=>{calls.quote.push(value);return{enabled:true,chargeable:true,credits:4,availableCredits:10,sufficientBalance:true,fingerprint:'a'.repeat(64)};},generate:async value=>{calls.post.push(value);return{id:id(90),tool:'video'};},...overrides};
 const auth={snapshot:()=>({authenticated:!!owner,ownerId:owner,initialized:true,checking:false}),subscribe:callback=>{listener=callback;callback(auth.snapshot());return()=>{};}};
 vm.runInNewContext(fs.readFileSync(path.join(build,'pages/create/create.js'),'utf8'),{exports:{},Page:value=>definition=value,wx:native,Date,Error,require:name=>{if(name.endsWith('/runtime'))return{getAuth:()=>auth,getWorkspace:()=>api,configurationError:()=>''};if(name.endsWith('/config'))return{config};return require(path.join(build,'lib',path.basename(name)+'.js'));}});
 const page={...definition,data:structuredClone(definition.data),setData(patch){Object.assign(this.data,patch);}};creation.saveCreation(native,'alice',{...creation.blankCreation('video'),modelId:'original',parameterModelId:'original',ratio:'16:9',duration:30,audio:false,language:'英文',prompt:'原创作要求',assetIds:[id(1),id(2)],assetRoles:{[id(1)]:'person',[id(2)]:'reference'},...initial});page.onLoad({tool:'video'});page.visible=true;t.after(()=>page.onUnload());
 return{page,native,api,calls,assets,setOwner:value=>{owner=value;listener(auth.snapshot());}};
}
test('展开收合只改变呈现，反向点击和离页清动画不改变导演稿、原任务、素材与参数',async t=>{
 const {MotionPresence}=require(path.join(build,'lib/motion.js')),env=actualPage(t,{initial:{directorPlan:script(),directorTaskId:id(60)}});await env.page.load();
 const original=JSON.stringify(env.page.data.draft);let key=0;const timers=new Map(),issued=[],scheduler={set(callback,ms){assert.equal(ms,200);const handle=++key;timers.set(handle,callback);issued.push(callback);return handle;},clear(handle){timers.delete(handle);}};
 env.page.foldMotions={settings:new MotionPresence({reduced:()=>env.page.data.reduceMotion,scheduler,publish:state=>env.page.setData({settingsMounted:state.mounted,settingsPhase:state.phase})})};
 env.page.toggleSettings();assert.equal(env.page.data.moreSettings,true);assert.equal(env.page.data.settingsPhase,'entering');env.page.toggleSettings();assert.equal(env.page.data.moreSettings,false);assert.equal(env.page.data.settingsMounted,true);assert.equal(env.page.data.settingsPhase,'leaving');const staleExit=issued.at(-1);
 env.page.toggleSettings();staleExit();assert.equal(env.page.data.moreSettings,true);assert.equal(env.page.data.settingsMounted,true);const late=issued.at(-1);env.page.onHide();assert.equal(timers.size,0);late();assert.equal(env.page.data.settingsMounted,false);
 let reads=0;env.page.load=async()=>{reads++;};env.page.onShow();assert.equal(env.page.data.settingsPhase,'open');assert.equal(env.page.data.settingsMounted,true);assert.equal(env.page.data.moreSettings,true);
 assert.equal(JSON.stringify(env.page.data.draft),original);assert.equal(reads,1,'回页只调用原有load，动画不新增读取');assert.equal(env.calls.quote.length+env.calls.post.length+env.calls.modal.length+env.calls.navigate.length,0);
});
test('减少动态效果下三处折叠同步完成，原稿默认展开可关闭且不重编导',async t=>{
 const {MOTION_PREFERENCE_KEY}=require(path.join(build,'lib/motion.js')),env=actualPage(t,{initial:{directorPlan:script(),directorTaskId:id(60)}});await env.page.load();env.native.setStorageSync(MOTION_PREFERENCE_KEY,true);let reads=0;env.page.load=async()=>{reads++;};env.page.onShow();
 assert.equal(env.page.data.reduceMotion,true);assert.equal(env.page.data.directorMounted,true);env.page.toggleDirector();assert.equal(env.page.data.showDirector,false);assert.equal(env.page.data.directorMounted,false);env.page.toggleRoles();assert.equal(env.page.data.showRoles,true);assert.equal(env.page.data.rolesPhase,'open');env.page.toggleSettings();assert.equal(env.page.data.settingsPhase,'open');
 assert.equal(reads,1);assert.equal(env.page.data.draft.directorTaskId,id(60));assert.deepEqual(env.page.data.draft.directorPlan,script());assert.equal(env.calls.quote.length+env.calls.post.length+env.calls.modal.length,0);
});
test('可见切号同步折叠控制器，新账号原稿首次收起不留下内容壳',async t=>{
 const env=actualPage(t,{initial:{directorPlan:script(),directorTaskId:id(60)}});await env.page.load();env.page.setData({reduceMotion:true});env.page.foldPresence('director');
 creation.saveCreation(env.native,'bob',{...creation.blankCreation('video'),modelId:'original',ratio:'16:9',duration:30,audio:false,language:'英文',prompt:'Bob原稿',assetIds:[id(1),id(2)],assetRoles:{[id(1)]:'person',[id(2)]:'reference'},directorPlan:script(),directorTaskId:id(61)});
 env.setOwner('bob');await env.page.load();assert.equal(env.page.data.directorMounted,true);assert.equal(env.page.data.showDirector,true);assert.equal(env.page.data.draft.directorTaskId,id(61));
 env.page.toggleDirector();assert.equal(env.page.data.showDirector,false);assert.equal(env.page.data.directorMounted,false);assert.equal(env.page.data.directorPhase,'hidden');assert.equal(env.page.foldPresence('director').snapshot().mounted,false);assert.equal(env.calls.quote.length+env.calls.post.length+env.calls.modal.length,0);
});
test('实际create→超级编导→应用→切模型→刷新/重开完整原稿，短模型零报价零收费确认零POST',async t=>{
 const short=video({id:'short',name:'15秒模型',capabilities:{...video().capabilities,durations:[6,15]}}),env=actualPage(t,{models:[video(),short]});await env.page.load();await env.page.openDirector();assert.deepEqual(env.calls.navigate,['/pages/director/director']);assert.equal(env.calls.quote.length+env.calls.post.length,0);
 const store=new director.DirectorStore(env.native,config.apiBaseUrl),draft=store.load('alice');assert.deepEqual(draft.assetIds,[id(1),id(2)]);assert.equal(draft.duration,30);draft.plan=script();draft.binding=director.directorBinding(draft);draft.confirmed=JSON.stringify(draft.plan);draft.appliedTaskId=id(60);const applied=handoff.applyDirectorCreation(creation.loadCreation(env.native,'alice','video'),draft);creation.saveCreation(env.native,'alice',applied);
 await env.page.load();assert.deepEqual(env.page.data.draft.directorPlan,script());assert(env.page.data.directorBlocks.some(block=>block.text==='原叙事目的'));assert(env.page.data.directorBlocks.some(block=>block.title==='辅助参考'&&block.text==='完整素材2'));
 const index=env.page.data.models.findIndex(model=>model.id==='short');env.page.changeModel({detail:{value:String(index)}});env.page.reselectParameters();assert.equal(env.page.data.draft.duration,30);assert.deepEqual(env.page.data.draft.directorPlan,script());assert.equal(env.page.data.draft.directorTaskId,id(60));assert.equal(env.page.data.unavailable,true);assert(env.page.data.parameterIssues.some(issue=>/30秒.*不支持原时长/.test(issue)));
 env.calls.modal.length=0;await env.page.submit();assert.equal(env.calls.quote.length+env.calls.post.length+env.calls.modal.length,0);await env.page.load();env.page.onHide();env.page.visible=true;await env.page.load();assert.deepEqual(env.page.data.draft.assetIds,[id(1),id(2)]);assert.deepEqual(env.page.data.draft.directorPlan,script());assert.equal(env.page.data.draft.audio,false);assert.equal(env.page.data.draft.language,'英文');assert.equal(env.page.data.draft.directorTaskId,id(60));
 env.page.changeModel({detail:{value:String(env.page.data.models.findIndex(model=>model.id==='original'))}});env.page.reselectParameters();await env.page.submit();assert.equal(env.calls.quote.length,1);assert.equal(env.calls.post.length,1);assert.deepEqual(env.calls.post[0].directorPlan,script());assert.deepEqual(env.calls.post[0].assetIds,[id(1),id(2)]);assert.equal(env.calls.post[0].settings.audio,false);assert.equal(env.calls.post[0].settings.language,'英文');
});
test('超级编导覆盖取消或确认期间换号不改旧稿、不导航、不发业务请求；原未知提交不解除',async t=>{
 const env=actualPage(t);await env.page.load();const store=new director.DirectorStore(env.native,config.apiBaseUrl);store.save('alice',{...director.blankDirector(),prompt:'原导演页草稿'});env.native.showModal=options=>options.success({confirm:false,cancel:true});await env.page.openDirector();assert.equal(store.load('alice').prompt,'原导演页草稿');assert.equal(env.calls.navigate.length,0);
 env.native.showModal=options=>{env.setOwner('bob');options.success({confirm:true,cancel:false});};await env.page.openDirector();assert.equal(store.load('alice').prompt,'原导演页草稿');assert.equal(env.calls.navigate.length,0);assert.equal(env.calls.quote.length+env.calls.post.length,0);
 const unknown=actualPage(t);await unknown.page.load();await assert.rejects(creation.submitCreation(unknown.native,'alice',{tool:'video',prompt:'original',assetIds:[],settings:{}},async()=>{throw new Error('response lost');}));unknown.page.update(unknown.page.data.draft);await unknown.page.openDirector();assert.equal(creation.readSubmission(unknown.native,'alice','video').state,'unknown');assert.equal(unknown.calls.navigate.length+unknown.calls.quote.length+unknown.calls.post.length,0);
});
