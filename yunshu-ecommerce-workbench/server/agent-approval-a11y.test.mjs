import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const source=await readFile(new URL('../src/AgentCloudWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('AgentCloudWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
let popup;
const attribute=(node,name)=>node.openingElement.attributes.properties.find(item=>ts.isJsxAttribute(item)&&item.name.getText(ast)===name)?.initializer?.getText(ast);
const visit=node=>{if(ts.isJsxElement(node)&&attribute(node,'role')==='"dialog"'&&attribute(node,'aria-label')==='"偏好设置"')popup=node;ts.forEachChild(node,visit);};visit(ast);
const workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AgentCloudWorkspace');
const keys=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]).find(node=>node.name.getText(ast)==='approvalKeys');
const compile=(text,context,result)=>new Function(...Object.keys(context),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result+';')(...Object.values(context));
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const icon=()=>null;const AgentPreferences=({children})=>React.createElement('div',null,children);
function fixture(){let approval='request',open=true;const focused=[];const context=()=>({React,AgentPreferences,preferences:{},changePreferences:()=>{},busy:false,locked:false,SourceIcon:icon,Hand:icon,ShieldCheck:icon,Check:icon,approval,approvalDialog:{current:null},approvalTrigger:{current:{focus:()=>focused.push('trigger')}},setApproval:value=>approval=value,setApprovalMenu:value=>open=value});return {focused,get approval(){return approval;},get open(){return open;},render(){const values=context(),approvalKeys=compile('const '+keys.getText(ast),values,'approvalKeys');return compile('const element='+popup.getText(ast),{...values,approvalKeys},'element');}};}

test('Agent审批：真实popup有dialog/radiogroup和互斥checked语义，源站菜单文案完整',()=>{
 const f=fixture(),tree=f.render(),nodes=walk(tree),radios=nodes.filter(node=>node.props.role==='radio');
 assert.equal(tree.props.role,'dialog');assert.equal(tree.props['aria-label'],'偏好设置');assert.equal(nodes.filter(node=>node.props.role==='radiogroup').length,1);assert.equal(radios.length,2);
 assert.deepEqual(radios.map(node=>[node.props['aria-checked'],node.props.tabIndex]),[[true,0],[false,-1]]);
 assert.match(renderToStaticMarkup(tree),/按当前人民币报价自动执行，并扣除对应积分/);assert.match(source,/>从本地上传<\/button>/);assert.match(source,/>从素材库选择<\/button>/);
 radios[1].props.onClick();assert.equal(f.approval,'auto');assert.equal(f.open,false);assert.equal(f.focused.at(-1),'trigger');assert.deepEqual(walk(f.render()).filter(node=>node.props.role==='radio').map(node=>node.props['aria-checked']),[false,true]);
});
test('Agent审批：方向键/Home/End切换选择并移动焦点，Escape关闭回触发器',()=>{
 const f=fixture();let prevented=0;
 const press=key=>walk(f.render()).find(node=>node.props.role==='radiogroup').props.onKeyDown({key,preventDefault:()=>prevented++,currentTarget:{querySelector:selector=>({focus:()=>f.focused.push(selector)})}});
 press('ArrowDown');assert.equal(f.approval,'auto');assert.match(f.focused.at(-1),/auto/);press('Home');assert.equal(f.approval,'request');press('End');assert.equal(f.approval,'auto');assert.equal(prevented,3);
 f.render().props.onKeyDown({key:'Escape',preventDefault:()=>{},stopPropagation:()=>{}});assert.equal(f.open,false);assert.equal(f.focused.at(-1),'trigger');
});
