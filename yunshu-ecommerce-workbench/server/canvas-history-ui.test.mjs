import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import {resultNodeType} from '../shared/canvas-workflow.mjs';
import {createCanvasQuoteQueue} from '../src/canvas-quote-queue.mjs';

const source=await readFile(new URL('../src/CanvasWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CanvasWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CanvasWorkspace'),declarations=node=>node.statements.flatMap(item=>ts.isVariableStatement(item)?[...item.declarationList.declarations]:[]),declaration=name=>declarations(component.body).find(item=>item.name.getText(ast)===name);
const compile=(code,context,result)=>new Function(...Object.keys(context),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result)(...Object.values(context));
const nodes=[];const visit=node=>{if(ts.isJsxElement(node)||ts.isJsxSelfClosingElement(node))nodes.push(node);ts.forEachChild(node,visit);};visit(component);
const opening=node=>ts.isJsxElement(node)?node.openingElement:node,attribute=(node,name)=>opening(node).attributes.properties.find(item=>item.name?.getText(ast)===name)?.initializer,byClass=name=>nodes.find(node=>attribute(node,'className')?.getText(ast)==='"'+name+'"');
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)],icon=()=>null;
const grouping=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='groupCanvasHistory'),group=compile(grouping.getText(ast),{resultNodeType},'groupCanvasHistory');
const image={id:'image',name:'真实图片.png',mime:'image/png',kind:'product',url:'/api/assets/image/file',createdAt:'2026-10-21T10:00:00'},video={id:'video',name:'真实视频.mp4',mime:'video/mp4',kind:'reference',url:'/api/assets/video/file',createdAt:'2026-10-22T10:00:00'},audio={id:'audio',name:'真实音频.m4a',mime:'audio/mp4',kind:'audio',url:'/api/assets/audio/file',createdAt:'2026-10-21T11:00:00'},task={id:'task',tool:'image',skill:'创作',mode:'live',createdAt:'2026-10-20T10:00:00',outputs:[image,video,audio],text:'实际生成文本'};

test('实际历史日期分组：按真实素材日期、类型筛选和升降序输出，额外音频/文本不丢失',()=>{
 const all=group([task],'all');assert.deepEqual(all.map(item=>item.date),['2026-10-22','2026-10-21','2026-10-20']);assert.equal(all.flatMap(item=>item.items).length,4);
 assert.deepEqual(group([task],'image').flatMap(item=>item.items).map(item=>item.asset.id),['image']);assert.deepEqual(group([task],'video').flatMap(item=>item.items).map(item=>item.asset.id),['video']);assert.deepEqual(group([task],'audio').flatMap(item=>item.items).map(item=>item.asset.id),['audio']);assert.deepEqual(group([task],'text')[0].items.map(item=>item.text),['实际生成文本']);assert.deepEqual(group([task],'all',true).map(item=>item.date),['2026-10-20','2026-10-21','2026-10-22']);
 assert.equal(new Set(all.flatMap(item=>item.items).map(item=>item.key)).size,4,'同任务的不同输出可以单独选择');
});
test('实际历史缩放：50/75/100/150/200真实步进、百分比、142/212px网格和两端禁用',()=>{
 const zoom=byClass('cw-history-scale'),grid=byClass('cw-history-grid'),step=declarations(ast).find(node=>node.name.getText(ast)==='historyZoomSteps');assert(zoom);assert(grid);let scale=100;
 const render=()=>compile('const '+step.getText(ast)+';const tree='+zoom.getText(ast),{React,historyScale:scale,setHistoryScale:update=>scale=update(scale),Minus:icon,Plus:icon},'tree');
 const button=label=>walk(render()).find(node=>node.props['aria-label']===label),percent=()=>walk(render()).find(node=>node.type==='span').props.children.join('');
 assert.equal(percent(),'100%');button('缩小素材卡片').props.onClick();assert.equal(scale,75);button('缩小素材卡片').props.onClick();assert.equal(scale,50);assert.equal(button('缩小素材卡片').props.disabled,true);button('缩小素材卡片').props.onClick();assert.equal(scale,50);
 for(const expected of [75,100,150,200]){button('放大素材卡片').props.onClick();assert.equal(scale,expected);}assert.equal(percent(),'200%');assert.equal(button('放大素材卡片').props.disabled,true);button('放大素材卡片').props.onClick();assert.equal(scale,200);
 const style=attribute(grid,'style').expression.getText(ast);assert.equal(compile('const style='+style,{historyScale:100},'style').gridTemplateColumns,'repeat(auto-fill,142px)');assert.equal(compile('const style='+style,{historyScale:150},'style').gridTemplateColumns,'repeat(auto-fill,212px)');
});
test('实际历史卡片：真实图片/视频预览、单素材使用和原文件下载不产生新模型请求',()=>{
 const card=nodes.find(node=>opening(node).tagName.getText(ast)==='article'&&attribute(node,'className')?.expression?.getText(ast).startsWith("'cw-history-card'"));assert(card);
 for(const asset of [image,video]){const item={key:'task:asset:'+asset.id,task,asset},previews=[],used=[],notices=[],tree=compile('const tree='+card.getText(ast),{React,item,asset,selected:false,name:asset.name,busy:'',Play:icon,AudioLines:icon,FileText:icon,Maximize2:icon,Plus:icon,ArrowDownToLine:icon,setPreview:value=>previews.push(value),setHistoryText:()=>assert.fail('媒体不能走文本预览'),setHistorySelection:()=>{},addHistoryItem:value=>{used.push(value);return 'new-node';},setNotice:value=>notices.push(value),operationName:value=>value},'tree'),elements=walk(tree);
  elements.find(node=>node.type==='button'&&node.props.className==='cw-history-thumb').props.onClick();assert.deepEqual(previews,[asset]);elements.find(node=>node.type==='button'&&node.props['aria-label']==='使用 '+asset.name).props.onClick();assert.deepEqual(used,[item]);assert.deepEqual(notices,['已加入画布']);const download=elements.find(node=>node.type==='a');assert.equal(download.props.href,asset.url+'?download=1');assert.equal(download.props.download,asset.name);
  if(asset===video){const media=elements.find(node=>node.type==='video');assert.equal(media.props.src,asset.url);assert.equal(media.props.controls,undefined,'列表缩略图不引入独立原生播放器');}
 }
 const assetsRef={current:[]},added=[],published=[],add=compile('const '+declaration('addHistoryItem').getText(ast),{assetsRef,setAssets:value=>published.push(value),resultNodeType,addNode:(...args)=>{added.push(args);return 'new-node';}},'addHistoryItem');add({key:'one',task,asset:image});add({key:'two',task,asset:image});add({key:'text',task,text:task.text});assert.equal(assetsRef.current.length,1);assert.deepEqual(added[0],['image',['image']]);assert.deepEqual(added[2],['text',[],undefined,{text:'实际生成文本'}]);assert.equal(published.length,2);
});
test('实际SPA项目菜单：全部画布导航后、从列表重新打开画布均重置menu',()=>{
 let menu='projects',current='a';const routes=[],listeners=new Map(),project=byClass('cw-project-menu'),tree=compile('const tree='+project.getText(ast),{React,readonly:true,ArrowLeft:icon,Layers3:icon,navigate:path=>routes.push(path)},'tree');walk(tree).find(node=>node.type==='button'&&React.Children.toArray(node.props.children).includes('全部画布')).props.onClick();assert.deepEqual(routes,['/canvas']);
 const effect=component.body.statements.find(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='useEffect'&&node.expression.arguments[1]?.getText(ast)==='[routeKey]').expression.arguments[0];
 const open=id=>compile('const effect='+effect.getText(ast),{canvasMounted:{current:true},canvasSelection:{id},canvasState:{current:{isCurrent:entry=>entry.id===current,leave:async()=>{},canLeaveWithoutLoss:()=>true}},quoteQueue:{current:createCanvasQuoteQueue(()=>{})},refresh:async()=>{},setMenu:value=>menu=value,window:{addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)},uploadIntent:{current:null},cancelAudioRecording:()=>{},drag:{current:null},chatResize:{current:null},workflowStop:{current:false},...Object.fromEntries(['setRecord','setBusy','setError','setNotice','setSaving','setSelected','setMulti','setRecordingNode'].map(name=>[name,()=>{}]))},'effect')();
 current='';const leaveList=open('');assert.equal(menu,null);menu='projects';leaveList();current='b';const leaveB=open('b');assert.equal(menu,null);leaveB();assert.equal(listeners.size,0);
});
