import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import { createYcapiCatalog } from './ycapi-catalog.mjs';
import { modelMaterialLimits, modelParameterFields, normalizeModelParameterSettings } from '../shared/model-parameter-settings.mjs';

const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const named=name=>ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
const compile=(code,context,result)=>new Function(...Object.keys(context),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result+';')(...Object.values(context));
const Notice=compile(named('TextOnlyVideoNotice').getText(ast),{React,modelMaterialLimits,modelParameterFields},'TextOnlyVideoNotice');
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const text=node=>React.isValidElement(node)?React.Children.toArray(node.props.children).map(text).join(''):String(node??'');
const model=createYcapiCatalog().get('ycapi-minimax-h3');

test('native text-only mode explains zero inputs and the actual creation entry only opens existing settings',()=>{
 const settings=normalizeModelParameterSettings({targetDuration:240,providerParams:{mode:'text-to-video'}},model),before=structuredClone(settings);let popup='';
 let entry;const visit=node=>{if(ts.isJsxSelfClosingElement(node)&&node.tagName.getText(ast)==='TextOnlyVideoNotice')entry=node;ts.forEachChild(node,visit);};visit(named('CreationWorkspace'));assert(entry);
 const element=compile('const element=('+entry.getText(ast)+')',{React,TextOnlyVideoNotice:Notice,selectedModel:model,data:{settings},setPopup:value=>popup=value},'element');
 const rendered=Notice(element.props),button=walk(rendered).find(node=>node.type==='button');
 assert.match(text(rendered),/当前模式仅使用文字；可在视频设置切换参考素材模式/);assert(button);
 button.props.onClick();assert.equal(popup,'settings');assert.deepEqual(settings,before);assert.deepEqual(modelMaterialLimits(model,settings),{maxImages:0,maxVideos:0,maxAudio:0});
});
test('a model with no reference mode does not promise upload or show a misleading switch button',()=>{
 const textOnly={...model,paramSchema:{mode:{type:'enum',enum:['text-to-video'],default:'text-to-video'},prompt:{type:'string'}}};
 const rendered=Notice({model:textOnly,settings:{providerParams:{mode:'text-to-video'}},onSettings:()=>assert.fail('No reference settings may be offered')});
 assert.match(text(rendered),/不接收参考素材/);assert.equal(walk(rendered).some(node=>node.type==='button'),false);
});
test('reference-mode hints respect the currently available published mode options and never change the selected mode',()=>{
 const conditional={...model,paramSchema:{quality:{type:'enum',enum:['plain','full'],default:'plain'},mode:{type:'enum',enum:['text-to-video','reference'],default:'text-to-video',options:[{value:'text-to-video'},{value:'reference',available_when:{quality:'full'}}]},images:{type:'upload',max_items:1,max_items_by_mode:{'text-to-video':0,reference:1}}}};
 for(const quality of ['plain','full']){
  const settings={providerParams:{mode:'text-to-video',quality}},before=structuredClone(settings),rendered=Notice({model:conditional,settings,onSettings:()=>{}});
  assert.equal(walk(rendered).some(node=>node.type==='button'),quality==='full');assert.deepEqual(settings,before);
 }
});
test('switching to text-only mode retains unsupported old materials for explicit removal instead of hiding them',()=>{
 let slot;const visit=node=>{if(ts.isJsxSelfClosingElement(node)&&node.tagName.getText(ast)==='VideoMaterialSlots')slot=node;ts.forEachChild(node,visit);};visit(named('CreationWorkspace'));assert(slot);
 const guarded=slot.parent;assert(ts.isBinaryExpression(guarded));
 const removed=[],old={id:'old-image',mime:'image/png'},context={React,VideoMaterialSlots:'VideoMaterialSlots',textOnlyMode:true,materials:[old],selectedModel:model,modelLimits:{maxImages:0,maxVideos:0,maxAudio:0},data:{assetRoles:{'old-image':'product'},settings:{providerParams:{mode:'text-to-video'}}},setSearch:()=>{},setPicker:()=>{},update:()=>{},removeMaterial:id=>removed.push(id),setDirectorPreview:()=>{},roleRecords:[]};
 const retained=compile('const element=('+guarded.getText(ast)+')',context,'element');assert(React.isValidElement(retained));assert.deepEqual(retained.props.materials,[old]);retained.props.onRemove(old.id);assert.deepEqual(removed,[old.id]);
 assert.equal(compile('const element=('+guarded.getText(ast)+')',{...context,materials:[]},'element'),false);
});
