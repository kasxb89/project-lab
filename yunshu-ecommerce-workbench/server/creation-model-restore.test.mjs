import { preserveDirectorModelSettings } from '../src/director-model-settings.mjs';
import { planningSettings } from '../shared/planning-settings.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { createYcapiCatalog } from './ycapi-catalog.mjs';
import { createModelCatalog } from './provider-catalog.mjs';
import { normalizeModelParameterSettings, synchronizeModelParameterSettings, modelParameterErrors } from '../shared/model-parameter-settings.mjs';
import { validateYcapiSettings } from '../shared/ycapi-parameters.mjs';
import { preferredCatalogModel } from '../shared/canvas-workflow.mjs';
import { modelMaterialLimits } from '../shared/model-parameter-settings.mjs';
import { videoMaterialSlots } from '../src/video-material-slots.mjs';
import { createCreationDraftSaver } from '../src/creation-draft-save.mjs';

// Run the shipped restore and initial-load handlers with in-memory API replies.
// No browser storage, generation endpoint, or paid provider is used.
const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const named=(statements,name)=>statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
const workspace=named(ast.statements,'CreationWorkspace');
const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const declaration=name=>declarations.find(node=>node.name.getText(ast)===name);
const compile=(text,context,result)=>new Function('planningSettings',...Object.keys(context),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+result+';')(planningSettings,...Object.values(context));
const defaults=compile(named(ast.statements,'defaults').getText(ast),{},'defaults');
const normalize=compile(named(ast.statements,'normalize').getText(ast),{defaults},'normalize');
const modelSettings=compile(named(ast.statements,'modelSettings').getText(ast),{normalizeModelParameterSettings},'modelSettings');
const catalog=createYcapiCatalog(),models=catalog.list();
const modules=Array.from({length:9},(_,index)=>'module '+index);
const effects=workspace.body.statements.filter(node=>ts.isExpressionStatement(node)&&node.expression.expression?.getText(ast)==='useEffect').map(node=>node.expression.arguments[0]);
const bootLoader=named(workspace.body.statements,'loadWorkspace');
const noOp=()=>{};

function fixture(saved,model,assets=[]){
 const form={current:normalize(structuredClone(saved),'video')},mounted={current:true},epoch={current:0},ids={current:new Map()},boot={current:null},booted={current:false},writes=[];
 const update=compile('const '+declaration('update').getText(ast),{form,isSet:false,setData:value=>writes.push(value)},'update');
 const settingsUpdate=compile('const '+declaration('settingsUpdate').getText(ast),{update,selectedModel:undefined,synchronizeModelParameterSettings,modelChoices:[model],tasks:[],preserveDirectorModelSettings},'settingsUpdate');
 const context={form,draftRestored:{current:false},restoreBaseline:{current:structuredClone(form.current)},latestRouteSkill:{current:''},setLoadError:noOp,mounted,epoch,ids,boot,booted,defaults,normalize,modelSettings,preferredCatalogModel,settingsUpdate,update,assets,roleRecords:[],modelChoices:[model],isImage:false,tool:'video',provider:{},initial:{id:'saved-draft'},query:new URLSearchParams(),cacheKey:'fixture',flush:async()=>{},setDraftId:noOp,setBusy:noOp,setError:value=>{if(value)assert.fail(value);},setDrafts:noOp,setAssets:noOp,setTasks:noOp,setFavorites:noOp,setProvider:noOp,setRoleRecords:noOp,setModelCatalog:noOp,setLoading:noOp,backup:noOp,syncDraftPath:noOp,message:error=>error.message,validRole:(_asset,role)=>role,replaceDraft:value=>update(()=>value),api:{assets:async()=>assets,providers:async()=>({})},workspaceApi:{tasks:async()=>[],records:async()=>[]},workspaceRequest:async()=>({images:[],videos:[model]}),window:{addEventListener:noOp,removeEventListener:noOp},document:{addEventListener:noOp,removeEventListener:noOp},savingTimer:{current:null},saveDraft:async()=>{}};
 const memory=new Map(),draftSaver=createCreationDraftSaver({storage:{getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,value)},create:async()=>assert.fail('The restore fixture must not create records'),save:async id=>({id})});
 context.draftSaver=draftSaver;context.draftSessions={current:new Map([[0,draftSaver.open(context.cacheKey,{id:'saved-draft',data:form.current})]])};
 context.startDraftSession=compile(named(workspace.body.statements,'startDraftSession').getText(ast),context,'startDraftSession');
 return{form,writes,boot,context,restore:compile(named(workspace.body.statements,'restore').getText(ast),context,'restore'),mount:compile(bootLoader.getText(ast),context,'loadWorkspace'),request:()=>compile(named(workspace.body.statements,'creationRequest').getText(ast),{assets,tool:'video',isSet:false,mediaType:asset=>asset.mime.split('/')[0],MODULES:modules},'creationRequest')(form.current)};
}

test('same-model restore and initial load retain explicit invalid duration and visible mode instead of quoting a changed request',async()=>{
 const model=catalog.get('ycapi-seedance-2-0-ecom-special'),settings={...normalizeModelParameterSettings({},model),duration:5};settings.providerParams={...settings.providerParams,duration:'5'};
 const saved={...defaults('video'),settings,prompt:'保留原来的五秒要求'},before=structuredClone(saved);
 for(const phase of ['restore','boot']){
  const f=fixture(saved,model);
  if(phase==='restore')await f.restore({id:'saved-draft',data:saved});else{f.mount();await f.boot.current;}
  assert.deepEqual(f.form.current.settings,normalize(saved,'video').settings,phase);assert.deepEqual(f.request().settings.providerParams,settings.providerParams);assert.equal(f.request().settings.providerParams.duration,'5');
  assert(modelParameterErrors(model,f.form.current.settings).some(error=>error.includes('时长')),phase+' retains the correction warning');
  assert.throws(()=>validateYcapiSettings({...f.form.current.settings,prompt:f.form.current.prompt},model,{requireAssets:false}));
 }
 assert.deepEqual(saved,before);
});

test('restoring H3 keeps exact first/last image order, references, native parameters and the separate 240-second target',async()=>{
 const model=catalog.get('ycapi-minimax-h3'),settings=normalizeModelParameterSettings({targetDuration:240,providerParams:{mode:'first-last'}},model);
 const assets=[{id:'last',mime:'image/png',kind:'product'},{id:'first',mime:'image/png',kind:'product'}];
 const saved={...defaults('video'),prompt:'首尾帧按保存的顺序',selected:['last','first'],assetRoles:{last:'product',first:'reference'},settings},before=structuredClone(saved);
 for(const phase of ['restore','boot']){
  const f=fixture(saved,model,assets);if(phase==='restore')await f.restore({id:'saved-draft',data:saved});else{f.mount();await f.boot.current;}
  const request=f.request();assert.deepEqual(request.assetIds,['last','first']);assert.deepEqual(request.assetRoles,saved.assetRoles);assert.deepEqual(request.settings,normalize(saved,'video').settings);assert.deepEqual(request.settings.providerParams,settings.providerParams);assert.equal(request.settings.targetDuration,240);assert.equal(Number(request.settings.providerParams.duration),15);
 }
 assert.deepEqual(saved,before);
 const legacy=createModelCatalog().get('minimax-h3'),legacySettings={modelId:legacy.id,duration:240,resolution:'768P',ratio:'9:16',audio:true,providerParams:{duration:240}};
 assert.deepEqual(modelSettings(legacySettings,legacy,true),legacySettings,'legacy H3 retains its own staged target contract');
});

test('all62 explicit model switches still normalize to backend-valid native settings, and saved provider choices remain exact',()=>{
 const descriptors=[...models.images,...models.videos];assert.equal(descriptors.length,62);
 for(const model of descriptors){
  const switched=modelSettings({...defaults(model.kind==='image'?'image':'video').settings,modelId:'different-model',providerParams:{unknown:'old'}},model,true);
  assert.doesNotThrow(()=>validateYcapiSettings({...switched,prompt:'本地参数验证'},model,{requireAssets:false}),model.id);
  assert.deepEqual(modelParameterErrors(model,switched),[],model.id);assert.equal(switched.providerParams.unknown,undefined);
  const exact={...switched,providerParams:{...switched.providerParams,mode:'explicit-invalid-saved-mode'}};
  assert.deepEqual(modelSettings(exact,model,true),exact,model.id+' restore');
 }
});

test('the identically named H3 models retain separate material contracts instead of inheriting one another modes',()=>{
 const legacy=createModelCatalog().get('minimax-h3'),native=catalog.get('ycapi-minimax-h3');assert.equal(legacy.name,native.name);
 const text={modelId:native.id,targetDuration:240,providerParams:{mode:'text-to-video'}};
 assert.deepEqual(modelMaterialLimits(native,text),{maxImages:0,maxVideos:0,maxAudio:0});
 assert.deepEqual(videoMaterialSlots([],{},native.capabilities,{model:native,settings:text}),[]);
 const legacySettings={...text,modelId:legacy.id,duration:240,resolution:'768P'};
 assert.deepEqual(modelMaterialLimits(legacy,legacySettings),{maxImages:9,maxVideos:3,maxAudio:3});
 assert.deepEqual(videoMaterialSlots([],{},legacy.capabilities,{model:legacy,settings:legacySettings}).map(slot=>slot.purpose),['product','person','reference','audio']);
 const reference={...text,providerParams:{mode:'reference'}};
 assert.deepEqual(modelMaterialLimits(native,reference),{maxImages:9,maxVideos:3,maxAudio:3});
});
