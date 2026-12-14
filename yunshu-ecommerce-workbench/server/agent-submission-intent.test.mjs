import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {acceptedAgentSubmission,agentSubmissionBody,agentSubmissionIdentity,createAgentSubmissionState,readAgentSubmissionIntent} from '../src/agent-submission-intent.mjs';
import {createAgentSessionState,agentSessionPath} from '../src/agent-session-state.mjs';
import {validateAgentPreferences} from '../shared/agent-preferences.mjs';
import {resolveAgentMediaIntent} from '../shared/agent-media-intent.mjs';
import {agentSubmissionTestContext,agentSubmissionTestResponse} from './agent-submission-test-fixture.mjs';

const memory=()=>{const values=new Map();return {values,getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};};
const request=()=>({prompt:'受控图片与视频工作流',assetIds:['owned-b','owned-a'],roleIds:[],approvalMode:'request',approvalScope:'tools',preferences:{video:{modelIds:['ycapi-minimax-h3'],providerParams:{mode:'text-to-video',resolution:'2k',duration:'15',count:1},targetDuration:240}}});
const source=await readFile(new URL('../src/AgentCloudWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('AgentCloudWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AgentCloudWorkspace');
const declarations=component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(name,context)=>{const entries=Object.entries(context).filter(([key])=>key!==name);return new Function(...entries.map(([key])=>key),ts.transpileModule('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+name)(...entries.map(([,value])=>value));};
function fixture({storage=memory(),selected='',respond}={}){
  const context=agentSubmissionTestContext({storage}),guard=createAgentSessionState();guard.select(selected);
  const state={prompt:'保留实际输入',attachments:['owned-image'],error:'',busy:false,session:null,urls:[]},calls=[];
  Object.assign(context,{sessionState:{current:guard},currentId:{current:selected},mounted:{current:true},submitting:{current:false},busy:false,locked:false,loading:false,prompt:state.prompt,attachments:state.attachments,roleAssetIds:{},preferences:{},approval:'request',assets:[],titleRevision:{current:0},endpoint:'/api/agent/sessions',post:body=>({method:'POST',body:JSON.stringify(body)}),validateAgentPreferences,resolveAgentMediaIntent,agentSessionPath,protectTitle:value=>value,errorText:error=>error.message,
    setBusy:value=>{state.busy=value;context.busy=value;},setError:value=>state.error=value,setApprovalMenu(){},setAddMenu(){},summaries:async()=>{},
    setPrompt:value=>{state.prompt=value;context.prompt=value;},setAttachments:value=>{state.attachments=value;context.attachments=value;},setRoleAssetIds:value=>context.roleAssetIds=value,onNavigate:value=>state.urls.push(value),
    adopt:value=>{state.session=value;if(context.currentId.current!==value.id)guard.select(value.id);context.currentId.current=value.id;},
    workspaceRequest:async(path,options={})=>{const call={path,method:options.method||'GET',body:options.body?JSON.parse(options.body):undefined};calls.push(call);return respond?respond(call,context):agentSubmissionTestResponse({id:selected||'created-session'},call.body,selected?'message':'create');},
  });
  context.acceptRecoveredSubmission=(...args)=>compile('acceptRecoveredSubmission',context)(...args);
  return {context,state,calls,storage,send:()=>compile('send',context)(),check:()=>compile('checkSubmission',context)(),retry:()=>compile('retrySubmission',context)()};
}
function queryResult(intent,{archived=false}={}){
  const body=agentSubmissionBody(intent),session=agentSubmissionTestResponse({id:intent.sessionId||'created-session'},body,intent.sessionId?'message':'create');
  return {...session.request,sessionId:session.id,clientSource:'web',archived,session};
}

test('owner-scoped receipt freezes ordered references and parameters before POST; refresh keeps it without expiry or inference',()=>{
  const storage=memory(),a=createAgentSubmissionState({storage,clientSource:'web',key:'workspace.alice.pending'}),b=createAgentSubmissionState({storage,clientSource:'web',key:'workspace.bob.pending'}),body=request(),intent=a.begin({request:body});
  body.assetIds.reverse();body.preferences.video.providerParams.resolution='480p';
  assert.deepEqual(a.current().request.assetIds,['owned-b','owned-a']);assert.equal(a.current().request.preferences.video.providerParams.resolution,'2k');assert.equal(b.current(),null);
  a.unknown(intent.id);const refreshed=createAgentSubmissionState({storage,clientSource:'web',key:'workspace.alice.pending',now:()=>Date.now()+365*86400000});
  assert.equal(refreshed.current().id,intent.id);assert.equal(refreshed.current().status,'unknown');assert.throws(()=>refreshed.begin({request:request()}),/不能重复发送/);
  assert.throws(()=>refreshed.clear(crypto.randomUUID()),/已改变/);assert.equal(refreshed.current().id,intent.id);
  const retried=refreshed.retry(intent.id);assert.equal(retried.id,intent.id);assert.deepEqual(agentSubmissionBody(retried),agentSubmissionBody(intent));
});

test('only authenticated status supplies owner/source; explicit unknown stays unknown and each owner/source reads its own receipt',()=>{
  const storage=memory(),states=[];
  for(const ownerId of ['alice','bob'])for(const clientSource of ['web','miniapp','unknown']){
    const identity=agentSubmissionIdentity({workspaceOwnerId:ownerId,clientSource},'workspace.'+ownerId+'.agentCloud.pendingSubmission');
    const state=createAgentSubmissionState({storage,...identity});assert.equal(state.current(),null);const intent=state.begin({request:request()});assert.equal(intent.clientSource,clientSource);states.push({state,id:intent.id});
  }
  assert.equal(new Set(states.map(item=>item.id)).size,6);for(const {state,id}of states)assert.equal(state.current().id,id);
  for(const status of [{workspaceOwnerId:'alice'},{workspaceOwnerId:'alice',clientSource:'forged'},{workspaceOwnerId:'bob',clientSource:'web'},{workspaceOwnerId:'alice',ownerId:'bob',clientSource:'web'},{clientSource:'web'}])assert.throws(()=>agentSubmissionIdentity(status,'workspace.alice.agentCloud.pendingSubmission'),/尚未核实/);
  assert.equal(agentSubmissionIdentity({ownerId:'alice',clientSource:'web'},'workspace.alice.agentCloud.pendingSubmission').clientSource,'web');
  assert.throws(()=>createAgentSubmissionState({storage,key:'missing-source'}),/配置无效/);
});

test('actual identity effect GETs status, rejects missing source and ignores late identity after unmount without reading another owner receipt',async()=>{
  const effect=component.body.statements.find(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='useEffect'&&node.expression.arguments[1]?.getText(ast)==='[submissionIdentityAttempt]').expression.arguments[0];
  const load=async(status,{late=false}={})=>{
    let resolve;const reads=[],calls=[],state={guard:'unchanged',recovery:null,key:null},pending=new Promise(done=>resolve=done),storage=memory();
    const context={workspaceRequest:async path=>{calls.push(path);return pending;},workspaceStorageKey:()=> 'workspace.alice.agentCloud.pendingSubmission',agentSubmissionIdentity,createAgentSubmissionState,localStorage:{...storage,getItem:key=>{reads.push(key);return storage.getItem(key);}},setSubmissionGuard:value=>state.guard=value,setSubmissionStorageKey:value=>state.key=value,setSubmissionRecovery:value=>state.recovery=value,errorText:error=>error.message};
    const entries=Object.entries(context),callback=new Function(...entries.map(([key])=>key),ts.transpileModule('const effect='+effect.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+';return effect')(...entries.map(([,value])=>value)),cleanup=callback();
    if(late)cleanup();resolve(status);await new Promise(done=>setImmediate(done));if(!late)cleanup();return {state,reads,calls};
  };
  const valid=await load({workspaceOwnerId:'alice',clientSource:'unknown'});assert.deepEqual(valid.calls,['/api/auth/status']);assert.equal(valid.state.key,'workspace.alice.agentCloud.pendingSubmission.unknown');assert.deepEqual(valid.reads,[valid.state.key]);assert.equal(valid.state.recovery.error,'');
  const absent=await load({workspaceOwnerId:'alice'});assert.equal(absent.state.guard,null);assert.match(absent.state.recovery.error,/尚未核实/);assert.deepEqual(absent.reads,[]);
  const late=await load({workspaceOwnerId:'alice',clientSource:'web'},{late:true});assert.equal(late.state.guard,null);assert.equal(late.state.key,null);assert.deepEqual(late.reads,[]);
});

test('bad receipts, unsafe fields and storage failure cannot be silently discarded or sent',async()=>{
  for(const raw of ['{bad',JSON.stringify({version:1}),JSON.stringify({version:2,id:'../escape'})])assert.throws(()=>readAgentSubmissionIntent(raw),/无法读取/);
  const storage=memory(),state=createAgentSubmissionState({storage,clientSource:'web',key:'receipt'});
  assert.throws(()=>state.begin({request:{...request(),apiKey:'must-not-store'}}),/无效/);assert.equal(storage.getItem('receipt'),null);
  const f=fixture({storage:{getItem:()=>null,setItem(){throw new Error('storage unavailable');},removeItem(){}}});await f.send();assert.equal(f.calls.length,0);assert.match(f.state.error,/storage unavailable/);
});

test('actual create/messages send: ambiguous response persists the exact ID and prevents another ordinary POST after refresh',async()=>{
  for(const selected of ['', 'existing-session']){
    const f=fixture({selected,respond:async()=>{throw new Error('controlled connection loss after acceptance');}});await f.send();await f.send();
    assert.equal(f.calls.length,1);assert.match(f.calls[0].body.clientRequestId,/^[a-f0-9-]{36}$/);assert.equal(f.context.submissionGuard.current().status,'unknown');
    assert.equal(f.state.prompt,'保留实际输入');assert.deepEqual(f.state.attachments,['owned-image']);
    const restored=fixture({storage:f.storage,selected});await restored.send();assert.equal(restored.calls.length,0);
  }
});

test('HTTP 408/499 timeouts retain acceptance uncertainty: ordinary sends stay blocked, GET 404 stays locked, and explicit retry uses the frozen ID/body',async()=>{
  for(const status of [408,499]){
    const f=fixture({respond:async()=>{throw Object.assign(new Error('controlled request timeout'),{status});}});await f.send();const intent=f.context.submissionGuard.current(),original=f.calls[0].body;
    assert.equal(intent.status,'unknown');assert.match(f.state.error,/记录已保留/);await f.send();assert.equal(f.calls.length,1);
    f.context.workspaceRequest=async(path,options={})=>{f.calls.push({path,method:options.method||'GET'});throw Object.assign(new Error('not found'),{status:404});};await f.check();assert.equal(f.context.submissionGuard.current().id,intent.id);await f.send();assert.equal(f.calls.filter(call=>call.method==='POST').length,1);
    f.context.prompt='编辑后的下一项';f.context.attachments=['other-owned-image'];f.context.workspaceRequest=async(path,options)=>{const body=JSON.parse(options.body);f.calls.push({path,method:options.method,body});return agentSubmissionTestResponse({id:'accepted-original'},body);};
    await f.retry();assert.deepEqual(f.calls.at(-1).body,original);assert.equal(f.context.submissionGuard.current(),null,f.state.error);assert.equal(f.context.prompt,'编辑后的下一项');assert.deepEqual(f.context.attachments,['other-owned-image']);
  }
});

test('exact request-ID GET restores the accepted session without POST; 404 never unlocks or matches by prompt/time',async()=>{
  let accepted;const f=fixture({respond:async call=>{if(call.method==='POST')throw new Error('lost response');return accepted;}});await f.send();const intent=f.context.submissionGuard.current();accepted=queryResult(intent);
  f.context.workspaceRequest=async(path,options={})=>{f.calls.push({path,method:options.method||'GET'});throw Object.assign(new Error('not found'),{status:404});};await f.check();
  assert.equal(f.context.submissionGuard.current().id,intent.id);assert.match(f.state.error,/核对未完成/);assert.equal(f.calls.filter(call=>call.method==='POST').length,1);
  f.context.workspaceRequest=async(path,options={})=>{f.calls.push({path,method:options.method||'GET'});return accepted;};await f.check();
  assert.equal(f.calls.at(-1).path,'/api/agent/requests/'+intent.id);assert.equal(f.context.submissionGuard.current(),null,f.state.error);assert.equal(f.state.session.id,accepted.sessionId);assert.equal(f.state.prompt,'');assert.deepEqual(f.state.attachments,[]);
  assert.equal(f.calls.filter(call=>call.method==='POST').length,1);
});

test('explicit recovery reuses the same ID/body despite edits; a delayed original receipt does not overwrite another project draft',async()=>{
  const f=fixture({respond:async()=>{throw new Error('lost response');}});await f.send();const original=f.calls[0].body,intent=f.context.submissionGuard.current();
  f.context.prompt='另一项新创作';f.state.prompt=f.context.prompt;f.context.attachments=['other-image'];f.state.attachments=f.context.attachments;
  f.context.workspaceRequest=async(path,options)=>{const body=JSON.parse(options.body);f.calls.push({path,method:options.method,body});return agentSubmissionTestResponse({id:'accepted-original'},body);};
  await f.retry();assert.deepEqual(f.calls.at(-1).body,original);assert.equal(f.context.submissionGuard.current(),null,f.state.error);assert.equal(f.state.prompt,'另一项新创作');assert.deepEqual(f.state.attachments,['other-image']);
  assert.equal(f.state.session.id,'accepted-original');assert.equal(intent.id,original.clientRequestId);
});

test('foreign source/session/run/operation or malformed 2xx cannot resolve an intent; a conflict retains its original ID',async()=>{
  const state=createAgentSubmissionState({storage:memory(),clientSource:'web',key:'receipt'}),intent=state.begin({sessionId:'same-session',request:request()}),value=queryResult(intent);
  for(const change of [v=>v.clientSource='miniapp',v=>v.sessionId='other',v=>v.operation='create',v=>v.runId=crypto.randomUUID(),v=>v.acceptedApprovalMode='auto',v=>v.acceptedApprovalScope='all',v=>v.session.runs[0].approvalMode='auto',v=>v.session.runs[0].clientRequestId=crypto.randomUUID(),v=>v.session.runs[0].clientSource='miniapp',v=>v.session.runs[0].assetIds.reverse(),v=>v.session.runs[0].preferences.video.targetDuration=60]){
    const changed=structuredClone(value);change(changed);assert.throws(()=>acceptedAgentSubmission(intent,changed,{query:true}),/回执不匹配/);
  }
  const f=fixture({respond:async()=>{throw Object.assign(new Error('conflict'),{status:409,code:'AGENT_REQUEST_CONFLICT'});}});await f.send();assert(f.context.submissionGuard.current());await f.send();assert.equal(f.calls.length,1);
  const malformed=fixture({respond:async()=>({id:'created',runs:[]})});await malformed.send();assert.equal(malformed.context.submissionGuard.current().status,'unknown');
});

test('immutable acceptance approval binding permits only an original auto→request tightening; legacy GET without original approval stays locked until same-ID POST proof',async()=>{
  const guard=createAgentSubmissionState({storage:memory(),clientSource:'web',key:'auto-receipt'}),intent=guard.begin({request:{...request(),approvalMode:'auto'}}),value=queryResult(intent);
  value.session.runs[0].mode='live';value.session.runs[0].approvalMode='request';assert.equal(acceptedAgentSubmission(intent,value,{query:true}).runId,value.runId);
  for(const change of [v=>delete v.acceptedApprovalMode,v=>delete v.acceptedApprovalScope,v=>v.acceptedApprovalMode='request',v=>v.session.runs[0].approvalScope='all',v=>v.session.runs[0].mode='mock',v=>v.session.runs[0].preferences.video.targetDuration=120]){const changed=structuredClone(value);change(changed);assert.throws(()=>acceptedAgentSubmission(intent,changed,{query:true}),/回执不匹配/);}
  const postProof=structuredClone(value.session);postProof.request={clientRequestId:intent.id,runId:value.runId,operation:'create',acceptedApprovalMode:'auto',acceptedApprovalScope:'tools'};assert.equal(acceptedAgentSubmission(intent,postProof).runId,value.runId);
});

test('GET recovery and explicit same-ID retry invalidate an earlier polling read before adopting an accepted run in the same session',async()=>{
  for(const operation of ['check','retry']){
    const f=fixture({selected:'existing-session',respond:async()=>{throw new Error('original response lost');}});await f.send();const intent=f.context.submissionGuard.current();
    let resolveRead,resolveRecovery;const oldRead=new Promise(resolve=>resolveRead=resolve),recovery=new Promise(resolve=>resolveRecovery=resolve);const reads=[];
    Object.assign(f.context,{streamSnapshotVersion:{current:0},setSessionReadError(){},workspaceRequest:(path,options={})=>{reads.push({path,method:options.method||'GET',body:options.body?JSON.parse(options.body):undefined});return path==='/api/agent/sessions/existing-session'&&!options.method?oldRead:recovery;}});
    const pendingRead=compile('readCurrentSession',f.context)(),pendingRecovery=f[operation]();assert.equal(f.context.submitting.current,true);assert.equal(f.context.sessionState.current.beginRead(),null);
    const accepted=queryResult(intent);resolveRecovery(operation==='check'?accepted:accepted.session);await pendingRecovery;assert.equal(f.state.session.runs[0].clientRequestId,intent.id);const restored=f.state.session;
    resolveRead({id:'existing-session',runs:[]});await pendingRead;assert.equal(f.state.session,restored,'late old GET must not discard the accepted run');assert.equal(f.context.submissionGuard.current(),null);assert.equal(f.context.submitting.current,false);
    assert.equal(reads.filter(call=>call.method==='POST').length,operation==='retry'?1:0);if(operation==='retry')assert.deepEqual(reads.find(call=>call.method==='POST').body,agentSubmissionBody(intent));
  }
});

test('known first-attempt validation rejection permits correction; archived exact-ID recovery confirms acceptance without reviving an archived session',async()=>{
  const rejected=fixture({respond:async()=>{throw Object.assign(new Error('invalid asset'),{status:400});}});await rejected.send();assert.equal(rejected.context.submissionGuard.current(),null);assert.doesNotMatch(rejected.state.error,/记录已保留/);assert.equal(rejected.state.prompt,'保留实际输入');
  const f=fixture({respond:async()=>{throw new Error('lost response');}});await f.send();const intent=f.context.submissionGuard.current();f.context.workspaceRequest=async()=>queryResult(intent,{archived:true});await f.check();
  assert.equal(f.context.submissionGuard.current(),null,f.state.error);assert.equal(f.state.session,null);assert.deepEqual(f.state.urls,[]);assert.match(f.state.error,/已归档/);assert.equal(f.calls.length,1);
  const replay=fixture({respond:async()=>{throw new Error('lost response');}});await replay.send();replay.context.workspaceRequest=async(_path,options)=>{const result=agentSubmissionTestResponse({id:'archived-session'},JSON.parse(options.body));result.request.archived=true;return result;};await replay.retry();assert.equal(replay.context.submissionGuard.current(),null,replay.state.error);assert.equal(replay.state.session,null);assert.deepEqual(replay.state.urls,[]);assert.match(replay.state.error,/已归档/);
});
