import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { completedAgentText } from '../src/agent-chat-view.mjs';

const step = (text='你好！') => ({id:'greeting',tool:'text',task:{id:'task-1',tool:'chat',status:'succeeded',mode:'live',text,outputs:[]}});
const run = () => ({id:'run-1',status:'succeeded',mode:'live',prompt:'你好',plan:{summary:'问候计划'},steps:[step()]});

test('Agent普通回复只采用完成的真实chat正文，保留换行与历史原数据',()=>{
 const input=run(),snapshot=structuredClone(input);input.steps[0].task.text='你好！\n可以先描述你的创作目标。';snapshot.steps[0].task.text=input.steps[0].task.text;
 assert.equal(completedAgentText(input),'你好！\n可以先描述你的创作目标。');assert.deepEqual(input,snapshot);
 input.steps.push(step('第二段实际回复。'));assert.equal(completedAgentText(input),'你好！\n可以先描述你的创作目标。\n\n第二段实际回复。');
});

test('待批/执行/失败/停止/重启与演示仍保留工作流状态，不伪装为普通成功回复',()=>{
 for(const status of['awaiting_plan_approval','planning','awaiting_approval','running','failed','cancelled','interrupted'])assert.equal(completedAgentText({...run(),status}),null);
 assert.equal(completedAgentText({...run(),mode:'mock'}),null);
 for(const patch of[{status:'running'},{status:'failed'},{status:'cancelled'},{mode:'mock'},{tool:'director'},{text:''},{text:'  '},{outputs:[{id:'image',mime:'image/png'}]}]){const input=run();Object.assign(input.steps[0].task,patch);assert.equal(completedAgentText(input),null);}
});

test('图片/视频/编导及混合计划继续使用真实工具卡；缺失或畸形任务不隐藏状态',()=>{
 for(const tool of['image','video','director']){const input=run();input.steps[0].tool=tool;assert.equal(completedAgentText(input),null);}
 const mixed=run();mixed.steps.push({...step(),tool:'image'});assert.equal(completedAgentText(mixed),null);
 for(const input of[null,{}, {...run(),steps:[]},{...run(),steps:[null]},{...run(),steps:[{tool:'text'}]},{...run(),steps:[{tool:'text',task:{status:'succeeded',mode:'live',tool:'chat',text:'missing outputs'}}]}])assert.equal(completedAgentText(input),null);
});

test('Agent实际复制按钮为原生可聚焦button；只在剪贴板成功后反馈，拒绝时显示可读错误',async()=>{
 const source=await readFile(new URL('../src/AgentCloudWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('AgentCloudWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AgentCloudWorkspace');
 const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
 const compile=(name,context)=>new Function(...Object.keys(context),ts.transpileModule('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast)+';return '+name+';',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText)(...Object.values(context));
 const writes=[],copied=[],errors=[],timers=[],copyTimer={current:null},mounted={current:true};let reject=false;
 const copyText=compile('copyText',{sessionState:{current:{selection:()=>({}),isCurrent:()=>true}},copyBrowserText:async text=>{if(reject)throw new Error('controlled clipboard rejection');writes.push(text);},mounted,copyTimer,setCopied:value=>copied.push(value),setError:value=>errors.push(value),setTimeout:callback=>{timers.push(callback);return timers.length;},clearTimeout:()=>{}});
 const icon=()=>null,copyButton=compile('copyButton',{React,SourceIcon:icon,copied:'',copyText,Copy:icon,Check:icon});
 for(const label of['复制用户消息','复制回复']){const button=copyButton('key', '真实正文',label);assert.equal(button.type,'button');assert.equal(button.props.type,'button');assert.equal(button.props.tabIndex,undefined);assert.equal(button.props['aria-label'],label);assert.match(renderToStaticMarkup(button),/aria-label="复制/);}
 await copyText('reply','真实正文');assert.deepEqual(writes,['真实正文']);assert.deepEqual(copied,['reply']);timers[0]();assert.equal(copied.at(-1),'');
 reject=true;await copyText('another','不能复制的正文');assert.equal(writes.length,1);assert.equal(copied.at(-1),'');assert.deepEqual(errors,['复制失败，请选择文字后手动复制。']);
});
