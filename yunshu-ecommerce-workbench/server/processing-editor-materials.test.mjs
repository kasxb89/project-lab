import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';

const source=await readFile(new URL('../src/ProcessingWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('ProcessingWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ProcessingWorkspace');
const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(text,context,result)=>new Function(...Object.keys(context),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result+';')(...Object.values(context));
const declaration=(name,context)=>compile('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast),context,name);
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const file=(id,mime,duration=5)=>({id,name:id,mime,duration,archived:false});

function fixture(){
 const draftRef={current:{clips:[],audioTracks:[]}},state={error:'',selected:'',picker:true,assets:[],preview:true};
 const update=patch=>Object.assign(draftRef.current,patch);
 const context={isEditor:true,isQuality:false,privacy:false,draftRef,playhead:{current:4.25},round:value=>Math.round(value*1000)/1000,update,setError:value=>state.error=value,setTaskId:()=>{},setSelectedClip:value=>state.selected=value,setResultPreview:value=>state.preview=value};
 const addAsset=declaration('addAsset',context);
 const setAssets=updater=>{state.assets=typeof updater==='function'?updater(state.assets):updater;};
 const setPicker=value=>state.picker=value;
 const AssetPicker=()=>null;
 return {state,draftRef,addAsset,setPicker,common(isEditor=true){return declaration('common',{React,input:{current:null},isEditor,upload:()=>{},picker:true,AssetPicker,assets:state.assets,setAssets,setPicker,addAsset,error:'',notice:'',busy:'',sourcePreparing:'',popup:null});},AssetPicker};
}

test('剪辑素材库的真实选择回调只请求media，视频和音频分别追加对应轨道',()=>{
 const f=fixture(),video=file('video-1','video/mp4',8),audio=file('audio-1','audio/mpeg',3);
 const picker=walk(f.common()).find(element=>element.type===f.AssetPicker);
 assert.equal(picker.props.accept,'media');assert.equal(picker.props.multiple,true);
 picker.props.onSelect([video,audio]);
 assert.deepEqual(f.state.assets,[video,audio]);assert.equal(f.state.picker,false);
 assert.deepEqual(f.draftRef.current.clips.map(({uid,...clip})=>clip),[{id:video.id,start:0,end:8,speed:1,volume:1}]);
 assert.deepEqual(f.draftRef.current.audioTracks.map(({uid,...clip})=>clip),[{id:audio.id,start:0,end:3,speed:1,volume:1,offset:4.25}]);
 assert.equal(f.state.selected,f.draftRef.current.audioTracks[0].uid);assert.equal(f.state.preview,false);
 const toolPicker=walk(f.common(false)).find(element=>element.type===f.AssetPicker);
 assert.equal(toolPicker.props.accept,'video');assert.equal(toolPicker.props.multiple,false);
});

test('拖拽图片等旁路明确提示且不新增伪图片片段，缺少真实时长仍拒绝',()=>{
 const f=fixture(),image=file('image-1','image/png'),assets=[image];
 const dropAsset=declaration('dropAsset',{draftRef:f.draftRef,assets,addAsset:f.addAsset,update:()=>assert.fail('An image cannot modify the timeline')});
 let prevented=false;
 dropAsset({preventDefault:()=>prevented=true,dataTransfer:{getData:type=>type==='text/x-media-asset'?image.id:''}});
 assert.equal(prevented,true);assert.match(f.state.error,/仅支持视频或音频.*不支持图片/);
 assert.deepEqual(f.draftRef.current,{clips:[],audioTracks:[]});
 f.addAsset(file('empty-video','video/mp4',0));assert.match(f.state.error,/缺少实际时长/);assert.equal(f.draftRef.current.clips.length,0);
 f.addAsset(file('valid-video','video/mp4',5));assert.equal(f.state.error,'');assert.equal(f.draftRef.current.clips.length,1);
});

test('编辑器新增素材库入口能打开选择器，同时保留独立本地上传入口',()=>{
 const nodes=[];const visit=node=>{if(ts.isJsxElement(node)&&node.openingElement.tagName.getText(ast)==='button')nodes.push(node);ts.forEachChild(node,visit);};visit(ast);
 const library=nodes.find(node=>node.getText(ast).includes('>从素材库选择音视频</button>'));
 const upload=nodes.find(node=>node.openingElement.attributes.properties.some(attribute=>ts.isJsxAttribute(attribute)&&attribute.name.getText(ast)==='className'&&attribute.initializer?.getText(ast)==='"pc-add-material"'));
 assert(library,'Editor must expose a media-library entry');assert(upload,'Local upload must remain available');
 let opened=false,uploads=0;const context={React,busy:'',setPicker:value=>opened=value,chooseUpload:()=>uploads++,SourceIcon:()=>null};
 const render=node=>compile('const element='+node.getText(ast),context,'element');
 render(library).props.onClick();assert.equal(opened,true);assert.equal(uploads,0);
 render(upload).props.onClick();assert.equal(uploads,1);
});
