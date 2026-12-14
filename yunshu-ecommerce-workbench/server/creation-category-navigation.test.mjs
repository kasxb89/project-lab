import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {IMAGE_NAVIGATION,VIDEO_NAVIGATION} from '../shared/workspace-navigation.mjs';
import {getImageSkill} from '../shared/image-skills.mjs';
import {applyCreationSkill,creationNavigationSkill,creationRouteKey,creationRouteSkill,creationSkillPath} from '../src/creation-route-context.mjs';

const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const shell=await readFile(new URL('../src/ReplicaShell.tsx',import.meta.url),'utf8'),shellAst=ts.createSourceFile('ReplicaShell.tsx',shell,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);assert.equal(shellAst.parseDiagnostics.length,0);
const named=(nodes,name)=>nodes.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name),component=named(ast.statements,'CreationWorkspace'),shellComponent=named(shellAst.statements,'ReplicaShell');
const declarations=nodes=>nodes.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]),declaration=(nodes,name)=>declarations(nodes).find(node=>node.name.getText()===name);
const compile=(code,context,name)=>new Function(...Object.keys(context),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+name)(...Object.values(context));
const defaults=compile(named(ast.statements,'defaults').getText(ast),{},'defaults'),normalize=compile(named(ast.statements,'normalize').getText(ast),{defaults},'normalize'),creationDraftPath=compile(named(ast.statements,'creationDraftPath').getText(ast),{},'creationDraftPath');
let clearHandler,popupHandler,sidebarHandler;
const visit=(node,sourceAst,shellMode=false)=>{if(ts.isJsxElement(node)&&node.openingElement.tagName.getText(sourceAst)==='button'){
 const attributes=node.openingElement.attributes.properties,click=attributes.find(attr=>attr.name?.text==='onClick')?.initializer?.expression;
 if(attributes.some(attr=>attr.name?.text==='className'&&attr.initializer?.text==='creation-clear-skill'))clearHandler=click;
 if(click?.getText(sourceAst)==='()=>chooseSkill(skill[1])')popupHandler=click;
 if(shellMode&&attributes.some(attr=>attr.name?.text==='aria-pressed'&&attr.initializer?.expression?.getText(sourceAst)==='selectedSkill===item.id'))sidebarHandler=click;
 }ts.forEachChild(node,child=>visit(child,sourceAst,shellMode));};visit(ast,ast);visit(shellAst,shellAst,true);
assert(clearHandler);assert(popupHandler);assert(sidebarHandler);
const effects=component.body.statements.filter(node=>ts.isExpressionStatement(node)&&node.expression.expression?.getText(ast)==='useEffect').map(node=>node.expression.arguments[0]);
const routeEffect=effects.find(node=>node.getText(ast).includes('previous=routeContext.current'));
function fixture(image=false){
 const navigation=image?IMAGE_NAVIGATION:VIDEO_NAVIGATION,first=navigation[0],initial={tool:image?'image':'video',skill:first.name,prompt:'保留我的输入',selected:['product','person'],assetRoles:{product:'product',person:'person'},roleIds:['owned-role'],settings:{modelId:'explicit-model',ratio:'16:9',resolution:'1080p',imageResolution:'2k',duration:10,audio:false,language:'英文',providerParams:{duration:'10',mode:'reference'}},counts:[1,2],warnings:[],generationTaskId:'owned-existing-result',director:!image,directorPlan:{scenes:[]},directorTaskId:'old-director'};
 const state={path:first.route+'&draft=owned-draft&tracking=keep#preview',popup:'skills',category:'推荐',refreshes:0,navigations:0},form={current:structuredClone(initial)};
 const context={isImage:image,isSet:false,form,restoreBaseline:{current:structuredClone(initial)},submissionContext:{current:0},applyCreationSkill,creationSkillPath,CATEGORY_ROUTES:{'local-store':'同城到店'},routeContext:{current:{skill:first.name,panel:null,category:''}},refreshModels:()=>state.refreshes++,navigate:next=>{state.path=next;state.navigations++;},setPopup:value=>state.popup=value,setCategory:value=>state.category=value,setData:()=>{},...Object.fromEntries(['setBusy','setExampleOverride','setSelectedTask','setPreviewTab','setPicker','setDirectorPreview','setSourceCompareOpen','setCreditReview','setQuoted','setQuoteError','setQuotePending','setError'].map(name=>[name,()=>{}]))};
 context.update=compile('const '+declaration(component.body.statements,'update').getText(ast),context,'update');
 context.chooseSkill=(...args)=>compile(named(component.body.statements,'chooseSkill').getText(ast),{...context,path:state.path},'chooseSkill')(...args);
 const popup=(entry)=>compile('const click='+popupHandler.getText(ast),{chooseSkill:context.chooseSkill,skill:[entry.category,entry.name,entry.description]},'click')();
 const clear=()=>compile('const click='+clearHandler.getText(ast),{chooseSkill:context.chooseSkill},'click')();
 const sidebar=entry=>compile('const click='+sidebarHandler.getText(shellAst),{path:state.path,item:entry,creationType:image?'image':'video',creationSkillPath,navigate:context.navigate},'click')();
 const reconcile=next=>{if(next)state.path=next;const query=new URLSearchParams(state.path.split('?')[1]?.split('#')[0]);compile('const effect='+routeEffect.getText(ast),{...context,query,routedSkill:creationRouteSkill(state.path,image)},'effect')();};
 const active=()=>compile('const '+declaration(shellComponent.body.statements,'selectedSkill').getText(shellAst),{query:new URLSearchParams(state.path.split('?')[1]?.split('#')[0]),creationType:image?'image':'video',creationNavigationSkill},'selectedSkill');
 Object.assign(context,{tool:image?'image':'video',latestRouteSkill:{current:first.name},creationRouteSkill,creationDraftPath,defaults,normalize,epoch:{current:0},ids:{current:new Map([[0,'owned-draft']])},lastSaved:{current:new Map()},assets:[{id:'product',mime:'image/png'},{id:'person',mime:'image/png'}],roleRecords:[{id:'owned-role',data:{authorized:true}}],modelChoices:[],provider:{},preferredCatalogModel:()=>undefined,validRole:(_asset,role)=>role,mediaType:asset=>asset.mime.split('/')[0],message:error=>error.message,setDraftId:()=>{},setExampleIndex:()=>{},flush:async()=>{state.flushed=structuredClone(form.current);},backup:()=>{state.cached=structuredClone(form.current);},startDraftSession:(next,id='')=>{state.session={id,data:structuredClone(next)};}});
 context.replaceDraft=compile(named(component.body.statements,'replaceDraft').getText(ast),context,'replaceDraft');
 context.syncDraftPath=id=>compile(named(component.body.statements,'syncDraftPath').getText(ast),{...context,path:state.path},'syncDraftPath')(id);
 const restore=record=>compile(named(component.body.statements,'restore').getText(ast),context,'restore')(record),newDraft=()=>compile(named(component.body.statements,'newDraft').getText(ast),context,'newDraft')();
 return{state,form,initial,popup,clear,sidebar,reconcile,active,restore,newDraft};
}

test('all 18 video and 11 image categories resolve canonical IDs, aliases and names to the same active navigation',()=>{
 assert.equal(VIDEO_NAVIGATION.length,18);assert.equal(IMAGE_NAVIGATION.length,11);
 for(const [image,list]of[[false,VIDEO_NAVIGATION],[true,IMAGE_NAVIGATION]])for(const entry of list){
  const aliases=[entry.id,entry.name,...(image?[getImageSkill(entry.id).id]:[])];
  for(const alias of aliases){assert.equal(creationNavigationSkill(alias,image)?.id,entry.id);assert.equal(creationRouteSkill('/toolbox/'+(image?'image':'video')+'-generation?'+(image?'skill_pack':'skill')+'='+encodeURIComponent(alias),image),entry.name);}
  assert.equal(creationRouteSkill(entry.route,image),entry.name);
 }
});

test('every same-tool category pair retains explicit draft, unknown query and hash, replacing only the skill parameters',()=>{
 for(const [image,list]of[[false,VIDEO_NAVIGATION],[true,IMAGE_NAVIGATION]])for(const from of list)for(const to of list){
  const path=from.route+'&draft=explicit-owned&tracking=a%2Bb&skill_panel=open#preview',next=creationSkillPath(path,to.id,image),url=new URL(next,'https://workspace.invalid');
  assert.equal(url.searchParams.get('draft'),'explicit-owned');assert.equal(url.searchParams.get('tracking'),'a+b');assert.equal(url.hash,'#preview');assert.equal(url.searchParams.has('skill_panel'),false);assert.equal(url.searchParams.has(image?'skill':'skill_pack'),false);assert.equal(url.searchParams.get(image?'skill_pack':'skill'),to.id);assert.equal(creationRouteSkill(next,image),to.name);assert.equal(creationRouteKey(next),creationRouteKey(path));
 }
 const video=creationSkillPath('/toolbox/video-generation?draft=x&skill_pack=old&skill=old#preview',VIDEO_NAVIGATION[0].id);assert.equal(new URL(video,'https://workspace.invalid').searchParams.has('skill_pack'),false);
 assert.notEqual(creationRouteKey('/toolbox/video-generation?draft=a'),creationRouteKey('/toolbox/video-generation?draft=b'));
});

test('actual popup → sidebar → browser back works for every category without dropping prompt, materials or explicit settings',()=>{
 for(const [image,list]of[[false,VIDEO_NAVIGATION],[true,IMAGE_NAVIGATION]]){
  const f=fixture(image),original=structuredClone(f.initial);
  for(const entry of list){
   const previous=f.state.path;f.state.popup='skills';f.popup(entry);const beforeReconcile=f.state.refreshes;f.reconcile();
   assert.equal(f.form.current.skill,entry.name);assert.equal(f.active(),entry.id);assert.equal(f.state.popup,'');assert.equal(f.state.refreshes,beforeReconcile,'the route effect must not duplicate the popup refresh');
   assert.equal(new URL(f.state.path,'https://workspace.invalid').searchParams.get('draft'),'owned-draft');
   f.sidebar(list[0]);f.reconcile();assert.equal(f.form.current.skill,list[0].name);assert.equal(f.active(),list[0].id);
   f.reconcile(previous);assert.equal(f.active(),creationNavigationSkill(creationRouteSkill(previous,image),image)?.id);
   for(const key of['prompt','selected','assetRoles','roleIds','counts','generationTaskId'])assert.deepEqual(f.form.current[key],original[key]);
   for(const key of['modelId','ratio','resolution','imageResolution','audio','language','providerParams'])assert.deepEqual(f.form.current.settings[key],original.settings[key]);
  }
 }
});

test('selecting the current category closes the real popup without reloading models or editing the draft',()=>{
 for(const image of[false,true]){const f=fixture(image),before=structuredClone(f.form.current);f.popup((image?IMAGE_NAVIGATION:VIDEO_NAVIGATION)[0]);f.reconcile();assert.equal(f.state.popup,'');assert.equal(f.state.refreshes,0);assert.deepEqual(f.form.current,before);}
});

test('the real clear button removes URL selection and stale director context, keeping draft, all assets and director mode',()=>{
 for(const image of[false,true]){
  const f=fixture(image),original=structuredClone(f.form.current),director=original.director;f.clear();const refreshes=f.state.refreshes;f.reconcile();
  assert.equal(f.active(),'');assert.equal(creationRouteSkill(f.state.path,image),'');assert.equal(f.form.current.skill,'');assert.equal(f.form.current.director,director);assert.equal(f.form.current.directorPlan,undefined);assert.equal(f.form.current.directorTaskId,undefined);assert.equal(f.state.refreshes,refreshes);
  for(const key of['prompt','selected','assetRoles','roleIds','settings','counts','generationTaskId'])assert.deepEqual(f.form.current[key],original[key]);
  const url=new URL(f.state.path,'https://workspace.invalid');assert.equal(url.searchParams.get('draft'),'owned-draft');assert.equal(url.searchParams.get('tracking'),'keep');assert.equal(url.hash,'#preview');
  f.reconcile((image?IMAGE_NAVIGATION:VIDEO_NAVIGATION)[0].route+'&draft=owned-draft&tracking=keep#preview');assert.equal(f.form.current.skill,(image?IMAGE_NAVIGATION:VIDEO_NAVIGATION)[0].name);
 }
});

test('external route removal explicitly clears the current skill; undefined initial routing preserves cached drafts',()=>{
 for(const image of[false,true]){const f=fixture(image);f.reconcile('/toolbox/'+(image?'image':'video')+'-generation?draft=owned-draft#preview');assert.equal(f.form.current.skill,'');assert.deepEqual(f.form.current.selected,f.initial.selected);assert.equal(applyCreationSkill(f.initial,undefined,image),f.initial);}
});

test('restoring the same explicit draft keeps its plan and canonical active category through internal URL cleanup',async()=>{
 for(const image of[false,true])for(const index of[0,1]){
  const f=fixture(image),entry=(image?IMAGE_NAVIGATION:VIDEO_NAVIGATION)[index],restored={...structuredClone(f.initial),skill:entry.name,directorPlan:{title:'已确认的真实方案',scenes:[{start:0,end:10,assetIds:['product']}]},directorTaskId:'owned-director'};
  const beforeKey=creationRouteKey(f.state.path);await f.restore({id:'owned-draft',data:restored});f.reconcile();
  assert.equal(f.form.current.skill,entry.name);assert.deepEqual(f.form.current.directorPlan,restored.directorPlan);assert.equal(f.form.current.directorTaskId,restored.directorTaskId);assert.equal(f.active(),entry.id);assert.equal(creationRouteKey(f.state.path),beforeKey);
  for(const key of['prompt','selected','assetRoles','roleIds','generationTaskId'])assert.deepEqual(f.form.current[key],restored[key]);for(const[key,value]of Object.entries(restored.settings))assert.deepEqual(f.form.current.settings[key],value);
  const url=new URL(f.state.path,'https://workspace.invalid');assert.equal(url.searchParams.get('draft'),'owned-draft');assert.equal(url.searchParams.get('tracking'),'keep');assert.equal(url.hash,'#preview');assert.equal(f.state.refreshes,0);
  f.reconcile((image?IMAGE_NAVIGATION:VIDEO_NAVIGATION)[2].route+'&draft=owned-draft&tracking=keep#preview');assert.equal(f.form.current.skill,(image?IMAGE_NAVIGATION:VIDEO_NAVIGATION)[2].name);assert.equal(f.form.current.directorPlan,undefined,'browser history navigation is still an intentional category change');
  f.clear();f.reconcile();assert.equal(f.form.current.skill,'');assert.equal(f.active(),'');
 }
});

test('new blank draft flushes the complete old project and removes only project/skill query while retaining unrelated parameters',async()=>{
 for(const image of[false,true]){
  const f=fixture(image),before=structuredClone(f.form.current);await f.newDraft();f.reconcile();
  assert.deepEqual(f.state.flushed,before);assert.equal(f.state.session.id,'');assert.equal(f.form.current.skill,'');assert.equal(f.form.current.prompt,'');assert.deepEqual(f.form.current.selected,[]);assert.equal(f.form.current.directorPlan,undefined);assert.equal(f.active(),'');
  const url=new URL(f.state.path,'https://workspace.invalid');assert.equal(url.searchParams.has('draft'),false);assert.equal(url.searchParams.has('skill'),false);assert.equal(url.searchParams.has('skill_pack'),false);assert.equal(url.searchParams.get('tracking'),'keep');assert.equal(url.hash,'#preview');assert.deepEqual(before.settings,f.state.flushed.settings);assert.deepEqual(before.selected,f.state.flushed.selected);
 }
});
