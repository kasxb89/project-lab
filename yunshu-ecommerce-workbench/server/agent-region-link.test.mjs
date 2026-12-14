import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import React from 'react';
import {collectAgentPreviewFiles,linkedAgentEditTasks} from '../src/agent-preview-state.mjs';
import {completedAgentMedia} from '../src/agent-tool-view.mjs';
const uuid=index=>'00000000-0000-4000-8000-'+String(index).padStart(12,'0');
const asset=(index,patch={})=>({id:uuid(index),kind:'product',name:'图片'+index+'.png',mime:'image/png',url:'https://untrusted.example/private?signature=not-local',createdAt:'2026-10-21T00:00:00Z',size:100,...patch});
function edit(index,sourceId,sessionId='a',whole=false){
 const id=uuid(1000+index),output=asset(100+index,{taskId:id});
 return {id,tool:'image',mode:'live',status:'succeeded',assetIds:[sourceId],outputs:[output],metadata:{regionEdit:{sourceId,sessionId,...(whole?{composited:false,wholeImage:true}:{maskId:uuid(2000+index),guideId:uuid(3000+index),composited:true})}}};
}
const session=(source=uuid(1))=>({id:'a',runs:[{assetIds:[source],steps:[]}]});

test('刷新仅用持久成功任务可恢复逆序编辑链：真实mask与无mask全图精修均可追溯',()=>{
 const input=asset(1),first=edit(1,input.id),second=edit(2,first.outputs[0].id,'a',true),tasks=[second,first,first],saved=JSON.stringify({session:session(),assets:[input],tasks});
 const restore=()=>{const data=JSON.parse(saved);return linkedAgentEditTasks(data.session,data.assets,data.tasks);};
 assert.deepEqual(restore().map(task=>task.id),[first.id,second.id]);assert.deepEqual(restore().map(task=>task.outputs[0].id),[first.outputs[0].id,second.outputs[0].id]);
 assert.equal(restore()[0].metadata.regionEdit.composited,true);assert.equal(restore()[1].metadata.regionEdit.composited,false);assert.equal(restore()[1].metadata.regionEdit.wholeImage,true);
 assert(restore().every(task=>task.outputs[0].url==='/api/assets/'+task.outputs[0].id+'/file'));
 assert.equal(JSON.stringify({session:session(),assets:[input],tasks}),saved,'Restoration must not rewrite persisted provenance');
});

test('当前会话根既可为附件也可为实际成功图片产物；全库/其它会话/断链和孤环不授权',()=>{
 const input=asset(1),rootOutput=asset(2),foreign=asset(3),fromInput=edit(1,input.id),fromOutput=edit(2,rootOutput.id),other=edit(3,input.id,'b'),orphan=edit(4,foreign.id),cycleA=edit(5,uuid(106)),cycleB=edit(6,uuid(105));
 const current={id:'a',runs:[{assetIds:[input.id],steps:[{task:{id:'root-task',status:'succeeded',mode:'live',outputs:[rootOutput]}}]}]};
 assert.deepEqual(linkedAgentEditTasks(current,[input,foreign],[other,orphan,cycleA,cycleB,fromOutput,fromInput]).map(task=>task.id),[fromInput.id,fromOutput.id]);
 assert.deepEqual(linkedAgentEditTasks({...current,id:'b'},[input,foreign],[fromInput,fromOutput]),[]);
 assert.deepEqual(linkedAgentEditTasks({id:'new',runs:[]},[input,rootOutput,foreign],[fromInput,fromOutput]),[]);
 const pendingRoot={id:'a',runs:[{assetIds:[],steps:[{task:{id:'root',status:'running',mode:'live',outputs:[rootOutput]}}]}]};assert.deepEqual(linkedAgentEditTasks(pendingRoot,[rootOutput],[fromOutput]),[]);
 const audio=asset(7,{mime:'audio/mpeg'});assert.deepEqual(linkedAgentEditTasks(session(audio.id),[audio],[edit(7,audio.id)]),[]);
});

test('失败/未知/演示或伪关联字段不进入摘要，输出必须是该任务实际生成的新图',()=>{
 const input=asset(1),valid=edit(1,input.id);
 const variants=[
  task=>{task.status='running';},task=>{task.status='failed';},task=>{task.status='cancelled';},task=>{task.mode='mock';},task=>{task.tool='video';},
  task=>{task.metadata={};},task=>{delete task.metadata.regionEdit.maskId;},task=>{task.metadata.regionEdit.composited=false;},
  task=>{task.metadata.regionEdit={sourceId:input.id,sessionId:'a',composited:false,wholeImage:true,maskId:uuid(20),guideId:uuid(21)};},
  task=>{task.assetIds=[];},task=>{delete task.outputs[0].taskId;},task=>{task.outputs[0].taskId='some-other-task';},task=>{task.outputs[0].mime='video/mp4';},
  task=>{task.outputs[0].id=input.id;},task=>{task.outputs[0].id='not-a-uuid';},task=>{task.outputs[0].archived=true;}
 ];
 for(const mutate of variants){const task=structuredClone(valid);mutate(task);assert.deepEqual(linkedAgentEditTasks(session(),[input],[task]),[]);}
 assert.deepEqual(linkedAgentEditTasks(session(),[{...input,archived:true}],[valid]),[]);
 assert.deepEqual(linkedAgentEditTasks(session(),[input,{...valid.outputs[0],archived:true}],[valid]),[]);
 assert.deepEqual(linkedAgentEditTasks(session(),[input],[{type:'draft',data:{tool:'region-edit',sourceId:input.id,sessionId:'a',taskId:valid.id}}]),[]);
});

test('真实编辑图同时进入文件区和媒体摘要；已再用作本轮附件也不丢产物身份',()=>{
 const input=asset(1),first=edit(1,input.id),second=edit(2,first.outputs[0].id,'a',true),current=session();current.runs.push({assetIds:[first.outputs[0].id],steps:[]});
 const files=collectAgentPreviewFiles(current,[input,...first.outputs],[second,first]);
 assert.deepEqual(files.map(file=>file.id),['asset:'+input.id,'asset:'+first.outputs[0].id,'asset:'+second.outputs[0].id]);assert.equal(files[2].source,'output');
 assert.deepEqual(completedAgentMedia(current,[input,...first.outputs],[second,first]).map(asset=>asset.id),[first.outputs[0].id,second.outputs[0].id]);
 assert.deepEqual(completedAgentMedia({id:'other',runs:[]},[input,...first.outputs],[second,first]),[]);
});

const source=await readFile(new URL('../src/AgentCloudWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('AgentCloudWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AgentCloudWorkspace'),declarations=component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const declaration=(name,context)=>new Function(...Object.keys(context),ts.transpileModule('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast)+';return '+name+';',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText)(...Object.values(context));
test('实际编辑打开入口只认可本会话图片，打开本身不发生成请求',()=>{
 const input=asset(1),foreign=asset(2),files=collectAgentPreviewFiles(session(),[input,foreign]);let opened=null;const errors=[];
 const open=declaration('openRegionEditor',{id:'a',busy:false,locked:false,loading:false,previewFiles:files,setError:value=>errors.push(value),setEditingImage:value=>opened=value});
 open(foreign);assert.equal(opened,null);assert.match(errors.at(-1),/不在当前会话/);open(input);assert.equal(opened.sessionId,'a');assert.equal(opened.asset.id,input.id);assert.equal(opened.asset.url,'/api/assets/'+input.id+'/file');
});
test('实际onResult刷新从服务端读取；旧会话延迟响应不能写进新页，失败不删除已有结果',async()=>{
 const input=asset(1),real=edit(1,input.id),other=edit(2,input.id,'b'),pending=edit(3,input.id);pending.status='running';
 const editCandidates=declaration('editCandidates',{}),currentId={current:'a'},writes=[],errors=[];
 const context={api:{assets:async()=>[input,...real.outputs]},workspaceApi:{tasks:async()=>[other,pending,real]},mounted:{current:true},currentId,setAssets:value=>writes.push(['assets',value]),setSessionEdits:value=>writes.push(['edits',value]),editCandidates,setError:value=>errors.push(value)};
 await declaration('refreshEditedResults',context)('a');assert.equal(writes[1][1].id,'a');assert.deepEqual(writes[1][1].tasks.map(task=>task.id),[real.id]);
 writes.length=0;let finish;const delayed=declaration('refreshEditedResults',{...context,api:{assets:()=>new Promise(done=>finish=done)}});const operation=delayed('a');currentId.current='b';finish([input]);await operation;assert.deepEqual(writes,[]);
 currentId.current='a';await declaration('refreshEditedResults',{...context,api:{assets:async()=>{throw new Error('controlled failure');}}})('a');assert.deepEqual(writes,[]);assert.match(errors.at(-1),/已保存.*刷新失败/);
});
test('真实ResultMedia接入蒙版编辑器并绑定当前会话；回调只触发服务端刷新，切换会话立即隐藏',()=>{
 let editor;const media=[];const visit=node=>{if(ts.isJsxSelfClosingElement(node)&&node.tagName.getText(ast)==='ImageRegionEditor')editor=node;if(ts.isJsxSelfClosingElement(node)&&node.tagName.getText(ast)==='ResultMedia')media.push(node);ts.forEachChild(node,visit);};visit(ast);
 assert(editor);assert.equal(media.length,2);
 for(const node of media){const onEdit=node.attributes.properties.find(item=>ts.isJsxAttribute(item)&&item.name.getText(ast)==='onEdit');assert.equal(onEdit?.initializer?.expression?.getText(ast),'openRegionEditor');}
 let expression=editor;while(!ts.isJsxExpression(expression))expression=expression.parent;
 const input=asset(1),editingImage={asset:input,sessionId:'a'},refreshes=[];let closed=false;
 const closeRegionEditor=declaration('closeRegionEditor',{useCallback:(callback,deps)=>{assert.deepEqual(deps,[]);return callback;},setEditingImage:value=>closed=value===null});
 const render=id=>new Function('React','ImageRegionEditor','editingImage','id','previewFiles','workspaceStorageKey','closeRegionEditor','refreshEditedResults',ts.transpileModule('const element='+expression.expression.getText(ast)+';return element;',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText)(React,()=>null,editingImage,id,collectAgentPreviewFiles(session(),[input]),key=>'owner-a.'+key,closeRegionEditor,selected=>refreshes.push(selected));
 const tree=render('a');assert.equal(tree.props.asset.id,input.id);assert.equal(tree.props.sessionId,'a');assert.match(tree.key,/owner-a\.agent-edit\.a\./);tree.props.onResult(asset(999),{});assert.deepEqual(refreshes,['a']);tree.props.onClose();assert.equal(closed,true);assert.equal(render('other-session'),false);
});
