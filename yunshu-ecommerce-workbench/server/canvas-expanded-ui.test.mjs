import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';

const source=await readFile(new URL('../src/CanvasWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('CanvasWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CanvasWorkspace');
const compile=(code,context,result)=>new Function(...Object.keys(context),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result)(...Object.values(context));
const elements=[];const visit=node=>{if(ts.isJsxElement(node)||ts.isJsxSelfClosingElement(node))elements.push(node);ts.forEachChild(node,visit);};visit(component);
const opening=node=>ts.isJsxElement(node)?node.openingElement:node;
const attribute=(node,name)=>opening(node).attributes.properties.find(property=>property.name?.getText(ast)===name)?.initializer;
const editor=elements.find(node=>attribute(node,'className')?.getText(ast)==='"cw-expanded-prompt"');
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const effect=component.body.statements.find(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='useEffect'&&node.expression.arguments[1]?.getText(ast)==='[expanded,expandedField,readonly,routeKey,!!expandedNode]')?.expression.arguments[0];
assert(effect,'展开编辑有独立的焦点和键盘生命周期');

function setup(patch={}){
 const focus=[],closed=[],libraries=[],listeners=new Map(),previous={isConnected:true,focus:()=>focus.push('previous')},textarea={getClientRects:()=>[{}],focus:()=>focus.push('textarea')},first={getClientRects:()=>[{}],focus:()=>focus.push('first')},last={getClientRects:()=>[{}],focus:()=>focus.push('last')};
 const document={activeElement:previous,body:{style:{overflow:'auto'}},addEventListener:(name,fn,capture)=>listeners.set(name,{fn,capture}),removeEventListener:(name,fn,capture)=>{assert.equal(listeners.get(name)?.fn,fn);assert.equal(capture,true);listeners.delete(name);}};
 const context={expanded:'node',expandedNode:{id:'node'},readonly:false,record:{id:'canvas'},routeId:'canvas',document,expandedEditor:{current:{querySelector:selector=>{assert.equal(selector,'textarea');return textarea;},querySelectorAll:()=>[first,textarea,last]}},setExpanded:value=>closed.push(value),setExpandedLibrary:value=>libraries.push(value),...patch};
 const open=compile('const effect='+effect.getText(ast),context,'effect');
 return {open,focus,closed,libraries,listeners,document,first,last,previous};
}

test('实际展开生命周期：聚焦输入，Esc关闭，Tab不进入背景，收起恢复原焦点和页面滚动',()=>{
 const state=setup(),cleanup=state.open();assert.equal(state.document.body.style.overflow,'hidden');assert.deepEqual(state.focus,['textarea']);assert.equal(state.listeners.get('keydown').capture,true);
 let prevented=0,stopped=0;const key=(key,shiftKey=false)=>state.listeners.get('keydown').fn({key,shiftKey,preventDefault:()=>prevented++,stopPropagation:()=>stopped++});
 state.document.activeElement=state.last;key('Tab');state.document.activeElement=state.first;key('Tab',true);key('Escape');
 assert.deepEqual(state.focus,['textarea','first','last']);assert.deepEqual(state.closed,[null]);assert.deepEqual(state.libraries,[false]);assert.equal(prevented,3);assert.equal(stopped,1);
 cleanup();assert.equal(state.document.body.style.overflow,'auto');assert.equal(state.listeners.size,0);assert.equal(state.focus.at(-1),'previous');
});

test('缺失节点、只读或旧路由不锁页面，离开后已移除的触发按钮不被强行聚焦',()=>{
 for(const patch of [{expandedNode:undefined},{readonly:true},{routeId:'other'}]){const state=setup(patch);assert.equal(state.open(),undefined);assert.equal(state.document.body.style.overflow,'auto');assert.equal(state.listeners.size,0);}
 const state=setup(),cleanup=state.open();state.previous.isConnected=false;cleanup();assert.deepEqual(state.focus,['textarea']);
});

test('展开语音真实回填：读取最新节点，只写当前文本或提示词字段，关闭后组件可取消在途输入',()=>{
 const SpeechPromptInput=()=>null,SourceIcon=()=>null;
 for(const expandedField of ['text','prompt']){
  const patches=[],latest={id:'node',text:'最新文本',outputText:'最新结果',prompt:'最新提示词'},context={React,expanded:'node',expandedField,expandedNode:{...latest,text:'旧文本',prompt:'旧提示词'},expandedEditor:{current:null},setExpanded:()=>{},SourceIcon,SpeechPromptInput,busy:'',workflowRunning:false,record:{id:'canvas'},recordRef:{current:{data:{nodes:[latest]}}},patchNode:(id,patch)=>patches.push([id,patch])};
  const tree=compile('const editor='+editor.getText(ast),context,'editor'),nodes=walk(tree),speech=nodes.find(node=>node.type===SpeechPromptInput),textarea=nodes.find(node=>node.type==='textarea');
  assert.equal(speech.props.contextKey,'canvas:node:'+expandedField+':expanded');assert.equal(speech.props.disabled,false);speech.props.onText('，语音追加');
  assert.deepEqual(patches,[['node',expandedField==='text'?{text:'最新结果，语音追加',outputText:''}:{prompt:'最新提示词，语音追加'}]]);
  assert.equal(textarea.props.maxLength,12000);assert.equal(nodes.find(node=>node.type==='button').props['aria-label'],'收起');
  latest.id='removed';speech.props.onText('不能写入别的节点');assert.equal(patches.length,1);
 }
});

test('提示词展开操作真实保存最新指令、禁用空指令，并打开可应用的现有提示词库',async()=>{
 const SpeechPromptInput=()=>null,SourceIcon=()=>null,created=[],libraries=[],closed=[],notices=[],savedLists=[];let pending;
 const latest={id:'node',title:'验收节点',prompt:'最新两行\n指令',skill:'创作'},context={React,expanded:'node',expandedField:'prompt',expandedNode:latest,expandedEditor:{current:null},setExpanded:value=>closed.push(value),setExpandedLibrary:value=>libraries.push(value),SourceIcon,SpeechPromptInput,busy:'',workflowRunning:false,record:{id:'canvas'},recordRef:{current:{data:{nodes:[latest]}}},patchNode:()=>{},run:(_label,action)=>pending=action(),workspaceApi:{create:async(kind,input)=>{created.push([kind,input]);return {id:'saved',...input};}},setPrompts:update=>savedLists.push(update([])),setNotice:value=>notices.push(value)};
 const render=()=>walk(compile('const editor='+editor.getText(ast),context,'editor'));
 const save=render().find(node=>node.type==='button'&&node.props['aria-label']==='保存当前提示词');assert.equal(save.props.disabled,false);save.props.onClick();await pending;
 assert.deepEqual(created,[['prompt',{title:'验收节点 提示词',data:{text:'最新两行\n指令',skill:'创作'}}]]);assert.equal(savedLists[0][0].id,'saved');assert.deepEqual(notices,['提示词已保存']);
 latest.prompt='';assert.equal(render().find(node=>node.props['aria-label']==='保存当前提示词').props.disabled,true);
 render().find(node=>node.type==='button'&&node.props['aria-label']==='我的提示词').props.onClick();assert.deepEqual(closed,[]);assert.deepEqual(libraries,[true]);
 context.expandedField='text';assert.equal(render().filter(node=>['保存当前提示词','我的提示词'].includes(node.props['aria-label'])).length,0);
});


test('叠加提示词库真实应用：只关闭库、保留展开编辑，把多行指令写回原节点',()=>{
 const library=elements.find(node=>attribute(node,'className')?.getText(ast)==='"cw-modal-backdrop cw-expanded-library-backdrop"');assert(library);
 const actions=[],patches=[],tree=compile('const library='+library.getText(ast),{React,expandedLibraryDialog:{current:null},setExpandedLibrary:value=>actions.push(value),X:()=>null,Trash2:()=>null,SourceIcon:()=>null,prompts:[{id:'p',title:'两行提示词',data:{text:'第一行\n第二行'}}],busy:'',expanded:'node',expandedNode:{skill:'原技能'},patchNode:(id,patch)=>patches.push([id,patch]),setNotice:()=>{},run:()=>{},workspaceApi:{},setPrompts:()=>{}},'library'),buttons=walk(tree).filter(node=>node.type==='button');
 assert.equal(tree.props.role,'dialog');assert.equal(tree.props['aria-label'],'我的提示词');assert.equal(buttons.filter(node=>node.props['aria-label']==='关闭').length,2);
 buttons.find(node=>React.Children.toArray(node.props.children).some(child=>React.isValidElement(child)&&child.type==='strong')).props.onClick();
 assert.deepEqual(patches,[['node',{prompt:'第一行\n第二行',skill:'原技能'}]]);assert.deepEqual(actions,[false]);
});
