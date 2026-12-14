import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {agentSessionEventsPath,consumeAgentSessionEvents,watchAgentSessionEvents} from '../src/agent-session-events.mjs';
import {agentSessionPath,createAgentSessionState} from '../src/agent-session-state.mjs';
import {partialDirectorPlan} from '../src/director-stream.mjs';
import {directorReferenceLabels} from '../src/director-reference-labels.mjs';

const encode=value=>new TextEncoder().encode(value),turn=(partialText='你',status='running')=>({id:'run',prompt:'用户问题',status,mode:'live',approvalScope:'tools',steps:[{id:'reply',title:'回复',tool:'text',prompt:'真实回复',assetIds:[],dependsOn:[],task:{id:'task',tool:'chat',mode:'live',status,partialText,outputs:[]}}]});
const snapshot=(revision=1,partial='你',status='running',sessionId='session-a')=>({sessionId,revision,session:{id:sessionId,title:'会话',updatedAt:'2026-10-27T10:00:00.000Z',runs:[turn(partial,status)]}});
const frame=value=>'event: snapshot\ndata: '+JSON.stringify(value)+'\n\n';
const bodyOf=chunks=>new ReadableStream({start(controller){for(const chunk of chunks)controller.enqueue(typeof chunk==='string'?encode(chunk):chunk);controller.close();}});
const response=chunks=>new Response(bodyOf(chunks),{headers:{'Content-Type':'text/event-stream; charset=utf-8'}});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};

test('SSE consumes real UTF8 byte chunks, CRLF boundaries, comments and multiline data without fabricating characters',async()=>{
  const value=snapshot(1,'你好，真实增量。'),pretty=JSON.stringify(value,null,2),wire=': ping\r\n\r\nevent: ignored\r\ndata: harmless\r\n\r\nevent: snapshot\r\n'+pretty.split('\n').map(line=>'data: '+line+'\r\n').join('')+'\r\n';
  const bytes=encode(wire),received=[];await consumeAgentSessionEvents({body:bodyOf([...bytes].map(byte=>new Uint8Array([byte]))),sessionId:'session-a',onSnapshot:value=>received.push(value)});
  assert.equal(received.length,1);assert.equal(received[0].session.runs[0].steps[0].task.partialText,'你好，真实增量。');assert.deepEqual(received[0],value);
});

test('non-increasing revision, wrong session and malformed public snapshots do not enter state; truncated data is not fabricated into a complete event',async()=>{
  for(const value of [{...snapshot(),revision:0},{...snapshot(),revision:1.5},{...snapshot(),sessionId:'session-b'},{...snapshot(),session:{id:'session-a',runs:[null]}},{...snapshot(),session:{id:'session-a',runs:[{steps:[{task:{outputs:null}}]}]}}])await assert.rejects(consumeAgentSessionEvents({body:bodyOf([frame(value)]),sessionId:'session-a',onSnapshot:()=>assert.fail('invalid snapshot accepted')}));
  const received=[];await assert.rejects(consumeAgentSessionEvents({body:bodyOf([frame(snapshot(2)),frame(snapshot(1,'older'))]),sessionId:'session-a',onSnapshot:value=>received.push(value)}));assert.deepEqual(received.map(value=>value.revision),[2]);
  await consumeAgentSessionEvents({body:bodyOf([frame(snapshot()).trimEnd()]),sessionId:'session-a',onSnapshot:()=>assert.fail('incomplete frame accepted')});
  await assert.rejects(consumeAgentSessionEvents({body:bodyOf([new Uint8Array([0xc3,0x28])]),sessionId:'session-a',onSnapshot:()=>assert.fail('invalid UTF8 accepted')}));
});

test('frame limit counts actual UTF8/CRLF bytes and total reader byte cap closes the stream without unbounded memory',async()=>{
  const wire=frame(snapshot(1,'中文')).replaceAll('\n','\r\n'),bytes=encode(wire);let accepted=0;
  await consumeAgentSessionEvents({body:bodyOf([bytes]),sessionId:'session-a',maxFrameBytes:bytes.length,onSnapshot:()=>accepted++});assert.equal(accepted,1);
  await assert.rejects(consumeAgentSessionEvents({body:bodyOf([bytes]),sessionId:'session-a',maxFrameBytes:bytes.length-1,onSnapshot:()=>assert.fail('oversize frame accepted')}));
  let cancelled=0;const body=new ReadableStream({start(controller){controller.enqueue(bytes);},cancel(){cancelled++;}});
  assert.equal(await consumeAgentSessionEvents({body,sessionId:'session-a',maxStreamBytes:bytes.length-1,onSnapshot:()=>assert.fail('over-budget reader accepted')}),'limit');assert.equal(cancelled,1);
});

test('aborting a selected reader cancels only its response body, never a task or model request',async()=>{
  const controller=new AbortController();let cancelled=0;
  const reading=consumeAgentSessionEvents({body:new ReadableStream({cancel(){cancelled++;}}),sessionId:'session-a',signal:controller.signal,onSnapshot:()=>assert.fail('late event accepted')});
  controller.abort();await assert.rejects(reading,error=>error.name==='AbortError');assert.equal(cancelled,1);
});

test('reconnection resets per-reader server revision and every transport request is read-only GET',async()=>{
  const controller=new AbortController(),calls=[],received=[];
  await watchAgentSessionEvents({sessionId:'session-a',signal:controller.signal,reconnectMs:0,waitImpl:async()=>{},fetchImpl:async(path,options)=>{calls.push({path,options});return response([frame(snapshot(calls.length===1?8:1,calls.length===1?'第一段':'新连接当前正文'))]);},onSnapshot:value=>{received.push(value);if(received.length===2)controller.abort();}});
  assert.deepEqual(received.map(value=>value.revision),[8,1]);assert.equal(calls.length,2);
  for(const {path,options}of calls){assert.equal(path,'/api/agent/sessions/session-a/events');assert.equal(options.method,'GET');assert.equal(options.headers.Accept,'text/event-stream');assert.equal(options.cache,'no-store');assert.equal(options.redirect,'error');assert.equal(options.signal,controller.signal);assert.equal(options.body,undefined);}
});

test('unsupported/auth routes safely fall back to polling; error events are not exposed as raw provider messages',async()=>{
  for(const status of [401,403,404,405]){let gets=0,disconnects=0;await watchAgentSessionEvents({sessionId:'session-a',fetchImpl:async()=>{gets++;return new Response('unavailable',{status});},onSnapshot:()=>assert.fail('error response accepted'),onDisconnect:()=>disconnects++,waitImpl:()=>assert.fail('terminal error retried')});assert.equal(gets,1);assert.equal(disconnects,1);}
  let gets=0;await watchAgentSessionEvents({sessionId:'session-a',fetchImpl:async()=>{gets++;return Response.json({session:snapshot().session});},onSnapshot:()=>assert.fail('JSON treated as SSE'),waitImpl:()=>assert.fail('unsupported protocol retried')});assert.equal(gets,1);
  const controller=new AbortController(),errors=[];await watchAgentSessionEvents({sessionId:'session-a',signal:controller.signal,fetchImpl:async()=>response(['event: error\ndata: {"code":"FAILED","error":"private-provider-secret"}\n\n']),onSnapshot:()=>assert.fail('error displayed as assistant'),onDisconnect:error=>{errors.push(String(error));controller.abort();}});assert.equal(errors.length,1);assert.doesNotMatch(errors[0],/private-provider-secret/);
});

test('actual workspaceFetch subscription keeps verified owner header and same-origin cookie semantics',async()=>{
  const workspace=await import('../src/workspace-client.mjs?agent-sse-auth-test');workspace.initializeWorkspaceClient('controlled-owner');
  const original=globalThis.fetch,controller=new AbortController(),calls=[];
  try{globalThis.fetch=async(path,options)=>{calls.push({path,options});return response([frame(snapshot())]);};
    await watchAgentSessionEvents({sessionId:'session-a',fetchImpl:workspace.workspaceFetch,signal:controller.signal,onSnapshot:()=>controller.abort()});
  }finally{globalThis.fetch=original;}
  assert.equal(calls.length,1);assert.equal(calls[0].options.headers.get('X-Workspace-Owner'),'controlled-owner');assert.equal(calls[0].options.credentials,'same-origin');assert.equal(calls[0].options.method,'GET');assert.equal(calls[0].options.headers.get('Accept'),'text/event-stream');
  for(const id of ['../private','session/a','', '%2Fapi'])assert.throws(()=>agentSessionEventsPath(id));
});

const source=await readFile(new URL('../src/AgentCloudWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('AgentCloudWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AgentCloudWorkspace'),declarations=component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(code,context,result)=>new Function(...Object.keys(context),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result)(...Object.values(context));
const declaration=(name,context)=>compile('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast),context,name);
const effect=component.body.statements.find(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='useEffect'&&node.expression.arguments[0]?.getText(ast).includes('watchAgentSessionEvents')).expression.arguments[0];
function effectFixture(){
  const state=createAgentSessionState();state.select('session-a');const received=[],subscriptions=[],errors=[],context={id:'session-a',sessionState:{current:state},currentId:{current:'session-a'},mounted:{current:true},submitting:{current:false},AbortController,workspaceFetch:()=>assert.fail('subscription dependency must be injected'),streamSnapshotVersion:{current:0},sessionView:{current:null},titleChanges:{current:new Map()},titleRevision:{current:0},protectTitle:(value,revision)=>({...value,checkedTitleRevision:revision}),adopt:value=>{received.push(value);context.sessionView.current=value;},setSessionReadError:value=>errors.push(value),readCurrentSession:async()=>{context.gets++;},gets:0,watchAgentSessionEvents:options=>{subscriptions.push(options);return new Promise(resolve=>options.signal.addEventListener('abort',resolve,{once:true}));}};
  const start=()=>compile('const effect='+effect.getText(ast),context,'effect')();return {state,context,received,subscriptions,errors,start};
}

test('actual subscription effect aborts on cleanup and ignores old readers after a→b→a, mutations or unmount',()=>{
  const f=effectFixture(),cleanup=f.start(),first=f.subscriptions[0];assert.equal(first.fetchImpl,f.context.workspaceFetch);first.onSnapshot(snapshot(1,'真正第一段'));assert.equal(f.received.length,1);assert.equal(f.context.streamSnapshotVersion.current,1);
  f.context.submitting.current=true;first.onSnapshot(snapshot(2,'mutating'));assert.equal(f.received.length,1);f.context.submitting.current=false;
  f.state.select('session-b');f.state.select('session-a');first.onSnapshot(snapshot(3,'stale same id'));assert.equal(f.received.length,1);cleanup();assert.equal(first.signal.aborted,true);
  const close=f.start(),second=f.subscriptions[1];second.onSnapshot(snapshot(1,'新reader'));assert.equal(f.received.at(-1).runs[0].steps[0].task.partialText,'新reader');
  f.context.mounted.current=false;second.onSnapshot(snapshot(2,'unmounted'));assert.equal(f.received.length,2);close();
});

test('actual select handler changes the real effect dependencies for same-ID clicks and batched a→b→a, resubscribing without removing epoch isolation',async()=>{
  const f=effectFixture();Object.assign(f.context,{subscriptionEpoch:0,setSubscriptionEpoch:value=>f.context.subscriptionEpoch=value,agentSessionPath,cancelRename(){},setHistoryMenu(){},setPicker(){},setAddMenu(){},setApprovalMenu(){},setCopied(){},setLoading(){},setError(){},setSession(){},setId:value=>f.context.id=value,onNavigate(){}});
  const dependencySource=effect.parent.arguments[1].getText(ast),select=declaration('select',f.context);let previous,cleanup;
  const commit=()=>{const deps=compile('const deps='+dependencySource,f.context,'deps');if(!previous||deps.some((value,index)=>!Object.is(value,previous[index]))){cleanup?.();cleanup=f.start();previous=deps;}};
  commit();const initial=f.subscriptions[0];await select('session-a');commit();assert.equal(f.subscriptions.length,2,'same id must reconnect because its selection epoch changed');assert.equal(initial.signal.aborted,true);
  const same=f.subscriptions[1];same.onSnapshot(snapshot(1,'同会话重开后仍实时'));assert.match(f.received.at(-1).runs[0].steps[0].task.partialText,/同会话/);
  await Promise.all([select('session-b'),select('session-a')]);commit();assert.equal(f.subscriptions.length,3,'a batched switch returning to the original id still needs a fresh reader');assert.equal(same.signal.aborted,true);same.onSnapshot(snapshot(2,'过期回复'));assert.equal(f.received.length,1);
  f.subscriptions[2].onSnapshot(snapshot(1,'最新selection增量'));assert.equal(f.received.at(-1).runs[0].steps[0].task.partialText,'最新selection增量');cleanup();
});

test('stream snapshots reject older session state, protect a just-renamed title, and disconnects only call the existing GET path',async()=>{
  const f=effectFixture(),cleanup=f.start(),stream=f.subscriptions[0];
  f.context.sessionView.current={...snapshot().session,updatedAt:'2026-10-27T10:00:02.000Z'};stream.onSnapshot(snapshot());assert.equal(f.received.length,0);
  f.context.sessionView.current=null;f.context.titleChanges.current.set('session-a',{revision:2,title:'new',updatedAt:'2026-10-27T10:00:01.000Z'});f.context.titleRevision.current=2;stream.onSnapshot(snapshot());assert.equal(f.received[0].checkedTitleRevision,1);
  stream.onDisconnect(new Error('closed'));await Promise.resolve();assert.equal(f.context.gets,1);cleanup();stream.onDisconnect(null);assert.equal(f.context.gets,1);
});

test('an older polling GET cannot replace a newer partial snapshot or its error state',async()=>{
  const pending=deferred(),state=createAgentSessionState();state.select('session-a');const received=[],errors=[],context={sessionState:{current:state},titleRevision:{current:0},streamSnapshotVersion:{current:0},mounted:{current:true},endpoint:'/api/agent/sessions',workspaceRequest:()=>pending.promise,adopt:value=>received.push(value),protectTitle:value=>value,setSessionReadError:value=>errors.push(value),errorText:error=>error.message};
  const read=declaration('readCurrentSession',context)();context.streamSnapshotVersion.current++;pending.resolve(snapshot(1,'old').session);await read;assert.deepEqual(received,[]);assert.deepEqual(errors,[]);
  context.workspaceRequest=async()=>snapshot(2,'current').session;await declaration('readCurrentSession',context)();assert.equal(received[0].runs[0].steps[0].task.partialText,'current');
});

const messageSource=await readFile(new URL('../src/AgentMessage.tsx',import.meta.url),'utf8'),messageExports={};
new Function('React','require','exports',ts.transpileModule(messageSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText)(React,id=>id==='react'?React:{},messageExports);
const AgentMessage=messageExports.default,icon=()=>null;
const directorSource=await readFile(new URL('../src/DirectorComposer.tsx',import.meta.url),'utf8'),directorExports={};
new Function('React','require','exports',ts.transpileModule(directorSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText)(React,id=>id==='react'?React:id==='./director-stream.mjs'?{partialDirectorPlan}:id==='./director-reference-labels.mjs'?{directorReferenceLabels}:{},directorExports);
const renderPartial=run=>declaration('renderToolsRun',{React,AgentMessage,DirectorStreamingScript:directorExports.DirectorStreamingScript,assets:[],rejectedAgentTool:()=>false,statusNames:{running:'正在执行',failed:'执行中断',cancelled:'已停止'},Wrench:icon,LoaderCircle:icon,runElapsed:()=>null,busy:false,latest:run,locked:true,loading:false,AgentToolApproval:icon,ResultMedia:icon,setPreviewAsset(){},copyButton:()=>React.createElement('button',{'aria-label':'复制最终回复'},'复制回复')})(run,false,false,0);

test('real byte chunks render real partial Markdown before EOF, then switch to the final server text without a typewriter',async()=>{
  let controller;const first=deferred(),second=deferred();let rendered='',events=0;
  const body=new ReadableStream({start(value){controller=value;}}),reading=consumeAgentSessionEvents({body,sessionId:'session-a',onSnapshot:value=>{rendered=renderToStaticMarkup(renderPartial(value.session.runs[0]));events++;if(events===1)first.resolve();if(events===2)second.resolve();}});
  controller.enqueue(encode(frame(snapshot(1,'第一段 **真实正文**'))));await first.promise;assert.match(rendered,/第一段/);assert.match(rendered,/<strong>真实正文<\/strong>/);assert.match(rendered,/正在回复/);assert.doesNotMatch(rendered,/复制最终回复/);
  controller.enqueue(encode(frame(snapshot(2,'第一段 **真实正文**，接续输出。'))));await second.promise;assert.match(rendered,/接续输出/);
  const completed=snapshot(3,'旧partial','succeeded');completed.session.runs[0].steps[0].task.text='最终校验后的完整回复';controller.enqueue(encode(frame(completed)));controller.close();await reading;
  assert.match(rendered,/最终校验后的完整回复/);assert.doesNotMatch(rendered,/旧partial|正在回复/);assert.match(rendered,/复制最终回复/);assert.equal(events,3);
});

test('partial display excludes planner/director/mock content and labels failed or cancelled text as incomplete',()=>{
  for(const mutate of [run=>{run.steps[0].tool='director';},run=>{run.steps[0].task.mode='mock';},run=>{run.planner=run.steps[0].task;run.steps=[];}]){const run=turn('secret planner JSON');mutate(run);assert.doesNotMatch(renderToStaticMarkup(renderPartial(run)),/secret planner JSON/);}
  for(const status of ['failed','cancelled']){const run=turn('已收到但不完整的真实内容',status),html=renderToStaticMarkup(renderPartial(run));assert.match(html,/已收到但不完整/);assert.match(html,/回复未完成/);assert.doesNotMatch(html,/复制最终回复/);}
});

test('Agent同样逐段显示确认为director工具的结构化导演稿，未完成不能应用或复制',()=>{
 const run=turn('{"title":"空房间探访","summary":"仅展示真实房间","scenes":[{"start":0,"end":10,"title":"进入房间","description":"展示房间与床位');
 run.steps[0].tool='director';run.steps[0].task.tool='director';
 const html=renderToStaticMarkup(renderPartial(run));assert.match(html,/空房间探访/);assert.match(html,/展示房间与床位/);assert.match(html,/正在编写导演稿/);assert.doesNotMatch(html,/&quot;scenes&quot;|复制最终回复|应用脚本/);
});
