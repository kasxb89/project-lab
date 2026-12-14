import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import {canvasEditorAssetIds} from '../shared/canvas-workflow.mjs';

const source=await readFile(new URL('../src/CanvasWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CanvasWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CanvasWorkspace');
const declaration=name=>component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]).find(node=>node.name.getText(ast)===name);
const compile=(code,context,result)=>new Function(...Object.keys(context),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result)(...Object.values(context));
const assets=[{id:'a',mime:'video/mp4',duration:2},{id:'b',mime:'video/mp4',duration:3}],video={id:'video',type:'video',title:'视频节点',assetIds:['b','a'],dependencies:[],settings:{}},text={id:'text',type:'text',title:'原文本',x:100,y:200,text:'不能覆盖',assetIds:[],dependencies:[]};
function editorHarness(patch={}){
 const recordRef={current:{id:'canvas',updatedAt:'before',data:{nodes:[text,video]}}},opened=[],saves=[];
 const context={readonly:false,canvasEditor:null,recordRef,selected:'video',assetsRef:{current:assets},canvasSelection:{id:'canvas'},canvasState:{current:{isCurrent:()=>true}},saveNow:async()=>{saves.push('save');recordRef.current.updatedAt='after-save';},canvasEditorAssetIds,setCanvasEditor:value=>opened.push(value),...patch};
 return {open:compile('const '+declaration('openCanvasEditor').getText(ast),context,'openCanvasEditor'),context,opened,saves};
}

test('实际画布剪辑入口：先保存，冻结有序真实素材/CAS path，空画布也可打开同页空时间线',async()=>{
 const state=editorHarness();await state.open();assert.equal(state.saves.length,1);const dock=state.opened[0],query=new URLSearchParams(dock.path.split('?')[1]);assert.equal(dock.expanded,false);assert.equal(dock.canvasId,'canvas');assert.equal(query.get('canvasVersion'),'after-save');assert.equal(query.get('nodeId'),'video');assert.deepEqual(JSON.parse(query.get('assetIds')),['b','a']);assert.equal(query.get('assetId'),'b');
 const blank=editorHarness({selected:'text'});await blank.open();const empty=new URLSearchParams(blank.opened[0].path.split('?')[1]);assert.equal(empty.has('nodeId'),false);assert.equal(empty.has('assetIds'),false);
 const emptyVideo=editorHarness({selected:'empty',recordRef:{current:{id:'canvas',updatedAt:'saved',data:{nodes:[{...video,id:'empty',assetIds:[]}]}}},saveNow:async()=>{}});await emptyVideo.open();assert.equal(new URLSearchParams(emptyVideo.opened[0].path.split('?')[1]).has('assetIds'),false);
});

test('已打开的剪辑保留同一path，禁止换目标误写，晚到保存不打开另一画布的剪辑',async()=>{
 const dock={canvasId:'canvas',path:'/editor?canvasId=canvas&nodeId=video&canvasVersion=frozen',expanded:true},state=editorHarness({canvasEditor:dock});await state.open();assert.equal(state.saves.length,0);assert.deepEqual(state.opened[0](dock),{...dock,expanded:false});await assert.rejects(state.open({...video,id:'other'}),/先保存并关闭/);
 const gone=editorHarness({canvasState:{current:{isCurrent:()=>false}}});await gone.open();assert.equal(gone.opened.length,0);
});

test('真实剪辑成品添加：保留原文本，保存失败重试不重复加节点，拒绝中间片段和跨画布回流',async()=>{
 const output={id:'final',mime:'video/mp4',name:'真实成片.mp4'},recordRef={current:{id:'canvas',data:{nodes:[{...text}]}}},nodes=[],notices=[],outputs=[],context={canvasMounted:{current:true},canvasSelection:{id:'canvas'},canvasState:{current:{isCurrent:()=>true}},recordRef,canvasEditor:{canvasId:'canvas'},selected:'text',assetsRef:{current:[]},setAssets:value=>outputs.push(value),editorOutputNodes:{current:new Map()},addNode:(type,ids,position,patch)=>{nodes.push({type,ids,position,patch});recordRef.current.data.nodes.push({id:'new',type,assetIds:ids,...patch});return 'new';},saveNow:async()=>{throw new Error('保存失败');},setNotice:value=>notices.push(value)};
 let fail=true;context.saveNow=async()=>{if(fail)throw new Error('保存失败');};const add=compile('const '+declaration('addCanvasEditorOutput').getText(ast),context,'addCanvasEditorOutput');
 await assert.rejects(add(output),/保存失败/);fail=false;await add(output);assert.equal(nodes.length,1);assert.equal(nodes[0].type,'video');assert.deepEqual(nodes[0].ids,['final']);assert.deepEqual(nodes[0].position,{x:530,y:200});assert.equal(recordRef.current.data.nodes[0].text,'不能覆盖');assert.equal(outputs.at(-1).length,1);assert.deepEqual(notices,['剪辑成片已添加到画布']);assert.equal(recordRef.current.data.nodes[1].editorOutputId,'final');context.editorOutputNodes.current.clear();await add(output);assert.equal(nodes.length,1,'刷新丢失内存Map后仍复用持久化来源节点');
 await assert.rejects(add({...output,outputRole:'segment'}),/完整剪辑成片/);recordRef.current.id='other';await assert.rejects(add(output),/画布已切换/);assert.equal(nodes.length,1);
});

test('实际嵌入组件控制：展开、收起和结果回调复用同一ProcessingWorkspace与稳定path',()=>{
 let editor={canvasId:'canvas',path:'/editor?canvasId=canvas&canvasVersion=frozen',expanded:false};const ProcessingWorkspace=()=>null,elements=[];const visit=node=>{if(ts.isJsxSelfClosingElement(node)&&node.tagName.getText(ast)==='ProcessingWorkspace')elements.push(node);ts.forEachChild(node,visit);};visit(component);assert.equal(elements.length,1);
 const result=()=>compile('const element='+elements[0].getText(ast),{React,ProcessingWorkspace,canvasEditor:editor,setCanvasEditor:change=>editor=typeof change==='function'?change(editor):change,addCanvasEditorOutput:()=>{},refresh:async()=>{},setError:()=>{},navigate:()=>{}},'element');
 const path=editor.path;result().props.embeddedCanvas.onExpand();assert.equal(editor.expanded,true);assert.equal(result().props.path,path);result().props.embeddedCanvas.onCollapse();assert.equal(editor.expanded,false);assert.equal(result().props.path,path);assert.equal(typeof result().props.embeddedCanvas.onCanvasOutput,'function');result().props.embeddedCanvas.onClose();assert.equal(editor,null);
});


test('成片节点建立失败不能伪报已添加，重试仍可建立真实节点',async()=>{
 const notices=[],map=new Map(),recordRef={current:{id:'canvas',data:{nodes:[{...text}]}}},context={canvasMounted:{current:true},canvasSelection:{id:'canvas'},canvasState:{current:{isCurrent:()=>true}},recordRef,canvasEditor:{canvasId:'canvas'},selected:'text',assetsRef:{current:[]},setAssets:()=>{},editorOutputNodes:{current:map},addNode:()=>'',saveNow:async()=>assert.fail('没有建立节点不应保存为成功'),setNotice:value=>notices.push(value)};
 const add=compile('const '+declaration('addCanvasEditorOutput').getText(ast),context,'addCanvasEditorOutput');await assert.rejects(add({id:'final',mime:'video/mp4'}),/尚未添加成片/);assert.equal(map.size,0);assert.deepEqual(notices,[]);assert.equal(recordRef.current.data.nodes.length,1);
});
