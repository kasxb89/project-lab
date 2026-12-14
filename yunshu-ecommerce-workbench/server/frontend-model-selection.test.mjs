import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate as tick} from 'node:timers/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {connectedCreativeModel} from '../src/director-availability.mjs';
import {normalizeModelParameterSettings} from '../shared/model-parameter-settings.mjs';
import {initializeCanvasNodeModel,canvasTaskInput} from '../shared/canvas-workflow.mjs';
const parse=async(name)=>{const code=await readFile(new URL('../src/'+name,import.meta.url),'utf8');return ts.createSourceFile(name,code,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);};
const compile=(text,context,result)=>new Function(...Object.keys(context),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result)(...Object.values(context));
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const text=node=>React.Children.toArray(node?.props.children).map(v=>React.isValidElement(v)?text(v):typeof v==='string'||typeof v==='number'?v:'').join('');
const ready=(id,kind='text',patch={})=>({id,name:id,kind,configured:true,executionMode:'live',configurationStatus:'ready',capabilities:{ratios:['16:9'],resolutions:['480p'],durations:kind==='video'?[6]:[],maxImages:0,maxVideos:0,maxAudio:0},...patch});
const ast=await parse('TextAudioWorkspace.tsx'),component=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='TextAudioWorkspace');
function textHarness(catalog){
 const slots=[],effects=[],quotes=[],props={kind:'text'};let cursor=0,tree;
 const useState=initial=>{const n=cursor++;if(!(n in slots))slots[n]=typeof initial==='function'?initial():initial;return [slots[n],next=>slots[n]=typeof next==='function'?next(slots[n]):next];};
 const useRef=initial=>{const n=cursor++;return slots[n]??= {current:initial};};
 const useEffect=(effect,deps)=>{const n=cursor++,old=slots[n];if(!old||deps.some((v,i)=>v!==old.deps[i]))effects.push(()=>{old?.cleanup?.();slots[n]={deps,cleanup:effect()};});};
 const Component=compile(component.getText(ast).replace('export default ',''),{React,useState,useEffect,useRef,connectedCreativeModel,normalizeModelParameterSettings,workspaceStorageKey:v=>v,localStorage:{getItem:()=>null},workspaceRequest:async()=>catalog,accountApi:{quote:async body=>{quotes.push(body);return {sufficientBalance:true,fingerprint:'confirmed'};}},validCreativeQuote:()=>true,ModelParameterSettings:()=>null,CreativeQuoteDetails:()=>null},'TextAudioWorkspace');
 const render=()=>{cursor=0;return tree=Component(props);};
 const flush=async()=>{for(let n=0;n<4;n++){for(const effect of effects.splice(0))effect();await tick();render();}};
 render();return {props,render,flush,quotes,get tree(){return tree;}};
}
test('AI文字过滤假live模型，界面选择的DeepSeek原样用于实际报价请求',async()=>{
 const h=textHarness({texts:[ready('old-sol','text',{configured:false}),ready('stale','text',{configurationStatus:'missing-route'}),ready('deepseek-v4.1-flash')],audios:[]});await h.flush();
 assert.deepEqual(walk(h.tree).filter(n=>n.type==='option').map(n=>n.props.value),['deepseek-v4.1-flash']);
 walk(h.tree).find(n=>n.type==='textarea').props.onChange({target:{value:'只回复 OK'}});h.render();
 await walk(h.tree).find(n=>n.type==='button'&&text(n)==='读取当前费用').props.onClick();
 assert.equal(h.quotes.length,1);assert.equal(h.quotes[0].tool,'chat');assert.equal(h.quotes[0].settings.modelId,'deepseek-v4.1-flash');
 h.props.kind='audio';h.render();assert.equal(walk(h.tree).find(n=>n.type==='button'&&text(n)==='读取当前费用').props.disabled,true,'切换音频的首帧也不能提交旧text模型');
 await h.flush();assert.match(renderToStaticMarkup(h.tree),/当前没有已接通的音频模型/);assert.deepEqual(walk(h.tree).filter(n=>n.type==='option'),[]);assert.equal(h.quotes.length,1);
});
test('模型目录全未接通时不以第一项当可生成模型，也不创建报价请求',async()=>{
 const h=textHarness({texts:[ready('old-sol','text',{executionMode:'unavailable'})],audios:[]});await h.flush();assert.match(renderToStaticMarkup(h.tree),/当前没有已接通的文字模型/);assert.equal(walk(h.tree).find(n=>n.type==='button'&&text(n)==='读取当前费用').props.disabled,true);assert.equal(h.quotes.length,0);
});
const canvasAst=await parse('CanvasWorkspace.tsx'),canvas=canvasAst.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='CanvasWorkspace');
const load=canvas.body.statements.flatMap(n=>ts.isVariableStatement(n)?[...n.declarationList.declarations]:[]).find(n=>n.name.getText(canvasAst)==='loadModels');
test('画布真实目录加载只接受就绪模型，新节点请求与选项同ID，旧显式节点不迁移',async()=>{
 const supplied={images:[],videos:[ready('missing-h3','video',{configured:false}),ready('stale','video',{configurationStatus:'missing-route'}),ready('happywan','video')]},modelsRef={current:null};let visible;
 const run=compile('const '+load.getText(canvasAst),{modelRevision:{current:0},modelsMounted:{current:true},setModelLoading(){},setModelError:message=>{if(message)assert.fail(message);},workspaceRequest:async()=>supplied,modelsRef,setModelCatalog:value=>visible=value,connectedCreativeModel},'loadModels');await run();assert.deepEqual(visible.videos.map(m=>m.id),['happywan']);assert.equal(modelsRef.current,visible);
 const blank={id:'new',type:'video',prompt:'杯子',assetIds:[],dependencies:[],settings:{ratio:'16:9',resolution:'480p',duration:6,audio:false}};const selected=initializeCanvasNodeModel(blank,visible);assert.equal(selected.settings.modelId,'happywan');assert.equal(canvasTaskInput(selected,[selected],[],visible.videos[0]).settings.modelId,'happywan');
 const old={...blank,settings:{...blank.settings,modelId:'missing-h3'}};assert.equal(initializeCanvasNodeModel(old,visible).settings.modelId,'missing-h3');assert.equal(old.settings.modelId,'missing-h3');
});
