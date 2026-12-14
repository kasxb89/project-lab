import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { agentSessionRoute, agentSessionPath, createAgentSessionState, isAgentChatPath } from '../src/agent-session-state.mjs';
import { validateAgentPreferences } from '../shared/agent-preferences.mjs';
import {agentSubmissionTestContext,agentSubmissionTestResponse} from './agent-submission-test-fixture.mjs';

const source=await readFile(new URL('../src/AgentCloudWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('AgentCloudWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AgentCloudWorkspace');
const declarations=component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const declaration=(name,context)=>new Function(...Object.keys(context),ts.transpileModule('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast)+';return '+name+';',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText)(...Object.values(context));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};

function fixture(request,selected='') {
  const sessionState={current:createAgentSessionState()},currentId={current:selected},routePath={current:agentSessionPath(selected)};
  sessionState.current.select(selected);
  const state={id:selected,session:null,prompt:'待发送草稿',errors:[],error:'',readError:'',urls:[],busy:false,loading:false,attachments:['ref']};
  const context={...agentSubmissionTestContext(),sessionState,currentId,routePath,mounted:{current:true},titleRevision:{current:0},streamSnapshotVersion:{current:0},submitting:{current:false},endpoint:'/api/agent/sessions',loading:false,locked:false,prompt:state.prompt,attachments:state.attachments,roleAssetIds:{},approval:'request',agentSessionPath,agentSessionRoute,errorText:error=>error.message,post:body=>({method:'POST',body:JSON.stringify(body)}),workspaceRequest:request,protectTitle:value=>value,cancelRename:()=>{},setHistoryMenu:()=>{},setAddMenu:()=>{},setApprovalMenu:()=>{},setPicker:()=>{},setCopied:()=>{},localStorage:{removeItem:()=>{}},workspaceStorageKey:key=>key,
    preferences:{},validateAgentPreferences,setSubscriptionEpoch:()=>{},setError:value=>{state.error=value;state.errors.push(value);},setSessionReadError:value=>{state.readError=value;if(value)state.errors.push(value);},setBusy:value=>state.busy=value,setLoading:value=>state.loading=value,setId:value=>state.id=value,setSession:value=>state.session=value,setPrompt:value=>state.prompt=value,setAttachments:value=>state.attachments=value,setRoleAssetIds:()=>{},onNavigate:value=>state.urls.push(value),summaries:async()=>{},
    adopt:value=>{if(currentId.current!==value.id)sessionState.current.select(value.id);currentId.current=value.id;state.id=value.id;state.session=value;},
  };
  context.workspaceRequest=async(path,options)=>{const value=await request(path,options);return options?.method==='POST'&&(path==='/api/agent/sessions'||path.endsWith('/messages'))?agentSubmissionTestResponse(value,JSON.parse(options.body),path.endsWith('/messages')?'message':'create'):value;};
  context.readCurrentSession=declaration('readCurrentSession',context);
  context.select=declaration('select',context);
  context.clearCurrentSession=declaration('clearCurrentSession',context);
  return{state,context,sessionState,currentId,read:context.readCurrentSession,select:context.select,route:declaration('followRoute',context),send:()=>declaration('send',context)(),act:(...args)=>declaration('act',context)(...args)};
}

test('深链接与基路径正确解析，UUID 不回退旧 Agent，非法转义/路径不可成为接口路径',async()=>{
  const id='077ff769-dff8-5a79-a3a8-1158f8292ea0';
  for(const path of['/agent-cloud','/agent-cloud/',agentSessionPath(id)])assert(isAgentChatPath(path));
  assert.equal(isAgentChatPath('/agent-cloud-other'),false);
  assert.deepEqual(agentSessionRoute('/agent-cloud?x=1#draft'),{valid:true,id:''});
  assert.deepEqual(agentSessionRoute(agentSessionPath(id)+'?x=1'),{valid:true,id});
  for(const path of['/agent-cloud/a/b','/agent-cloud/%2Fapi','/agent-cloud/%E0%A4%A'])assert.deepEqual(agentSessionRoute(path),{valid:false,id:''});
  const shell=await readFile(new URL('../src/ReplicaShell.tsx',import.meta.url),'utf8');
  assert.match(shell,/isAgentChatPath\(pathname\)\?<AgentCloudWorkspace path=\{path\}/);
  assert.doesNotMatch(shell,/AgentCloudWorkspace key=/);
});

test('URL 优先于最近记录：深链接读取指定会话，Back 到基路径保持新对话和未发草稿',async()=>{
  const calls=[],f=fixture(async path=>{calls.push(path);return{id:'deep',runs:[]};});
  f.context.routePath.current='/agent-cloud/deep';f.route();await Promise.resolve();await Promise.resolve();
  assert.deepEqual(calls,['/api/agent/sessions/deep']);assert.equal(f.state.session.id,'deep');assert.equal(f.state.prompt,'待发送草稿');
  f.context.routePath.current='/agent-cloud';f.route();assert.equal(f.state.id,'');assert.equal(f.state.session,null);assert.equal(f.state.prompt,'待发送草稿');assert.deepEqual(f.state.urls,[]);
  f.route();assert.equal(f.state.id,'');assert.equal(calls.length,1);
  const effect=component.body.statements.find(node=>node.getText(ast).includes('Promise.all([workspaceRequest<SessionSummary[]>'));
  assert.doesNotMatch(effect.getText(ast),/agentCloud\.active/);
});

test('慢网 GET 不得覆盖发送/批准/拒绝后的新状态，轮询 GET 串行',async()=>{
  const old=deferred(),calls=[];
  const f=fixture(path=>{calls.push(path);return path.endsWith('/approve')?Promise.resolve({id:'a',runs:[{status:'running'}]}):old.promise;},'a');
  const pending=f.read();await f.read();assert.equal(calls.length,1);
  await f.act('approve');assert.equal(f.state.session.runs[0].status,'running');
  old.resolve({id:'a',runs:[{status:'awaiting_tool_approval'}]});await pending;
  assert.equal(f.state.session.runs[0].status,'running');assert.equal(f.state.busy,false);
});

test('新会话首次发送同步可重开的 URL；迟到发送响应不拉回切走的会话或清除新草稿',async()=>{
  const f=fixture(async()=>({id:'created',runs:[]}));await f.send();
  assert.equal(f.state.id,'created');assert.deepEqual(f.state.urls,['/agent-cloud/created']);assert.equal(f.state.prompt,'');
  const pending=deferred(),later=fixture(()=>pending.promise,'a');const send=later.send();
  later.sessionState.current.select('b');later.currentId.current='b';later.state.prompt='另一会话草稿';
  pending.resolve({id:'a',runs:[]});await send;
  assert.equal(later.currentId.current,'b');assert.equal(later.state.prompt,'另一会话草稿');assert.equal(later.state.session,null);assert.deepEqual(later.state.urls,[]);
});

test('旧 GET/POST 的错误只属于发起会话，切走再切回来也不能写入',async()=>{
  for(const operation of['read','send','act']){
    const pending=deferred(),f=fixture(()=>pending.promise,'a');
    const result=operation==='read'?f.read():operation==='send'?f.send():f.act('approve');
    f.sessionState.current.select('b');f.currentId.current='b';f.sessionState.current.select('a');f.currentId.current='a';
    pending.reject(new Error('旧会话网络错误'));await result;assert(!f.state.errors.includes('旧会话网络错误'));
  }
});

test('不存在会话有明确恢复入口，格式无效链接不调用后端',async()=>{
  const f=fixture(async()=>{throw new Error('会话不存在');});await f.select('missing');
  assert.match(f.state.errors.at(-1),/会话不存在.*新任务/);assert.equal(f.state.loading,false);assert.deepEqual(f.state.urls,['/agent-cloud/missing']);
  const before=f.state.urls.length;f.context.routePath.current='/agent-cloud/a/b';f.route();
  assert.equal(f.state.id,'');assert.match(f.state.errors.at(-1),/链接无效.*新任务/);assert.equal(f.state.urls.length,before);
});

test('读取 token 只承认同次选择；发送完成以后可读取更新状态',()=>{
  const state=createAgentSessionState();state.select('a');const read=state.beginRead();assert(state.acceptRead(read));
  const mutation=state.beginMutation();assert.equal(state.acceptRead(read),false);assert.equal(state.beginRead(),null);
  state.finishMutation(mutation);assert.equal(state.acceptRead(read),false);state.finishRead(read);assert(state.beginRead());
  state.select('b');state.select('a');assert.equal(state.acceptMutation(mutation),false);assert.equal(state.acceptRead(read),false);
});

test('发送成功后可继续轮询，即使发送前的慢 GET 一直没有结束',()=>{
 const state=createAgentSessionState();state.select('a');const oldRead=state.beginRead();
 const mutation=state.beginMutation();state.finishMutation(mutation);
 const fresh=state.beginRead();assert(fresh);assert(state.acceptRead(fresh));assert.equal(state.acceptRead(oldRead),false);
 state.finishRead(oldRead);assert(state.acceptRead(fresh));
});

test('审批核对读取失败必须reject，不能被当成已核对而允许重发',async()=>{
 const f=fixture(async()=>{throw new Error('核对网络中断');},'a');
 await assert.rejects(f.read(false,true),/核对网络中断/);
 assert.match(f.state.errors.at(-1),/核对网络中断/);
});

test('恢复连接后清除轮询错误，同时保留保存或提交失败的操作错误',async()=>{
 let calls=0;const f=fixture(async()=>{if(++calls===1)throw new Error('临时断连');return{id:'a',title:'会话',updatedAt:'now',runs:[]};},'a');
 f.context.setError('上传失败，需要重新选择');await f.read();assert.equal(f.state.readError,'临时断连');
 await f.read();assert.equal(f.state.readError,'');assert.equal(f.state.error,'上传失败，需要重新选择');
});
