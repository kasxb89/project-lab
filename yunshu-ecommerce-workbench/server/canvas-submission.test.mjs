import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {createCanvasSaveState} from '../src/canvas-save-state.mjs';
import {beginCanvasSubmission,bindCanvasSubmission,pendingCanvasSubmission} from '../src/canvas-submission.mjs';
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const clone=value=>structuredClone(value);
const node={id:'node-a',type:'image',title:'A图',prompt:'test',text:'',assetIds:[],dependencies:[],settings:{},pending:false};
const rec=(id='a')=>({id,type:'canvas',title:id,data:{nodes:[clone(node)],chatSessions:[{id:'chat-a',title:'新对话',messages:[]}]},archived:false,updatedAt:'2026-10-21T00:00:00.000Z'});
function fixture({storage,scope='owner.one'}={}){
 const map=new Map(),records=new Map([['a',rec()],['b',rec('b')]]),events=[],writes=[],timers=new Map();
 const store=storage||{getItem:key=>map.get(key)||null,setItem:(key,value)=>map.set(key,value),removeItem:key=>map.delete(key)};
 const saver=createCanvasSaveState({scope,writerId:'tab',storage:store,later:fn=>{const id=crypto.randomUUID();timers.set(id,fn);return id;},cancel:id=>timers.delete(id),read:async id=>clone(records.get(id)),save:async(id,body)=>{const old=records.get(id);if(body.expectedUpdatedAt!==old.updatedAt)throw Object.assign(new Error('conflict'),{code:'CANVAS_VERSION_CONFLICT'});const next={...old,title:body.title,data:clone(body.data),updatedAt:new Date(Date.parse(old.updatedAt)+1).toISOString()};records.set(id,next);writes.push({id,body:clone(body)});return clone(next);},onRecord:record=>events.push(record),onState:()=>{}});
 const open=(id='a')=>{const entry=saver.open('/canvas/'+id,id);saver.adopt(entry,clone(records.get(id)));return entry;};
 return {saver,records,map,store,events,writes,open,timers};
}
const source=await readFile(new URL('../src/CanvasWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CanvasWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),component=ast.statements.find(item=>ts.isFunctionDeclaration(item)&&item.name?.text==='CanvasWorkspace');
const declaration=name=>component.body.statements.flatMap(item=>ts.isVariableStatement(item)?[...item.declarationList.declarations]:[]).find(item=>item.name.getText(ast)===name);
const compile=(name,context)=>new Function(...Object.keys(context),ts.transpileModule('const '+declaration(name).getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+name)(...Object.values(context));
const operation=(kind='node')=>({id:crypto.randomUUID(),canvasId:'a',kind,targetId:kind==='node'?'node-a':'chat-a',state:'pending',createdAt:new Date().toISOString(),inputSignature:'original-input',userText:'我的要求',assetIds:[]});

test('Canvas节点实际POST晚到：离A到B后仍持久绑定A，B/recordRef为空均不受影响',async()=>{
 for(const goB of [true,false]){
  const f=fixture(),a=f.open(),wait=deferred(),started=deferred();let posts=0;
  const submit=compile('submitCanvasNode',{canvasSelection:a,canvasState:{current:f.saver},canvasMounted:{current:true},inputSignature:()=> 'original-input',setTasks:()=>assert.fail('不能修改B任务UI'),setNotice:()=>assert.fail('不能弹A通知到B')});
  const result=submit(clone(node),async()=>{posts++;started.resolve();return wait.promise;},[node],[]);await started.promise;
  assert(pendingCanvasSubmission(f.records.get('a'),'node','node-a'));if(goB)f.open('b');else f.saver.open('/canvas','');wait.resolve({id:'task-A',status:'queued',outputs:[]});await result;
  assert.equal(posts,1);assert.equal(f.records.get('a').data.nodes[0].taskId,'task-A');assert.equal(f.records.get('b').data.nodes[0].taskId,undefined);assert.equal(f.saver.current().id,goB?'b':'');
 }
});
test('Canvas对话实际POST晚到：用户消息在POST前保存，任务ID只写回原chat',async()=>{
 const f=fixture(),a=f.open(),wait=deferred(),started=deferred();let running;
 const send=compile('sendChat',{run:(_label,fn)=>{running=fn();},chatPrompt:'把杯子拍好看',recordRef:{current:a.record},data:a.record.data,chatReferences:[],nodes:[node],assets:[],chatSkill:'视频脚本',chatDefaults:{视频脚本:'编导'},canvasSelection:a,canvasState:{current:f.saver},canvasMounted:{current:true},conversationMessages:()=>[],canvasRoleIds:()=>[],workspaceApi:{generate:async()=>{started.resolve();return wait.promise;}},setTasks:()=>assert.fail('旧会话不能改B列表'),setChatTaskId:()=>assert.fail('不能设置B聊天任务'),setChatPrompt:()=>assert.fail('不能清B输入框'),update:()=>assert.fail('本例已有会话，不应走旧update')});
 send();await started.promise;assert.equal(f.records.get('a').data.chatSessions[0].messages[0].text,'把杯子拍好看');f.open('b');wait.resolve({id:'chat-task-A',status:'queued',outputs:[]});await running;
 assert.equal(f.records.get('a').data.chatSessions[0].messages[0].taskId,'chat-task-A');assert.equal(f.records.get('b').data.chatSessions[0].messages.length,0);
});
test('模型POST响应未知：刷新保留pending operation，显式重新执行也不能再POST',async()=>{
 const f=fixture(),a=f.open(),op=operation();await f.saver.prepareSubmission(a,op);
 const next=fixture({storage:f.store});next.records.set('a',clone(f.records.get('a')));const restored=next.open();
 assert(pendingCanvasSubmission(restored.record,'node','node-a'));
 await assert.rejects(next.saver.prepareSubmission(restored,operation()),/不会重新提交收费/);
 assert.equal(next.writes.length,0);
});
test('收费任务receipt先落盘：绑定网络失败后刷新只恢复原task，不发模型POST',async()=>{
 const f=fixture(),a=f.open(),op=operation();await f.saver.prepareSubmission(a,op);
 const savedServer=clone(f.records.get('a'));f.records.delete('a');await assert.rejects(f.saver.finishSubmission(a,{operationId:op.id,task:{id:'original-task',status:'queued'}}));
 const next=fixture({storage:f.store});next.records.set('a',savedServer);const b=next.open();assert.equal(b.record.data.nodes[0].taskId,'original-task');await next.saver.flush(b);assert.equal(next.records.get('a').data.nodes[0].taskId,'original-task');assert.equal(next.writes.length,1);
});
test('POST晚到且A已经在另一页被改：仅合并taskId，保留服务器最新内容',async()=>{
 const f=fixture(),a=f.open(),op=operation();await f.saver.prepareSubmission(a,op);f.open('b');const changed=clone(f.records.get('a'));changed.title='另一页最新名称';changed.data.nodes[0].prompt='另一页新指令';changed.updatedAt='2026-10-21T00:00:05.000Z';f.records.set('a',changed);
 await f.saver.finishSubmission(a,{operationId:op.id,task:{id:'old-input-task',status:'queued'}});const final=f.records.get('a');assert.equal(final.title,'另一页最新名称');assert.equal(final.data.nodes[0].prompt,'另一页新指令');assert.equal(final.data.nodes[0].taskId,'old-input-task');assert.equal(final.data.nodes[0].taskInput,'original-input');assert.equal(f.saver.current().id,'b');
});
test('同一A请求期间继续编辑：task绑定合并到本地新稿，保存后新指令不丢',async()=>{
 const f=fixture(),a=f.open(),op=operation();await f.saver.prepareSubmission(a,op);f.saver.stage(a,{...a.record,data:{...a.record.data,nodes:a.record.data.nodes.map(node=>({...node,prompt:'新的要求'}))}});
 await f.saver.finishSubmission(a,{operationId:op.id,task:{id:'task-old-input',status:'queued'}});assert.equal(a.record.data.nodes[0].prompt,'新的要求');assert.equal(a.record.data.nodes[0].taskId,'task-old-input');await f.saver.flush(a);assert.equal(f.records.get('a').data.nodes[0].prompt,'新的要求');
});
test('已完成任务不会被旧queued receipt恢复成pending，且节点已删除时只保留操作历史',()=>{
 const op=operation(),draft=beginCanvasSubmission(rec(),op),once=bindCanvasSubmission(draft,{operationId:op.id,task:{id:'task',status:'queued'}});once.data.nodes[0].pending=false;
 assert.equal(bindCanvasSubmission(once,{operationId:op.id,task:{id:'task',status:'queued'}}),once);
 const deleted=clone(draft);deleted.data.nodes=[];const bound=bindCanvasSubmission(deleted,{operationId:op.id,task:{id:'task',status:'queued'}});assert.equal(bound.data.nodes.length,0);assert.equal(bound.data.submissions[op.id].taskId,'task');
});
test('POST前离页不发收费请求，原prepared标记安全转为rejected',async()=>{
 const f=fixture(),a=f.open(),wait=deferred(),original=f.saver.prepareSubmission;let posts=0;
 f.saver.prepareSubmission=async(...args)=>{const op=await original(...args);await wait.promise;return op;};
 const submit=compile('submitCanvasNode',{canvasSelection:a,canvasState:{current:f.saver},canvasMounted:{current:true},inputSignature:()=> 'original-input',setTasks:()=>{},setNotice:()=>{}});
 const result=submit(node,async()=>{posts++;return {id:'should-not',status:'queued'};},[node],[]);await new Promise(resolve=>setImmediate(resolve));f.open('b');wait.resolve();await assert.rejects(result,/尚未发送/);assert.equal(posts,0);assert.equal(pendingCanvasSubmission(f.records.get('a'),'node','node-a'),undefined);
});
test('后台绑定CAS在途期间编辑并排队保存，不得用旧pending快照清掉taskId',async()=>{
 const f=fixture(),a=f.open(),op=operation();await f.saver.prepareSubmission(a,op);
 // Hold just the binding PATCH; edits and an autosave are queued behind it.
 let finish;const held=new Promise(resolve=>finish=resolve),bound=deferred();let holding=true;
 // The fixture read/save boundary is represented by a held thenable record in
 // read: use a second real saver with an explicitly controlled save callback.
 const store=f.store,records=f.records;
 const saver=createCanvasSaveState({scope:'owner.one',writerId:'tab',storage:store,later:()=>0,cancel:()=>{},read:async id=>clone(records.get(id)),save:async(id,body)=>{if(body.data.submissions?.[op.id]?.taskId&&holding){holding=false;bound.resolve();await held;}const old=records.get(id);assert.equal(body.expectedUpdatedAt,old.updatedAt);const saved={...old,title:body.title,data:clone(body.data),updatedAt:new Date(Date.parse(old.updatedAt)+1).toISOString()};records.set(id,saved);return clone(saved);}});
 const entry=saver.open('/canvas/a','a');saver.adopt(entry,clone(records.get('a')));
 const binding=saver.finishSubmission(entry,{operationId:op.id,task:{id:'stable-task',status:'queued'}});await bound.promise;
 saver.stage(entry,{...entry.record,data:{...entry.record.data,nodes:entry.record.data.nodes.map(node=>({...node,prompt:'绑定期间的新修改'}))}});const autosave=saver.flush(entry);saver.open('/canvas/b','b');finish();await Promise.all([binding,autosave]);
 assert.equal(records.get('a').data.nodes[0].taskId,'stable-task');assert.equal(records.get('a').data.nodes[0].prompt,'绑定期间的新修改');assert.equal(records.get('a').data.submissions[op.id].state,'bound');
});
test('实际Canvas旧chat响应不清后输入的新草稿，也不清新chat的相同文本',async()=>{
 for(const switchChat of [false,true]){
  const f=fixture(),a=f.open(),wait=deferred(),started=deferred();let running,prompt='原发送内容',taskId='';
  const send=compile('sendChat',{run:(_label,fn)=>{running=fn();},chatPrompt:prompt,recordRef:{current:a.record},data:a.record.data,chatReferences:[],nodes:[node],assets:[],chatSkill:'视频脚本',chatDefaults:{视频脚本:'编导'},canvasSelection:a,canvasState:{current:f.saver},canvasMounted:{current:true},conversationMessages:()=>[],canvasRoleIds:()=>[],workspaceApi:{generate:async()=>{started.resolve();return wait.promise;}},setTasks:()=>{},setChatTaskId:value=>taskId=value,setChatPrompt:value=>{prompt=typeof value==='function'?value(prompt):value;},update:()=>assert.fail('会话已存在')});
  send();await started.promise;
  if(switchChat){f.saver.stage(a,{...a.record,data:{...a.record.data,activeChatId:'new-chat',chatSessions:[...a.record.data.chatSessions,{id:'new-chat',title:'新对话',messages:[]}]}});}else prompt='等待期间新写的内容';
  wait.resolve({id:'old-chat-task',status:'queued',outputs:[]});await running;
  assert.equal(prompt,switchChat?'原发送内容':'等待期间新写的内容');if(switchChat)assert.equal(taskId,'');
 }
});
