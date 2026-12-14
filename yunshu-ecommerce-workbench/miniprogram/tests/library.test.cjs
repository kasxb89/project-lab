const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use miniprogram/scripts/check.mjs');
const lib=require(path.join(build,'lib/agent.js')),webDraft=require(path.join(build,'lib/web-draft.js')),roles=require(path.join(build,'lib/roles.js'));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const record=(extra={})=>({id:id(1),type:'prompt',title:'我的提示词',data:{text:'优先使用text正文',prompt:'旧prompt',tool:'image',skill:'商品白底图',extra:'保留字段'},archived:false,createdAt:'2026-10-27T00:00:00Z',updatedAt:'2026-10-27T00:00:01Z',...extra});
const gate=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const flush=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};
test('提示词真实records契约优先text，编辑兼容两正文并保留其它元数据，归档必须确认返回',async()=>{
  const calls=[],api=new lib.LibraryApi({request:async(path,options={})=>{calls.push({path,...options});return record({data:options.body?.data||record().data,archived:options.method==='DELETE'});}});
  assert.equal(lib.promptText(record()),'优先使用text正文');assert.equal(lib.promptText(record({data:{prompt:'兼容prompt'}})),'兼容prompt');
  await api.updatePrompt(record(),'新标题','新正文');assert.equal(calls[0].method,'PATCH');assert.equal(calls[0].body.data.text,'新正文');assert.equal(calls[0].body.data.prompt,'新正文');assert.equal(calls[0].body.data.extra,'保留字段');
  await api.archive('prompt',id(1));assert.equal(calls[1].method,'DELETE');await assert.rejects(api.archive('prompt','../outside'),/编号/);
});
function fixture(t,overrides={}){
  const values=new Map(),calls={requests:[],modals:[],navigate:[],tabs:[]};let owner='alice',listener,records=[record()];
  const native={getStorageSync:key=>values.get(key),setStorageSync:(key,value)=>values.set(key,structuredClone(value)),removeStorageSync:key=>values.delete(key),showModal:options=>{calls.modals.push(options);options.success({confirm:true,cancel:false});},navigateTo:options=>calls.navigate.push(options.url),switchTab:options=>calls.tabs.push(options.url)};
  const api={assets:async()=>[],request:async(path,options={})=>{calls.requests.push({path,...options});if(!options.method)return /\/api\/records\/[a-z-]+\/[a-f0-9-]{36}$/.test(path)?records.find(value=>value.id===path.split('/').at(-1)):records;
    if(options.method==='POST'){const created=record({id:id(2),title:options.body.title,data:options.body.data});records=[created,...records];return created;}
    if(options.method==='PATCH'){const changed=record({id:path.split('/').at(-1),title:options.body.title,data:options.body.data});records=records.map(item=>item.id===changed.id?changed:item);return changed;}
    if(options.method==='DELETE'){records=records.filter(item=>item.id!==id(1));return record({type:path.split('/')[3],archived:true});}
  },...overrides};
  const snapshot=()=>({ownerId:owner,authenticated:!!owner,initialized:true,checking:false}),auth={snapshot,subscribe:fn=>{listener=fn;fn(snapshot());return()=>{};}};
  let definition;vm.runInNewContext(fs.readFileSync(path.join(build,'pages/library/library.js'),'utf8'),{exports:{},wx:native,Page:value=>{definition=value;},require:name=>{if(name.endsWith('/motion'))return require(path.join(build,'lib/motion.js'));if(name.endsWith('/runtime'))return {getAuth:()=>auth,getWorkspace:()=>api,configurationError:()=>''};if(name.endsWith('/config'))return {config:{apiBaseUrl:'https://library.example'}};if(name.endsWith('/agent'))return lib;if(name.endsWith('/web-draft'))return webDraft;if(name.endsWith('/roles'))return roles;if(name.endsWith('/examples'))return require(path.join(build,'lib/examples.js'));throw new Error('Unexpected import '+name);},Date,Math,Error});
  const page={...definition,data:structuredClone(definition.data),setData(value){Object.assign(this.data,value);}};page.owner=owner;page.visible=true;page.data.authenticated=true;page.data.checking=false;t.after(()=>page.onUnload());return {page,api,native,values,calls,setOwner(value){owner=value;listener?.(snapshot());},setRecords(value){records=value;}};
}
const tap=id=>({currentTarget:{dataset:{id}}});
test('Page提示词保存/编辑/软归档走原records接口，应用仅填Agent编辑框不创建任务',async t=>{
  const env=fixture(t);await env.page.load();env.page.select(tap(id(1)));assert.equal(env.page.data.editorText,'优先使用text正文');env.page.changeText({detail:{value:'我修订的提示词'}});await env.page.save();assert.equal(env.calls.requests.find(call=>call.method==='PATCH').body.data.text,'我修订的提示词');
  env.page.apply();assert.equal(env.calls.navigate.at(-1),'/pages/agent/agent');assert.equal(env.page.storage.takeHandoff('alice'),'我修订的提示词');assert.equal(env.page.storage.takeHandoff('bob'),'');assert.equal(env.calls.requests.some(call=>call.path.includes('/creative/')||call.path.includes('/agent/')),false);
  await env.page.archive();assert.equal(env.calls.requests.filter(call=>call.method==='DELETE').length,1);assert.equal(env.page.data.recordId,'');
});
test('Page新提示词提交前持久占位，响应丢失后刷新或重开不会再次POST',async t=>{
  const env=fixture(t);env.page.setData({editorTitle:'测试',editorText:'实际提示词'});env.api.request=async(path,options={})=>{env.calls.requests.push({path,...options});if(options.method==='POST')throw new Error('response lost');return [];};
  await env.page.save();assert.equal(env.page.data.unknown,true);await env.page.load();await env.page.save();assert.equal(env.calls.requests.filter(call=>call.method==='POST').length,1);assert.equal(env.page.data.unknown,true);
  await env.page.newPrompt();assert.equal(env.page.data.unknown,false);assert.equal(env.page.data.editorText,'');assert.match(env.calls.modals.at(-1).content,/结果未知/);assert.equal(env.calls.requests.filter(call=>call.method==='POST').length,1);
});
test('新增提示词在后台期间成功后回页恢复原记录，再保存只PATCH不重复POST',async t=>{
  const env=fixture(t),pending=gate(),created=record({id:id(2),title:'新增提示词',data:{prompt:'我新增的正文'}}),original=env.api.request;env.page.setData({editorTitle:'新增提示词',editorText:'我新增的正文'});
  env.api.request=async(path,options={})=>{if(options.method==='POST'){env.calls.requests.push({path,...options});return pending.promise;}return original(path,options);};
  const saving=env.page.save();env.page.onHide();pending.resolve(created);await saving;assert.equal(env.page.data.recordId,'');env.setRecords([created]);env.page.visible=true;await env.page.load();assert.equal(env.page.data.recordId,id(2));assert.equal(env.page.selected.id,id(2));env.page.changeText({detail:{value:'更新原记录'}});await env.page.save();assert.equal(env.calls.requests.filter(call=>call.method==='POST').length,1);assert.equal(env.calls.requests.filter(call=>call.method==='PATCH').length,1);assert.equal(env.page.data.unknown,false);assert.equal(env.page.selected.id,id(2));assert.equal(env.page.data.editorText,'更新原记录');
});
test('不完整Web草稿明确拒绝覆盖，示例收藏打开原案例且不触发生成',async t=>{
  const env=fixture(t),web=record({type:'draft',data:{tool:'director',prompt:'浏览器导演草稿',selected:[id(50)],directorPlan:{arbitrary:'旧结构'}}});env.setRecords([web]);env.page.setData({type:'draft'});await env.page.load();env.page.select(tap(id(1)));await env.page.openCreator();assert.equal(env.calls.navigate.length,0);assert.match(env.page.data.error,/未替换/);assert.equal(env.calls.requests.filter(call=>call.method).length,0);assert.equal([...env.values.keys()].some(key=>key.includes('director')||key.includes('creation')),false);
  env.setRecords([record({type:'favorite',data:{exampleId:'case-01',kind:'video'}})]);env.page.setData({type:'favorite'});await env.page.load();env.page.select(tap(id(1)));await env.page.openCreator();assert.equal(env.calls.navigate.at(-1),'/pages/examples/examples?caseId=case-01');assert.equal(env.calls.requests.filter(call=>call.method).length,0);
});

test('Page切换账号或隐藏时拒绝迟到资料，归档弹窗期间切号零DELETE',async t=>{
  const pending=gate(),env=fixture(t,{request:()=>pending.promise});const loading=env.page.load();env.page.onHide();pending.resolve([record()]);await loading;assert.equal(env.page.data.records.length,0);
  const other=fixture(t);await other.page.load();other.page.select(tap(id(1)));const confirmGate=gate();other.native.showModal=options=>confirmGate.promise.then(()=>options.success({confirm:true,cancel:false}));const removing=other.page.archive();other.setOwner('bob');confirmGate.resolve();await removing;assert.equal(other.calls.requests.filter(call=>call.method==='DELETE').length,0);
});
test('Page本机意图无法落盘时不修改后台',async t=>{
  const env=fixture(t);env.page.setData({editorTitle:'测试',editorText:'实际提示词'});env.native.setStorageSync=()=>{throw new Error('storage failure');};await env.page.save();assert.equal(env.calls.requests.filter(call=>call.method).length,0);assert.match(env.page.data.error,/storage failure/);
});
test('资料列表分页只传摘要到原生视图，完整正文按选中读取，超长原文不静默截断保存或应用',async t=>{
  const env=fixture(t);env.setRecords(Array.from({length:75},(_,index)=>record({id:id(index+1),data:{prompt:'文'.repeat(16000)}})));await env.page.load();assert.equal(env.page.data.records.length,30);assert.equal(env.page.data.pageCount,3);assert.equal(env.page.data.records[0].text.length,240);assert.ok(JSON.stringify(env.page.data.records).length<30000);env.page.next();assert.equal(env.page.data.pageIndex,1);env.page.select(tap(id(31)));assert.equal(env.page.data.editorText.length,16000);env.page.apply();assert.match(env.page.data.error,/12000/);assert.equal(env.calls.navigate.length,0);
  env.setRecords([record({data:{text:'长'.repeat(20000)}})]);await env.page.load();env.page.select(tap(id(1)));assert.equal(env.page.data.readOnly,true);await env.page.save();env.page.apply();assert.equal(env.calls.requests.filter(call=>call.method).length,0);assert.equal(env.calls.navigate.length,0);
});

test('资料收藏排除旧画布记录，已选旧记录也不能绕过打开入口',async t=>{
 const env=fixture(t),values=[record({id:id(1),type:'favorite',data:{exampleId:'case-01',kind:'video'}}),record({id:id(2),type:'favorite',data:{exampleId:'case-02',kind:'canvas'}}),record({id:id(3),type:'favorite',data:{exampleId:'case-02'}}),record({id:id(4),type:'favorite',data:{path:'/canvas/legacy'}})];env.setRecords(values);env.page.setData({type:'favorite'});await env.page.load();assert.deepEqual(Array.from(env.page.data.records,value=>value.id),[id(1)]);env.page.selected=values[1];await env.page.openCreator();assert.equal(env.calls.navigate.length,0);assert.match(env.page.data.error,/Web/);env.page.select(tap(id(1)));await env.page.openCreator();assert.equal(env.calls.navigate.at(-1),'/pages/examples/examples?caseId=case-01');assert.equal(env.calls.requests.filter(call=>call.method).length,0);
});
