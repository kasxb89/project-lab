const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use miniprogram/scripts/check.mjs');
const agent=require(path.join(build,'lib/agent.js')),polling=require(path.join(build,'lib/task-poller.js')),selection=require(path.join(build,'lib/asset-selection.js'));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),event=data=>({currentTarget:{dataset:data}});
const asset=(n,mime='image/png')=>({id:id(n),kind:'product',name:'实际输出'+n,mime,url:'/api/assets/'+id(n)+'/file',size:100,source:'generated',createdAt:'2026-10-28T00:00:00Z'});
function run(n,outputs){const task={id:id(1000+n),tool:'image',prompt:'受控生成记录',assetIds:[],settings:{},status:'succeeded',progress:100,stage:'已完成',outputs,mode:'live',createdAt:'2026-10-28T00:00:00Z',updatedAt:'2026-10-28T00:00:01Z'};return {id:id(100+n),prompt:'受控对话'+n,assetIds:[],status:'succeeded',mode:'live',approvalMode:'request',approvalScope:'tools',plan:{summary:'受控结果'},steps:[{id:'make',title:'真实任务回执',tool:'image',prompt:'受控生成记录',assetIds:[],dependsOn:[],taskId:task.id,task}]};}
const session=(runs=[run(1,[asset(1)])],n=1)=>({id:id(500+n),title:'受控会话'+n,updatedAt:'2026-10-28T00:00:01Z',runs});
const gate=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const flush=async()=>{for(let n=0;n<60;n++)await Promise.resolve();};
function fixture(t,options={}){
  const values=new Map(),observers=[],calls={media:[],preview:[],requests:[],save:[],updates:[]};let owner='alice',listener,definition,current=options.session||session(),inFlight=0,maxInFlight=0;
  const native={getStorageSync:key=>values.get(key),setStorageSync:(key,value)=>values.set(key,structuredClone(value)),removeStorageSync:key=>values.delete(key),nextTick:fn=>Promise.resolve().then(fn),showModal:value=>value.success({confirm:false}),navigateTo:()=>{},switchTab:()=>{},showToast:()=>{},previewImage:value=>calls.preview.push(value)};
  if(options.observer!==false)native.createIntersectionObserver=()=>{const observer={disconnected:false,relativeToViewport(){return this;},observe(selector,callback){this.selector=selector;this.callback=callback;if(options.observerThrows)throw new Error('native observer failed');},disconnect(){this.disconnected=true;},emit(value,ratio=1){this.callback?.({dataset:{id:value},intersectionRatio:ratio});}};observers.push(observer);return observer;};
  const api={assets:async()=>[],models:async()=>({images:[],videos:[]}),request:async(route,request={})=>{calls.requests.push({route,...request});if(request.method&&request.method!=='GET')throw new Error('No mutation authorized in media tests');if(route==='/api/records/role')return [];if(route==='/api/agent/sessions')return [{id:current.id,title:current.title,status:'succeeded',updatedAt:current.updatedAt}];return current;},media:(value,mediaOptions)=>{calls.media.push({asset:structuredClone(value),options:mediaOptions&&{...mediaOptions}});inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);let result;try{result=options.media?options.media(value,mediaOptions,calls.media.length):'/tmp/private-'+value.id+'.png';}catch(error){result=Promise.reject(error);}return Promise.resolve(result).finally(()=>{inFlight--;});},saveToAlbum:async value=>calls.save.push(value.id)};
  const snapshot=()=>({ownerId:owner,authenticated:!!owner,initialized:true,checking:false}),auth={snapshot,subscribe:fn=>{listener=fn;fn(snapshot());return()=>{};}};
  const factory={},dependencies=name=>{if(name.endsWith('/runtime'))return {getAuth:()=>auth,getWorkspace:()=>api,configurationError:()=>''};if(name.endsWith('/config'))return {config:{apiBaseUrl:'https://agent-media.fixture'}};if(name.endsWith('/agent'))return agent;if(name.endsWith('/task-poller'))return polling;if(name.endsWith('/asset-selection'))return selection;if(name.endsWith('/motion'))return require(path.join(build,'lib/motion.js'));throw new Error('Unexpected media dependency '+name);};
  vm.runInNewContext(fs.readFileSync(path.join(build,'lib/agent-page.js'),'utf8'),{exports:factory,require:dependencies,wx:native,Page:value=>{definition=value;},Date,Math,Error,setTimeout,clearTimeout});
  const surface=options.surface==='agent'?'agent':'home';vm.runInNewContext(fs.readFileSync(path.join(build,'pages',surface,surface+'.js'),'utf8'),{exports:{},require:name=>{if(name.endsWith('/agent-page'))return factory;throw new Error('Page must use the real shared factory');}});
  const page={...definition,data:structuredClone(definition.data),setData(value){calls.updates.push(value);Object.assign(this.data,value);}};page.onLoad({});page.visible=true;page.setData({sessionId:current.id});page.syncSession(current);t.after(()=>page.onUnload());
  return {page,native,api,calls,observers,get observer(){return observers.at(-1);},get maxInFlight(){return maxInFlight;},get inFlight(){return inFlight;},adopt(value,index){current=value;page.setData({sessionId:value.id});page.syncSession(value,index);},setOwner(value,newSession=current){current=newSession;owner=value;listener(snapshot());}};
}

test('真正首页和Agent入口只为可见图片下载鉴权临时文件，视频音频保持主动预览，零POST',async t=>{
  for(const surface of ['home','agent']){
    const env=fixture(t,{surface,session:session([run(1,[asset(1),asset(2,'video/mp4'),asset(3,'audio/mpeg')])])});await flush();
    assert.equal(env.page.data.homeMode,surface==='home');assert.equal(env.observer.selector,'.output-media-target');assert.equal(env.calls.media.length,0);
    env.observer.emit(id(1),0);await flush();assert.equal(env.calls.media.length,0);
    env.observer.emit(id(1));await flush();assert.deepEqual(env.calls.media.map(call=>call.asset.id),[id(1)]);
    assert.match(env.page.data.outputs[0].path,/^\/tmp\/private-/);assert.notEqual(env.page.data.outputs[0].path,asset(1).url);assert.equal(env.page.data.outputs[0].loading,false);
    env.observer.emit(id(2));env.observer.emit(id(3));await flush();assert.equal(env.calls.media.length,1);
    await env.page.preview(event({id:id(2)}));assert.equal(env.page.data.preview.kind,'video');assert.equal(env.calls.media.length,2);
    assert.equal(env.calls.requests.some(call=>call.method&&call.method!=='GET'),false);
  }
});

test('真实未完成下载最多2路，滚出视口的未开始图片从队列删除',async t=>{
  const pending=new Map(),env=fixture(t,{session:session([run(1,[1,2,3,4,5].map(n=>asset(n)))]),media:value=>{const next=gate();pending.set(value.id,next);return next.promise;}});await flush();
  for(let n=1;n<=5;n++)env.observer.emit(id(n));await flush();assert.equal(env.calls.media.length,2);assert.equal(env.inFlight,2);
  env.observer.emit(id(3),0);pending.get(id(1)).resolve('/tmp/one.png');await flush();assert.deepEqual(env.calls.media.map(call=>call.asset.id),[id(1),id(2),id(4)]);
  pending.get(id(2)).resolve('/tmp/two.png');await flush();assert.equal(env.calls.media.at(-1).asset.id,id(5));assert.equal(env.maxInFlight,2);
  pending.get(id(4)).resolve('/tmp/four.png');pending.get(id(5)).resolve('/tmp/five.png');await flush();assert.equal(env.inFlight,0);assert.equal(env.page.data.outputs[2].path,'');
});

test('失败不会被observer或轮询自动重试，显式重试强制refresh且不阻断保存',async t=>{
  const env=fixture(t,{media:(_value,_options,attempt)=>attempt===1?Promise.reject(new Error('unavailable')):'/tmp/retried.png'});await flush();env.observer.emit(id(1));await flush();
  assert.equal(env.page.data.outputs[0].failed,true);assert.equal(env.page.data.outputs[0].loading,false);
  env.observer.emit(id(1),0);env.observer.emit(id(1));env.page.syncSession(env.page.session);await flush();assert.equal(env.calls.media.length,1);
  await env.page.save(event({id:id(1)}));assert.deepEqual(env.calls.save,[id(1)]);
  env.page.retryOutputImage(event({id:id(1)}));await flush();assert.equal(env.calls.media.length,2);assert.equal(env.calls.media[1].options.refresh,true);assert.equal(env.page.data.outputs[0].path,'/tmp/retried.png');assert.equal(env.page.data.outputs[0].failed,false);
});

test('原生image错误只清理匹配的src，失效临时路径在显式预览时刷新',async t=>{
  const env=fixture(t,{media:(_value,_options,attempt)=>'/tmp/image-'+attempt+'.png'});await flush();env.observer.emit(id(1));await flush();
  env.page.outputImageError(event({id:id(1),src:'/tmp/old.png'}));assert.equal(env.page.data.outputs[0].path,'/tmp/image-1.png');
  env.page.outputImageError(event({id:id(1),src:'/tmp/image-1.png'}));assert.equal(env.page.data.outputs[0].path,'');assert.equal(env.page.data.outputs[0].failed,true);
  env.observer.emit(id(1));await flush();assert.equal(env.calls.media.length,1);
  await env.page.preview(event({id:id(1)}));await flush();assert.equal(env.calls.media[1].options.refresh,true);assert.equal(env.calls.preview.at(-1).current,'/tmp/image-2.png');
  env.page.outputImageError(event({id:id(1),src:'/tmp/image-1.png'}));assert.equal(env.page.data.outputs[0].path,'/tmp/image-2.png');
});

test('无observer或创建异常时只加载首批3张，后续图片须显式加载更多',async t=>{
  for(const options of [{observer:false},{observerThrows:true}]){
    const env=fixture(t,{...options,session:session([run(1,[1,2,3,4,5,6,7].map(n=>asset(n)))])});await flush();assert.equal(env.calls.media.length,3);assert.equal(env.maxInFlight,2);assert.equal(env.page.data.hasMoreOutputImages,true);
    await flush();assert.equal(env.calls.media.length,3);env.page.moreOutputImages();await flush();assert.equal(env.calls.media.length,6);assert.equal(env.page.data.hasMoreOutputImages,true);
    env.page.moreOutputImages();await flush();assert.equal(env.calls.media.length,7);assert.equal(env.page.data.hasMoreOutputImages,false);
  }
});

test('只观察当前展示轮次，换轮清待队列且拒绝旧下载回填，旧请求保留真实槽位',async t=>{
  const pending=[],value=session([run(1,[asset(1),asset(2)]),run(2,[asset(3),asset(4),asset(5)])]),env=fixture(t,{session:value,media:(value)=>{const next=gate();pending.push({id:value.id,...next});return next.promise;}});await flush();
  assert.equal(env.calls.media.length,0);const old=env.observer;for(const n of [3,4,5])old.emit(id(n));await flush();assert.equal(env.calls.media.length,2);
  env.page.openRound(event({index:0}));await flush();assert.equal(old.disconnected,true);assert.equal(env.page.data.runId,id(101));for(const n of [1,2])env.observer.emit(id(n));await flush();assert.equal(env.calls.media.length,2);
  old.emit(id(5));pending[0].resolve('/tmp/old-three.png');await flush();assert.equal(env.calls.media[2].asset.id,id(1));assert.equal(env.page.data.outputs.some(item=>item.path==='/tmp/old-three.png'),false);
  pending[1].resolve('/tmp/old-four.png');await flush();assert.equal(env.calls.media[3].asset.id,id(2));assert.equal(env.maxInFlight,2);
  pending[2].resolve('/tmp/current-one.png');pending[3].resolve('/tmp/current-two.png');await flush();assert.deepEqual(Array.from(env.page.data.outputs,item=>item.path),['/tmp/current-one.png','/tmp/current-two.png']);assert.equal(env.calls.media.some(call=>call.asset.id===id(5)),false);
});

test('换会话或删除输出后迟到结果不能回填，也不能继续派发旧队列',async t=>{
  const pending=[],env=fixture(t,{session:session([run(1,[asset(1),asset(2),asset(3)])]),media:()=>{const next=gate();pending.push(next);return next.promise;}});await flush();const old=env.observer;for(const n of [1,2,3])old.emit(id(n));
  env.adopt(session([run(2,[asset(4)])],2));await flush();old.emit(id(3));pending[0].resolve('/tmp/late-one.png');pending[1].resolve('/tmp/late-two.png');await flush();assert.equal(env.calls.media.length,2);assert.deepEqual(Array.from(env.page.data.outputs,item=>item.id),[id(4)]);assert.equal(env.page.data.outputs[0].path,'');
  env.observer.emit(id(4));await flush();env.adopt(session([run(2,[])],2));pending[2].resolve('/tmp/removed.png');await flush();assert.equal(env.page.data.outputs.length,0);
});

test('换账号拒绝旧成功和失败，当前账号可见输出不会被旧失败标记污染',async t=>{
  const pending=[],env=fixture(t,{session:session([run(1,[asset(1),asset(2),asset(3)])]),media:()=>{const next=gate();pending.push(next);return next.promise;}});await flush();const old=env.observer;for(const n of [1,2,3])old.emit(id(n));
  const bob=session([run(2,[asset(4)])],2);env.setOwner('bob',bob);await flush();env.adopt(bob);await flush();const currentObserver=env.observer;currentObserver.emit(id(4));assert.equal(env.calls.media.length,2);
  pending[0].resolve('/tmp/alice.png');pending[1].reject(new Error('alice failure'));await flush();assert.equal(env.calls.media.length,3);assert.equal(env.calls.media[2].asset.id,id(4));assert.equal(env.page.data.outputs[0].failed,false);assert.equal(env.page.data.outputs[0].path,'');assert.equal(env.maxInFlight,2);
  old.emit(id(3));pending[2].resolve('/tmp/bob.png');await flush();assert.equal(env.calls.media.length,3);assert.equal(env.page.data.outputs[0].path,'/tmp/bob.png');
});

test('隐藏停止队列并断observer，重新显示保持2路槽位；卸载后无迟到UI写入',async t=>{
  const pending=[],env=fixture(t,{session:session([run(1,[asset(1),asset(2),asset(3)])]),media:()=>{const next=gate();pending.push(next);return next.promise;}});await flush();const old=env.observer;for(const n of [1,2,3])old.emit(id(n));env.page.onHide();assert.equal(old.disconnected,true);old.emit(id(3));
  env.page.onShow();await flush();for(const n of [1,2,3])env.observer.emit(id(n));assert.equal(env.calls.media.length,2);pending[0].resolve('/tmp/hidden.png');await flush();assert.equal(env.calls.media.length,3);assert.equal(env.maxInFlight,2);
  env.page.onUnload();const updates=env.calls.updates.length;pending[1].resolve('/tmp/hidden-two.png');pending[2].resolve('/tmp/after-unload.png');await flush();assert.equal(env.calls.updates.length,updates);assert.equal(env.calls.media.length,3);
});

test('图片失败跨隐藏重建仍不自动重试，显式重试才新下载',async t=>{
  const env=fixture(t,{media:(_value,_options,attempt)=>attempt===1?Promise.reject(new Error('bad path')):'/tmp/fixed.png'});await flush();env.observer.emit(id(1));await flush();env.page.onHide();env.page.onShow();await flush();env.observer.emit(id(1));await flush();assert.equal(env.calls.media.length,1);assert.equal(env.page.data.outputs[0].failed,true);
  env.page.retryOutputImage(event({id:id(1)}));await flush();assert.equal(env.calls.media.length,2);assert.equal(env.calls.media[1].options.refresh,true);
});

test('视频主动预览迟到不能覆盖新轮次，两入口下载状态相互独立',async t=>{
  const wait=gate(),home=fixture(t,{session:session([run(1,[asset(1),asset(2,'video/mp4')]),run(2,[asset(3)])]),media:value=>value.id===id(2)?wait.promise:'/tmp/home.png'}),other=fixture(t,{surface:'agent',media:()=>'/tmp/agent.png'});await flush();
  home.page.openRound(event({index:0}));await flush();const preview=home.page.preview(event({id:id(2)}));home.page.openRound(event({index:1}));wait.resolve('/tmp/old-video.mp4');await preview;assert.equal(home.page.data.preview,null);
  other.observer.emit(id(1));await flush();assert.equal(other.page.data.outputs[0].path,'/tmp/agent.png');assert.equal(home.page.data.outputs[0].path,'');assert.notEqual(home.page.outputMediaPaths,other.page.outputMediaPaths);assert.equal(home.calls.requests.some(call=>call.method&&call.method!=='GET'),false);
});

test('两页原生image均绑定src校验与重试，双列和预览长文件名保留关闭按钮空间',()=>{
  for(const surface of ['home','agent']){
    const root=path.join(__dirname,'../pages',surface),wxml=fs.readFileSync(path.join(root,surface+'.wxml'),'utf8'),css=fs.readFileSync(path.join(root,surface+'.wxss'),'utf8');
    assert.match(wxml,/data-src="\{\{item.path\}\}" binderror="outputImageError"/);assert.match(wxml,/catchtap="retryOutputImage"/);assert.match(wxml,/bindtap="moreOutputImages"/);assert.match(wxml,/class="preview-title"/);
    assert.match(css,/grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\)/);assert.match(css,/\.preview-title\{[^}]*min-width:0;flex:1/);assert.match(css,/\.preview-panel>\.row>button\{[^}]*flex:none/);
  }
});
