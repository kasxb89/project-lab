import test from 'node:test';
import assert from 'node:assert/strict';
import {canvasDraftWriter,createCanvasSaveState} from '../src/canvas-save-state.mjs';
import {runCanvasDag} from '../src/canvas-dag-scheduler.mjs';
const storage=()=>{const values=new Map();return {values,getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};};
const record=(id='a',title='服务器',updatedAt='2026-10-21T00:00:00.000Z')=>({id,type:'canvas',title,data:{nodes:[{id:'node',text:title}],viewport:{x:0,y:0,zoom:1}},updatedAt,createdAt:updatedAt,archived:false});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function fixture(options={}){
 const store=options.storage||storage(),timers=new Map(),events=[],calls=[];let count=0,server=record();
 const state=createCanvasSaveState({scope:'workspace.owner.canvas',writerId:'tab-one',storage:store,later:fn=>{const id=++count;timers.set(id,fn);return id;},cancel:id=>timers.delete(id),onRecord:value=>events.push(['record',value?.id,value?.title]),onState:value=>events.push(['state',value]),save:async(id,body,settings)=>{calls.push({id,body:structuredClone(body),settings});server={...record(id,body.title),data:body.data,updatedAt:new Date(Date.parse(server.updatedAt)+1).toISOString()};return server;},read:async()=>server,...options});
 return {state,store,timers,events,calls,getServer:()=>server,open:(id='a')=>{const entry=state.open('/canvas/'+id,id);state.adopt(entry,record(id));return entry;}};
}
test('画布草稿：编辑立即同步落盘，650ms前刷新也可恢复',()=>{
 const f=fixture(),a=f.open();f.state.stage(a,{...a.record,title:'最后输入'});assert.equal(f.calls.length,0);assert.equal(f.timers.size,1);assert.equal(f.state.canLeaveWithoutLoss(a),true);
 const next=fixture({storage:f.store}),b=next.open();assert.equal(b.record.title,'最后输入');assert.equal(b.dirty,true);assert.equal(b.blocked,false);assert.equal(next.timers.size,1);
});
test('画布路由：A→B后迟到A读取及A旧编辑均不能覆盖B',()=>{
 const f=fixture(),a=f.state.open('/canvas/a','a'),read=f.state.beginRead(a),b=f.open('b');
 assert.equal(f.state.adopt(a,record('a','迟到A'),read),false);assert.equal(f.state.stage(a,record('a','旧回调')),false);assert.equal(f.state.current(),b);assert.equal(b.record.title,'服务器');
});
test('画布读取：同路由读取开始后新编辑使旧读取失效',()=>{
 const f=fixture(),a=f.open(),read=f.state.beginRead(a);f.state.stage(a,{...a.record,title:'新编辑'});assert.equal(f.state.adopt(a,record('a','旧GET'),read),false);assert.equal(a.record.title,'新编辑');
});
test('画布离页：已排队的A写入只保存A，完成后不替换B',async()=>{
 const waiting=deferred(),calls=[],f=fixture({save:async(id,body)=>{calls.push({id,body});await waiting.promise;return {...record(id,body.title),updatedAt:'2026-10-21T00:00:01.000Z'};}}),a=f.open();
 f.state.stage(a,{...a.record,title:'A最终修改'});const save=f.state.leave(a);const b=f.open('b');const before=f.events.length;waiting.resolve();await save;
 assert.equal(calls.length,1);assert.equal(calls[0].id,'a');assert.equal(calls[0].body.title,'A最终修改');assert.equal(f.state.current(),b);assert.equal(b.record.title,'服务器');assert.equal(f.events.length,before,'旧保存不发当前路由UI事件');assert.equal(a.dirty,false);
});
test('画布保存：在途保存不吞更新，后续写入使用上次成功版本',async()=>{
 const first=deferred(),calls=[];const f=fixture({save:async(id,body)=>{calls.push(structuredClone(body));if(calls.length===1)await first.promise;return {...record(id,body.title),updatedAt:'2026-10-21T00:00:0'+calls.length+'.000Z'};}}),a=f.open();
 f.state.stage(a,{...a.record,title:'第一版'});const one=f.state.flush(a);await Promise.resolve();await Promise.resolve();f.state.stage(a,{...a.record,title:'第二版'});const two=f.state.flush(a);first.resolve();await one;assert.equal(a.record.title,'第二版');await two;
 assert.deepEqual(calls.map(item=>item.title),['第一版','第二版']);assert.equal(calls[0].expectedUpdatedAt,'2026-10-21T00:00:00.000Z');assert.equal(calls[1].expectedUpdatedAt,'2026-10-21T00:00:01.000Z');assert.equal(a.dirty,false);assert.equal(a.record.title,'第二版');
});
test('画布离页与beforeunload重复触发只写一次，keepalive明确传递',async()=>{
 const f=fixture(),a=f.open();f.state.stage(a,{...a.record,title:'最后一字'});await Promise.all([f.state.leave(a,{keepalive:true}),f.state.leave(a,{keepalive:true})]);assert.equal(f.calls.length,1);assert.equal(f.calls[0].settings.keepalive,true);assert.equal(f.timers.size,0);assert.equal(f.store.values.size,0);
});
test('画布失败：网络失败保留草稿，刷新不回退服务器旧内容',async()=>{
 const f=fixture({save:async()=>{throw new TypeError('Failed to fetch');}}),a=f.open();f.state.stage(a,{...a.record,title:'离线修改'});await assert.rejects(f.state.leave(a),/fetch/);assert.equal(a.dirty,true);assert.equal(a.backedUp,true);
 const next=fixture({storage:f.store}),b=next.open();assert.equal(b.record.title,'离线修改');assert.equal(b.blocked,false);
});
test('画布响应丢失：刷新识别服务器实际已保存，不重复PATCH',async()=>{
 let actual=record();const f=fixture({save:async(id,body)=>{actual={...record(id,body.title),data:body.data,updatedAt:'2026-10-21T00:00:01.000Z'};throw new TypeError('response lost');},read:async()=>actual}),a=f.open();f.state.stage(a,{...a.record,title:'已经成功'});await assert.rejects(f.state.flush(a));
 const next=fixture({storage:f.store}),b=next.state.open('/canvas/a','a');next.state.adopt(b,actual);assert.equal(b.dirty,false);assert.equal(b.record.title,'已经成功');assert.equal(next.store.values.size,0);await next.state.flush(b);assert.equal(next.calls.length,0);
});
test('画布响应丢失后继续编辑：核对原内容并在新服务器版本追加新稿',async()=>{
 let actual=record(),writes=0;const f=fixture({save:async(id,body)=>{writes++;if(body.expectedUpdatedAt!==actual.updatedAt)throw Object.assign(new Error('version'),{code:'CANVAS_VERSION_CONFLICT'});actual={...record(id,body.title),data:body.data,updatedAt:'2026-10-21T00:00:0'+writes+'.000Z'};if(writes===1)throw new Error('lost');return actual;},read:async()=>actual}),a=f.open();
 f.state.stage(a,{...a.record,title:'已发稿'});await assert.rejects(f.state.flush(a));f.state.stage(a,{...a.record,title:'最后修订'});await f.state.flush(a);assert.equal(actual.title,'最后修订');assert.equal(writes,2);assert.equal(a.dirty,false);
});
test('画布冲突：其他页面服务器新稿不得被恢复草稿静默覆盖',async()=>{
 const f=fixture(),a=f.open();f.state.stage(a,{...a.record,title:'本地稿'});const next=fixture({storage:f.store}),b=next.state.open('/canvas/a','a');next.state.adopt(b,record('a','另一页改稿','2026-10-21T00:00:03.000Z'));
 assert.equal(b.blocked,true);assert.equal(b.record.title,'本地稿');await assert.rejects(next.state.flush(b),{code:'CANVAS_VERSION_CONFLICT'});assert.equal(next.calls.length,0);assert.equal(next.store.values.size,1);
});
test('画布CAS冲突后禁止自动重试，用户本地新编辑仍落盘',async()=>{
 const other=record('a','另一页','2026-10-21T00:00:04.000Z');let writes=0;const f=fixture({save:async()=>{writes++;throw Object.assign(new Error('conflict'),{code:'CANVAS_VERSION_CONFLICT'});},read:async()=>other}),a=f.open();f.state.stage(a,{...a.record,title:'我的稿'});await assert.rejects(f.state.flush(a),{code:'CANVAS_VERSION_CONFLICT'});assert.equal(a.blocked,true);
 f.state.stage(a,{...a.record,title:'我的稿保留'});assert.equal(f.timers.size,0);await assert.rejects(f.state.flush(a));assert.equal(writes,1);assert.equal(JSON.parse([...f.store.values.values()][0]).title,'我的稿保留');
});
test('画布备份：owner、record、tab全隔离，不能读另一工作区或标签的内容',()=>{
 const f=fixture(),a=f.open();f.state.stage(a,{...a.record,title:'私有稿'});
 for(const settings of [{scope:'workspace.other.canvas'},{writerId:'tab-two'}]){const next=fixture({storage:f.store,...settings}),b=next.open();assert.equal(b.record.title,'服务器');assert.equal(b.dirty,false);}
 const different=fixture({storage:f.store}),b=different.open('b');assert.equal(b.record.title,'服务器');assert.equal(b.dirty,false);
});
test('画布只读分享既不恢复私人备份，也不排队写入',async()=>{
 const f=fixture(),a=f.open();f.state.stage(a,{...a.record,title:'私有稿'});const shared=f.state.open('?share=token','',true);f.state.adopt(shared,record('a','分享稿'));assert.equal(shared.record.title,'分享稿');assert.equal(f.state.stage(shared,record('a','不允许')),false);await f.state.leave(shared);assert.equal(f.calls.length,0);assert.equal(f.store.values.size,1);
});
test('画布localStorage失败明确不可安全离页，成功保存后解除',async()=>{
 const f=fixture({storage:{getItem:()=>null,setItem:()=>{throw new Error('quota');},removeItem:()=>{}}}),a=f.open();f.state.stage(a,{...a.record,title:'大草稿'});assert.equal(f.state.canLeaveWithoutLoss(a),false);await f.state.flush(a);assert.equal(f.state.canLeaveWithoutLoss(a),true);
});
test('画布SPA重挂载等前一实例保存完成后才发起服务器读取',async()=>{
 const waiting=deferred(),first=fixture({save:async(id,body)=>{await waiting.promise;return {...record(id,body.title),updatedAt:'2026-10-21T00:00:03.000Z'};}}),a=first.open();first.state.stage(a,{...a.record,title:'旧组件最后编辑'});const save=first.state.leave(a),second=fixture({storage:first.store}),b=second.state.open('/canvas/a','a');let ready=false;const read=second.state.wait(b).then(()=>{ready=true;});await Promise.resolve();assert.equal(ready,false);waiting.resolve();await Promise.all([save,read]);assert.equal(ready,true);
});
test('画布writer在同tab刷新稳定，别的owner不共用writer键',()=>{
 const s=storage(),one=canvasDraftWriter(s,'workspace.one'),again=canvasDraftWriter(s,'workspace.one'),two=canvasDraftWriter(s,'workspace.two');assert.equal(one,again);assert.notEqual(one,two);
});

const {readFile}=await import('node:fs/promises'),{default:ts}=await import('typescript');
const {createCanvasQuoteQueue}=await import('../src/canvas-quote-queue.mjs');
const component=await readFile(new URL('../src/CanvasWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CanvasWorkspace.tsx',component,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const workspace=ast.statements.find(item=>ts.isFunctionDeclaration(item)&&item.name?.text==='CanvasWorkspace');
const declaration=name=>workspace.body.statements.flatMap(item=>ts.isVariableStatement(item)?[...item.declarationList.declarations]:[]).find(item=>item.name.getText(ast)===name);
const compile=(code,context,returned)=>new Function(...Object.keys(context),ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+returned)(...Object.values(context));
test('实际Canvas refresh：A晚到不能覆B素材、列表、provider或画布，B新编辑不被旧同页GET替换',async()=>{
 const f=fixture(),a=f.state.open('/canvas/a','a'),wa=deferred(),wb=deferred(),events=[];
 const refreshFor=(entry,id,waiting)=>compile('const '+declaration('refresh').getText(ast),{canvasState:{current:f.state},canvasSelection:entry,canvasMounted:{current:true},assetsRef:{current:[]},routeId:id,shareToken:null,
  workspaceApi:{records:async type=>type==='canvas'?waiting.promise:[],tasks:async()=>[]},api:{assets:async()=>[{id:'asset-'+id}],providers:async()=>({name:'provider-'+id})},workspaceRequest:async path=>path.includes('permissions')?{canReview:false}:[],
  adopt:(value,token)=>f.state.adopt(entry,value,token),...Object.fromEntries(['setRecords','setAssets','setTasks','setProvider','setPrompts','setRoles','setSystemTemplates','setCanReview'].map(name=>[name,value=>events.push([id,name,value])]))},'refresh');
 const ra=refreshFor(a,'a',wa)();await Promise.resolve();await Promise.resolve();const b=f.state.open('/canvas/b','b'),rb=refreshFor(b,'b',wb)();wb.resolve([record('b','B正常')]);await rb;wa.resolve([record('a','迟到A')]);await ra;
 assert.equal(b.record.title,'B正常');assert(events.every(item=>item[0]==='b'));
 const late=deferred(),sameRead=refreshFor(b,'b',late)();await Promise.resolve();f.state.stage(b,{...b.record,title:'B最后编辑'});late.resolve([record('b','旧B快照')]);await sameRead;assert.equal(b.record.title,'B最后编辑');
});
test('实际Canvas路由effect cleanup与刷新事件：保留旧画布ID并提交最后一字',async()=>{
 const f=fixture(),a=f.open();f.state.stage(a,{...a.record,title:'650ms前最后一字'});const listeners=new Map();
 const effectCall=workspace.body.statements.find(item=>ts.isExpressionStatement(item)&&ts.isCallExpression(item.expression)&&item.expression.expression.getText(ast)==='useEffect'&&item.expression.arguments[1]?.getText(ast)==='[routeKey]');
 assert(effectCall,'路由effect必须仍接线');const effect=compile('const effect='+effectCall.expression.arguments[0].getText(ast),{canvasState:{current:f.state},canvasSelection:a,canvasMounted:{current:true},refresh:async()=>{},window:{addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)},uploadIntent:{current:null},cancelAudioRecording:()=>{},drag:{current:null},chatResize:{current:null},workflowStop:{current:false},quoteQueue:{current:createCanvasQuoteQueue(()=>{})},...Object.fromEntries(['setRecord','setBusy','setError','setNotice','setMenu','setSaving','setSelected','setMulti','setRecordingNode'].map(name=>[name,()=>{}]))},'effect');
 const cleanup=effect();listeners.get('beforeunload')({preventDefault:()=>assert.fail('草稿已同步落盘，不应阻止用户离页')});listeners.get('pagehide')();const b=f.open('b');cleanup();await a.operation;
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].id,'a');assert.equal(f.calls[0].body.title,'650ms前最后一字');assert.equal(f.calls[0].settings.keepalive,true);assert.equal(b.record.title,'服务器');assert.equal(listeners.size,0);
});
test('画布刷新旧revision：首GET旧快照，核对确认旧pending后仍提交更晚的本地稿',async()=>{
 const s=storage(),base=record(),old=record('a','已在途第10版','2026-10-21T00:00:01.000Z'),newer=record('a','本地第11版');
 s.setItem('workspace.owner.canvas.canvas.draft.a.tab-one',JSON.stringify({version:1,scope:'workspace.owner.canvas',writerId:'tab-one',id:'a',token:'old',revision:11,baseUpdatedAt:base.updatedAt,title:newer.title,data:newer.data,pendingWrite:{title:old.title,data:old.data,revision:10}}));
 const reads=[],writes=[],f=fixture({storage:s,read:async()=>{reads.push('GET');return old;},save:async(id,body)=>{writes.push(body);return {...record(id,body.title,'2026-10-21T00:00:02.000Z'),data:body.data};}}),a=f.open();
 assert.equal(a.revision,11);await f.state.flush(a);assert.equal(writes.length,1);assert.equal(writes[0].title,'本地第11版');assert.equal(writes[0].expectedUpdatedAt,old.updatedAt);assert.equal(a.dirty,false);assert.equal(a.record.title,'本地第11版');await f.state.flush(a);assert.equal(writes.length,1);
});
test('画布刷新pendingWrite的无效revision不会改变当前保存计数',async()=>{
 for(const bad of [NaN,-1,1e30,'10',12]){const s=storage(),base=record();s.setItem('workspace.owner.canvas.canvas.draft.a.tab-one',JSON.stringify({version:1,scope:'workspace.owner.canvas',writerId:'tab-one',id:'a',token:'old',revision:11,baseUpdatedAt:base.updatedAt,title:'最新稿',data:{nodes:[]},pendingWrite:{title:'旧稿',data:{nodes:[]},revision:bad}}));const f=fixture({storage:s}),a=f.open();assert.equal(a.pendingWrite,null);await f.state.flush(a);assert.equal(f.calls.length,1);assert.equal(a.dirty,false);}
});

const saverCalls=[];const findSaver=node=>{if(ts.isCallExpression(node)&&node.expression.getText(ast)==='createCanvasSaveState')saverCalls.push(node);ts.forEachChild(node,findSaver);};findSaver(workspace);
const restoreCallback=saverCalls[0].arguments[0].properties.find(node=>node.name?.getText(ast)==='onRestore').initializer;
test('实际Canvas通知：切换画布先清旧通知，随后真实草稿恢复提示仍保留',()=>{
 const f=fixture(),b=f.open('b'),listeners=new Map();let notice='文本节点 已完成';const setNoticeState=value=>notice=value,canvasMounted={current:true},canvasState={current:f.state};
 const setNotice=compile('const '+declaration('setNotice').getText(ast),{canvasSelection:b,canvasMounted,canvasState,setNoticeState},'setNotice');
 const restore=compile('const restore='+restoreCallback.getText(ast),{canvasMounted,canvasState,setNoticeState},'restore');
 const effectCall=workspace.body.statements.find(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='useEffect'&&node.expression.arguments[1]?.getText(ast)==='[routeKey]');
 const seen=[],effect=compile('const effect='+effectCall.expression.arguments[0].getText(ast),{canvasSelection:b,canvasMounted,canvasState,setNotice,refresh:async()=>{seen.push(notice);restore(b);},window:{addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)},uploadIntent:{current:null},cancelAudioRecording:()=>{},drag:{current:null},chatResize:{current:null},workflowStop:{current:false},quoteQueue:{current:createCanvasQuoteQueue(()=>{})},...Object.fromEntries(['setRecord','setBusy','setError','setMenu','setSaving','setSelected','setMulti','setRecordingNode'].map(name=>[name,()=>{}]))},'effect');
 const cleanup=effect();assert.deepEqual(seen,[''],'在发起新画布refresh前清除旧完成通知');assert.equal(notice,'已恢复此浏览器未完成保存的画布草稿');cleanup();
});
test('实际Canvas异步工作流：A保存完成晚于切换B，不能把A完成通知弹到B',async()=>{
 const f=fixture(),a=f.open(),waiting=deferred(),canvasMounted={current:true},canvasState={current:f.state},notices=[];
 const setNotice=compile('const '+declaration('setNotice').getText(ast),{canvasSelection:a,canvasMounted,canvasState,setNoticeState:message=>notices.push(message)},'setNotice');let pending;
 const runWorkflow=compile('const '+declaration('runWorkflow').getText(ast),{canvasSelection:a,canvasMounted,canvasState,recordRef:{current:a.record},workflowExecution:{current:null},runCanvasDag,processingOperations:new Set(),run:(_label,action)=>pending=action(),executionOrder:()=>[],nodes:[],multi:[],workflowStop:{current:false},setWorkflowRunning:()=>{},saveNow:()=>waiting.promise,setNotice},'runWorkflow');
 runWorkflow();f.open('b');waiting.resolve();await assert.rejects(pending,/停止后续派发/);assert.deepEqual(notices,[]);
 const currentNotice=compile('const '+declaration('setNotice').getText(ast),{canvasSelection:f.state.current(),canvasMounted,canvasState,setNoticeState:message=>notices.push(message)},'setNotice');currentNotice('B自己的通知');assert.deepEqual(notices,['B自己的通知']);canvasMounted.current=false;currentNotice('卸载后的通知');assert.deepEqual(notices,['B自己的通知']);
});
test('实际Canvas草稿恢复回调：使用当前entry归属，旧entry不能覆盖新画布通知',()=>{
 const f=fixture(),a=f.open(),b=f.open('b'),notices=[],canvasMounted={current:true};
 const restore=compile('const restore='+restoreCallback.getText(ast),{canvasMounted,canvasState:{current:f.state},setNoticeState:message=>notices.push(message)},'restore');
 restore(a);assert.deepEqual(notices,[]);restore(b);assert.deepEqual(notices,['已恢复此浏览器未完成保存的画布草稿']);canvasMounted.current=false;restore(b);assert.equal(notices.length,1);
});
