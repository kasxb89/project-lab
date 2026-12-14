import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {creationTaskOutputs} from '../src/creation-task-preview.mjs';

const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CreationWorkspace');
const compile=(text,scope,result)=>new Function(...Object.keys(scope),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result)(...Object.values(scope));
const creationRecentTasks=compile(ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='creationRecentTasks').getText(ast),{creationTaskOutputs},'creationRecentTasks');
const queueDeclaration=workspace.body.statements.find(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(declaration=>declaration.name.getText(ast)==='recentTasks'));
const queue=(taskList,assets,showTaskHistory)=>compile(queueDeclaration.getText(ast),{taskList,assets,showTaskHistory,creationRecentTasks},'({recentTasks,recentCovers,queueTasks,queueVisible})');
const picture={id:'picture',mime:'image/png',kind:'image',url:'/api/assets/picture/file',name:'实际图片.png'},video={id:'video',mime:'video/mp4',kind:'reference',url:'/api/assets/video/file',name:'实际视频.mp4'},audio={id:'audio',mime:'audio/wav',kind:'audio',url:'/api/assets/audio/file',name:'实际声音.wav'};
const task=(id,tool,outputs=[],status='succeeded')=>({id,tool,outputs,assetIds:[],status,mode:'live',createdAt:'2026-12-10T00:00:00Z'});

test('最近只列生成媒体成果，脚本、分析采样、输入图和无输出失败仍保留在原任务列表',()=>{
 const tasks=[task('script','prompt'),task('analysis','director',[picture]),task('plan','image-plan',[picture]),{...task('input-only','video'),assetIds:[picture.id]},task('failed-empty','clone',[],'failed'),task('image','image',[picture]),task('failed-media','clone',[video],'failed')],before=structuredClone(tasks);
 assert.deepEqual(creationRecentTasks(tasks,[picture,video]).map(entry=>entry.task.id),['image','failed-media']);assert.deepEqual(tasks,before);
 const history=queue(tasks,[picture,video],true);assert.equal(history.queueTasks,tasks);assert.equal(history.queueVisible,true);assert.equal(history.queueTasks.find(item=>item.id==='failed-empty').status,'failed');
});

test('视频封面按真实mime而不是kind判断；不使用音频图标、缺失或归档文件伪造作品',()=>{
 const movie=task('movie','video',[audio,{...video,outputRole:'final'}]),cover=creationRecentTasks([movie],[audio,video])[0].cover;
 assert.equal(cover.id,video.id);assert.equal(cover.kind,'reference');assert.equal(cover.mime,'video/mp4');
 for(const [item,assets] of [[task('sound-only','video',[audio]),[audio]],[task('missing','video',[video]),[]],[task('archived','video',[video]),[{...video,archived:true}]],[{...movie,mode:'mock'},[audio,video]]])assert.deepEqual(creationRecentTasks([item],assets),[]);
});

test('没有媒体时默认侧栏不占位置，打开任务记录仍能查看原任务，关闭后恢复空成果状态',()=>{
 const tasks=[task('pending','video',[],'running'),task('failed','clone',[],'failed'),task('text','director')],before=structuredClone(tasks);
 const closed=queue(tasks,[],false),opened=queue(tasks,[],true),again=queue(tasks,[],false);
 assert.equal(closed.queueVisible,false);assert.deepEqual(closed.queueTasks,[]);assert.equal(opened.queueVisible,true);assert.equal(opened.queueTasks,tasks);assert.equal(again.queueVisible,false);assert.deepEqual(tasks,before);
});

test('真实任务记录开关仅更改本地显示并展开记录，不触发核价、生成或删除',()=>{
 let node;const visit=current=>{if(ts.isJsxElement(current)&&current.openingElement.attributes.properties.some(property=>property.name?.text==='className'&&property.initializer?.text==='creation-task-history-toggle'))node=current;ts.forEachChild(current,visit);};visit(ast);assert(node);
 let open=false,collapsed=true;const element=()=>compile('const element='+node.getText(ast),{React,showTaskHistory:open,setShowTaskHistory:change=>open=change(open),setQueueCollapsed:value=>collapsed=value},'element');
 element().props.onClick();assert.equal(open,true);assert.equal(collapsed,false);assert.match(renderToStaticMarkup(element()),/关闭任务记录/);element().props.onClick();assert.equal(open,false);assert.equal(collapsed,false);assert.match(renderToStaticMarkup(element()),/任务记录/);
});
