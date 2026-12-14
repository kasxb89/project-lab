const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use miniprogram/scripts/check.mjs');
const lib=require(path.join(build,'lib/agent.js')),polling=require(path.join(build,'lib/task-poller.js')),selection=require(path.join(build,'lib/asset-selection.js'));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const asset={id:id(1),kind:'product',name:'实际商品',mime:'image/png',url:'/api/assets/'+id(1)+'/file',size:100,createdAt:'2026-10-27T00:00:00Z'};
const model={id:'image-model',name:'图片fixture',kind:'image',executionMode:'live',capabilities:{ratios:['1:1','3:4'],resolutions:['1k','2k'],durations:[],maxImages:9,maxVideos:0,maxAudio:0}};
const catalog={images:[model],videos:[{...model,id:'video-model',name:'视频fixture',kind:'video',capabilities:{...model.capabilities,ratios:['9:16','16:9'],resolutions:['480p'],durations:[4,10,240],maxVideos:3,maxAudio:3}}]};
const pending=extra=>({stepId:'create',title:'生成商品图',tool:'image',modelId:model.id,modelName:model.name,settings:{ratio:'1:1',imageResolution:'1k'},count:1,referenceCount:1,costNote:'按后台实际售价',quoteFingerprint:'b'.repeat(64),quote:{enabled:true,chargeable:true,credits:3,availableCredits:20,sufficientBalance:true,components:[{unit:'image',quantity:1,unitPrice:3,credits:3}],fingerprint:'a'.repeat(64),pricing:{currency:'CNY',totalRmb:2.5,reservedRmb:3,estimated:true}},...extra});
const task=extra=>({id:id(20),tool:'image',prompt:'生成商品',assetIds:[asset.id],settings:{},status:'succeeded',progress:100,stage:'已完成',outputs:[{...asset,id:id(2),source:'generated',outputRole:'final'}],mode:'live',createdAt:'2026-10-27T00:00:00Z',updatedAt:'2026-10-27T00:00:01Z',...extra});
const run=extra=>({id:id(101),prompt:'生成商品图',assetIds:[asset.id],status:'succeeded',mode:'live',approvalMode:'request',approvalScope:'tools',plan:{summary:'根据商品素材生成图片'},steps:[{id:'create',title:'生成商品图',tool:'image',prompt:'保持商品外观',assetIds:[asset.id],dependsOn:[],taskId:id(20),task:task()}],...extra});
const session=extra=>({id:id(100),title:'商品创作',updatedAt:'2026-10-27T00:00:01Z',runs:[run()],...extra});
const composer=()=>({...lib.blankAgentComposer(),prompt:'请生成一张商品图',assetIds:[asset.id],preferences:{image:{modelIds:[model.id],ratio:'1:1'}}});
function memory(){const values=new Map();return {values,getStorageSync:key=>values.get(key),setStorageSync:(key,value)=>values.set(key,structuredClone(value)),removeStorageSync:key=>values.delete(key)};}
const gate=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const flush=async()=>{for(let i=0;i<25;i++)await Promise.resolve();};

test('真正Agent发送独立session接口与tools批准范围，固定路径拒绝伪造ID',async()=>{
  const calls=[],api=new lib.AgentApi({request:async(path,options)=>{calls.push({path,options});return session();}});
  await api.send('',composer());await api.send(id(100),composer());
  assert.equal(calls[0].path,'/api/agent/sessions');assert.equal(calls[0].options.body.approvalMode,'request');assert.equal(calls[0].options.body.approvalScope,'tools');assert.equal(calls[1].path,'/api/agent/sessions/'+id(100)+'/messages');assert.equal(calls.some(call=>call.path.includes('/creative/')),false);
  await assert.rejects(api.get('../other'),/编号/);assert.equal(calls.length,2);
});
test('逐工具批准使用外层复合指纹，展示真实人民币最高预占，坏报价和余额不足失败封闭',()=>{
  const value=run({status:'awaiting_tool_approval',pendingToolApproval:pending()});
  assert.deepEqual(lib.agentDecision(value,'approve'),{runId:value.id,stage:'tool',stepId:'create',quoteFingerprint:'b'.repeat(64)});assert.match(lib.pendingToolText(value.pendingToolApproval),/2.5.*3/);
  assert.match(lib.pendingToolText(value.pendingToolApproval),/预占 3 积分，可用 20 积分/);
  assert.throws(()=>lib.pendingToolText(pending({quote:{...pending().quote,pricing:{currency:'USD',totalRmb:2,reservedRmb:3}}})),/售价/);
  const insufficient=run({status:'awaiting_tool_approval',pendingToolApproval:pending({quote:{...pending().quote,sufficientBalance:false}})});assert.throws(()=>lib.agentDecision(insufficient,'approve'),/不足/);assert.equal(lib.agentDecision(insufficient,'reject').stage,undefined);
  assert.throws(()=>lib.agentDecision(run({status:'running',pendingToolApproval:pending()}),'approve'),/改变/);
});
test('模型偏好不静默替换失效模型，角色图片及授权必须完整，动态时长仍按原模型范围',()=>{
  assert.throws(()=>lib.agentInput({...composer(),preferences:{image:{modelIds:['removed']}}},[asset],[],catalog),/不会自动替换/);
  assert.throws(()=>lib.agentInput({...composer(),preferences:{video:{modelIds:['video-model'],duration:15}}},[asset],[],catalog),/不支持/);
  const role={id:id(3),type:'role',title:'角色',archived:false,data:{authorized:true,imageIds:[asset.id,id(4)]}};
  assert.throws(()=>lib.agentInput({...composer(),roleIds:[role.id]},[asset],[role],catalog),/完整角色/);
  assert.equal(lib.agentInput({...composer(),preferences:{video:{modelIds:['video-model'],duration:240}}},[asset],[],catalog).preferences.video.duration,240);
});
test('未知操作按后台与owner持久隔离，预写失败零POST，显式新操作后旧回执不能覆盖nonce',async()=>{
  const native=memory(),storage=new lib.AgentStorage(native,'https://a.example');let calls=0;
  await assert.rejects(storage.mutate('alice','create','send',async()=>{calls++;throw new Error('lost');}),/lost/);
  await assert.rejects(storage.mutate('alice','create','send',async()=>{calls++;return session();}),/提交记录/);assert.equal(calls,1);assert.equal(storage.read('bob','create'),undefined);assert.equal(new lib.AgentStorage(native,'https://b.example').read('alice','create'),undefined);
  const broken=new lib.AgentStorage({...native,setStorageSync:()=>{throw new Error('disk');}},'https://c.example');await assert.rejects(broken.mutate('alice','create','send',async()=>{calls++;}),/disk/);assert.equal(calls,1);
  const first=gate(),second=gate();storage.clear('alice','create');const old=storage.mutate('alice','create','old',()=>first.promise,value=>value.id);storage.clear('alice','create');const next=storage.mutate('alice','create','new',()=>second.promise,value=>value.id);first.resolve(session());await old;assert.equal(storage.read('alice','create').action,'new');second.resolve(session({id:id(200)}));await next;assert.equal(storage.read('alice','create').resultId,id(200));
});
test('安全恢复区分新步骤、原查询、未知提交和已拒绝工具',()=>{
  const failed=run({status:'failed',steps:[{id:'next',tool:'image',title:'新步骤',prompt:'生成',assetIds:[],dependsOn:[]}]});assert.equal(lib.agentRecovery(failed).requiresNew,true);
  const query=run({status:'failed',steps:[{...run().steps[0],task:task({status:'failed',recovery:{available:true,requiresNewSubmissions:false,unsubmittedSteps:[]}})}]});assert.deepEqual(lib.agentRecovery(query),{available:true,requiresNew:false,reason:''});
  assert.equal(lib.agentRecovery({...query,submitting:'create'}).available,false);assert.equal(lib.agentRecovery({...query,toolRejected:{stepId:'create',at:'now'}}).available,false);
});

function fixture(t,overrides={},pageOptions){
  const native=memory(),calls={requests:[],modals:[],navigate:[],media:[],save:[]};let owner='alice',listener,current=session();
  Object.assign(native,{showModal:value=>{calls.modals.push(value);value.success({confirm:true,cancel:false,content:'新标题'});},navigateTo:value=>calls.navigate.push(value.url),switchTab:()=>{},showToast:()=>{},previewImage:value=>calls.navigate.push(value.current)});
  const api={assets:async()=>[asset],models:async()=>catalog,request:async(path,options={})=>{
    calls.requests.push({path,...options});if(path==='/api/records/role')return [];if(path==='/api/agent/sessions'&&!options.method)return [{id:current.id,title:current.title,status:current.runs.at(-1).status,updatedAt:current.updatedAt}];
    if(!options.method||options.method==='GET')return current;
    if(path.endsWith('/approve')){current=session({runs:[run({status:'succeeded'})]});return current;}
    if(path.endsWith('/reject')){current=session({runs:[run({status:'cancelled',toolRejected:{stepId:'create',at:'now'}})]});return current;}
    if(path.endsWith('/cancel')){current=session({runs:[run({status:'cancelled'})]});return current;}
    if(path.endsWith('/resume')){current=session({runs:[run({status:'succeeded'})]});return current;}
    if(options.method==='PATCH'){current={...current,title:options.body.title};return current;}
    if(options.method==='DELETE')return {archived:true};
    current=session({runs:path.endsWith('/messages')?[...current.runs,run({id:id(102),prompt:options.body.prompt})]:[run({prompt:options.body.prompt})]});return current;
  },media:async value=>{calls.media.push(value);return '/tmp/private.png';},saveToAlbum:async value=>{calls.save.push(value);},...overrides};
  const snapshot=()=>({ownerId:owner,authenticated:!!owner,initialized:true,checking:false}),auth={snapshot,subscribe:fn=>{listener=fn;fn(snapshot());return()=>{};}};
  let definition;const factory={};
  const dependencies=name=>{if(name.endsWith('/runtime'))return {getAuth:()=>auth,getWorkspace:()=>api,configurationError:()=>''};if(name.endsWith('/config'))return {config:{apiBaseUrl:'https://agent.example'}};if(name.endsWith('/agent'))return lib;if(name.endsWith('/task-poller'))return polling;if(name.endsWith('/asset-selection'))return selection;if(name.endsWith('/motion'))return require(path.join(build,'lib/motion.js'));throw new Error('Unexpected import '+name);};
  vm.runInNewContext(fs.readFileSync(path.join(build,'lib/agent-page.js'),'utf8'),{exports:factory,wx:native,Page:value=>{definition=value;},require:dependencies,setTimeout,clearTimeout,Date,Math,Error});
  if(pageOptions===undefined)vm.runInNewContext(fs.readFileSync(path.join(build,'pages/agent/agent.js'),'utf8'),{exports:{},require:name=>name.endsWith('/agent-page')?factory:dependencies(name)});
  else factory.registerAgentPage(pageOptions);
  const page={...definition,data:structuredClone(definition.data),setData(value){Object.assign(this.data,value);}};page.owner=owner;page.visible=true;page.allAssets=[asset];page.catalog=catalog;page.data.authenticated=true;page.data.checking=false;page.composer(composer());
  t.after(()=>page.onUnload());return {page,api,native,calls,setOwner(value){owner=value;listener?.(snapshot());},setSession(value){current=value;},adopt(value){current=value;page.setData({sessionId:value.id});page.syncSession(value);}};
}
const action=value=>({currentTarget:{dataset:{action:value}}});
test('Page首轮与追加均明确提示规划可能收费，不伪造总报价；多轮只使用Agent API',async t=>{
  const env=fixture(t);await env.page.send();await flush();assert.equal(env.page.data.sessionId,id(100));assert.match(env.calls.modals[0].content,/没有本轮总报价/);assert.match(env.calls.modals[0].content,/文字与编导/);
  env.page.changePrompt({detail:{value:'按上一轮细化'},currentTarget:{dataset:{}}});await env.page.send();await flush();
  const posts=env.calls.requests.filter(call=>call.method==='POST');assert.equal(posts.length,2);assert.equal(posts[0].path,'/api/agent/sessions');assert.equal(posts[1].path,'/api/agent/sessions/'+id(100)+'/messages');assert.equal(posts[0].body.approvalScope,'tools');assert.equal(env.page.session.runs.length,2);
});
test('Page工具允许/拒绝原样发送复合指纹，真正费用显示且不足时零批准请求',async t=>{
  const env=fixture(t);env.adopt(session({runs:[run({status:'awaiting_tool_approval',pendingToolApproval:pending()})]}));await env.page.act(action('tool'));await flush();
  const approve=env.calls.requests.find(call=>call.path.endsWith('/approve'));assert.equal(approve.body.quoteFingerprint,'b'.repeat(64));assert.equal(approve.body.stage,'tool');assert.match(env.calls.modals.at(-1).content,/2.5.*3/);
  const no=fixture(t);no.adopt(session({runs:[run({status:'awaiting_tool_approval',pendingToolApproval:pending({quote:{...pending().quote,sufficientBalance:false}})})]}));await no.page.act(action('tool'));assert.equal(no.calls.requests.filter(call=>call.method==='POST').length,0);await no.page.act(action('reject'));assert.equal(no.calls.requests.find(call=>call.path.endsWith('/reject')).body.stage,undefined);
});
test('Page批准响应未知时GET核对不重发；刷新与重开保留unknown锁',async t=>{
  const env=fixture(t);env.adopt(session({runs:[run({status:'awaiting_tool_approval',pendingToolApproval:pending()})]}));const original=env.api.request;env.api.request=async(path,options={})=>{if(path.endsWith('/approve')){env.calls.requests.push({path,...options});throw new Error('lost response');}return original(path,options);};
  await env.page.act(action('tool'));await flush();assert.equal(env.page.data.unknown,true);await env.page.load();await env.page.act(action('tool'));assert.equal(env.calls.requests.filter(call=>call.path.endsWith('/approve')).length,1);assert.equal(env.page.data.unknown,true);
});
test('批准前旧GET的迟到结果不能覆盖批准成功的新状态，活动会话按owner/backend恢复',async t=>{
  const env=fixture(t),old=gate(),original=env.api.request;env.adopt(session({runs:[run({status:'awaiting_tool_approval',pendingToolApproval:pending()})]}));let first=true;
  env.api.request=async(path,options={})=>{if(path==='/api/agent/sessions/'+id(100)&&!options.method&&first){first=false;return old.promise;}return original(path,options);};
  env.page.watch();await env.page.act(action('tool'));await flush();assert.equal(env.page.data.runStatus,'已完成');old.resolve(session({runs:[run({status:'awaiting_tool_approval',pendingToolApproval:pending()})]}));await flush();assert.equal(env.page.data.runStatus,'已完成');assert.equal(env.page.data.pending,null);assert.equal(env.page.storage.active('alice'),id(100));assert.equal(env.page.storage.active('bob'),'');
});
test('Page取消说明远端费用，恢复只传原run及显式补交标志，被拒绝工具不恢复',async t=>{
  const env=fixture(t);env.adopt(session({runs:[run({status:'running'})]}));await env.page.act(action('cancel'));assert.match(env.calls.modals.at(-1).content,/继续执行并计费/);
  env.adopt(session({runs:[run({status:'failed',steps:[{id:'next',title:'生成',tool:'image',prompt:'生成',assetIds:[],dependsOn:[]}]})]}));await env.page.act(action('resume'));assert.equal(env.calls.requests.find(call=>call.path.endsWith('/resume')).body.allowNewSubmissions,true);
  env.adopt(session({runs:[run({status:'cancelled',toolRejected:{stepId:'create',at:'now'}})]}));const before=env.calls.requests.length;await env.page.act(action('resume'));assert.equal(env.calls.requests.length,before);
});
test('Page切号或隐藏期间不发送迟到确认，私有结果按需下载且不回填旧页面',async t=>{
  const quoteGate=gate(),env=fixture(t);env.native.showModal=options=>{env.calls.modals.push(options);quoteGate.promise.then(()=>options.success({confirm:true,cancel:false}));};const sending=env.page.send();env.setOwner('bob');quoteGate.resolve();await sending;assert.equal(env.calls.requests.filter(call=>call.method==='POST').length,0);
  const media=gate(),preview=fixture(t,{media:()=>media.promise});preview.adopt(session());assert.equal(preview.calls.media.length,0);const reading=preview.page.preview({currentTarget:{dataset:{id:id(2)}}});preview.page.onHide();media.resolve('/tmp/old-private.png');await reading;assert.equal(preview.page.data.outputs[0].path,'');assert.equal(preview.page.data.outputs[0].loading,false);
});
test('Page模型刷新保留失效偏好而不是默换，标题PATCH和归档DELETE保持真实记录',async t=>{
  const env=fixture(t);env.page.composer({...composer(),preferences:{image:{modelIds:['removed'],ratio:'3:4'}}});await env.page.load();assert.deepEqual(JSON.parse(JSON.stringify(env.page.data.composer.preferences.image.modelIds)),['removed']);assert.match(env.page.data.missingPreferences[0],/removed/);
  env.adopt(session());await env.page.rename();assert.equal(env.page.data.title,'新标题');assert.equal(env.calls.requests.find(call=>call.method==='PATCH').body.title,'新标题');await env.page.archive();assert.equal(env.page.data.sessionId,'');assert.equal(env.calls.requests.filter(call=>call.method==='DELETE').length,1);
});

test('共享Page工厂按调用独立注册，首页开关和导航不发起规划或模型请求',async t=>{
 const home=fixture(t,{}, {homeMode:true}),agent=fixture(t);
 assert.equal(home.page.data.homeMode,true);assert.equal(agent.page.data.homeMode,false);
 assert.notEqual(home.page.storage,agent.page.storage);assert.notEqual(home.page.data.composer,agent.page.data.composer);
 for(const [method,key]of [['toggleTools','moreTools'],['toggleHistory','showHistory'],['toggleSettings','showSettings']]){assert.equal(home.page.data[key],false);home.page[method]();assert.equal(home.page.data[key],true);assert.equal(agent.page.data[key],false);}
 home.page.openTool({currentTarget:{dataset:{target:'image'}}});assert.equal(home.native.getStorageSync('yunshu.mp.create.tool:alice'),'image');
 home.page.data.busy=true;home.page.openTool({currentTarget:{dataset:{target:'director'}}});assert.equal(home.calls.navigate.length,0);
 home.page.data.busy=false;home.page.openTool({currentTarget:{dataset:{target:'director'}}});assert.equal(home.calls.navigate[0],'/pages/director/director');
 assert.equal(home.calls.requests.length,0);assert.equal(home.calls.modals.length,0);
});
test('共享首页仅投影真实历史轮次，新对话清除旧轮展示但不发送请求',async t=>{
 const home=fixture(t,{}, {homeMode:true}),prior=run({id:id(101),prompt:'第一轮真实输入',plan:{summary:'第一轮真实概要'}}),latest=run({id:id(102),prompt:'第二轮真实输入',plan:undefined});
 home.adopt(session({runs:[prior,latest]}));assert.equal(home.page.data.priorMessages.length,1);assert.equal(home.page.data.priorMessages[0].id,prior.id);assert.equal(home.page.data.priorMessages[0].prompt,prior.prompt);assert.equal(home.page.data.priorMessages[0].summary,prior.plan.summary);assert.equal(home.page.data.runPrompt,latest.prompt);assert.equal(home.page.data.chatAnchor,'chat-end-'+latest.id+'-pending');
 home.page.openRound({currentTarget:{dataset:{index:0}}});assert.equal(home.page.data.priorMessages.length,0);assert.equal(home.page.data.runPrompt,prior.prompt);assert.equal(home.page.data.latest,false);assert.equal(home.page.data.chatAnchor,'chat-end-'+prior.id+'-ready');assert.equal(home.calls.requests.length,0);
 home.page.openRound({currentTarget:{dataset:{index:'not-index'}}});assert.equal(home.page.data.runPrompt,prior.prompt);
 await home.page.newChat();assert.equal(home.page.data.runId,'');assert.equal(home.page.data.runPrompt,'');assert.equal(home.page.data.summary,'');assert.equal(home.page.data.priorMessages.length,0);assert.equal(home.page.data.chatAnchor,'');assert.equal(home.calls.requests.length,0);
});

test('首页示例只填真实草稿，未登录和执行或未知状态不能触发发送',t=>{
 const home=fixture(t,{}, {homeMode:true}),event={currentTarget:{dataset:{prompt:'真实示例输入'}}};
 home.page.usePrompt(event);assert.equal(home.page.data.composer.prompt,'真实示例输入');assert.equal(home.page.storage.load('alice').prompt,'真实示例输入');assert.equal(home.calls.requests.length,0);assert.equal(home.calls.modals.length,0);
 for(const key of ['busy','loading','active','unknown','storageBlocked']){home.page.data[key]=true;home.page.usePrompt({currentTarget:{dataset:{prompt:'不应写入'}}});assert.equal(home.page.data.composer.prompt,'真实示例输入');home.page.data[key]=false;}
 home.page.usePrompt({currentTarget:{dataset:{prompt:'a'.repeat(12001)}}});assert.equal(home.page.data.composer.prompt,'真实示例输入');
 home.page.data.authenticated=false;home.page.usePrompt(event);assert.equal(home.calls.navigate.at(-1),'/pages/login/login');assert.equal(home.calls.requests.length,0);
});

test('独立Agent页继续支持多模型候选，首页单选约束不改变原Agent payload与收费确认',async t=>{
 const env=fixture(t),second={...model,id:'second-image-model',name:'第二图片fixture'};env.page.catalog={images:[model,second],videos:catalog.videos};env.page.chooseModels({currentTarget:{dataset:{kind:'image'}},detail:{value:[model.id,second.id]}});assert.equal(env.page.data.homeMode,false);assert.equal(env.page.data.homeModelIssue,'');assert.deepEqual(Array.from(env.page.data.composer.preferences.image.modelIds),[model.id,second.id]);await env.page.send();await flush();const sent=env.calls.requests.find(call=>call.method==='POST');assert.deepEqual(sent.body.preferences.image.modelIds,[model.id,second.id]);assert.match(env.calls.modals[0].content,/可能计费/);
});
