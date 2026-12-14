import {preserveDirectorModelSettings} from '../src/director-model-settings.mjs';
import { planningSettings } from '../shared/planning-settings.mjs';
import {modelParameterDescription,modelParameterOptionLabel} from '../src/model-parameter-copy.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import {createYcapiCatalog} from './ycapi-catalog.mjs';
import {createCreativeTools} from './creative-tools.mjs';
import {modelMaterialRequirements,modelParameterFields,modelParameterErrors,updateModelParameter,normalizeModelParameterSettings,synchronizeModelParameterSettings} from '../shared/model-parameter-settings.mjs';
import {videoDurationHint,stagedVideoTargetDurationRange,validStagedVideoTargetDuration} from '../shared/video-duration-limits.mjs';

const parse=(name,source)=>ts.createSourceFile(name,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),compile=(code,context,result)=>new Function('planningSettings',...Object.keys(context),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result+';')(planningSettings,...Object.values(context));
const creationSource=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),creationAst=parse('CreationWorkspace.tsx',creationSource),workspace=creationAst.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CreationWorkspace');
const named=(nodes,name)=>nodes.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name),declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]),declaration=name=>declarations.find(node=>node.name.getText(creationAst)===name);
const parameterSource=await readFile(new URL('../src/ModelParameterSettings.tsx',import.meta.url),'utf8'),parameterAst=parse('ModelParameterSettings.tsx',parameterSource),parameterCode=parameterAst.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(parameterAst).replace(/^export\s+(?:default\s+)?/,'')).join('\n');
const ParameterSettings=compile(parameterCode,{React,modelParameterDescription,modelParameterOptionLabel,modelMaterialRequirements,modelParameterFields,updateModelParameter,videoDurationHint,stagedVideoTargetDurationRange,validStagedVideoTargetDuration},'ModelParameterSettings');
const walk=node=>!React.isValidElement(node)?[]:typeof node.type==='function'?walk(node.type(node.props)):[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const model=createYcapiCatalog({config:{ycapi:{apiKey:'offline-entry-only'}}}).list().videos.find(model=>model.id==='ycapi-minimax-h3');
const image={id:crypto.randomUUID(),kind:'product',mime:'image/png',name:'真实商品参考.png',size:512,width:320,height:180},video={id:crypto.randomUUID(),kind:'reference',mime:'video/mp4',name:'真实动作参考.mp4',size:1024,width:320,height:180,duration:4,fps:24};
function fixture(settings){
 const form={current:{tool:'video',prompt:'依据图片与视频制作四秒广告',selected:[image.id,video.id],assetRoles:{[image.id]:'product',[video.id]:'reference'},roleIds:[],skill:'',director:false,autoDirector:false,settings:structuredClone(settings),counts:Array.from({length:9},()=>1),warnings:[]}};
 const context={form,isSet:false,modelChoices:[model],tasks:[],preserveDirectorModelSettings,setData:()=>{},selectedModel:model,synchronizeModelParameterSettings,setPopup:()=>{},setPreviewTab:()=>{},setError:value=>assert.fail(value),assets:[image,video],roleRecords:[]};
 const update=compile('const '+declaration('update').getText(creationAst),context,'update');context.update=update;
 const settingsUpdate=compile('const '+declaration('settingsUpdate').getText(creationAst),context,'settingsUpdate');context.settingsUpdate=settingsUpdate;
 const enterDirector=compile(named(workspace.body.statements,'enterDirector').getText(creationAst),context,'enterDirector');
 const modelSettings=compile(named(creationAst.statements,'modelSettings').getText(creationAst),{normalizeModelParameterSettings},'modelSettings');context.modelSettings=modelSettings;
 const applyScript=compile(named(workspace.body.statements,'applyScript').getText(creationAst),context,'applyScript');
 let entry,applyExpression;const visit=node=>{if(ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node)){const tag=node.tagName.getText(creationAst);if(tag==='button'&&node.attributes.properties.some(attr=>ts.isJsxAttribute(attr)&&attr.name.text==='className'&&attr.initializer?.text==='creation-director-trigger'))entry=node.attributes.properties.find(attr=>ts.isJsxAttribute(attr)&&attr.name.text==='onClick').initializer.expression;if(tag==='DirectorComposer')applyExpression=node.attributes.properties.find(attr=>ts.isJsxAttribute(attr)&&attr.name.text==='onApply').initializer.expression;}ts.forEachChild(node,visit);};visit(workspace);assert(entry);assert(applyExpression);
 const enter=compile('const callback='+entry.getText(creationAst),{enterDirector},'callback');
 const apply=task=>compile('const callback='+applyExpression.getText(creationAst),{directorTask:task,applyScript},'callback')();
 const request=compile(named(workspace.body.statements,'creationRequest').getText(creationAst),{tool:'video',isSet:false,assets:[image,video],mediaType:asset=>asset.mime.split('/')[0],MODULES:Array.from({length:9},(_,i)=>'模块'+i)},'creationRequest');
 const parameterTree=()=>ParameterSettings({model,settings:form.current.settings,setSettings:settingsUpdate}),button=label=>walk(parameterTree()).find(node=>node.type==='button'&&node.props['aria-label']===label);
 const tools=createCreativeTools({store:{assets:new Map([[image.id,image],[video.id,video]]),async persist(){}},provider:{info:()=>({mode:'live'})},config:{ycapi:{apiKey:'offline-entry-only'},textBaseUrl:'https://text.fixture.invalid/v1',textKey:'offline-text-only',textModel:'deepseek-flash',analysisBaseUrl:'https://analysis.fixture.invalid/v1',analysisKey:'offline-analysis-only',analysisModel:'fixture-vision'},dataDir:'/unused',fetchImpl:()=>assert.fail('The entry contract never invokes any model transport')});
 return{form,enter,apply,request:()=>request(form.current),button,tools};
}
const firstFrame=()=>normalizeModelParameterSettings({modelId:model.id,ratio:'9:16',resolution:'768p',duration:4,targetDuration:4,audio:false,count:1,language:'中文',providerParams:{mode:'first-frame',duration:'4',resolution:'768p',count:1}},model);
function referenceButton(f){const field=modelParameterFields(model,f.form.current.settings).find(field=>field.key==='mode'),option=field.options.find(option=>option.value==='reference');return f.button(field.label+' '+option.label);}

test('actual reference-mode button → Super Director entry → server planning settings → real onApply keeps the displayed 16:9, muted audio and reference mode',()=>{
 const f=fixture(firstFrame());assert.equal(f.form.current.settings.ratio,undefined,'First-frame mode legitimately omits a generated aspect ratio');referenceButton(f).props.onClick();
 const ratio=modelParameterFields(model,f.form.current.settings).find(field=>field.key==='aspect_ratio');assert.equal(ratio.value,'16:9','The actual reference-mode panel displays this default without an extra ratio click');
 f.enter();const request=f.request(),checked=f.tools.validate(request);assert.equal(checked.settings.ratio,'16:9','Planning must use the ratio the user actually saw');
 const plan={title:'四秒商品广告',summary:'保留真实商品与动作',scenes:[{start:0,end:4,title:'展示',description:'真实商品与动作',camera:'中景',dialogue:'',prompt:'Show the actual referenced product and action.',assetIds:[image.id,video.id]}],audioAssetIds:[],notes:[]};
 f.apply({...checked,id:crypto.randomUUID(),status:'succeeded',mode:'live',metadata:{director:plan}});
 const final=f.request();assert.equal(final.tool,'video');assert.equal(final.settings.ratio,'16:9');assert.equal(final.settings.resolution.toLowerCase(),'768p');assert.equal(final.settings.duration,4);assert.equal(final.settings.targetDuration,4);assert.equal(final.settings.audio,false);assert.equal(final.settings.providerParams.mode,'reference');assert.equal(final.settings.providerParams.aspect_ratio,'16:9');assert.equal(final.settings.providerParams.generate_audio,undefined);assert.deepEqual(final.assetIds,[image.id,video.id]);
});

test('entering Director also materializes a valid visible default from an already-saved reference draft without repairing explicit invalid values',()=>{
 const settings={...firstFrame(),providerParams:{mode:'reference',duration:'4',resolution:'768p',count:1}};delete settings.ratio;const f=fixture(settings);f.enter();assert.equal(f.request().settings.ratio,'16:9');
 for(const explicit of [{ratio:'invalid-ratio'},{providerParams:{...settings.providerParams,aspect_ratio:'invalid-ratio'}}]){
  const invalid=fixture({...settings,...explicit});invalid.enter();const field=modelParameterFields(model,invalid.form.current.settings).find(field=>field.key==='aspect_ratio');assert.equal(field.value,'invalid-ratio');assert.equal(field.invalid,true);assert(modelParameterErrors(model,invalid.form.current.settings).some(error=>error.includes('画面比例')));
 }
});
