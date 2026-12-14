import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { directorReferenceLabels } from '../src/director-reference-labels.mjs';
import { partialDirectorPlan } from '../src/director-stream.mjs';

// Render the shipped composer with in-memory hooks. No browser, file output,
// database, provider call or generation endpoint is used by this fixture.
const source=await readFile(new URL('../src/DirectorComposer.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('DirectorComposer.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const code=ast.statements.filter(node=>!ts.isImportDeclaration(node)&&!ts.isExportAssignment(node)).map(node=>node.getText(ast).replace(/^export\s+(?:default\s+)?/,'')).join('\n');
const compiled=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
const text=node=>React.Children.toArray(node.props.children).map(child=>typeof child==='string'||typeof child==='number'?child:React.isValidElement(child)?text(child):'').join('');
const walk=node=>!React.isValidElement(node)?[]:typeof node.type==='function'?walk(node.type(node.props)):[node,...React.Children.toArray(node.props.children).flatMap(walk)];

function fixture(extra={}){
  const slots=[],effects=[],calls=[];let cursor=0,tree;
  const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return [slots[index],value=>{slots[index]=typeof value==='function'?value(slots[index]):value;}];};
  const useRef=initial=>{const index=cursor++;if(!(index in slots))slots[index]={current:initial};return slots[index];};
  const useEffect=(effect,deps)=>{const index=cursor++,previous=slots[index];if(!previous||deps.some((value,i)=>value!==previous.deps[i]))effects.push(()=>{previous?.cleanup?.();slots[index]={deps:[...deps],cleanup:effect()};});};
  const Icon=props=>React.createElement('svg',props);
  const context={React,useState,useRef,useEffect,directorReferenceLabels,partialDirectorPlan,copyBrowserText:async()=>{},SpeechPromptInput:()=>null,...Object.fromEntries(['ArrowUp','ChevronDown','Copy','Languages','LoaderCircle','Upload','X'].map(name=>[name,Icon]))};
  const Component=new Function(...Object.keys(context),compiled+';return DirectorComposer;')(...Object.values(context));
  const props={prompt:'保留当前杯子广告要求',maxLength:12000,materials:[],assets:[],assetRoles:{},language:'中文',duration:25,scopeKey:'video:draft-a:技能A',disabled:false,busy:false,onPromptChange:value=>calls.push(['prompt',value]),onPick:()=>{},onRemove:()=>{},onPreview:()=>{},onSettings:()=>{},onExit:()=>{},onSubmit:async()=>calls.push(['submit']),onRetryModels:()=>calls.push(['reload-models']),...extra};
  const render=()=>{cursor=0;tree=Component(props);effects.splice(0).forEach(effect=>effect());return tree;};
  render();
  const find=predicate=>walk(tree).find(predicate);
  const button=label=>find(node=>node.type==='button'&&(node.props['aria-label']===label||text(node)===label));
  return {props,calls,render,find,button,html:()=>renderToStaticMarkup(tree),unmount:()=>slots.forEach(slot=>slot?.cleanup?.())};
}

test('initial loading is neutral, keeps the prompt and blocks both click and keyboard submission',async()=>{
  const f=fixture({modelLoadState:'loading'}),before=structuredClone({prompt:f.props.prompt,materials:f.props.materials,assetRoles:f.props.assetRoles});
  assert.match(f.html(),/正在读取模型与参数/);
  assert.match(f.html(),/脚本策划<\/dt><dd>读取中/);
  assert.match(f.html(),/视频生成<\/dt><dd>读取中/);
  assert.doesNotMatch(f.html(),/未配置|未选择|未接通|请选择已连接模型/);
  assert.equal(f.button('分析素材并生成脚本').props.disabled,true);
  f.button('分析素材并生成脚本').props.onClick();
  let prevented=false;
  f.find(node=>node.type==='textarea').props.onKeyDown({key:'Enter',ctrlKey:true,metaKey:false,nativeEvent:{isComposing:false},preventDefault:()=>{prevented=true;}});
  await Promise.resolve();assert.equal(prevented,true);assert.deepEqual(f.calls,[]);
  assert.deepEqual({prompt:f.props.prompt,materials:f.props.materials,assetRoles:f.props.assetRoles},before);
  f.unmount();
});

test('failed catalog reads offer an explicit reload, with no generation or prompt reset',()=>{
  const f=fixture({modelLoadState:'error',modelLoadError:'模型列表网络连接失败'});
  assert.match(f.html(),/模型与参数读取失败，请重试/);assert.match(f.html(),/模型列表网络连接失败/);
  assert.match(f.html(),/脚本策划<\/dt><dd>读取失败/);assert.match(f.html(),/视频生成<\/dt><dd>读取失败/);
  assert.doesNotMatch(f.html(),/未配置|未选择|未接通/);
  assert.equal(f.button('分析素材并生成脚本').props.disabled,true);
  f.button('重新读取模型').props.onClick();assert.deepEqual(f.calls,[['reload-models']]);
  assert.equal(f.find(node=>node.type==='textarea').props.value,'保留当前杯子广告要求');
  f.props.busy=true;f.render();assert.equal(f.button('重新读取模型').props.disabled,true);
  f.unmount();
});

test('load failures do not conceal genuine task errors, warnings or quote errors',()=>{
  const task={id:'director-a',tool:'director',status:'failed',mode:'live',prompt:'原任务的要求',assetIds:[],settings:{duration:25},metadata:{},error:'真实任务上游拒绝',recovery:{available:false,code:'AMBIGUOUS_UPSTREAM_SUBMISSION'}};
  const f=fixture({modelLoadState:'error',modelLoadError:'模型列表网络连接失败',error:'模型列表网络连接失败',quoteError:'本次报价已过期',warnings:['原稿240秒，当前模型不支持该时长。'],task});
  for(const message of ['真实任务上游拒绝','原稿240秒，当前模型不支持该时长。','本次报价已过期','未自动重新提交'])assert(f.html().includes(message));
  assert.equal(f.html().split('模型列表网络连接失败').length-1,1,'The same real load error is not repeated in both notices');
  assert.equal(f.calls.length,0);assert.equal(f.props.task,task);
  f.unmount();
});

test('loading-to-ready transitions restore real model identities and quote text without submitting or changing the draft',()=>{
  const asset={id:'00000000-0000-4000-8000-000000000001',name:'杯子.png',mime:'image/png',url:'/api/assets/00000000-0000-4000-8000-000000000001/file'};
  const f=fixture({modelLoadState:'loading',materials:[asset],assets:[asset],assetRoles:{[asset.id]:'product'},scriptModelName:'旧脚本模型',videoModelName:'旧视频模型'}),before=structuredClone({prompt:f.props.prompt,materials:f.props.materials,assetRoles:f.props.assetRoles});
  assert.doesNotMatch(f.html(),/旧脚本模型|旧视频模型/);
  Object.assign(f.props,{modelLoadState:'ready',scriptModelName:'DeepSeek',videoModelName:'HappyWan',quoteCaption:'已确认人民币报价 ¥0.01'});f.render();
  assert.match(f.html(),/DeepSeek/);assert.match(f.html(),/HappyWan/);assert.match(f.html(),/已确认人民币报价 ¥0.01/);
  assert.doesNotMatch(f.html(),/读取中|读取失败/);assert.equal(f.button('分析素材并生成脚本').props.disabled,false);
  assert.deepEqual(f.calls,[]);assert.deepEqual({prompt:f.props.prompt,materials:f.props.materials,assetRoles:f.props.assetRoles},before);
  f.unmount();
});

test('ready state preserves actual missing-channel and unsupported-parameter warnings, including default-ready callers',()=>{
  const warnings=['尚未选择已接通的视频生成模型，请退出编导后选择模型。','脚本策划尚未接通文本模型，请在电商-api 启用已配置的文本渠道。','当前脚本为240秒，当前模型不支持该时长。'];
  for(const state of [undefined,'ready']){
    const f=fixture({modelLoadState:state,disabled:true,warnings});
    assert.match(f.html(),/脚本策划<\/dt><dd>未配置/);assert.match(f.html(),/视频生成<\/dt><dd>未选择/);
    for(const message of warnings)assert(f.html().includes(message));
    assert.equal(f.button('分析素材并生成脚本').props.disabled,true);assert.equal(f.button('重新读取模型'),undefined);assert.deepEqual(f.calls,[]);
    f.unmount();
  }
});

test('a failed read with no retry callback remains usable for editing and has no broken retry control',()=>{
  const f=fixture({modelLoadState:'error',onRetryModels:undefined});
  assert.equal(f.button('重新读取模型'),undefined);
  f.find(node=>node.type==='textarea').props.onChange({target:{value:'修订后的原稿'}});
  assert.deepEqual(f.calls,[['prompt','修订后的原稿']]);assert.equal(f.button('分析素材并生成脚本').props.disabled,true);
  f.unmount();
});
