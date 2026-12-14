import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate as tick} from 'node:timers/promises';
import ts from 'typescript';
import {applyCreationSkill,creationRouteKey,creationRouteSkill,creationSkillPath} from '../src/creation-route-context.mjs';
import {navigationSkill} from '../shared/workspace-navigation.mjs';
import {createCreationDraftSaver} from '../src/creation-draft-save.mjs';

const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const named=(nodes,name)=>nodes.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name),component=named(ast.statements,'CreationWorkspace');
const declarations=component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]),declaration=name=>declarations.find(node=>node.name.getText(ast)===name);
const effects=component.body.statements.filter(node=>ts.isExpressionStatement(node)&&node.expression.expression?.getText(ast)==='useEffect').map(node=>node.expression.arguments[0]);
const routeEffect=effects.find(node=>node.getText(ast).includes('previous=routeContext.current'));
const compile=(code,context,name)=>new Function(...Object.keys(context),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+name)(...Object.values(context));
const defaults=compile(named(ast.statements,'defaults').getText(ast),{},'defaults'),normalize=compile(named(ast.statements,'normalize').getText(ast),{defaults},'normalize');
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const A='/toolbox/video-generation?skill=local-store-signature-experience',B='/toolbox/video-generation?skill=local-store-group-buy-conversion';
const model={id:'selected-model',name:'真实接入模型',capabilities:{resolutions:['480p'],durations:[5,10]},configured:true,executionMode:'live',configurationStatus:'ready'};
const noOp=()=>{};
function fixture({path=A,ready=true,draftRequested=false}={}){
 const initial=applyCreationSkill(defaults('video'),creationRouteSkill(path)),form={current:structuredClone(initial)},state={loading:!ready,loadError:'',modelsRefreshing:false,modelCatalog:{images:[],videos:[model]},tasks:[{id:'historic-video'}],assets:[{id:'product',mime:'image/png',kind:'product'}],error:'old error',review:{old:true},quoted:{old:true},quoteError:'old quote',popup:'settings',category:'推荐',preview:'生成结果',selectedTask:'historic-video',writes:0,create:0,backups:0},requests=[];
 const context={form,initial:{id:'draft-owned',data:structuredClone(initial)},restoreBaseline:{current:structuredClone(initial)},draftRestored:{current:false},latestRouteSkill:{current:creationRouteSkill(path)},routeContext:{current:{skill:creationRouteSkill(path),panel:null,category:''}},submissionContext:{current:0},modelRequest:{current:{sequence:0}},mounted:{current:true},booted:{current:ready},boot:{current:null},epoch:{current:0},ids:{current:new Map([[0,'draft-owned']])},tool:'video',title:'视频创作',isImage:false,isSet:false,query:new URLSearchParams(draftRequested?'draft=explicit':''),routedSkill:creationRouteSkill(path),CATEGORY_ROUTES:{'local-store':'同城到店'},applyCreationSkill,normalize,preferredCatalogModel:choices=>choices[0],validRole:(_asset,role)=>role||'product',message:error=>error.message,settingsUpdate:change=>{form.current={...form.current,settings:change(form.current.settings)};},modelSettings:(settings,selected)=>({...settings,modelId:settings.modelId||selected.id}),backup:()=>state.backups++,api:{assets:async()=>state.assets,providers:async()=>({analysisConfigured:true})},workspaceApi:{tasks:async()=>state.tasks,records:async type=>type==='draft'&&draftRequested?[{id:'explicit',data:{...defaults('video'),prompt:'服务器原稿',selected:['product'],assetRoles:{product:'product'}}}]:[],create:async()=>state.create++},workspaceRequest:(url,options)=>{const pending=deferred();requests.push({url,options,...pending});return pending.promise;}};
 const memory=new Map(),draftSaver=createCreationDraftSaver({storage:{getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,value)},create:async()=>{state.create++;return{id:'unexpected-create'};},save:async id=>({id})});
 context.draftSaver=draftSaver;context.draftSessions={current:new Map([[0,draftSaver.open('route-fixture',{id:'draft-owned',data:form.current})]])};
 const setters={setData:'data',setBusy:'busy',setExampleOverride:'override',setSelectedTask:'selectedTask',setPreviewTab:'preview',setPopup:'popup',setPicker:'picker',setDirectorPreview:'directorPreview',setSourceCompareOpen:'sourceCompareOpen',setCreditReview:'review',setQuoted:'quoted',setQuoteError:'quoteError',setQuotePending:'quotePending',setError:'error',setCategory:'category',setModelsRefreshing:'modelsRefreshing',setLoadError:'loadError',setModelCatalog:'modelCatalog',setLoading:'loading',setAssets:'assets',setTasks:'tasks',setDrafts:'drafts',setFavorites:'favorites',setProvider:'provider',setRoleRecords:'roles',setDraftId:'draftId'};
 for(const[name,key]of Object.entries(setters))context[name]=value=>state[key]=typeof value==='function'?value(state[key]):value;
 context.update=compile('const '+declaration('update').getText(ast),context,'update');
 context.replaceDraft=next=>context.update(()=>next,true);
 context.refreshModels=()=>compile(named(component.body.statements,'refreshModels').getText(ast),context,'refreshModels')();
 context.creationSkillPath=creationSkillPath;context.path=path;context.navigate=noOp;
 context.chooseSkill=(...values)=>compile(named(component.body.statements,'chooseSkill').getText(ast),context,'chooseSkill')(...values);
 context.loadWorkspace=()=>compile(named(component.body.statements,'loadWorkspace').getText(ast),context,'loadWorkspace')();
 const route=next=>{context.path=next;context.query=new URLSearchParams(next.split('?')[1]||'');context.routedSkill=creationRouteSkill(next);context.latestRouteSkill.current=context.routedSkill;compile('const effect='+routeEffect.getText(ast),context,'effect')();};
 const retry=()=>compile(named(component.body.statements,'retryModels').getText(ast),{...context,loading:state.loading,modelsRefreshing:state.modelsRefreshing},'retryModels')();
 return{context,form,state,requests,route,retry};
}

test('production Shell key preserves the same draft for skills/panels and separates explicit project boundaries',async()=>{
 const shell=await readFile(new URL('../src/ReplicaShell.tsx',import.meta.url),'utf8'),shellAst=ts.createSourceFile('ReplicaShell.tsx',shell,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let key;
 const visit=node=>{if(ts.isJsxSelfClosingElement(node)&&node.tagName.getText(shellAst)==='CreationWorkspace')key=node.attributes.properties.find(value=>value.name?.text==='key').initializer.expression;ts.forEachChild(node,visit);};visit(shellAst);assert(key);
 const renderKey=path=>compile('const value='+key.getText(shellAst),{path,creationRouteKey},'value');
 assert.equal(renderKey(A),renderKey(B));assert.equal(renderKey(A+'#preview'),renderKey(B+'#preview'));
 assert.equal(renderKey(A+'&skill_panel=open&skill_category=local-store'),renderKey(B+'&category=同城到店'));
 for(const next of[B+'&draft=other',B+'&unexpected=1',B+'#other','/toolbox/image-generation?skill_pack=product-refine'])assert.notEqual(renderKey(A),renderKey(next));
 assert.notEqual(renderKey(B+'&draft=a'),renderKey(B+'&draft=b'));
 assert.notEqual(creationRouteKey('/toolbox/depth-video-clone?skill=a'),creationRouteKey('/toolbox/depth-video-clone?skill=b'));
 // Evaluate the shipped account effect dependency array, not a copied router.
 const shellComponent=named(shellAst.statements,'ReplicaShell'),accountEffect=shellComponent.body.statements.find(node=>ts.isExpressionStatement(node)&&node.expression.expression?.getText(shellAst)==='useEffect'&&node.getText(shellAst).includes('accountApi.summary()'));
 const deps=path=>compile('const value='+accountEffect.expression.arguments[1].getText(shellAst),{pathname:path.split(/[?#]/)[0],path,accountModal:null,identity:{ownerId:'same-owner',authenticated:true},profileRevision:0},'value');
 assert.deepEqual(deps(A),deps(B));assert.notDeepEqual(deps(A),deps('/account'));
});

test('shared skill transition keeps prompt/materials/explicit parameters and invalidates only old director context',()=>{
 const data={...defaults('video'),skill:'招牌体验',prompt:'自己的真实商品',selected:['product'],assetRoles:{product:'product'},roleIds:['my-role'],directorPlan:{scenes:[]},directorTaskId:'old-director',settings:{...defaults('video').settings,modelId:'selected-model',duration:15,targetDuration:120,providerParams:{mode:'reference',resolution:'768p',generate_audio:false},ratio:'16:9',language:'泰国'}},before=structuredClone(data),next=applyCreationSkill(data,'同城团购');
 assert.deepEqual(data,before);assert.equal(next.skill,'同城团购');assert.equal(next.director,true);assert.equal(next.directorPlan,undefined);assert.equal(next.directorTaskId,undefined);assert.equal(next.settings.duration,120);assert.equal(next.settings.targetDuration,undefined);
 for(const key of['prompt','selected','assetRoles','roleIds'])assert.deepEqual(next[key],data[key]);for(const key of['modelId','providerParams','ratio','language'])assert.deepEqual(next.settings[key],data.settings[key]);assert.equal(applyCreationSkill(next,'同城团购'),next);assert.equal(applyCreationSkill(next,undefined),next);assert.equal(applyCreationSkill(next,'').skill,'');
 const image=applyCreationSkill({...data,director:false},'图片精修',true);assert.equal(image.director,false);assert.deepEqual(image.settings,data.settings);
});

test('actual route effect updates skill and clears stale UI immediately with one small models request, never recreating tasks/assets',async()=>{
 const f=fixture(),tasks=f.state.tasks,assets=f.state.assets;f.form.current={...f.form.current,prompt:'保留文字',selected:['product'],settings:{...f.form.current.settings,modelId:model.id,providerParams:{duration:'10'}}};
 f.route(B);assert.equal(f.form.current.skill,'同城团购');assert.equal(f.form.current.prompt,'保留文字');assert.deepEqual(f.form.current.selected,['product']);assert.equal(f.state.loading,false);assert.equal(f.state.modelsRefreshing,true);assert.equal(f.state.tasks,tasks);assert.equal(f.state.assets,assets);assert.equal(f.state.review,null);assert.equal(f.state.error,'');assert.equal(f.state.quoteError,'');assert.equal(f.state.preview,'参考示例');assert.equal(f.requests.length,1);assert.equal(f.requests[0].url,'/api/models');
 f.requests[0].resolve({images:[],videos:[model]});await tick();assert.equal(f.state.modelsRefreshing,false);assert.equal(f.form.current.settings.modelId,model.id);assert.deepEqual(f.form.current.settings.providerParams,{duration:'10'});
 f.route(B+'&skill_panel=open&skill_category=local-store');assert.equal(f.state.popup,'skills');assert.equal(f.state.category,'同城到店');assert.equal(f.requests.length,1);
 f.route('/toolbox/video-generation');assert.equal(f.form.current.skill,'','explicit route removal clears the selected direction');assert.equal(f.state.popup,'');assert.equal(f.requests.length,2);f.requests[1].resolve({images:[],videos:[model]});await tick();
});

test('A→B→A/popstate ignores late catalogue replies and aborts superseded requests without locking the editor',async()=>{
 const f=fixture();f.route(B);const b=f.requests[0];f.route(A);const a=f.requests[1];assert.equal(f.form.current.skill,'招牌体验');assert.equal(b.options.signal.aborted,true);assert.equal(f.state.loading,false);
 a.resolve({images:[],videos:[{...model,name:'current A'}]});await tick();b.resolve({images:[],videos:[{...model,name:'late B'}]});await tick();assert.equal(f.state.modelCatalog.videos[0].name,'current A');assert.equal(f.state.modelsRefreshing,false);assert.equal(f.requests.length,2);assert.equal(f.state.create,0);
});

test('initial boot in flight accepts the latest route and uses its single fresh catalogue load',async()=>{
 const f=fixture({ready:false}),pending=f.context.loadWorkspace();await tick();assert.equal(f.requests.length,1);f.route(B);assert.equal(f.form.current.skill,'同城团购');assert.equal(f.requests.length,1,'boot still pending: no duplicate revalidation');
 f.requests[0].resolve({images:[],videos:[model]});await pending;assert.equal(f.context.booted.current,true);assert.equal(f.state.loading,false);assert.equal(f.form.current.skill,'同城团购');assert.equal(f.state.create,0);
});

test('requested draft restoring during boot still applies the latest route rather than the initial skill',async()=>{
 const f=fixture({ready:false,draftRequested:true}),pending=f.context.loadWorkspace();f.route(B);await tick();f.requests[0].resolve({images:[],videos:[model]});await pending;
 assert.equal(f.form.current.prompt,'服务器原稿');assert.equal(f.form.current.skill,'同城团购');assert.equal(f.context.ids.current.get(0),'explicit');assert.equal(f.state.create,0);
});

test('boot error is distinct from empty configured models; retry keeps user input and does not create/reset a draft',async()=>{
 const f=fixture({ready:false,draftRequested:true}),first=f.context.loadWorkspace();await tick();f.requests[0].reject(new Error('目录网络中断'));await first;assert.equal(f.state.loadError,'目录网络中断');assert.equal(f.state.loading,false);assert.equal(f.context.booted.current,false);
 f.context.update({prompt:'失败后继续编辑的文字',selected:['product'],assetRoles:{product:'product'}});f.retry();f.retry();await tick();assert.equal(f.requests.length,2,'retry is deduplicated by the boot promise');f.requests[1].resolve({images:[],videos:[]});await f.context.boot.current;
 assert.equal(f.form.current.prompt,'失败后继续编辑的文字');assert.deepEqual(f.form.current.selected,['product']);assert.equal(f.context.ids.current.get(0),'explicit');assert.equal(f.state.loadError,'');assert.equal(f.state.loading,false);assert.equal(f.state.create,0);
});

test('catalogue refresh failure is retryable without reloading media/history, preserving explicit missing model choices',async()=>{
 const f=fixture();f.form.current.settings.modelId='explicit-old-model';f.route(B);f.requests[0].reject(new Error('目录读取失败'));await tick();assert.equal(f.state.loadError,'目录读取失败');assert.equal(f.state.loading,false);assert.equal(f.state.modelsRefreshing,false);
 f.retry();f.retry();assert.equal(f.requests.length,2);f.requests[1].resolve({images:[],videos:[model]});await tick();assert.equal(f.state.loadError,'');assert.equal(f.form.current.settings.modelId,'explicit-old-model');assert.equal(f.state.tasks[0].id,'historic-video');assert.equal(f.state.assets[0].id,'product');assert.equal(f.state.create,0);
});


test('loading/error states suppress inferred disconnection warnings and fail closed before quoting or submitting',async()=>{
 const names=['modelLoadState','modelsReady','planningIssue','parameterErrors','modelSelectionRequired','modelStatus','warningList','disabled','quoteCaption'];
 for(const flags of [{loading:true,modelsRefreshing:false,loadError:''},{loading:false,modelsRefreshing:true,loadError:''},{loading:false,modelsRefreshing:false,loadError:'请求中断'}]){
  const context={...flags,data:{warnings:['真实保留提示']}};
  for(const name of names)context[name]=compile('const '+declaration(name).getText(ast),context,name);
  assert.equal(context.modelsReady,false);assert.equal(context.planningIssue,'');assert.deepEqual(context.parameterErrors,[]);assert.deepEqual(context.warningList,['真实保留提示']);assert.equal(context.disabled,true);assert.equal(context.modelSelectionRequired,false);assert.equal(context.modelStatus,flags.loadError?'读取失败':'读取中');assert.equal(context.quoteCaption,flags.loadError?'模型与参数读取失败，请重试':'正在读取模型与参数…');
  const quoteEffect=effects.find(node=>node.getText(ast).includes('accountApi.quote(JSON.parse(quoteSignature)'));
  const cleanup=compile('const effect='+quoteEffect.getText(ast),{...context,setQuoted:noOp,setQuotePending:noOp,setQuoteError:noOp,accountApi:{quote:()=>assert.fail('must not quote before ready')}},'effect')();cleanup();
 }
 const run=ready=>compile(named(component.body.statements,'runCreditAction').getText(ast),{modelsReady:ready,modelRequest:{current:{pending:true}},creditSubmitting:{current:false}},'runCreditAction')({kind:'generate',request:{}});
 await run(false);await run(true);
});
