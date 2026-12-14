import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import ts from 'typescript';
import {applyCreationSkill,creationRouteSkill,creationSkillPath} from '../src/creation-route-context.mjs';
import {VIDEO_NAVIGATION,navigationSkill} from '../shared/workspace-navigation.mjs';
import {createCreationDraftSaver} from '../src/creation-draft-save.mjs';

const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const named=(nodes,name)=>nodes.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
const workspace=named(ast.statements,'CreationWorkspace');
const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const declaration=name=>{const node=declarations.find(node=>node.name.getText(ast)===name||ts.isArrayBindingPattern(node.name)&&node.name.elements.some(element=>ts.isBindingElement(element)&&element.name.getText(ast)===name));assert(node,'Actual component declaration '+name);return node.getText(ast);};
const compile=(code,context,result)=>new Function(...Object.keys(context),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+result)(...Object.values(context));
const defaults=compile(named(ast.statements,'defaults').getText(ast),{},'defaults');
const normalize=compile(named(ast.statements,'normalize').getText(ast),{defaults},'normalize');
function reference(skill,{override=null,revision=0,tool='video',exampleIndex=0,favorites=[]}={}) {
  const context={tool,data:{skill},epoch:{current:revision},exampleOverride:override,navigationSkill,isDeep:tool==='clone',isSet:tool==='image-set',isImage:tool==='image'||tool==='image-set',SOURCES:'/source/',exampleIndex,favorites};
  const names=['selectedVideoSkill','referenceContext','previewVideoSkill','demo','favoriteKey','currentFavorite'];
  return compile(names.map(name=>'const '+declaration(name)+';').join('\n'),context,'({demo,favoriteKey,previewVideoSkill,currentFavorite,referenceContext})');
}

test('点击18个视频技能得到各自原站方向图与收藏身份，未知技能不拼入任意路径',async()=>{
  const images=new Set(),keys=new Set();
  for(const skill of VIDEO_NAVIGATION){
    const result=reference(skill.name);images.add(result.demo);keys.add(result.favoriteKey);
    assert.equal(result.previewVideoSkill.id,skill.id);
    await access(new URL('../public'+result.demo,import.meta.url));
    assert.equal(reference(skill.id).demo,result.demo);
  }
  assert.equal(images.size,18);assert.equal(keys.size,18);
  assert.equal(reference('../private').demo,'/source/parity-video-empty.jpg');
  assert.equal(reference('').favoriteKey,'video:0');
  assert.equal(reference('',{tool:'image'}).demo,'/source/parity-image-empty.jpg');
  assert.equal(reference('',{tool:'image-set',exampleIndex:3}).demo,'/source/parity-ecommerce-detail-example-04.jpg');
});

test('收藏B只预览B，不改A的执行技能、模型、素材；切项目后不残留B的预览',()=>{
  const skillA=VIDEO_NAVIGATION[0],skillB=VIDEO_NAVIGATION[2],data={...defaults('video'),skill:skillA.name,selected:['my-product'],settings:{modelId:'my-model',duration:150}};
  const saved=structuredClone(data),state={};const context=reference(data.skill).referenceContext;
  const view=compile(named(workspace.body.statements,'viewFavorite').getText(ast),{referenceContext:context,setExampleIndex:v=>state.index=v,setExampleOverride:v=>state.override=v,setPreviewTab:v=>state.tab=v},'viewFavorite');
  view({data:{skill:skillB.id,exampleIndex:0}});
  const favorites=[{id:'a',data:{key:reference(skillA.name).favoriteKey}},{id:'b',data:{key:reference(skillB.name).favoriteKey}}];
  const preview=reference(data.skill,{override:state.override,favorites});
  assert.equal(preview.previewVideoSkill.id,skillB.id);assert.equal(preview.currentFavorite.id,'b');
  assert.equal(state.tab,'参考示例');assert.deepEqual(data,saved);
  assert.equal(reference(data.skill,{override:state.override,revision:1}).previewVideoSkill.id,skillA.id);
  assert.equal(reference(VIDEO_NAVIGATION[3].name,{override:state.override}).previewVideoSkill.id,VIDEO_NAVIGATION[3].id);
});

function initialDraft(cached,skill){
  const memory=new Map([['controlled-draft',JSON.stringify({id:'draft-a',data:cached})]]),draftSaver=createCreationDraftSaver({storage:{getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,value)},create:async()=>assert.fail('Initial state must not create records'),save:async id=>({id})});
  const result=compile('const '+declaration('initial')+';',{
    draftSaver,applyCreationSkill,routedSkill:creationRouteSkill('/toolbox/video-generation?skill='+skill),useState:fn=>[fn()],cacheKey:'controlled-draft',tool:'video',isImage:false,query:new URLSearchParams({skill}),
    localStorage:{getItem:()=>JSON.stringify({id:'draft-a',data:cached})},
    sessionStorage:{getItem:()=>null},workspaceStorageKey:value=>value,normalize,navigationSkill,getImageSkill:()=>undefined
  },'initial');return result.data;
}

test('不同技能路由不借用上一技能编导方案或任务，同技能恢复仍保留自己的方案',()=>{
  const a=VIDEO_NAVIGATION[0],b=VIDEO_NAVIGATION[1];
  const cached={...defaults('video'),skill:a.name,prompt:'当前产品',selected:['my-product'],assetRoles:{'my-product':'product'},director:true,directorPlan:{title:'A方案',duration:150,scenes:[]},directorTaskId:'A-task',settings:{...defaults('video').settings,modelId:'my-model',duration:150}};
  const switched=initialDraft(cached,b.id);
  assert.equal(switched.skill,b.name);assert.equal(switched.directorPlan,undefined);assert.equal(switched.directorTaskId,undefined);
  assert.deepEqual(switched.selected,cached.selected);assert.deepEqual(switched.assetRoles,cached.assetRoles);assert.equal(switched.settings.modelId,'my-model');
  const restored=initialDraft(cached,a.id);assert.deepEqual(restored.directorPlan,cached.directorPlan);assert.equal(restored.directorTaskId,'A-task');assert.equal(restored.settings.duration,150);
  const applied=initialDraft({...cached,director:false},a.id);assert.equal(applied.director,false);assert.equal(applied.settings.duration,150);assert.deepEqual(applied.directorPlan,cached.directorPlan);
});

test('实际弹层技能选择清除旧任务并切到新参考图，不清用户素材或模型',()=>{
  const a=VIDEO_NAVIGATION[0],b=VIDEO_NAVIGATION[1];
  const original={...defaults('video'),skill:a.name,selected:['my-product'],director:true,directorTaskId:'task-a',directorPlan:{scenes:[]},settings:{...defaults('video').settings,modelId:'my-model'}};
  const form={current:structuredClone(original)},state={};
  const update=compile('const '+declaration('update')+';',{form,isSet:false,setData:()=>{}},'update');
  const choose=compile(named(workspace.body.statements,'chooseSkill').getText(ast),{form,path:'/toolbox/video-generation',navigate:()=>{},creationSkillPath,submissionContext:{current:0},restoreBaseline:{current:structuredClone(original)},applyCreationSkill,update,isImage:false,refreshModels:()=>{},...Object.fromEntries(['setBusy','setSelectedTask','setPreviewTab','setPicker','setDirectorPreview','setSourceCompareOpen','setCreditReview','setQuoted','setQuoteError','setQuotePending','setError'].map(name=>[name,()=>{}])),setExampleOverride:value=>state.override=value,setPopup:value=>state.popup=value},'chooseSkill');
  choose(b.name);assert.equal(form.current.skill,b.name);assert.equal(form.current.directorPlan,undefined);assert.equal(form.current.directorTaskId,undefined);
  assert.deepEqual(form.current.selected,original.selected);assert.equal(form.current.settings.modelId,'my-model');assert.equal(state.override,null);
  assert.notEqual(reference(form.current.skill).demo,reference(original.skill).demo);
});
