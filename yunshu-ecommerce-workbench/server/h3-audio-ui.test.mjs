import {modelParameterDescription,modelParameterOptionLabel} from '../src/model-parameter-copy.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import {createYcapiCatalog} from './ycapi-catalog.mjs';
import {modelMaterialRequirements,modelParameterFields,modelParameterErrors,normalizeModelParameterSettings,synchronizeModelParameterSettings,updateModelParameter} from '../shared/model-parameter-settings.mjs';
import {stagedVideoTargetDurationRange,validStagedVideoTargetDuration,videoDurationHint} from '../shared/video-duration-limits.mjs';
import {validateYcapiSettings} from '../shared/ycapi-parameters.mjs';
import {applyAgentPreferencesToPlan,validateAgentPreferences} from '../shared/agent-preferences.mjs';
import {canvasTaskInput} from '../shared/canvas-workflow.mjs';

// Real TSX controls and real preference/canvas payload builders, without any
// running service, store, network request or media generation.
const catalog=createYcapiCatalog({config:{ycapi:{apiKey:'offline-ui-only'}}}).list(),models=[...catalog.images,...catalog.videos],h3=models.find(model=>model.id==='ycapi-minimax-h3');
const parse=(name,source)=>ts.createSourceFile(name,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const compile=(source,context,result)=>new Function(...Object.keys(context),ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result+';')(...Object.values(context));
const source=await readFile(new URL('../src/ModelParameterSettings.tsx',import.meta.url),'utf8'),ast=parse('ModelParameterSettings.tsx',source);assert.equal(ast.parseDiagnostics.length,0);
const code=ast.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(ast).replace(/^export\s+(?:default\s+)?/,'')).join('\n');
const Component=compile(code,{React,modelParameterDescription,modelParameterOptionLabel,modelMaterialRequirements,modelParameterFields,updateModelParameter,videoDurationHint,stagedVideoTargetDurationRange,validStagedVideoTargetDuration},'ModelParameterSettings');
const walk=node=>!React.isValidElement(node)?[]:typeof node.type==='function'?walk(node.type(node.props)):[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const initial=(patch={})=>normalizeModelParameterSettings({modelId:h3.id,ratio:'9:16',resolution:'768P',duration:15,targetDuration:240,count:1,providerParams:{mode:'text-to-video',duration:'15',count:1},...patch},h3);
function parameterHarness(model=h3,settings=initial(),overrides={}){
 const props={model,settings:structuredClone(settings),setSettings:update=>props.settings=update(props.settings),...overrides};
 const tree=()=>Component(props),button=label=>walk(tree()).find(node=>node.type==='button'&&node.props['aria-label']===label);
 return{props,tree,button,click:label=>button(label).props.onClick()};
}
function findJsx(ast,name,predicate=()=>true){let found;const visit=node=>{if(found)return;if(ts.isJsxSelfClosingElement(node)&&node.tagName.getText(ast)===name&&predicate(node))found=node;ts.forEachChild(node,visit);};visit(ast);assert(found,name+' production binding');return found;}

test('H3 actual audio buttons set only the top-level boolean; disabled state and native schema remain truthful',()=>{
 assert.equal(h3.paramSchema.generate_audio,undefined);assert.equal(h3.capabilities.audioControl,false);
 const f=parameterHarness(),before=structuredClone(f.props.settings);assert.equal(f.button('音频 含音频').props['aria-pressed'],true);assert.equal(f.button('音频 静音').props['aria-pressed'],false);
 f.click('音频 静音');assert.deepEqual(f.props.settings,{...before,audio:false});assert.equal(f.button('音频 静音').props['aria-pressed'],true);assert.equal(f.props.settings.providerParams.generate_audio,undefined);
 f.click('音频 含音频');assert.deepEqual(f.props.settings,{...before,audio:true});assert(!modelParameterFields(h3,f.props.settings).some(field=>field.key==='generate_audio'));
 for(const overrides of [{disabled:true},{model:{...h3,executionMode:'unavailable'}}])assert.equal(parameterHarness(h3,initial(),overrides).button('音频 静音').props.disabled,true);
});

test('explicit false/true and default true survive normalization, synchronization and repeated canonical validation without a native audio field',()=>{
 for(const [audio,expected]of [[false,false],[true,true],[undefined,true]]){
  const original=initial(audio===undefined?{}:{audio}),before=structuredClone(original);let value=original;
  for(let pass=0;pass<2;pass++){
   value=normalizeModelParameterSettings(value,h3);value=synchronizeModelParameterSettings(value,h3);
   assert.equal(value.audio,expected);assert.equal(value.targetDuration,240);assert.equal(value.duration,15);assert.equal(value.count,1);assert.equal(value.providerParams.generate_audio,undefined);assert.deepEqual(modelParameterErrors(h3,value),[]);
   value=validateYcapiSettings(value,h3,{requireAssets:false});assert.equal(value.audio,expected);assert.equal(value.providerParams.generate_audio,undefined);
  }
  assert.deepEqual(original,before);
 }
 assert.throws(()=>validateYcapiSettings({...initial({audio:false}),providerParams:{...initial().providerParams,generate_audio:false}},h3,{requireAssets:false}),/generate_audio|未知|不支持/);
});

test('non-H3 models keep their native schema policy and do not acquire an application-only toggle',()=>{
 const withoutNative=models.filter(model=>model.id!==h3.id&&!model.paramSchema.generate_audio);assert(withoutNative.length>1);
 for(const model of withoutNative){
  const normalized=normalizeModelParameterSettings({audio:false},model);assert.equal(normalized.audio,undefined,model.id);assert.equal(parameterHarness(model,normalized).button('音频 静音'),undefined,model.id);
 }
 const native=models.find(model=>model.kind==='video'&&model.id!==h3.id&&model.paramSchema.generate_audio?.type==='bool'&&!model.paramSchema.generate_audio.always_on);assert(native);
 const normal=parameterHarness(native,normalizeModelParameterSettings({audio:true},native)),field=modelParameterFields(native,normal.props.settings).find(field=>field.key==='generate_audio');normal.click(field.label+' 静音');assert.equal(normal.props.settings.audio,false);assert.equal(normal.props.settings.providerParams.generate_audio,false,'Other declared native audio controls continue to use their original provider parameter');
});

test('Agent actual preference callback keeps H3 mute through plan selection and two server-validation passes',async()=>{
 const source=await readFile(new URL('../src/AgentPreferences.tsx',import.meta.url),'utf8'),ast=parse('AgentPreferences.tsx',source),binding=findJsx(ast,'ModelParameterSettings');let value={video:{modelIds:[h3.id]}};
 const settings=initial(),element=compile('const element=('+binding.getText(ast)+');',{React,ModelParameterSettings:Component,preferenceModel:h3,nativeSettings:settings,blocked:false,kind:'video',pref:value.video,value,onChange:next=>value=validateAgentPreferences(next)},'element');
 const button=walk(Component(element.props)).find(node=>node.type==='button'&&node.props['aria-label']==='音频 静音');assert(button);button.props.onClick();
 assert.equal(value.video.audio,false);assert.equal(value.video.providerParams.generate_audio,undefined);assert.equal(value.video.targetDuration,240);
 const plan=applyAgentPreferencesToPlan({steps:[{id:'video',tool:'video',assetIds:[],settings:{modelId:h3.id}}]},value,catalog),applied=plan.steps[0].settings;
 assert.equal(applied.audio,false);assert.equal(applied.targetDuration,240);assert.equal(applied.providerParams.generate_audio,undefined);
 const first=validateYcapiSettings(applied,h3,{requireAssets:false}),second=validateYcapiSettings(first,h3,{requireAssets:false});assert.equal(second.audio,false);assert.equal(second.providerParams.generate_audio,undefined);
});

test('Canvas actual model-settings callback and task builder preserve mute, target and parameters; stale model callbacks cannot alter a new model',async()=>{
 const source=await readFile(new URL('../src/CanvasWorkspace.tsx',import.meta.url),'utf8'),ast=parse('CanvasWorkspace.tsx',source),binding=findJsx(ast,'ModelParameterSettings',node=>node.getText(ast).includes('node.settings'));let node={id:'node-h3',type:'video',title:'H3成片',prompt:'真实商品广告',text:'',assetIds:[],dependencies:[],settings:initial()};
 const context={React,ModelParameterSettings:Component,node,model:h3,active:null,workflowRunning:false,patchNode:(id,update)=>{assert.equal(id,node.id);node={...node,...update(node)};}};
 const element=compile('const element=('+binding.getText(ast)+');',context,'element'),button=walk(Component(element.props)).find(node=>node.type==='button'&&node.props['aria-label']==='音频 静音');button.props.onClick();
 assert.equal(node.settings.audio,false);const request=canvasTaskInput(node,[node],[],h3);assert.equal(request.settings.audio,false);assert.equal(request.settings.targetDuration,240);assert.equal(request.settings.duration,15);assert.equal(request.settings.providerParams.generate_audio,undefined);
 const first=validateYcapiSettings(request.settings,h3,{requireAssets:false}),second=validateYcapiSettings(first,h3,{requireAssets:false});assert.equal(second.audio,false);
 node={...node,settings:{modelId:'another-model',audio:true}};button.props.onClick();assert.deepEqual(node.settings,{modelId:'another-model',audio:true},'The actual canvas model-id guard rejects the obsolete H3 callback');
});
