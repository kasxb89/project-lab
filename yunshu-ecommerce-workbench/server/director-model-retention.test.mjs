import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {createYcapiCatalog} from './ycapi-catalog.mjs';
import {normalizeModelParameterSettings,synchronizeModelParameterSettings} from '../shared/model-parameter-settings.mjs';
import {preserveDirectorModelSettings,directorModelDurationIssue} from '../src/director-model-settings.mjs';
import {planningSettings} from '../shared/planning-settings.mjs';

const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CreationWorkspace'),declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(text,context,name)=>new Function(...Object.keys(context),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+name+';')(...Object.values(context));
const models=createYcapiCatalog({config:{ycapi:{apiKey:'offline-retention-only'}}}).list().videos,h3=models.find(model=>model.id==='ycapi-minimax-h3');
const saved=(duration=25)=>({tool:'video',prompt:'原始需求',selected:['original-room','original-staff'],assetRoles:{'original-room':'reference','original-staff':'person'},roleIds:[],counts:[1,0,0,0,0,0,0,0,0],director:false,autoDirector:true,skill:'门店发现',directorTaskId:'original-paid-task',directorPlan:{title:'完整导演稿',scenes:[{start:0,end:10,dialogue:'原台词一',assetIds:['original-room']},{start:10,end:duration,dialogue:'原台词二',assetIds:['original-staff']}]},settings:{...normalizeModelParameterSettings({ratio:'9:16',duration:15,targetDuration:duration,audio:true,language:'中文'},h3),language:'中文'}});
function harness(initial){
 const form={current:structuredClone(initial)},update=compile('const '+declarations.find(node=>node.name.getText(ast)==='update').getText(ast),{form,isSet:false,setData:()=>{}},'update');
 const settingsUpdate=change=>compile('const '+declarations.find(node=>node.name.getText(ast)==='settingsUpdate').getText(ast),{update,selectedModel:models.find(model=>model.id===form.current.settings.modelId),modelChoices:models,tasks:[{id:'original-paid-task',tool:'director',settings:{duration:initial.directorPlan?.scenes.at(-1).end??initial.settings.targetDuration??initial.settings.duration}}],preserveDirectorModelSettings,synchronizeModelParameterSettings},'settingsUpdate')(change);
 return{form,update,settingsUpdate};
}

test('every catalog video model switch retains saved plan, task ID and complete original materials',()=>{
 assert(models.length>=37);
 for(const model of models){const initial=saved(),h=harness(initial);if(model.id!==initial.settings.modelId)h.settingsUpdate(settings=>normalizeModelParameterSettings({...settings,modelId:undefined,targetDuration:undefined},model));const next=h.form.current;
  assert.deepEqual(next.directorPlan,initial.directorPlan,model.id);assert.equal(next.directorTaskId,initial.directorTaskId,model.id);for(const key of ['prompt','selected','assetRoles','roleIds','skill','autoDirector','director'])assert.deepEqual(next[key],initial[key],model.id+' '+key);
  assert.equal(next.settings.ratio,initial.settings.ratio);assert.equal(next.settings.audio,initial.settings.audio);assert.equal(next.settings.language,initial.settings.language);
  const fn=workspace.body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='creationRequest'),request=compile(fn.getText(ast),{tool:'video',isSet:false,assets:initial.selected.map(id=>({id,mime:'image/png'})),mediaType:asset=>asset.mime.split('/')[0],planningSettings,MODULES:Array.from({length:9},(_,index)=>'module'+index)},'creationRequest')(next);
  assert.equal(request.tool,'video',model.id+' must not re-direct');assert.deepEqual(request.directorPlan,initial.directorPlan);assert.deepEqual(request.assetIds,initial.selected);
 }
});

test('incompatible short model keeps 4min script and blocks mismatch; switch back to H3 restores 240s target',()=>{
 const initial=saved(240),h=harness(initial),short=models.find(model=>!model.capabilities.staged&&Math.max(...model.capabilities.durations)<240);assert(short);
 h.settingsUpdate(settings=>normalizeModelParameterSettings({...settings,modelId:undefined,targetDuration:undefined},short));assert.match(directorModelDurationIssue(h.form.current.directorPlan,h.form.current.settings),/已保留原导演稿（240秒）/);assert.deepEqual(h.form.current.directorPlan,initial.directorPlan);
 h.settingsUpdate(settings=>normalizeModelParameterSettings({...settings,modelId:undefined},h3));assert.equal(h.form.current.settings.targetDuration,240);assert.equal(directorModelDurationIssue(h.form.current.directorPlan,h.form.current.settings),'');assert.deepEqual(h.form.current.directorPlan,initial.directorPlan);
});

test('saved planning task remains visible on model switch, while actual material or prompt edits invalidate stale bindings',()=>{
 const initial=saved(),h=harness({...initial,director:true,directorPlan:undefined}),short=models.find(model=>model.id!==h3.id);h.settingsUpdate(settings=>normalizeModelParameterSettings({...settings,modelId:undefined},short));assert.equal(h.form.current.directorTaskId,initial.directorTaskId);assert.equal(h.form.current.settings.duration,25);
 const edited=harness(initial);edited.update({prompt:'用户明确修改的新需求'});assert.equal(edited.form.current.directorPlan,undefined);assert.equal(edited.form.current.directorTaskId,undefined);
});


test('reopening Super Director retains the applied original plan and task without any submission',()=>{
 const initial=saved(),h=harness(initial),node=workspace.body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='enterDirector');
 compile(node.getText(ast),{update:h.update,selectedModel:h3,synchronizeModelParameterSettings,setPopup:()=>{}},'enterDirector')();
 assert.equal(h.form.current.director,true);assert.deepEqual(h.form.current.directorPlan,initial.directorPlan);assert.equal(h.form.current.directorTaskId,initial.directorTaskId);assert.equal(h.form.current.settings.duration,25);assert.equal(h.form.current.settings.targetDuration,undefined);
});

test('switching reference mode and renderer settings retains the plan; a different target is explicitly blocked',()=>{
 const initial=saved(),h=harness(initial);h.form.current.settings={...h.form.current.settings,ratio:'9:16',audio:true,providerParams:{...h.form.current.settings.providerParams,mode:'first-frame'}};
 h.settingsUpdate(settings=>normalizeModelParameterSettings({...settings,providerParams:{...settings.providerParams,mode:'reference'}},h3));
 assert.deepEqual(h.form.current.directorPlan,initial.directorPlan);assert.equal(h.form.current.directorTaskId,initial.directorTaskId);assert.equal(h.form.current.settings.ratio,'9:16');assert.equal(h.form.current.settings.audio,true);
 h.settingsUpdate(settings=>({...settings,targetDuration:60}));assert.deepEqual(h.form.current.directorPlan,initial.directorPlan);assert.match(directorModelDurationIssue(h.form.current.directorPlan,h.form.current.settings),/已保留原导演稿（25秒）/);
});

test('reopening and exiting Director preserves saved audio and authoring fields even when the renderer schema omits them',()=>{
 const node=workspace.body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='enterDirector');
 for(const model of models){
  const initial=saved();initial.settings={...normalizeModelParameterSettings({ratio:'9:16',duration:25,language:'中文'},model),audio:true,language:'中文',imageResolution:'1k',format:'png',quality:'high'};
  const h=harness(initial),before=structuredClone(h.form.current);
  compile(node.getText(ast),{update:h.update,selectedModel:model,synchronizeModelParameterSettings,setPopup:()=>{}},'enterDirector')();
  for(const key of ['audio','language','imageResolution','format','quality'])assert.deepEqual(h.form.current.settings[key],before.settings[key],model.id+' '+key);
  assert.deepEqual(h.form.current.directorPlan,before.directorPlan);assert.equal(h.form.current.directorTaskId,before.directorTaskId);
  h.update({director:false,autoDirector:false});assert.equal(h.form.current.settings.audio,true);assert.deepEqual(h.form.current.selected,before.selected);assert.deepEqual(h.form.current.directorPlan,before.directorPlan);
 }
});
