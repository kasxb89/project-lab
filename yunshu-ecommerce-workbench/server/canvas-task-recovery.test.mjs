import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { canvasTaskRecoveryState, recoverCanvasTask } from '../src/canvas-task-recovery.mjs';
import { runCanvasDag } from '../src/canvas-dag-scheduler.mjs';
import { executionOrder, nodeNeedsExecution, inputSignature, canvasTaskDeliverables, canvasEditorAssetIds } from '../shared/canvas-workflow.mjs';

function fixture(task){const calls=[];return {calls,api:{task:async id=>{calls.push(['GET',id]);return {...task,id};},resume:async(id,allow)=>{calls.push(['resume',id,allow]);return {...task,id,status:'queued'};}}};}
test('画布恢复：明确原ID只恢复原任务，纯查询不批准新模型请求',async()=>{
 const f=fixture({status:'failed',recovery:{available:true,requiresNewSubmissions:false}}),result=await recoverCanvasTask({taskId:'original'},{api:f.api});
 assert.equal(result.id,'original');assert.deepEqual(f.calls,[['GET','original'],['resume','original',false]]);
});
test('画布恢复：补齐步骤必须单独批准，未知提交即使显式重新生成也不能重POST',async()=>{
 const f=fixture({status:'failed',recovery:{available:true,requiresNewSubmissions:true}});
 await assert.rejects(recoverCanvasTask({taskId:'partial'},{api:f.api}),/批准补齐/);assert.deepEqual(f.calls,[['GET','partial']]);
 const resumed=await recoverCanvasTask({taskId:'partial'},{api:f.api,allowNewSubmissions:true});assert.equal(resumed.id,'partial');assert.deepEqual(f.calls.at(-1),['resume','partial',true]);
 for(const newTask of [false,true]){const unknown=fixture({status:'failed',recovery:{available:false,code:'AMBIGUOUS_UPSTREAM_SUBMISSION'}});await assert.rejects(recoverCanvasTask({taskId:'unknown'},{api:unknown.api,newTask}),/未知/);assert.deepEqual(unknown.calls,[['GET','unknown']]);}
 const drifted=fixture({status:'failed',checkpoint:{pending:{'video:0':true}},recovery:{available:false,code:'MODEL_MAPPING_CHANGED'}});
 await assert.rejects(recoverCanvasTask({taskId:'unknown-before-config-change'},{api:drifted.api,newTask:true}));assert.deepEqual(drifted.calls,[['GET','unknown-before-config-change']],'配置漂移不能隐藏尚未确认的POST标记');
});
test('画布恢复：签名改变拒绑旧结果，无恢复数据仅显式新任务可放行',async()=>{
 for(const task of [{status:'succeeded'},{status:'failed',recovery:{available:true,requiresNewSubmissions:false}}]){const f=fixture(task);await assert.rejects(recoverCanvasTask({taskId:'old'},{api:f.api,inputChanged:true}),/输入已改变/);assert.equal(await recoverCanvasTask({taskId:'old'},{api:f.api,inputChanged:true,newTask:true}),null);assert(f.calls.every(call=>call[0]==='GET'));}
 const f=fixture({status:'cancelled',recovery:{available:false,code:'NO_SUBMISSION_RECORD'}});await assert.rejects(recoverCanvasTask({taskId:'old'},{api:f.api}),/没有可恢复/);assert.equal(await recoverCanvasTask({taskId:'old'},{api:f.api,newTask:true}),null);
 assert.equal(await recoverCanvasTask({}, {api:{task:()=>assert.fail('空白节点不查询任务')}}),null);
});

const source=await readFile(new URL('../src/CanvasWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CanvasWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const workspace=ast.statements.find(item=>ts.isFunctionDeclaration(item)&&item.name?.text==='CanvasWorkspace');
const declaration=name=>workspace.body.statements.flatMap(item=>ts.isVariableStatement(item)?[...item.declarationList.declarations]:[]).find(item=>item.name.getText(ast)===name);
const compile=(text,context)=>new Function(...Object.keys(context),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return {submitNode,runWorkflow};')(...Object.values(context));

test('实际Canvas整流：成功节点输出回填复用，失败已提交节点同ID恢复，生成POST始终0',async()=>{
 const nodes=['success','recover'].map(id=>({id,type:'image',title:id,prompt:'原始已批准指令',text:'',assetIds:[],dependencies:[],settings:{modelId:'now-unavailable'},taskId:id,pending:false}));
 const records={success:{id:'success',status:'succeeded',outputs:[{id:'out-success',mime:'image/png'}]},recover:{id:'recover',status:'failed',outputs:[],recovery:{available:true,requiresNewSubmissions:false}}};
 const calls=[],recordRef={current:{id:'canvas',data:{nodes}}},assetsRef={current:[]},appliedTasks={current:new Set()},nodeSubmissions={current:new Set()},workflowStop={current:false};
 let resultPromise;
 const applyTask=task=>{const node=recordRef.current.data.nodes.find(node=>node.taskId===task.id);node.outputIds=task.outputs.map(asset=>asset.id);node.pending=false;assetsRef.current.push(...task.outputs);};
 const canvasSelection={id:'canvas'};const context={canvasSelection,canvasMounted:{current:true},canvasState:{current:{isCurrent:entry=>entry===canvasSelection}},workflowExecution:{current:null},runCanvasDag,canvasTaskDeliverables,nodes,multi:[],recordRef,assetsRef,appliedTasks,nodeSubmissions,workflowStop,processingOperations:new Set(),executionOrder,nodeNeedsExecution,inputSignature,canvasTaskRecoveryState,recoverCanvasTask,
  workspaceApi:{task:async id=>{calls.push(['GET',id]);return records[id];},resume:async(id,allow)=>{calls.push(['resume',id,allow]);return records[id]={...records[id],status:'succeeded',outputs:[{id:'out-'+id,mime:'image/png'}]};},generate:()=>assert.fail('已提交工作流不可新建模型任务')},
  setTasks:()=>{},update:patch=>Object.assign(recordRef.current.data,patch),setNotice:()=>{},saveNow:async()=>{},applyTask,setWorkflowRunning:()=>{},run:(_label,action)=>{resultPromise=action();},
  // Recovery must return before catalog/model/input validation for new requests.
  canvasGenerationKind:()=>assert.fail('原任务查询不受当前不可用目录阻断'),nodeInputs:()=>assert.fail('原任务已提交，不能重编新请求')};
 const compiled=compile(['submitNode','runWorkflow'].map(name=>'const '+declaration(name).getText(ast)).join(';'),context);
 compiled.runWorkflow();await resultPromise;
 assert.deepEqual(calls,[['GET','success'],['GET','recover'],['resume','recover',false]]);
 assert.deepEqual(recordRef.current.data.nodes.map(node=>node.outputIds),[['out-success'],['out-recover']]);
 assert.deepEqual(recordRef.current.data.nodes.map(node=>node.taskId),['success','recover']);
 compiled.runWorkflow();await resultPromise;assert.equal(calls.length,3,'第二次整流跳过已成功且可用的产物');
});

test('实际Canvas：同节点并发点击只核对一次原任务，未知ID不走生成',async()=>{
 let finish;const waiting=new Promise(resolve=>finish=resolve),calls=[];
 const node={id:'node',taskId:'original',assetIds:[],dependencies:[],settings:{}},context={recordRef:{current:{id:'canvas',data:{nodes:[node]}}},assetsRef:{current:[]},nodeSubmissions:{current:new Set()},processingOperations:new Set(),recoverCanvasTask,canvasTaskRecoveryState,inputSignature,workspaceApi:{task:async()=>{calls.push('GET');await waiting;return {id:'original',status:'failed',recovery:{code:'AMBIGUOUS_UPSTREAM_SUBMISSION'}};},generate:()=>assert.fail('不明提交禁止生成') }};
 const compiled=compile('const '+declaration('submitNode').getText(ast)+';const runWorkflow=undefined',context);
 const first=compiled.submitNode(node);await assert.rejects(compiled.submitNode(node),/正在核对/);finish();await assert.rejects(first,/未知/);assert.deepEqual(calls,['GET']);assert.equal(context.nodeSubmissions.current.size,0);
});

test('实际Canvas：已有本地处理结果仍能重新打开剪辑配置，不被原任务恢复拦截',async()=>{
 const node={id:'edit-node',operation:'editor',taskId:'old-local',assetIds:['video'],dependencies:[],settings:{}},opened=[];
 const context={recordRef:{current:{id:'canvas',updatedAt:'version',data:{nodes:[node]}}},assetsRef:{current:[{id:'video',mime:'video/mp4'}]},nodeSubmissions:{current:new Set()},processingOperations:new Set(['editor']),canvasEditorAssetIds,canvasGenerationKind:()=>undefined,nodeInputs:()=>({assetIds:['video']}),saveNow:async()=>{},openCanvasEditor:async value=>opened.push(value),recoverCanvasTask:()=>assert.fail('打开配置不需要恢复原本地任务')};
 const compiled=compile('const '+declaration('submitNode').getText(ast)+';const runWorkflow=undefined',context);
 assert.equal(await compiled.submitNode(node),null);assert.deepEqual(opened,[node]);
});
