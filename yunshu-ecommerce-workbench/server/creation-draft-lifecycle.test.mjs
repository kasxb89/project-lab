import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate as tick} from 'node:timers/promises';
import ts from 'typescript';
import {createCreationDraftSaver} from '../src/creation-draft-save.mjs';
import {applyCreationSkill} from '../src/creation-route-context.mjs';

// Independent mounts share only the real coordinator module and a synchronous
// memoryStorage. No files, test databases, browser or network are created.
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const draft=(tool,prompt)=>({tool,prompt,skill:tool==='video'?'招牌体验':'图片精修',selected:[tool+'-reference'],assetRoles:{[tool+'-reference']:'product'},roleIds:[],settings:{modelId:tool+'-model',duration:10}});
function fixture(){
  const memory=new Map(),storage={getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,String(value))},calls=[],prefix='workspace.lifecycle-'+crypto.randomUUID();
  const api=owner=>({storage,now:()=>Date.UTC(2026,11,11),create:body=>{const pending=deferred();calls.push({kind:'create',owner,body:structuredClone(body),...pending});return pending.promise;},save:(id,body)=>{const pending=deferred();calls.push({kind:'save',owner,id,body:structuredClone(body),...pending});return pending.promise;}});
  return {storage,memory,calls,scope:(owner,tool)=>prefix+'.'+owner+'.creation.draft.'+tool,saver:owner=>createCreationDraftSaver(api(owner))};
}
const snapshot=(saver,scope,id='')=>{const cached=saver.read(scope,id);assert(cached,'The current cache must remain readable');return cached;};

test('pending video create survives video→image→video mounts: one create, then the latest video snapshot is patched',async()=>{
  const f=fixture(),videoScope=f.scope('a','video'),imageScope=f.scope('a','image'),first=f.saver('a');
  const original=draft('video','切出前的真实要求'),video=first.open(videoScope,{data:original});first.stage(video,original);
  const oldSave=first.flush(video,{title:'视频草稿',data:original});await tick();assert.equal(f.calls.length,1);assert.equal(f.calls[0].kind,'create');
  const imageSaver=f.saver('a'),imageData=draft('image','独立图片要求'),image=imageSaver.open(imageScope,{data:imageData});imageSaver.stage(image,imageData);
  const imageSave=imageSaver.flush(image,{title:'图片草稿',data:imageData});await tick();assert.equal(f.calls.length,2,'Another tool must not wait for the old video create');
  const returning=f.saver('a'),cached=snapshot(returning,videoScope),returned=returning.open(videoScope,{id:cached.id,data:cached.data}),latest={...cached.data,prompt:'返回后继续编辑的最新要求'};
  returning.stage(returned,latest);const latestSave=returning.flush(returned,{title:'更新视频草稿',data:latest});await tick();
  assert.equal(f.calls.filter(call=>call.kind==='create'&&call.body.data.tool==='video').length,1);
  assert.equal(f.calls.filter(call=>call.kind==='save').length,0,'The second mount must wait for the first record ID');
  f.calls[0].resolve({id:'video-draft'});await oldSave;await tick();
  const patch=f.calls.find(call=>call.kind==='save');assert(patch);assert.equal(patch.id,'video-draft');assert.equal(patch.body.data.prompt,latest.prompt);
  assert.equal(snapshot(returning,videoScope).data.prompt,latest.prompt,'An old create acknowledgement cannot revert newer cached input');
  patch.resolve({id:'video-draft'});await latestSave;f.calls[1].resolve({id:'image-draft'});await imageSave;
  assert.equal(snapshot(returning,videoScope).id,'video-draft');assert.equal(snapshot(returning,videoScope).dirty,false);
  assert.equal(snapshot(imageSaver,imageScope).id,'image-draft');assert.equal(snapshot(imageSaver,imageScope).data.prompt,imageData.prompt);
});

test('same explicit draft reads its local dirty snapshot after remount; a different explicit draft cannot adopt that cache',async()=>{
  const f=fixture(),scope=f.scope('a','video'),old=f.saver('a'),server=draft('video','服务器旧输入'),session=old.open(scope,{id:'explicit-video',data:server,fresh:true});
  const edited={...server,prompt:'尚未完成PATCH的本地新输入',selected:['new-local-reference'],assetRoles:{'new-local-reference':'product'}};
  old.stage(session,edited);const pending=old.flush(session,{title:'明确的旧草稿',data:edited});await tick();assert.equal(f.calls.length,1);
  const remount=f.saver('a'),cached=snapshot(remount,scope,'explicit-video');assert.equal(cached.dirty,true);assert.deepEqual(cached.data,edited);
  assert.equal(remount.read(scope,'another-video'),undefined,'An unrelated requested record must not read this draft');
  const reopened=remount.open(scope,{id:'explicit-video',data:cached.data});assert.deepEqual(reopened.data,edited);
  f.calls[0].resolve({id:'explicit-video'});await pending;assert.deepEqual(snapshot(remount,scope,'explicit-video').data,edited);
  assert.equal(snapshot(remount,scope,'explicit-video').dirty,false);
});

test('PATCHes to the same record serialize across fresh mount sessions; the final server value is the newer draft',async()=>{
  const f=fixture(),scope=f.scope('a','image'),old=f.saver('a'),oldData=draft('image','旧mount保存'),session=old.open(scope,{id:'image-record',data:oldData,fresh:true});
  old.stage(session,oldData);const first=old.flush(session,{title:'旧会话',data:oldData});await tick();assert.equal(f.calls.length,1);
  const fresh=f.saver('a'),newData=draft('image','新mount保存'),next=fresh.open(scope,{id:'image-record',data:newData,fresh:true});fresh.stage(next,newData);
  const second=fresh.flush(next,{title:'新会话',data:newData});await tick();assert.equal(f.calls.length,1,'A fresh session cannot race an earlier PATCH to the same record');
  f.calls[0].resolve({id:'image-record'});await first;await tick();assert.equal(f.calls.length,2);assert.equal(f.calls[1].id,'image-record');
  assert.equal(f.calls[1].body.data.prompt,newData.prompt);assert.equal(snapshot(fresh,scope).data.prompt,newData.prompt);
  f.calls[1].resolve({id:'image-record'});await second;
  assert.equal(snapshot(fresh,scope).data.prompt,newData.prompt);assert.equal(snapshot(fresh,scope).dirty,false);
  assert.equal(f.calls.filter(call=>call.kind==='create').length,0);
});

test('old create acknowledgements cannot assign their ID or snapshot to a deliberately fresh draft session',async()=>{
  const f=fixture(),scope=f.scope('a','video'),old=f.saver('a'),oldData=draft('video','旧草稿'),session=old.open(scope,{data:oldData});old.stage(session,oldData);
  const pending=old.flush(session,{title:'旧草稿',data:oldData});await tick();
  const fresh=f.saver('a'),newData=draft('video','用户明确新建的草稿'),next=fresh.open(scope,{data:newData,fresh:true});fresh.stage(next,newData);
  const tag=snapshot(fresh,scope).sessionId;f.calls[0].resolve({id:'old-server-draft'});await pending;
  const current=snapshot(fresh,scope);assert.equal(current.sessionId,tag);assert.equal(current.id,'');assert.deepEqual(current.data,newData);assert.equal(current.dirty,true);
  assert.equal(session.id,'old-server-draft','The old save still records its own accepted record ID');assert.equal(f.calls.length,1);
});

test('a rejected save preserves dirty input and does not auto-retry; explicit retry can complete it once',async()=>{
  const f=fixture(),scope=f.scope('a','image'),saver=f.saver('a'),value=draft('image','失败后保留的图片草稿'),session=saver.open(scope,{id:'known-image',data:value});saver.stage(session,value);
  const pending=saver.flush(session,{title:'图片草稿',data:value});await tick();f.calls[0].reject(new Error('模拟PATCH失败'));await assert.rejects(pending,/模拟PATCH失败/);await tick();
  assert.equal(f.calls.length,1);assert.equal(snapshot(saver,scope).dirty,true);assert.deepEqual(snapshot(saver,scope).data,value);
  const retry=saver.flush(session,{title:'图片草稿',data:value});await tick();assert.equal(f.calls.length,2);assert.equal(f.calls[1].id,'known-image');
  f.calls[1].resolve({id:'known-image'});await retry;assert.equal(snapshot(saver,scope).dirty,false);assert.equal(f.calls.filter(call=>call.kind==='create').length,0);
});

test('owner scopes do not share saves or block one another; late owner-A receipts cannot alter owner-B caches',async()=>{
  const f=fixture(),old=f.saver('owner-a'),fresh=f.saver('owner-b'),scopeA=f.scope('owner-a','video'),scopeB=f.scope('owner-b','video');
  const aData=draft('video','A的原稿'),bData=draft('video','B的原稿'),a=old.open(scopeA,{data:aData}),b=fresh.open(scopeB,{data:bData});old.stage(a,aData);fresh.stage(b,bData);
  const saveA=old.flush(a,{title:'A',data:aData}),saveB=fresh.flush(b,{title:'B',data:bData});await tick();assert.equal(f.calls.length,2);
  const callA=f.calls.find(call=>call.owner==='owner-a'),callB=f.calls.find(call=>call.owner==='owner-b');assert(callA&&callB);
  callB.resolve({id:'owner-b-record'});await saveB;const before=structuredClone(snapshot(fresh,scopeB));
  callA.resolve({id:'owner-a-record'});await saveA;assert.deepEqual(snapshot(fresh,scopeB),before);
  assert.equal(snapshot(old,scopeA).id,'owner-a-record');assert.equal(snapshot(fresh,scopeB).id,'owner-b-record');
  assert.equal(old.read(scopeA,'owner-b-record'),undefined);assert.equal(fresh.read(scopeB,'owner-a-record'),undefined);
});

const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const named=(nodes,name)=>nodes.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name),component=named(ast.statements,'CreationWorkspace');
const declaration=name=>component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]).find(node=>node.name.getText(ast)===name||ts.isArrayBindingPattern(node.name)&&node.name.elements.some(element=>ts.isBindingElement(element)&&element.name.getText(ast)===name));
const compile=(code,context,result)=>new Function(...Object.keys(context),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+result)(...Object.values(context));
const defaults=compile(named(ast.statements,'defaults').getText(ast),{},'defaults');
const normalize=compile(named(ast.statements,'normalize').getText(ast),{defaults},'normalize');
function workspaceMount(f,{tool,id,serverData}){
  const draftSaver=f.saver('a'),cacheKey=f.scope('a',tool),query=new URLSearchParams({draft:id}),isImage=tool==='image';
  const initial=compile('const '+declaration('initial').getText(ast),{useState:factory=>[factory()],draftSaver,cacheKey,query,tool,isImage,normalize,applyCreationSkill,routedSkill:'',sessionStorage:{getItem:()=>null,removeItem:()=>assert.fail('No handoff is present')},workspaceStorageKey:key=>key},'initial');
  const form={current:structuredClone(initial.data)},state={loading:true,error:'',restores:0,reads:[],draftId:initial.id};
  const references=[...new Set([...initial.data.selected,...serverData.selected])].map(assetId=>({id:assetId,name:assetId+'.png',mime:'image/png'}));
  const noOp=()=>{},boot={current:null};
  const context={initial,form,draftSaver,draftSessions:{current:new Map([[0,initial.session]])},epoch:{current:0},ids:{current:new Map([[0,initial.id]])},mounted:{current:true},boot,booted:{current:false},draftRestored:{current:false},restoreBaseline:{current:structuredClone(initial.data)},latestRouteSkill:{current:undefined},tool,isImage,query,setLoading:value=>state.loading=value,setLoadError:value=>state.error=value,setDraftId:value=>state.draftId=value,api:{assets:async()=>references,providers:async()=>({analysisConfigured:true})},workspaceApi:{tasks:async()=>[],records:async type=>type==='draft'?[{id,archived:false,data:serverData}]:[],record:()=>assert.fail('The requested record is already in the returned list')},workspaceRequest:async path=>{state.reads.push(path);return{images:[],videos:[]};},normalize,applyCreationSkill,preferredCatalogModel:()=>undefined,settingsUpdate:()=>assert.fail('No configured model should replace explicit draft settings'),modelSettings:()=>assert.fail('No model normalization is needed'),validRole:(_asset,role)=>role||'reference',mediaType:asset=>asset.mime.split('/')[0],message:error=>error.message,replaceDraft:value=>{state.restores++;form.current=value;},update:change=>{form.current=typeof change==='function'?change(form.current):{...form.current,...change};},backup:()=>draftSaver.stage(initial.session,form.current),...Object.fromEntries(['setAssets','setTasks','setDrafts','setFavorites','setProvider','setRoleRecords','setModelCatalog'].map(name=>[name,noOp]))};
  return {initial,form,state,load:compile(named(component.body.statements,'loadWorkspace').getText(ast),context,'loadWorkspace')};
}

test('shipped initial and boot preserve same-ID dirty local prompt/materials over an older explicit-draft server response',async()=>{
  for(const tool of['video','image']){
    const f=fixture(),scope=f.scope('a',tool),old=f.saver('a'),server=normalize(draft(tool,'服务端旧原稿'),tool),session=old.open(scope,{id:'explicit-'+tool,data:server});
    const edited={...server,prompt:'本地最新'+tool+'原稿',selected:['local-new-reference'],assetRoles:{'local-new-reference':'product'}};old.stage(session,edited);
    const fresh=workspaceMount(f,{tool,id:'explicit-'+tool,serverData:server});assert.equal(fresh.initial.restoreLocal,true);assert.equal(fresh.initial.data.prompt,edited.prompt);assert.deepEqual(fresh.initial.data.selected,edited.selected);
    await fresh.load();assert.equal(fresh.state.error,'');assert.equal(fresh.state.loading,false);assert.equal(fresh.state.restores,0);
    assert.equal(fresh.form.current.prompt,edited.prompt);assert.deepEqual(fresh.form.current.selected,edited.selected);assert.equal(fresh.state.draftId,'explicit-'+tool);assert.deepEqual(fresh.state.reads,['/api/models']);assert.equal(f.calls.length,0);
  }
});

test('shipped initial and boot never borrow another explicit draft\'s dirty local data or task context',async()=>{
  for(const tool of['video','image']){
    const f=fixture(),old=f.saver('a'),a=normalize({...draft(tool,'A本地私有要求'),directorTaskId:'director-a',generationTaskId:'video-a'},tool),session=old.open(f.scope('a',tool),{id:'draft-a',data:a});old.stage(session,a);
    const server=normalize(draft(tool,'B自己的服务端要求'),tool),fresh=workspaceMount(f,{tool,id:'draft-b',serverData:server});
    assert.equal(fresh.initial.restoreLocal,false);assert.equal(fresh.initial.data.prompt,'');assert.equal(fresh.initial.data.directorTaskId,undefined);assert.equal(fresh.initial.data.generationTaskId,undefined);
    await fresh.load();assert.equal(fresh.state.error,'');assert.equal(fresh.state.restores,1);assert.equal(fresh.form.current.prompt,server.prompt);assert.deepEqual(fresh.form.current.selected,server.selected);
    assert.equal(fresh.form.current.directorTaskId,undefined);assert.equal(fresh.form.current.generationTaskId,undefined);assert.equal(fresh.state.draftId,'draft-b');assert.equal(f.calls.length,0);
  }
});
