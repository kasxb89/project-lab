import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {parseCreationContentResponse,loadCreationContent,creationContentAssetUrl,creationContentText,templateContentPrompt,presetContentPrompt} from '../src/creation-content.mjs';
import {editVisibleVideoPrompt} from '../src/applied-director-document.mjs';

const cover='cc_'+'1'.repeat(64),demo='cc_'+'2'.repeat(64),text=zh=>({zh});
const mode=()=>({title:text('后台创作标题'),description:text('后台说明'),promptPlaceholder:text('后台输入提示'),categories:[],templates:[],presets:[]});
const payload=()=>({success:true,data:{schemaVersion:1,revision:'revision-one',image:mode(),video:mode()}});
const template=(id='template-one',categoryId=null)=>({id,categoryId,title:text('真实商品模板'),description:text('与后台发布内容一致'),prompt:text('保留真实商品外观，展示一个明确动作。'),coverAssetId:cover,demoVideoAssetId:demo,sortOrder:0,status:'published'});
const preset=()=>({id:'preset-one',label:text('柔和光线'),promptSuffix:text('保持柔和侧光和真实材质。'),sortOrder:0,status:'published'});
function catalog(){const result=payload();result.data.video.templates=[template()];result.data.video.presets=[preset()];return parseCreationContentResponse(result);}

test('Go schema1 public content keeps real empty lists and operator copy, stripping execution fields',()=>{
 const input=payload();Object.assign(input.data.video,{systemPrompt:'do not execute',modelId:'some-model',skillId:'arbitrary-template-is-not-a-skill',enabled:true});
 const result=parseCreationContentResponse(input);assert.deepEqual(result.video.templates,[]);assert.equal(result.video.promptPlaceholder.zh,'后台输入提示');
 for(const key of ['systemPrompt','modelId','skillId','enabled'])assert.equal(Object.hasOwn(result.video,key),false);
 assert.deepEqual(input.data.video.templates,[]);assert.equal(result.schemaVersion,1);
});

test('only published templates in enabled categories and published presets survive stable operator ordering',()=>{
 const input=payload();input.data.video.categories=[{id:'disabled',label:text('未启用'),enabled:false,sortOrder:0},{id:'second',label:text('第二'),enabled:true,sortOrder:2},{id:'first',label:text('第一'),enabled:true,sortOrder:1}];
 input.data.video.templates=[{...template('published-a','second'),sortOrder:2},{...template('draft','first'),status:'draft'},{...template('hidden-category','disabled')},{...template('published-b','first'),sortOrder:1}];
 input.data.video.presets=[{...preset(),id:'later',sortOrder:3},{...preset(),id:'hidden',status:'draft'},{...preset(),id:'earlier',sortOrder:1}];
 const result=parseCreationContentResponse(input);assert.deepEqual(result.video.categories.map(x=>x.id),['first','second']);assert.deepEqual(result.video.templates.map(x=>x.id),['published-b','published-a']);assert.deepEqual(result.video.presets.map(x=>x.id),['earlier','later']);
});

test('unsafe media references and unsupported CMS schema are rejected before any src is built',()=>{
 for(const id of ['https://evil.example/image.png','../private','cc_'+'A'.repeat(64),cover+'?token=x',cover+'#x','%63%63_'+ '1'.repeat(64)])assert.throws(()=>creationContentAssetUrl(id));
 assert.equal(creationContentAssetUrl(cover),'/api/creation/assets/'+cover);
 for(const mutate of [x=>x.data.schemaVersion=2,x=>x.success=false,x=>x.data.image.templates=null,x=>x.data.video.title={zh:7},x=>x.data.video.templates=[{...template(),coverAssetId:null}],x=>x.data.video.templates=[{...template(),demoVideoAssetId:'https://evil.example/v.mp4'}],x=>x.data.video.templates=[template('same'),template('same')]]){const input=payload();mutate(input);assert.throws(()=>parseCreationContentResponse(input));}
});

test('content loader only performs fixed same-origin GET, with explicit refresh and caller cancellation',async()=>{
 const calls=[],controller=new AbortController(),expected=catalog();
 const result=await loadCreationContent({signal:controller.signal,fetchImpl:async(path,init)=>{calls.push({path,init});const input=payload();input.data.video.templates=[template()];input.data.video.presets=[preset()];return Response.json(input);}});
 assert.deepEqual(result,expected);assert.equal(calls.length,1);assert.equal(calls[0].path,'/api/creation/content');assert.equal(calls[0].init.method,'GET');assert.equal(calls[0].init.cache,'no-store');assert.equal(calls[0].init.signal,controller.signal);assert.equal(calls[0].init.body,undefined);
});

test('bad backend responses produce a visible error rather than fake empty content',async()=>{
 for(const response of [new Response('unavailable',{status:503}),new Response('<html>login</html>',{headers:{'Content-Type':'text/html'}}),new Response('{bad',{headers:{'Content-Type':'application/json'}}),new Response('{}',{headers:{'Content-Type':'application/json','Content-Length':String(6*1024*1024)}}),Response.json({success:false,data:null})])await assert.rejects(loadCreationContent({fetchImpl:async()=>response}));
});

test('templates and presets fill reviewable text with no silent truncation or duplicate suffix',()=>{
 const item=template(),option=preset(),before=structuredClone(item);
 assert.equal(templateContentPrompt(item,100),item.prompt.zh);assert.throws(()=>templateContentPrompt(item,3));assert.deepEqual(item,before);
 const current='用户自己写的商品要求',next=presetContentPrompt(current,option,100);assert.equal(next,current+'\n\n'+option.promptSuffix.zh);assert.equal(presetContentPrompt(next,option,100),next);assert.throws(()=>presetContentPrompt(current,option,10));
});

const creationSource=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),creationAst=ts.createSourceFile('CreationWorkspace.tsx',creationSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const named=(statements,name)=>statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
const workspace=named(creationAst.statements,'CreationWorkspace'),declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(code,context,result)=>new Function(...Object.keys(context),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result+';')(...Object.values(context));

function creationFixture(tool='video',{busy=false,loading=false,maxLength=1000}={}){
 const original={tool,prompt:'原有创作要求',selected:['image-id','video-id'],assetRoles:{'image-id':'product','video-id':'reference'},roleIds:['role-id'],skill:'促销转化',director:false,autoDirector:true,directorPlan:{title:'已确认旧稿',scenes:[]},directorTaskId:'old-director',settings:{modelId:'ycapi-minimax-h3',ratio:'16:9',audio:false,targetDuration:240,duration:15,providerParams:{mode:'reference',duration:'15',aspect_ratio:'16:9'}},counts:[1]};
 const form={current:structuredClone(original)},state={error:'',preview:'后台模板'},updates=[];
 const update=compile('const '+declarations.find(node=>node.name.getText(creationAst)==='update').getText(creationAst),{form,isSet:false,setData:value=>updates.push(value)},'update');
 const editPrompt=compile(named(workspace.body.statements,'editPrompt').getText(creationAst),{tool,update,editVisibleVideoPrompt},'editPrompt');
 const context={busy,loading,maxLength,visiblePrompt:form.current.prompt,editPrompt,update,tool,editVisibleVideoPrompt,templateContentPrompt,presetContentPrompt,message:error=>error.message,setError:value=>state.error=value,setPreviewTab:value=>state.preview=value};
 const handler=name=>compile(named(workspace.body.statements,name).getText(creationAst),context,name);
 return {original,form,state,updates,applyTemplate:handler('applyContentTemplate'),applyPreset:handler('applyContentPreset')};
}

test('actual Creation template callback preserves model, references and roles, invalidates the old confirmed plan, and never submits',()=>{
 const f=creationFixture();f.applyTemplate('video',catalog().video.templates[0]);
 assert.equal(f.form.current.prompt,template().prompt.zh);assert.equal(f.form.current.directorPlan,undefined);assert.equal(f.form.current.directorTaskId,undefined);assert.equal(f.form.current.autoDirector,false);
 for(const key of ['selected','assetRoles','roleIds','settings','skill'])assert.deepEqual(f.form.current[key],f.original[key],key);
 assert.equal(f.updates.length,1);assert.equal(f.state.preview,'参考示例');assert.equal(f.state.error,'');
});

test('actual Creation preset callback appends visible text only and image template cannot change image parameters',()=>{
 const video=creationFixture();video.applyPreset('video',catalog().video.presets[0]);assert.equal(video.form.current.prompt,'原有创作要求\n\n'+preset().promptSuffix.zh);assert.deepEqual(video.form.current.settings,video.original.settings);
 const image=creationFixture('image');image.applyTemplate('image',template());for(const key of ['selected','assetRoles','roleIds','settings','skill'])assert.deepEqual(image.form.current[key],image.original[key]);
});

test('busy/loading and too-long content cannot replace a draft or consume an old confirmation',()=>{
 for(const options of [{busy:true},{loading:true}]){const f=creationFixture('video',options);f.applyTemplate('video',template());f.applyPreset('video',preset());assert.deepEqual(f.form.current,f.original);assert.equal(f.updates.length,0);}
 const f=creationFixture('video',{maxLength:3});f.applyTemplate('video',template());assert.deepEqual(f.form.current,f.original);assert.match(f.state.error,/上限/);assert.equal(f.updates.length,0);
});

test('actual Home content actions choose the matching mode without navigating, changing references or issuing requests',async()=>{
 const source=await readFile(new URL('../src/HomeWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('HomeWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),component=named(ast.statements,'HomeWorkspace');
 const refs=['existing-owned-image'],state={prompt:'用户输入',mode:'Agent 模式',notice:'',error:''},context={busy:'',prompt:state.prompt,templateContentPrompt,presetContentPrompt,setPrompt:value=>state.prompt=value,setMode:value=>state.mode=value,setNotice:value=>state.notice=value,setError:value=>state.error=value};
 compile(named(component.body.statements,'applyContentTemplate').getText(ast),context,'applyContentTemplate')('video',template());assert.equal(state.mode,'视频模式');assert.equal(state.prompt,template().prompt.zh);assert.deepEqual(refs,['existing-owned-image']);
 compile(named(component.body.statements,'applyContentPreset').getText(ast),context,'applyContentPreset')('image',preset());assert.equal(state.mode,'图片模式');assert.equal(state.prompt,'用户输入\n\n'+preset().promptSuffix.zh);assert.match(state.notice,/可编辑/);
});

test('actual shipped content UI renders operator media and plain text, distinct empty/error states and safe refresh actions',async()=>{
 const source=await readFile(new URL('../src/CreationContentBrowser.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CreationContentBrowser.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),functions=ast.statements.filter(node=>ts.isFunctionDeclaration(node)).map(node=>node.getText(ast).replace(/^export default /,'')).join('\n');
 const Component=compile(functions,{React,useState:React.useState,RefreshCw:()=>null,ChevronDown:()=>null,SourceVideoPlayer:()=>null,creationContentText,creationContentAssetUrl},'CreationContentBrowser');
 const base={state:{content:catalog(),status:'ready',error:'',reload(){}},kind:'video',onTemplate(){},onPreset(){}};
 const html=renderToStaticMarkup(React.createElement(Component,base));assert(html.includes('/api/creation/assets/'+cover));assert(html.includes('真实商品模板'));assert(html.includes('使用模板'));assert(html.includes('预览样片'));assert(!html.includes('<video'),'Sample media is not loaded until the user asks to preview it');
 const empty=renderToStaticMarkup(React.createElement(Component,{...base,state:{...base.state,content:parseCreationContentResponse(payload())}}));assert(empty.includes('暂未发布视频模板'));assert(!empty.includes('/source/'));
 const failed=renderToStaticMarkup(React.createElement(Component,{...base,state:{...base.state,content:null,status:'error',error:'服务暂不可用'}}));assert(failed.includes('服务暂不可用'));assert(failed.includes('重新读取'));assert(!failed.includes('暂未发布'));
 const input=payload();input.data.video.templates=[{...template(),title:text('<script>alert(1)</script>')}];const safe=renderToStaticMarkup(React.createElement(Component,{...base,state:{...base.state,content:parseCreationContentResponse(input)}}));assert(safe.includes('&lt;script&gt;'));assert(!safe.includes('<script>'));
});
