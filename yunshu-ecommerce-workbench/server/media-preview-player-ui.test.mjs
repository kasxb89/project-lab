import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import {isNativeQualityTask} from '../src/processing-native-quality.mjs';

const load=async file=>{const source=await readFile(new URL('../src/'+file,import.meta.url),'utf8'),ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);assert.equal(ast.parseDiagnostics.length,0);return ast;};
const canvas=await load('CanvasWorkspace.tsx'),processing=await load('ProcessingWorkspace.tsx');
const compile=(text,context,result)=>new Function(...Object.keys(context),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result+';')(...Object.values(context));
const declarations=(ast,name)=>ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name).body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const jsx=(ast,tag,predicate=()=>true)=>{const found=[];const visit=node=>{if(ts.isJsxSelfClosingElement(node)&&node.tagName.getText(ast)===tag&&predicate(node))found.push(node);ts.forEachChild(node,visit);};visit(ast);return found;};
const attr=(node,name)=>node.attributes.properties.find(item=>ts.isJsxAttribute(item)&&item.name.text===name)?.initializer;
const expression=(ast,node,name)=>attr(node,name)?.expression?.getText(ast);
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const SourceVideoPlayer=()=>null,icon=()=>null;
const asset={id:'actual-video',name:'实际成片.mp4',mime:'video/mp4',url:'/api/assets/actual-video/file'};

test('Canvas节点/弹层/公开案例/审核封面转交同一真实视频，图片点击及音频仍保留',()=>{
 const declaration=declarations(canvas,'CanvasWorkspace').find(node=>node.name.getText(canvas)==='renderMedia'),previews=[];
 const render=compile('const '+declaration.getText(canvas),{React,SourceVideoPlayer,setPreview:asset=>previews.push(asset)},'renderMedia');
 const node=render(asset);assert.equal(node.type,SourceVideoPlayer);assert.equal(node.key,asset.id);assert.equal(node.props.src,asset.url);assert.equal(node.props.name,asset.name);assert.equal(node.props.intrinsic,false);assert.equal(render(asset,true).props.intrinsic,true);
 const audio=render({...asset,mime:'audio/wav'});assert.equal(audio.type,'audio');assert.equal(audio.props.controls,true);const image={...asset,mime:'image/png'};render(image).props.onClick();assert.deepEqual(previews,[image]);render(image,true).props.onClick();assert.equal(previews.length,1);
 for(const [source,context,name] of [['node.examplePreviewUrl',{node:{examplePreviewUrl:'/source/public.mp4',title:'案例'}},'案例公开案例预览'],['item.cover.url',{item:{cover:asset,title:'审核标题'}},'审核标题']]){const jsxNode=jsx(canvas,'SourceVideoPlayer',node=>expression(canvas,node,'src')===source)[0];assert(jsxNode);const element=compile('const element='+jsxNode.getText(canvas),{React,SourceVideoPlayer,...context},'element');assert.equal(element.type,SourceVideoPlayer);assert.equal(element.props.name,name);assert.equal(element.props.src,source==='item.cover.url'?asset.url:'/source/public.mp4');}
});

test('处理输出继续下载原文件、加入原素材及回填画布，只替换普通视频呈现',()=>{
 const declaration=declarations(processing,'ProcessingWorkspace').find(node=>node.name.getText(processing)==='taskPreview');let assets=[],resultPreview=true,applied=0;const added=[];
 const tree=compile('const '+declaration.getText(processing),{React,SourceVideoPlayer,isNativeQualityTask,task:{status:'succeeded',outputs:[asset],mode:'local',tool:'quality',settings:{}},activeTask:()=>false,LoaderCircle:icon,ArrowDownToLine:icon,setAssets:change=>assets=change(assets),addAsset:value=>added.push(value),setResultPreview:value=>resultPreview=value,embeddedCanvas:undefined,query:new URLSearchParams('canvasId=actual-canvas&nodeId=target-node'),applyToCanvas:()=>applied++},'taskPreview');
 const nodes=walk(tree),player=nodes.find(node=>node.type===SourceVideoPlayer);assert.equal(player.props.src,asset.url);assert.equal(player.props.name,asset.name);assert.equal(player.props.intrinsic,true);assert.equal(nodes.find(node=>node.type==='a').props.href,asset.url+'?download=1');
 nodes.find(node=>node.type==='button'&&node.props.children==='加入素材').props.onClick();assert.deepEqual(assets,[asset]);assert.deepEqual(added,[asset]);assert.equal(resultPreview,false);nodes.find(node=>node.type==='button'&&node.props.children==='应用回画布').props.onClick();assert.equal(applied,1);
});

test('剪辑台普通素材预览保留autoplay，导出预览继续使用当前成品且不绑定时间轴ref',()=>{
 const result=jsx(processing,'SourceVideoPlayer',node=>expression(processing,node,'src')==='previewOutput.url')[0],material=jsx(processing,'SourceVideoPlayer',node=>expression(processing,node,'src')==='materialPreview.url')[0];
 for(const [node,key] of [[result,'previewOutput'],[material,'materialPreview']]){assert(node);const element=compile('const element='+node.getText(processing),{React,SourceVideoPlayer,[key]:asset},'element');assert.equal(element.props.src,asset.url);assert.equal(element.props.name,asset.name);assert.equal(element.props.ref,undefined);if(key==='materialPreview')assert.equal(element.props.autoPlay,true);else assert.equal(element.key,asset.id);}
});

test('保留专用剪辑时间轴/框选视频ref和元数据处理，也保留教程自动播放与失败回退',()=>{
 const timeline=jsx(processing,'video',node=>expression(processing,node,'ref')==='previewBinding.current')[0],source=jsx(processing,'video',node=>expression(processing,node,'ref')==='sourceVideo')[0];assert(timeline);assert(source);assert(attr(timeline,'onTimeUpdate'));assert(attr(timeline,'onEnded'));assert.equal(attr(timeline,'controls'),undefined);
 const component=processing.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ProcessingWorkspace'),binding=component.body.statements.find(node=>ts.isIfStatement(node)&&node.expression.getText(processing)==='!previewBinding.current');assert(binding);
 const previous={id:'previous-video'},current={id:'current-video'},preview={current:previous},previewBinding={current:null},released=[];
 compile(binding.getText(processing),{preview,previewBinding,audioMixer:{current:{release:element=>released.push(element)}}},'undefined');assert.equal(typeof previewBinding.current,'function');previewBinding.current(current);assert.equal(preview.current,current);assert.deepEqual(released,[previous]);previewBinding.current(null);assert.equal(preview.current,null);assert.deepEqual(released,[previous,current]);
 const sizes=[],metadata=compile('const callback='+expression(processing,source,'onLoadedMetadata'),{setSourceSize:value=>sizes.push(value)},'callback'),video={videoWidth:640,videoHeight:360,duration:10,currentTime:9};metadata({currentTarget:video});assert.deepEqual(sizes,[{width:640,height:360}]);assert.equal(video.currentTime,.001);
 const tutorial=jsx(canvas,'video',node=>expression(canvas,node,'src')==='canvasTutorials[tutorialIndex].videoUrl')[0];assert(tutorial);assert(tutorial.attributes.properties.some(item=>item.name?.text==='controls'));assert(tutorial.attributes.properties.some(item=>item.name?.text==='autoPlay'));let failed=false;compile('const callback='+expression(canvas,tutorial,'onError'),{setTutorialVideoFailed:value=>failed=value},'callback')();assert.equal(failed,true);
 for(const ast of[canvas,processing])for(const node of jsx(ast,'video'))assert(attr(node,'ref')||!node.attributes.properties.some(item=>item.name?.text==='controls')||node===tutorial,'remaining native controls belong to a ref-driven editor or the tutorial');
});
