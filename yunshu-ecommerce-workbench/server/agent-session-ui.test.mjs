import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as flush } from 'node:timers/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { completedAgentText } from '../src/agent-chat-view.mjs';
import { rejectedAgentTool } from '../src/agent-tool-view.mjs';
import { containsSimulation } from '../src/production-response.mjs';

const source=await readFile(new URL('../src/AgentCloudWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('AgentCloudWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AgentCloudWorkspace');
const declarations=component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(text,context,result)=>new Function(...Object.keys(context),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result+';')(...Object.values(context));
const declaration=(name,context)=>compile('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast),context,name);
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const icon=()=>null;
const endpoint='/api/agent/sessions',errorText=error=>error.message;
const sampleRun=()=>({id:'run',prompt:'你好',assetIds:[],status:'succeeded',mode:'live',approvalMode:'auto',createdAt:'2026-10-21T00:00:00.000Z',completedAt:'2026-10-21T00:00:02.100Z',steps:[{id:'step',tool:'text',dependsOn:[],assetIds:[],task:{id:'task',tool:'chat',status:'succeeded',mode:'live',outputs:[],text:'真实回复。'}}]});
const runElapsed=compile(ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='runElapsed').getText(ast),{},'runElapsed');

function renameFixture(request){
 const state={renaming:null,error:'',busy:false,session:{id:'a',title:'原标题',updatedAt:'2026-10-21T00:00:03Z',runs:[{progress:91}]},sessions:[{id:'a',title:'原标题',updatedAt:'2026-10-21T00:00:03Z'}]},renameDraft={current:null},renamePending={current:new Set()},titleChanges={current:new Map()},titleRevision={current:0},renameCounter={current:0};
 const setRenaming=value=>state.renaming=value,setRenameError=value=>state.error=value,setRenameBusy=value=>state.busy=value;
 const cancelRename=declaration('cancelRename',{renameDraft,setRenaming,setRenameError});
 const beginRename=declaration('beginRename',{renamePending,renameCounter,renameDraft,setRenaming,setRenameError,setHistoryMenu:()=>{}});
 const commitRename=declaration('commitRename',{renameDraft,renamePending,setRenameBusy,setRenameError,cancelRename,workspaceRequest:request,endpoint,mounted:{current:true},titleChanges,titleRevision,setSessions:change=>state.sessions=change(state.sessions),setSession:change=>state.session=change(state.session),summaries:async()=>{},errorText});
 const editor=()=>declaration('titleEditor',{React,renaming:state.renaming,renameInput:{current:null},renameError:state.error,renameBusy:state.busy,renameDraft,setRenaming,setRenameError,commitRename,cancelRename,requestAnimationFrame:callback=>callback(),document:{getElementById:()=>({focus:()=>{}})}})();
 return {state,renameDraft,renamePending,titleChanges,titleRevision,beginRename,commitRename,cancelRename,editor};
}

test('会话标题真实PATCH仅一次：Enter和blur共用锁，列表同步但不覆盖更近任务进度',async()=>{
 const calls=[];let resolve;const pending=new Promise(done=>resolve=done),f=renameFixture((...args)=>{calls.push(args);return pending;});
 f.beginRename(f.state.session,'header');let input=walk(f.editor()).find(node=>node.type==='input');
 assert.equal(input.props['aria-label'],'会话标题');assert.equal(input.props.maxLength,60);
 input.props.onChange({target:{value:'  新标题  '}});input=walk(f.editor()).find(node=>node.type==='input');
 input.props.onKeyDown({key:'Enter',nativeEvent:{isComposing:false},preventDefault:()=>{}});input.props.onBlur();
 assert.equal(calls.length,1);assert.deepEqual(calls[0],['/api/agent/sessions/a',{method:'PATCH',body:JSON.stringify({title:'新标题'})}]);
 assert.equal(f.state.session.title,'原标题');assert.equal(f.state.busy,true);
 resolve({id:'a',title:'新标题',updatedAt:'2026-10-21T00:00:02Z',runs:[{progress:10}]});await flush();
 assert.equal(f.state.session.title,'新标题');assert.deepEqual(f.state.session.runs,[{progress:91}]);assert.equal(f.state.session.updatedAt,'2026-10-21T00:00:03Z');assert.equal(f.state.sessions[0].title,'新标题');
 assert.equal(f.state.renaming,null);assert.equal(f.state.busy,false);assert.equal(f.renamePending.current.size,0);
});

test('重命名取消/空白/失败有真实状态；晚到PATCH仅更新原会话标题',async()=>{
 let calls=0;const f=renameFixture(async()=>{calls++;throw new Error('保存失败，请重试');});
 f.beginRename(f.state.session,'header');walk(f.editor()).find(node=>node.type==='input').props.onChange({target:{value:' '}});await f.commitRename();assert.equal(calls,0);assert.match(f.state.error,/1–60/);
 let input=walk(f.editor()).find(node=>node.type==='input');input.props.onKeyDown({key:'Escape',preventDefault:()=>{}});input.props.onBlur();assert.equal(calls,0);assert.equal(f.state.renaming,null);
 f.beginRename(f.state.session,'history');walk(f.editor()).find(node=>node.type==='input').props.onChange({target:{value:'想保存的标题'}});await f.commitRename();assert.equal(calls,1);assert.match(f.state.error,/保存失败/);assert.equal(f.state.renaming.title,'想保存的标题');assert.equal(f.state.session.title,'原标题');assert.equal(f.state.busy,false);
 let resolve;const later=renameFixture(()=>new Promise(done=>resolve=done));later.beginRename(later.state.session,'header');walk(later.editor()).find(node=>node.type==='input').props.onChange({target:{value:'原会话的新标题'}});const save=later.commitRename();later.state.session={id:'b',title:'另一会话',updatedAt:'later',runs:[]};later.cancelRename();resolve({id:'a',title:'原会话的新标题',updatedAt:'now',runs:[]});await save;
 assert.equal(later.state.session.id,'b');assert.equal(later.state.session.title,'另一会话');assert.equal(later.state.sessions[0].title,'原会话的新标题');
});

test('重命名后旧GET不能抹掉新标题，新发查询仍可接受其它窗口真实重命名',()=>{
 const titleChanges={current:new Map([['a',{revision:1,title:'已保存的新标题',updatedAt:'2026-10-21T00:00:02Z'}]])};
 const protectTitle=declaration('protectTitle',{titleChanges}),old={id:'a',title:'旧标题',updatedAt:'2026-10-21T00:00:01Z',runs:[{progress:81}]};
 assert.deepEqual(protectTitle(old,0),{...old,title:'已保存的新标题',updatedAt:'2026-10-21T00:00:02Z'});assert.equal(old.title,'旧标题');
 const external={...old,title:'其它窗口的新标题',updatedAt:'2026-10-21T00:00:03Z'};assert.equal(protectTitle(external,1),external);
});

test('历史真实行不常驻状态/删除；更多菜单能重命名及归档，执行中禁止删除',()=>{
 let historyMenu=null;const calls=[];const item={id:'a',title:'会话标题',status:'succeeded'},context=()=>({React,id:'a',renaming:null,titleEditor:()=>null,busy:false,renameBusy:false,historyMenu,historyMenuRef:{current:null},setHistoryMenu:change=>historyMenu=change(historyMenu),select:id=>calls.push(['select',id]),beginRename:(...args)=>calls.push(['rename',...args]),archive:value=>calls.push(['archive',value.id]),MoreHorizontal:icon,Pencil:icon,Trash2:icon,window:{innerHeight:720,innerWidth:1280}});
 const render=value=>declaration('renderSession',context())(value);
 let row=render(item),nodes=walk(row);assert.match(row.props.className,/selected/);assert.equal(nodes.some(node=>node.type==='small'),false);assert.equal(nodes.some(node=>node.props.role==='menuitem'),false);
 nodes.find(node=>node.props.className==='agc-history-more').props.onClick({currentTarget:{getBoundingClientRect:()=>({bottom:170,right:300})}});
 nodes=walk(render(item));const menu=nodes.find(node=>node.props.role==='menu'),actions=nodes.filter(node=>node.props.role==='menuitem');assert(menu);assert.equal(actions.length,2);assert.equal(actions[1].props.disabled,false);
 actions[0].props.onClick();assert.equal(calls.at(-1)[0],'rename');assert.equal(calls.at(-1)[2],'history');actions[1].props.onClick();assert.deepEqual(calls.at(-1),['archive','a']);
 assert.equal(walk(render({...item,status:'running'})).filter(node=>node.props.role==='menuitem')[1].props.disabled,true);
});

test('真实完成时间决定纯文字耗时；旧记录、无效/负时间和非完成状态绝不伪计时',()=>{
 const input=sampleRun();assert.equal(runElapsed(input),'用时 2秒');
 for(const patch of[{createdAt:undefined},{completedAt:undefined},{completedAt:'bad'},{completedAt:'2026-10-20T00:00:00Z'},{status:'running'},{mode:'mock'}])assert.equal(runElapsed({...input,...patch}),null);
 assert.equal(runElapsed({...input,completedAt:input.createdAt}),'用时 不到1秒');
 const render=declaration('renderRun',{React,AgentMessage:()=>null,latest:input,containsSimulation,completedAgentText,runElapsed,rejectedAgentTool,copyButton:()=>null}),nodes=walk(render(input));
 assert.equal(nodes.find(node=>node.props.className==='agc-elapsed').props.children,'用时 2秒');assert.match(nodes.find(node=>node.props.className==='agc-elapsed').props.title,/包含审批等待/);
 assert.equal(nodes.some(node=>node.props.className==='agc-task-id'),false);
 assert.equal(walk(render({...input,completedAt:undefined})).some(node=>node.props.className==='agc-elapsed'),false);
});

test('Agent附件总数12：选择回调传回Promise，角色校验失败留picker，完整角色才提交引用',async()=>{
 const state={attachments:[],bindings:{},picker:true,busy:[],errors:[]},asset={id:'new'},base=Array.from({length:11},(_,i)=>'old-'+i);
 const make=(attachments,roles)=>declaration('selectReferences',{sessionState:{current:{selection:()=>({}),isCurrent:()=>true}},mounted:{current:true},attachments,setBusy:value=>state.busy.push(value),setError:value=>state.errors.push(value),workspaceApi:{records:async()=>roles},setAttachments:value=>state.attachments=value,setRoleAssetIds:change=>state.bindings=typeof change==='function'?change(state.bindings):change,setPicker:value=>state.picker=value});
 await assert.rejects(make(base,[])(Array.from({length:13},(_,index)=>({id:'selection-'+index}))),/最多选择 12/);assert.equal(state.picker,true);
 await assert.rejects(make([],[])([asset],['role']),/角色素材已改变/);assert.equal(state.picker,true);assert.deepEqual(state.busy,[true,false]);
 const role={id:'role',archived:false,data:{authorized:true,imageIds:['new','other']}};
 await assert.rejects(make([],[role])([asset],['role']),/角色素材已改变/);assert.equal(state.picker,true);
 await make([],[role])([asset,{id:'other'}],['role']);assert.deepEqual(state.attachments,['new','other']);assert.deepEqual(state.bindings,{role:['new','other']});assert.equal(state.picker,false);
 let picker;const visit=node=>{if(ts.isJsxSelfClosingElement(node)&&node.tagName.getText(ast)==='AssetPicker')picker=node;ts.forEachChild(node,visit);};visit(ast);
 const maximum=picker.attributes.properties.find(node=>ts.isJsxAttribute(node)&&node.name.getText(ast)==='maxSelection').initializer.expression;
 assert.equal(compile('const maximum='+maximum.getText(ast),{},'maximum'),12);
 const callback=picker.attributes.properties.find(node=>ts.isJsxAttribute(node)&&node.name.getText(ast)==='onSelect').initializer.expression;
 const selected=compile('const handler='+callback.getText(ast),{selectReferences:async()=>{throw new Error('真实父组件拒绝');}},'handler');const promise=selected([],[]);assert(promise instanceof Promise);await assert.rejects(promise,/真实父组件拒绝/);
 const errors=[],upload=declaration('upload',{attachments:base,setError:value=>errors.push(value)});await upload([{},{}]);assert.match(errors[0],/最多选择 12/);
});

test('旧草稿超过本条12项时立即显示提示，保留附件供用户逐项移除',()=>{
 let warning;const visit=node=>{if(ts.isJsxExpression(node)&&node.expression?.getText(ast).startsWith('attachments.length>12&&'))warning=node.expression;ts.forEachChild(node,visit);};visit(ast);
 assert(warning);const attachments=Array.from({length:24},(_,index)=>'asset-'+index),original=[...attachments];
 const render=values=>compile('const warning='+warning.getText(ast),{React,attachments:values},'warning');
 assert.match(renderToStaticMarkup(render(attachments)),/保留了 24 项参考素材/);assert.match(renderToStaticMarkup(render(attachments)),/最多选择 12/);assert.deepEqual(attachments,original);
 assert.equal(render(attachments.slice(0,12)),false);
});
