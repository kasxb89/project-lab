import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate as tick} from 'node:timers/promises';
import ts from 'typescript';
import {mergeCreationPickerSelection} from '../src/creation-picker-selection.mjs';

// Exercise the actual asynchronous component handlers with two distinct mounts.
// Every API, asset, session and storage entry here exists only in memory.
const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const named=(nodes,name)=>nodes.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
const component=named(ast.statements,'CreationWorkspace');
const compile=(name,context)=>new Function(...Object.keys(context),ts.transpileModule(named(component.body.statements,name).getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+name)(...Object.values(context));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const data=(tool,owner)=>({tool,skill:tool==='video'?'招牌体验':'图片精修',prompt:owner+'-'+tool+'独立草稿',selected:[owner+'-reference'],assetRoles:{[owner+'-reference']:'product'},roleIds:[],settings:{duration:10,modelId:tool+'-model'},director:tool==='video'});

function quoteMount(tool,owner='owner-a'){
  const form={current:data(tool,owner)},mounted={current:true},quote=deferred(),submission=deferred();
  const state={busy:false,error:'',review:null,quoted:null,tasks:[],selectedTask:'',preview:'参考示例',events:[],posts:[],quotes:[],refreshes:0};
  const set=key=>value=>{state[key]=typeof value==='function'?value(state[key]):value;state.events.push(key);};
  const context={form,mounted,modelsReady:true,modelRequest:{current:{}},creditSubmitting:{current:false},epoch:{current:0},submissionContext:{current:0},setBusy:set('busy'),setError:set('error'),flush:async()=>{},accountApi:{quote:request=>{state.quotes.push(request);return quote.promise;},quoteJob:()=>quote.promise},validCreativeQuote:value=>!!value?.fingerprint,creativeQuoteNeedsConfirmation:()=>false,creditReview:null,creditTrigger:{current:null},document:{activeElement:null},setQuoteClock:set('clock'),setCreditReview:set('review'),setQuoted:set('quoted'),setQuoteReload:set('reload'),setTasks:set('tasks'),setSelectedTask:set('selectedTask'),setPreviewTab:set('preview'),update:change=>{form.current=typeof change==='function'?change(form.current):{...form.current,...change};state.events.push('form');},workspaceApi:{generate:request=>{state.posts.push(structuredClone(request));return submission.promise;},tasks:async()=>{state.refreshes++;return[];}},workspaceRequest:()=>submission.promise,message:error=>error.message};
  return {form,mounted,state,quote,submission,run:compile('runCreditAction',context),request:()=>({tool:tool==='video'?'director':'image',prompt:form.current.prompt,assetIds:[...form.current.selected],settings:{...form.current.settings},skill:form.current.skill})};
}

for(const [from,to]of[['video','image'],['image','video']]){
  test(from+'→'+to+'→'+from+': delayed old quotes cannot submit or change the fresh mount, including matching inputs',async()=>{
    for(const outcome of['success','failure']){
      const old=quoteMount(from),pending=old.run({kind:'generate',request:old.request()},undefined,true);
      await tick();old.mounted.current=false;
      const middle=quoteMount(to),fresh=quoteMount(from),before=structuredClone(fresh.form.current),eventCount=old.state.events.length;
      if(outcome==='success')old.quote.resolve({fingerprint:'old-context-quote',sufficientBalance:true});else old.quote.reject(new Error('旧页面核价失败'));
      await pending;
      assert.deepEqual(fresh.form.current,before);assert.deepEqual(fresh.state.events,[]);assert.deepEqual(middle.state.events,[]);
      assert.equal(old.state.posts.length,0);assert.equal(old.state.review,null);assert.equal(old.state.events.length,eventCount);
    }
  });

  test(from+'→'+to+': accepted old submissions finish without applying task IDs, errors or recovery to the new tool',async()=>{
    for(const outcome of['success','failure']){
      const old=quoteMount(from),pending=old.run({kind:'generate',request:old.request()});
      await tick();old.quote.resolve({fingerprint:'accepted-old-quote',sufficientBalance:true});await tick();assert.equal(old.state.posts.length,1);
      old.mounted.current=false;const fresh=quoteMount(to),before=structuredClone(fresh.form.current),eventCount=old.state.events.length;
      if(outcome==='success')old.submission.resolve({id:'old-accepted-task',tool:from==='video'?'director':'image',settings:{duration:10},status:'succeeded'});else old.submission.reject(new Error('旧任务提交结果未知'));
      await pending;
      assert.deepEqual(fresh.form.current,before);assert.deepEqual(fresh.state.events,[]);assert.equal(fresh.state.selectedTask,'');
      assert.equal(old.state.events.length,eventCount);assert.equal(old.state.posts.length,1);assert.equal(old.state.refreshes,0,'Unmounted tasks must not trigger a new request or retry');
    }
  });
}

function pickerMount(tool,owner='owner-a'){
  const form={current:{...data(tool,owner),director:false}},mounted={current:true},epoch={current:0},pickerIntent={current:1},pickerConfirmation={current:null};
  const asset={id:owner+'-new',mime:'image/png',name:owner+'参考.png'},assets=deferred(),roles=deferred();
  const state={events:[],reads:0,picker:'product'};
  const context={form,mounted,epoch,pickerIntent,pickerConfirmation,pickerReplacement:{current:null},pickerRenderIntent:1,picker:'product',pickerAccept:'image',maxMaterials:9,modelLimits:{maxImages:9,maxVideos:0,maxAudio:0},mergeCreationPickerSelection,isDeep:false,api:{assets:()=>{state.reads++;return assets.promise;}},workspaceApi:{records:()=>roles.promise},setAssets:()=>state.events.push('assets'),setRoleRecords:()=>state.events.push('roles'),setError:()=>state.events.push('error'),update:change=>{form.current={...form.current,...change};state.events.push('form');},setPicker:value=>{state.picker=value;pickerIntent.current++;state.events.push('picker');}};
  return {form,mounted,state,asset,confirm:compile('confirmPicker',context),resolve:()=>{assets.resolve([asset]);roles.resolve([]);},reject:()=>{assets.reject(new Error('旧素材读取失败'));roles.resolve([]);}};
}

test('video/image and owner page changes isolate picker callbacks, metadata replies and per-mount confirmation locks',async()=>{
  for(const [from,to,oldOwner,newOwner]of[['video','image','owner-a','owner-a'],['image','video','owner-a','owner-a'],['video','video','owner-a','owner-b']]){
    for(const outcome of['success','failure']){
      const old=pickerMount(from,oldOwner),pending=old.confirm([old.asset]);await tick();old.mounted.current=false;
      const fresh=pickerMount(to,newOwner),current=fresh.confirm([fresh.asset]);await tick();const before=structuredClone(fresh.form.current);
      await old.confirm([old.asset]);assert.equal(old.state.reads,1,'A callback from the unmounted picker cannot issue another metadata GET');
      if(outcome==='success')old.resolve();else old.reject();await pending;
      assert.deepEqual(old.state.events,[]);assert.deepEqual(fresh.form.current,before);assert.deepEqual(fresh.state.events,[]);
      const duplicate=fresh.confirm([fresh.asset]);await tick();assert.equal(fresh.state.reads,1,'Old finally cannot unlock the fresh confirmation');
      fresh.resolve();await Promise.all([current,duplicate]);assert.equal(fresh.state.events.filter(value=>value==='form').length,1);
      assert.deepEqual(fresh.form.current.selected,[fresh.asset.id]);assert.equal(fresh.form.current.prompt,before.prompt);assert.equal(fresh.state.picker,null);
    }
  }
});

test('owner changes use fresh page clients: all tool caches and delayed requests retain their original owner',async t=>{
  const client=owner=>import('../src/workspace-client.mjs?creation-lifecycle='+owner+'-'+crypto.randomUUID());
  const a=await client('a'),b=await client('b');a.initializeWorkspaceClient('owner-a');b.initializeWorkspaceClient('owner-b');
  const memory=new Map(),keys=['creation.draft.video','creation.draft.image','replica.initialPrompt','replica.initialAssets'];
  for(const [label,module]of[['a',a],['b',b]])for(const key of keys)memory.set(module.workspaceStorageKey(key),label+'-'+key);
  const previous=globalThis.fetch,requests=[];globalThis.fetch=async(url,options)=>{requests.push({url,options});return new Response('{}');};t.after(()=>{globalThis.fetch=previous;});
  assert.throws(()=>a.initializeWorkspaceClient('owner-b'),/不能切换/);
  for(const tool of['video','image']){
    await b.workspaceFetch('/api/records/draft',{method:'POST',body:JSON.stringify({data:{tool}})});
    await a.workspaceFetch('/api/records/draft',{method:'POST',body:JSON.stringify({data:{tool}}),headers:{'X-Workspace-Owner':'owner-b'}});
    assert.equal(memory.get(a.workspaceStorageKey('creation.draft.'+tool)),'a-creation.draft.'+tool);
    assert.equal(memory.get(b.workspaceStorageKey('creation.draft.'+tool)),'b-creation.draft.'+tool);
  }
  assert.deepEqual(requests.map(item=>item.options.headers.get('X-Workspace-Owner')),['owner-b','owner-a','owner-b','owner-a']);
  assert(requests.every(item=>item.options.credentials==='same-origin'));assert.equal(memory.size,8);
});
