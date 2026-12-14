const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const vm=require('node:vm');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;
if(!build)throw new Error('请使用 node miniprogram/scripts/check.mjs');
const director=require(path.join(build,'lib/director.js'));
const creation=require(path.join(build,'lib/creation.js'));
const selection=require(path.join(build,'lib/asset-selection.js'));
const polling=require(path.join(build,'lib/task-poller.js'));
const {DirectorStore,blankDirector,directorBinding,changeDirector,directorInput,directorVideoInput,validateDirectorPlan,acceptDirectorPlan,editDirectorPlan,confirmDirectorPlan}=director;
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const asset={id:id(1),kind:'product',name:'实际商品图',url:'/api/assets/'+id(1)+'/file',mime:'image/png',size:100,createdAt:'2026-10-27T00:00:00Z'};
const model={id:'minimax-h3',name:'H3 fixture',kind:'video',protocol:'metaso-h3',provider:'fixture',executionMode:'live',configured:true,capabilities:{ratios:['9:16','16:9'],resolutions:['480p','1080p'],durations:[10,20,25],maxImages:9,maxVideos:3,maxAudio:3}};
const quote={enabled:true,chargeable:true,credits:3,availableCredits:30,sufficientBalance:true,fingerprint:'f'.repeat(64)};
function draft(){return {...blankDirector(),prompt:'展示真实商品，不改动包装',modelId:model.id,duration:10,assetIds:[asset.id],assetRoles:{[asset.id]:'product'}};}
function plan(){return {title:'商品故事',summary:'先展示商品，再展示细节',visualStyle:'自然日光',continuity:'同一商品与人物',constraints:'包装文字不改',audioDirections:'柔和环境声',audioAssetIds:[],subjects:[{id:'product',title:'商品',description:'固定包装',assetIds:[asset.id]}],notes:['价格待确认'],scenes:[0,1].map(index=>({id:'shot-'+index,start:index*5,end:(index+1)*5,duration:5,title:'镜头'+index,description:'展示同一商品',camera:'慢推',dialogue:index?'':'你好',prompt:'Close-up of the product',assetIds:[asset.id],subjectIds:['product'],speaker:index?'':'讲述者',beat:index?'value':'hook',purpose:'展示价值',continuityIn:'保持包装朝向',continuityOut:'动作接续',sound:'轻微环境声',music:'轻音乐'}))};}
function task(extra={}){return {id:id(10),tool:'director',prompt:draft().prompt,assetIds:[asset.id],assetRoles:{[asset.id]:'product'},skill:'ecommerce-spoken-selling',settings:{duration:10,ratio:'9:16',resolution:'480p',audio:true,language:'中文',modelId:model.id},status:'succeeded',progress:100,stage:'已完成',mode:'live',outputs:[],metadata:{director:plan()},createdAt:'2026-10-27T00:00:00Z',updatedAt:'2026-10-27T00:00:01Z',...extra};}
function storage(memory=new Map()){return {memory,getStorageSync:key=>memory.get(key),setStorageSync:(key,value)=>memory.set(key,structuredClone(value)),removeStorageSync:key=>memory.delete(key)};}
const gate=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};

test('18种编导技能使用现有后台导航ID，完整稿经编辑确认保留主体和全局/逐镜扩展字段',async()=>{
  const navigation=await import(path.resolve(__dirname,'../../shared/workspace-navigation.mjs'));
  assert.deepEqual(director.DIRECTOR_SKILLS.map(item=>item.id),navigation.VIDEO_NAVIGATION.map(item=>item.id));
  const original=draft(),input=directorInput(original,[asset]);assert.equal(input.tool,'director');assert.equal(input.assetRoles[asset.id],'product');assert.equal(input.settings.modelId,model.id);assert.equal(input.settings.resolution,'480p');
  const applied=acceptDirectorPlan(original,task(),[asset]);assert.equal(applied.confirmed,'');
  const changed=editDirectorPlan(applied,{...applied.plan,title:'人工核对标题',scenes:applied.plan.scenes.map((scene,index)=>index?scene:{...scene,dialogue:'已确认台词'})});
  const confirmed=confirmDirectorPlan(changed,[asset]),request=directorVideoInput(confirmed,model,[asset]);
  assert.equal(request.tool,'video');assert.equal(request.directorPlan.title,'人工核对标题');assert.equal(request.directorPlan.scenes[0].dialogue,'已确认台词');
  assert.deepEqual(request.directorPlan.subjects,plan().subjects);assert.equal(request.directorPlan.visualStyle,'自然日光');assert.equal(request.directorPlan.scenes[0].continuityOut,'动作接续');assert.equal(request.directorPlan.scenes[1].music,'轻音乐');
  const backend=await import(path.resolve(__dirname,'../../server/video-director-plan.mjs'));
  assert.deepEqual(backend.validateVideoDirectorPlan(request.directorPlan,{assets:[asset],duration:10}),request.directorPlan);
});

test('导演稿拒绝断裂时间轴、未选素材、遗漏素材和超过15秒的带对白镜头',()=>{
  const original=draft();
  assert.throws(()=>validateDirectorPlan({...plan(),scenes:plan().scenes.map((scene,index)=>index?{...scene,start:6}:scene)},original,[asset]),/连续/);
  assert.throws(()=>validateDirectorPlan({...plan(),scenes:plan().scenes.map(scene=>({...scene,assetIds:[id(999)]}))},original,[asset]),/已选/);
  assert.throws(()=>validateDirectorPlan({...plan(),subjects:[],scenes:plan().scenes.map(scene=>({...scene,assetIds:[],subjectIds:[]}))},original,[asset]),/遗漏/);
  const long={...original,duration:20};assert.throws(()=>validateDirectorPlan({...plan(),scenes:[{...plan().scenes[0],end:20,duration:20}]},long,[asset]),/超过15秒/);
  assert.throws(()=>directorInput({...original,assetIds:[]},[asset]),/添加/);
});

test('稿件编辑须重新确认，素材/目标变动使旧稿失效，模型能力不能被稿件绕过',()=>{
  const confirmed=confirmDirectorPlan(acceptDirectorPlan(draft(),task(),[asset]),[asset]);
  const edited=editDirectorPlan(confirmed,{...confirmed.plan,summary:'修改后的概述'});assert.throws(()=>directorVideoInput(edited,model,[asset]),/确认/);
  for(const patch of [{duration:20},{prompt:'新的方向'},{assetIds:[id(2)]},{assetRoles:{[asset.id]:'person'}},{ratio:'16:9'}])assert.equal(changeDirector(confirmed,patch).plan,null);
  assert.equal(changeDirector(confirmed,{resolution:'1080p'}).plan.title,confirmed.plan.title,'出片清晰度不改写脚本');
  assert.throws(()=>directorVideoInput(confirmed,{...model,capabilities:{...model.capabilities,durations:[20]}},[asset]),/参数/);
});

test('草稿按后台和owner隔离，脚本和出片有独立持久锁，未知响应及损坏记录不重发',async()=>{
  const native=storage(),store=new DirectorStore(native,'https://first.example'),other=new DirectorStore(native,'https://second.example');store.save('alice',draft());
  assert.equal(store.load('bob').prompt,'');assert.equal(other.load('alice').prompt,'');
  let calls=0;await assert.rejects(store.submit('alice','planning',directorBinding(draft()),async()=>{calls++;throw new Error('lost');}),/lost/);
  await assert.rejects(store.submit('alice','planning','new',async()=>{calls++;return task();}),/提交记录/);assert.equal(calls,1);assert.equal(store.read('alice','planning').state,'unknown');
  assert.equal(store.read('alice','video'),undefined);assert.equal(store.read('bob','planning'),undefined);assert.equal(other.read('alice','planning'),undefined);
  await store.submit('alice','video','confirmed',async()=>task({id:id(11),tool:'video'}));assert.equal(store.read('alice','video').taskId,id(11));
  const key=[...native.memory.keys()].find(key=>key.endsWith(':planning'));native.memory.set(key,{state:'known',taskId:'broken'});assert.equal(store.read('alice','planning').state,'unknown');
  const broken=new DirectorStore({...native,setStorageSync:()=>{throw new Error('storage unavailable');}},'https://third.example');
  await assert.rejects(broken.submit('alice','planning','signature',async()=>{calls++;return task();}),/storage/);assert.equal(calls,1);
});

test('显式新建后旧POST迟到回执不能覆盖新操作的提交锁',async()=>{
  const native=storage(),store=new DirectorStore(native,'https://example.test'),first=gate(),second=gate();
  const old=store.submit('alice','planning','old',()=>first.promise);store.clear('alice','planning');
  const next=store.submit('alice','planning','next',()=>second.promise);first.resolve(task());await old;
  assert.equal(store.read('alice','planning').signature,'next');assert.equal(store.read('alice','planning').state,'submitting');
  second.resolve(task({id:id(12)}));await next;assert.equal(store.read('alice','planning').taskId,id(12));
});

test('完整草稿超出保守字符预算会在落盘前明确拒绝并保留原稿，旧超限缓存读取报错不默丢',()=>{
  const native=storage(),store=new DirectorStore(native,'https://budget.example');
  const ordinary=acceptDirectorPlan(draft(),task(),[asset]);store.save('alice',ordinary);
  const longDraft={...draft(),duration:240},largePlan={...plan(),scenes:Array.from({length:48},(_,index)=>({...plan().scenes[0],id:'long-'+index,start:index*5,end:(index+1)*5,duration:5,dialogue:'',description:'中'.repeat(4000),prompt:'执'.repeat(8000)}))};
  const valid=validateDirectorPlan(largePlan,longDraft,[asset]);assert.equal(valid.scenes.length,48,'镜头内容本身符合后台契约，但本机总预算有限');
  const oversized={...longDraft,plan:valid,binding:directorBinding(longDraft),confirmed:''};
  assert.throws(()=>store.save('alice',oversized),/保存上限/);assert.equal(store.load('alice').plan.title,ordinary.plan.title);assert.equal(store.load('alice').plan.scenes[0].prompt,ordinary.plan.scenes[0].prompt);
  assert.throws(()=>editDirectorPlan(ordinary,largePlan),/保存上限/);
  const key=[...native.memory.keys()][0];native.memory.set(key,oversized);assert.throws(()=>store.load('alice'),/保存上限/);
  const moderate={...plan(),scenes:plan().scenes.map(scene=>({...scene,description:'真实画面'.repeat(1000),prompt:'技术描述'.repeat(1500)}))};
  const preserved=confirmDirectorPlan(editDirectorPlan(ordinary,moderate),[asset]);store.save('alice',preserved);assert.deepEqual(store.load('alice'),preserved,'未超预算的中文稿及可选字段跨刷新完整保留');
});

function pageFixture(overrides={},memory=new Map()){
  const native=storage(memory),calls={quote:[],post:[],task:[],modal:[],navigate:[],media:[],tabs:[]};let owner='alice',listener;
  Object.assign(native,{showModal:options=>{calls.modal.push(options);options.success({confirm:true,cancel:false});},navigateTo:options=>calls.navigate.push(options.url),switchTab:options=>calls.tabs.push(options.url),showToast:()=>{},previewImage:()=>{}});
  const api={request:async route=>{if(route==='/api/records/role')return[];throw new Error('Unexpected route '+route);},models:async()=>({images:[],videos:[model]}),assets:async()=>[asset],quote:async input=>{calls.quote.push(input);return quote;},generate:async input=>{calls.post.push(input);return task({id:input.tool==='video'?id(11):id(10),tool:input.tool,status:'queued',metadata:{}});},task:async value=>{calls.task.push(value);return value===id(11)?task({id:id(11),tool:'video',metadata:{},directorPlan:plan()}):task();},tasks:async()=>[],media:async value=>{calls.media.push(value);return '/tmp/private.png';},...overrides};
  const snapshot=()=>({ownerId:owner,authenticated:!!owner,initialized:true,checking:false});
  const auth={snapshot,subscribe:fn=>{listener=fn;fn(snapshot());return()=>{};}};
  let definition;const source=fs.readFileSync(path.join(build,'pages/director/director.js'),'utf8');
  vm.runInNewContext(source,{exports:{},wx:native,Page:value=>{definition=value;},require:name=>{if(name.endsWith('/motion'))return require(path.join(build,'lib/motion.js'));
    if(name.endsWith('/runtime'))return {getAuth:()=>auth,getWorkspace:()=>api,configurationError:()=>''};
    if(name.endsWith('/config'))return {config:{apiBaseUrl:'https://video.example.test'}};
    if(name.endsWith('/director'))return director;
    if(name.endsWith('/roles'))return require(path.join(build,'lib/roles.js'));
    if(name.endsWith('/role-references'))return require(path.join(build,'lib/role-references.js'));
    if(name.endsWith('/creation'))return creation;
    if(name.endsWith('/creation-handoff'))return require(path.join(build,'lib/creation-handoff.js'));
    if(name.endsWith('/asset-selection'))return selection;
    if(name.endsWith('/task-poller'))return polling;
    throw new Error('Unexpected import '+name);
  },setTimeout,clearTimeout,Date,Error,Math});
  const page={...definition,data:structuredClone(definition.data),setData(update){Object.assign(this.data,update);}};
  page.owner=owner;page.visible=true;page.allAssets=[asset];page.data.models=[model];page.data.authenticated=true;page.data.checking=false;page.save(draft());
  return {page,api,native,memory,calls,setOwner(next){owner=next;listener?.(snapshot());}};
}
const tap=phase=>({currentTarget:{dataset:{phase}}});

test('真实Page按报价确认脚本、编辑分镜重新确认，再以结构化directorPlan独立报价出片',async()=>{
  const env=pageFixture();await env.page.submit(tap('planning'));await flush();
  assert.equal(env.calls.post.length,1);assert.equal(env.calls.post[0].tool,'director');assert.equal(env.calls.post[0].quoteFingerprint,quote.fingerprint);assert.equal(env.page.data.draft.plan.title,'商品故事');
  env.page.editScene({detail:{value:'人工确认的动作'},currentTarget:{dataset:{index:'0',field:'description'}}});
  assert.equal(env.page.data.draft.confirmed,'');await env.page.submit(tap('video'));assert.equal(env.calls.post.length,1);
  await env.page.confirmPlan();await env.page.submit(tap('video'));await flush();
  assert.equal(env.calls.post.length,2);assert.equal(env.calls.quote.length,2);assert.equal(env.calls.post[1].directorPlan.scenes[0].description,'人工确认的动作');assert.equal(env.calls.post[1].directorPlan.visualStyle,'自然日光');
  assert.match(env.calls.navigate.at(-1),/task-detail.*000000000011/);env.page.onHide();
});

test('Page报价期间切号或积分不足不POST，未知提交重新打开仍只读核对',async()=>{
  const pending=gate(),changed=pageFixture({quote:()=>pending.promise});const submitting=changed.page.submit(tap('planning'));changed.setOwner('bob');pending.resolve(quote);await submitting;
  assert.equal(changed.calls.post.length,0);assert.equal(changed.calls.modal.length,0);
  const insufficient=pageFixture({quote:async()=>({...quote,sufficientBalance:false})});await insufficient.page.submit(tap('planning'));assert.equal(insufficient.calls.post.length,0);
  const lost=pageFixture({generate:async input=>{lost.calls.post.push(input);throw new Error('response lost');}});await lost.page.submit(tap('planning'));assert.equal(lost.page.data.planningState,'unknown');
  await lost.page.load();await lost.page.submit(tap('planning'));assert.equal(lost.calls.post.length,1);assert.equal(lost.page.data.locked,true);lost.page.onHide();
});

test('Page隐藏拒绝迟到脚本和私有预览，回前台只GET原ID且保留人工编辑',async()=>{
  const pending=gate(),env=pageFixture({task:()=>pending.promise});await env.page.submit(tap('planning'));env.page.onHide();pending.resolve(task());await flush();assert.equal(env.page.data.draft.plan,null);
  env.api.task=async value=>{env.calls.task.push(value);return task();};env.page.visible=true;await env.page.load();await flush();assert.equal(env.calls.post.length,1);assert.equal(env.page.data.draft.plan.title,'商品故事');
  env.page.editPlan({detail:{value:'我修改的标题'},currentTarget:{dataset:{field:'title'}}});await env.page.load();await flush();assert.equal(env.page.data.draft.plan.title,'我修改的标题');
  const media=gate();env.api.media=()=>media.promise;const preview=env.page.preview({currentTarget:{dataset:{id:asset.id}}});env.page.onHide();media.resolve('/tmp/old-owner.png');await preview;assert.equal(env.page.data.preview,null);assert.equal(env.page.data.previewLoading,false);
});

test('mock编导明确无结构稿且不伪造JSON，新建必须确认后才能清掉原提交锁',async()=>{
  const env=pageFixture({task:async()=>task({mode:'mock',metadata:{},text:'未调用AI'})});await env.page.submit(tap('planning'));await flush();
  assert.equal(env.page.data.draft.plan,null);assert.match(env.page.data.notice,/没有识别素材或生成导演稿/);assert.equal(env.page.data.planningState,'known');assert.equal(env.page.data.activeTask,false);
  await env.page.newDraft();assert.match(env.calls.modal.at(-1).title,/新建/);assert.equal(env.page.data.planningState,'');assert.equal(env.calls.post.length,1);env.page.onHide();
});

test('规划成功返回超预算稿时Page明确拒绝落盘和回填，保留原记录供任务中心核对',async()=>{
  const tooLarge={...plan(),scenes:Array.from({length:48},(_,index)=>({...plan().scenes[0],id:'large-'+index,start:index*(10/48),end:(index+1)*(10/48),duration:10/48,dialogue:'',description:'中'.repeat(4000),prompt:'执'.repeat(8000)}))};
  const env=pageFixture({task:async()=>task({metadata:{director:tooLarge}})});await env.page.submit(tap('planning'));await flush();
  assert.match(env.page.data.error,/保存上限/);assert.equal(env.page.data.draft.plan,null);assert.equal(env.page.store.load('alice').plan,null);assert.equal(env.page.data.planningState,'known');assert.equal(env.calls.post.length,1);env.page.onHide();
});

test('query.taskId读取原任务后恢复全部素材及导演稿，恢复不自动报价或提交',async()=>{
  const env=pageFixture();env.page.onLoad({taskId:id(10)});await env.page.load();await flush();
  assert.equal(env.page.data.draft.plan.title,'商品故事');assert.deepEqual(env.page.data.draft.plan.subjects,plan().subjects);assert.equal(env.page.data.draft.confirmed,'');assert.equal(env.calls.post.length,0);assert.equal(env.calls.quote.length,0);
  env.page.onUnload();
});

test('目录移除模型或收紧目标时长时，本地人工稿和历史query稿保持原模型/时段不静默改写',async()=>{
  const changedModel={...model,id:'new-short-model',capabilities:{...model.capabilities,ratios:['16:9'],durations:[4]}};
  const local=pageFixture({models:async()=>({images:[],videos:[changedModel]})});
  const edited=editDirectorPlan(acceptDirectorPlan(draft(),task(),[asset]),{...plan(),title:'保留我的人工稿'});local.page.save(edited);
  await local.page.load();await flush();assert.equal(local.page.data.draft.modelId,model.id);assert.equal(local.page.data.draft.duration,10);assert.equal(local.page.data.draft.ratio,'9:16');assert.equal(local.page.data.draft.plan.title,'保留我的人工稿');assert.match(local.page.data.modelName,/不可用/);assert.equal(local.calls.post.length,0);
  local.page.applySelectedModel();assert.equal(local.page.data.draft.modelId,changedModel.id);assert.equal(local.page.data.draft.duration,10);assert.equal(local.page.data.draft.ratio,'9:16');assert.equal(local.page.data.draft.plan.title,'保留我的人工稿');assert.equal(local.page.data.draft.appliedTaskId,id(10));assert.match(local.page.data.renderIssue,/不受所选模型支持/);await local.page.submit(tap('video'));assert.equal(local.calls.quote.length,0);assert.equal(local.calls.post.length,0);local.page.onHide();
  const history=pageFixture({models:async()=>({images:[],videos:[changedModel]}),task:async()=>task({settings:{duration:10,ratio:'9:16',audio:true,language:'中文'}})});
  history.page.onLoad({taskId:id(10)});await history.page.load();await flush();assert.equal(history.page.data.draft.modelId,'');assert.equal(history.page.data.draft.duration,10);assert.equal(history.page.data.draft.plan.title,'商品故事');assert.throws(()=>directorVideoInput(history.page.data.draft,changedModel,[asset]),/可用/);history.page.onUnload();
});

test('失败video携原导演稿可恢复编辑，旧planning查询不覆盖修改稿；另建出片不自动POST',async()=>{
  const env=pageFixture();await env.page.submit(tap('planning'));await flush();
  env.api.task=async value=>value===id(11)?task({id:id(11),tool:'video',status:'failed',metadata:{},directorPlan:{...plan(),title:'视频中保存的编辑稿'}}):task();
  env.page.queryTaskId=id(11);await env.page.load();await flush();assert.equal(env.page.data.draft.plan.title,'视频中保存的编辑稿');
  await env.page.confirmPlan();await env.page.submit(tap('video'));await flush();assert.equal(env.page.data.videoState,'known');
  const calls=env.calls.post.length;await env.page.newVideo();assert.equal(env.calls.post.length,calls);assert.equal(env.page.data.videoState,'');assert.equal(env.page.data.draft.plan.title,'视频中保存的编辑稿');assert.equal(env.page.data.draft.confirmed,'');env.page.onHide();
});

test('页面切模型保留已确认人工稿和原任务，兼容即可出片，不兼容在报价前阻止',async()=>{
  const env=pageFixture(),before=confirmDirectorPlan(acceptDirectorPlan(draft(),task(),[asset]),[asset]);env.page.save(before);
  const compatible={...model,id:'new-compatible',capabilities:{...model.capabilities,resolutions:['1080p']}};env.page.setData({models:[compatible]});env.page.changeModel({detail:{value:'0'}});
  const next=env.page.data.draft;assert.deepEqual(next.plan,before.plan);assert.equal(next.confirmed,before.confirmed);assert.equal(next.binding,before.binding);assert.equal(next.appliedTaskId,id(10));assert.equal(next.duration,10);assert.equal(next.ratio,'9:16');assert.match(env.page.data.notice,/保留原导演稿/);assert.equal(env.calls.quote.length,0);assert.equal(env.calls.post.length,0);
  await env.page.submit(tap('video'));assert.equal(env.calls.quote.length,1);assert.equal(env.calls.post.length,1);assert.equal(env.calls.post[0].settings.modelId,compatible.id);assert.equal(env.calls.post[0].directorPlan.scenes[0].dialogue,before.plan.scenes[0].dialogue);env.page.onHide();
});

test('页面明确确认后仅把完整稿应用到本机视频创作，取消/迟到确认零保存零请求',async()=>{
  const env=pageFixture(),confirmed=confirmDirectorPlan(acceptDirectorPlan(draft(),task(),[asset]),[asset]);env.page.save(confirmed);const base=creation.blankCreation('video');base.prompt='原本机草稿';creation.saveCreation(env.native,'alice',base);
  env.native.showModal=value=>value.success({confirm:false,cancel:true});await env.page.applyToCreation();assert.equal(creation.loadCreation(env.native,'alice','video').prompt,'原本机草稿');assert.equal(env.calls.tabs.length,0);
  env.native.showModal=value=>{env.calls.modal.push(value);value.success({confirm:true,cancel:false});};await env.page.applyToCreation();const result=creation.loadCreation(env.native,'alice','video');assert.deepEqual(result.directorPlan,confirmed.plan);assert.equal(result.directorTaskId,id(10));assert.deepEqual(result.assetIds,confirmed.assetIds);assert.equal(result.duration,10);assert.equal(result.ratio,'9:16');assert.equal(env.calls.tabs[0],'/pages/create/create');assert.match(env.calls.modal.at(-1).content,/不会自动报价或生成/);assert.equal(env.calls.quote.length,0);assert.equal(env.calls.post.length,0);
  const late=pageFixture();late.page.save(confirmed);creation.saveCreation(late.native,'alice',base);let finish;late.native.showModal=value=>{finish=()=>value.success({confirm:true,cancel:false});};const applying=late.page.applyToCreation();late.page.onHide();finish();await applying;assert.equal(creation.loadCreation(late.native,'alice','video').prompt,'原本机草稿');assert.equal(late.calls.tabs.length,0);assert.equal(late.calls.quote.length,0);assert.equal(late.calls.post.length,0);env.page.onHide();
});

test('页面辅助绑定不新增镜头台词或人物，渲染区别主体与辅助且更改需重新确认',()=>{
  const env=pageFixture(),reference={...asset,id:id(2),name:'造型辅助'},source={...draft(),assetIds:[asset.id,reference.id],assetRoles:{[asset.id]:'product',[reference.id]:'reference'}},full={...plan(),scenes:plan().scenes.map(scene=>({...scene,assetIds:[asset.id,reference.id]}))};env.page.allAssets=[asset,reference];env.page.save(confirmDirectorPlan(acceptDirectorPlan(source,task({metadata:{director:full}}),env.page.allAssets),env.page.allAssets));
  env.page.bindSupporting({currentTarget:{dataset:{index:0}},detail:{value:[reference.id]}});assert.deepEqual(Array.from(env.page.data.draft.plan.scenes[0].supportingAssetIds),[reference.id]);assert.equal(env.page.data.draft.confirmed,'');assert.equal(env.page.data.draft.plan.scenes.length,2);assert.equal(env.page.data.draft.plan.scenes[0].dialogue,full.scenes[0].dialogue);assert.deepEqual(env.page.data.draft.plan.subjects,full.subjects);assert.equal(env.page.data.sceneViews[0].supporting.find(value=>value.id===asset.id).disabled,true);assert.equal(env.page.data.sceneViews[0].supporting.find(value=>value.id===reference.id).checked,true);assert.equal(env.calls.quote.length,0);assert.equal(env.calls.post.length,0);env.page.onHide();
});
