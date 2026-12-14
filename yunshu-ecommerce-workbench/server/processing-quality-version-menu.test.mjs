import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import {validateMediaTask} from './media-processing.mjs';
import {NATIVE_QUALITY_LIMITS} from '../src/processing-native-quality.mjs';
const source=await readFile(new URL('../src/ProcessingWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('ProcessingWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const menu=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='QualityVersionMenu');
const render=new Function('React','SourceIcon',ts.transpileModule(menu.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return QualityVersionMenu;')(React,()=>null);
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const text=node=>!React.isValidElement(node)?String(node??''):React.Children.toArray(node.props.children).map(text).join('');
const buttons=props=>walk(render(props)).filter(node=>node.type==='button');
const workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ProcessingWorkspace');
const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(name,context)=>new Function(...Object.keys(context),ts.transpileModule('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+name+';')(...Object.values(context));

test('新版原站质量版本显示三行真实描述，模型未连接时无可执行回调',()=>{
 const selected=[],rows=buttons({version:'standard',professionalReady:true,onChange:value=>selected.push(value)});
 assert.deepEqual(rows.map(text),['标准版平衡速度与画质，适合日常高质量出片','大模型版固定2倍超分，生成式重绘未配置','专业版极致画质增强，适合高要求与专业后期']);
 assert.deepEqual(rows.map(row=>row.props['aria-checked']),[true,false,false]);
 assert.equal(rows[1].props.disabled,true);assert.match(rows[1].props.title,/固定2倍超分模型尚未连接/);assert.equal(rows[1].props.onClick,undefined);
 rows[0].props.onClick();rows[2].props.onClick();assert.deepEqual(selected,['standard','professional']);
});

test('旧professional草稿保留选中及本地AI语义，模型缺失时禁用但不静默改回standard',()=>{
 const rows=buttons({version:'professional',professionalReady:false,onChange:()=>assert.fail('不应切换不可用版本')});
 assert.equal(rows[2].props['aria-checked'],true);assert.equal(rows[2].props.disabled,true);assert.equal(rows[2].props.onClick,undefined);assert.match(rows[2].props.title,/尚未安装/);
 const settings={version:'professional',fps:'original',processingMethod:'ai'},patches=[];
 const choose=compile('chooseVersion',{isEditor:false,draftRef:{current:{settings}},aiInfo:{neuralFrameInterpolation:false},qualityPatch:patch=>patches.push(patch)});
 choose('professional');assert.equal(patches[0].version,'professional');assert.equal(patches[0].processingMethod,'ai');
 choose('standard');assert.equal(patches[1].version,'standard');assert.equal(patches[1].processingMethod,'basic');
 assert.deepEqual(settings,{version:'professional',fps:'original',processingMethod:'ai'});
});

test('已连接的超分选项仅写前端model草稿和默认码率，不伪造本地professional协议',()=>{
 const selected=[],rows=buttons({version:'standard',professionalReady:true,modelReady:true,onChange:value=>selected.push(value)});assert.equal(rows[1].props.disabled,false);rows[1].props.onClick();assert.deepEqual(selected,['model']);assert.match(rows[1].props.title,/固定2倍超分/);
 const patches=[];compile('chooseVersion',{qualityModelReady:true,qualityConfig:{},NATIVE_QUALITY_LIMITS,qualityPatch:patch=>patches.push(patch),setError:message=>assert.fail(message)})('model');assert.deepEqual(patches,[{version:'model',modelBitrate:10}]);
 let error='';compile('chooseVersion',{qualityModelReady:false,setError:message=>error=message,qualityPatch:()=>assert.fail('未配置模型不能切换')})('model');assert.match(error,/尚未连接/);
});

test('未知历史版本在菜单中不伪装已选标准版，不增加不可用generative设置值',()=>{
 const rows=buttons({version:'unknown-saved-version',professionalReady:true,onChange:()=>assert.fail('渲染不得改写草稿')});
 assert(rows.every(row=>row.props['aria-checked']===false));assert.equal(rows[1].props.onClick,undefined);
 const initial=ast.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]).find(node=>node.name.getText(ast)==='initialDraft');
 const initialDraft=new Function(ts.transpileModule('const '+initial.getText(ast)+';return initialDraft;',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText)();
 assert.equal(initialDraft('quality',false).settings.version,'standard','默认仍为真实可用标准版');
});

test('三行版本菜单键盘只聚焦可用项，不在移动焦点时提交任务或切换模型',()=>{
 const group=render({version:'standard',professionalReady:true,onChange:()=>assert.fail('箭头聚焦不得执行选择')});
 const focused=[],a={focus:()=>focused.push('standard')},b={focus:()=>focused.push('professional')};
 let prevented=0;group.props.onKeyDown({key:'ArrowDown',target:a,currentTarget:{querySelectorAll:()=>[a,b]},preventDefault:()=>prevented++});
 assert.deepEqual(focused,['professional']);assert.equal(prevented,1);
});

test('不可用的大模型UI标签没有成为新执行协议，未知增强版本仍在后端明确拒绝',()=>{
 const asset={id:crypto.randomUUID(),mime:'video/mp4',duration:2,width:320,height:240},store={assets:new Map([[asset.id,asset]])};
 for(const version of ['model','generative','large-model','unknown-saved-version'])assert.throws(()=>validateMediaTask({tool:'quality',assetIds:[asset.id],settings:{resolution:'1080p',processingMethod:'basic',version}},store),/增强版本需为 standard 或 professional/);
});
