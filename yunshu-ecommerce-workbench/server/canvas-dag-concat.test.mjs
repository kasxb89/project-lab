import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setImmediate as tick,setTimeout as delay} from 'node:timers/promises';
import ts from 'typescript';
import {runCanvasDag} from '../src/canvas-dag-scheduler.mjs';
import {canvasConcatInput,canvasEditorAssetIds,canvasTaskDeliverables,canvasTaskInput,canvasGenerationKind,canvasStoryModel,executionOrder,nodeNeedsExecution,nodeInputs,inputSignature,initializeCanvasNodeModel,parseStoryShots,selectCanvasModel,resultNodeType} from '../shared/canvas-workflow.mjs';
import {videoModelMaxTargetDuration} from '../shared/video-duration-limits.mjs';
import {modelPromptOptional} from '../shared/model-parameter-settings.mjs';
import {canvasEditorImport} from '../src/processing-canvas-import.mjs';
import {createCanvasSaveState} from '../src/canvas-save-state.mjs';
import {recoverCanvasTask} from '../src/canvas-task-recovery.mjs';
import {createApp} from './app.mjs';
import {findFfmpeg} from './providers/media-files.mjs';
import {createCanvasQuoteQueue} from '../src/canvas-quote-queue.mjs';
import {buildQuoteDisplayContext} from '../src/quote-display-context.mjs';
import {validCreativeQuote,creativeQuoteNeedsConfirmation} from '../src/account-api.ts';
const spawn=promisify(execFile),clone=value=>structuredClone(value),id=()=>crypto.randomUUID();
async function until(check){for(let i=0;i<1500;i++){if(check())return;await delay(1);}assert.fail('等待画布受控执行超时');}
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return{promise,resolve};};
const asset=(name='clip',patch={})=>({id:id(),name,mime:'video/mp4',kind:'reference',duration:15,width:64,height:64,size:1000,url:'/api/file',...patch});
const node=(name,patch={})=>({id:name,type:'video',title:name,prompt:'生成受控镜头',text:'',x:0,y:0,assetIds:[],dependencies:[],settings:{modelId:'minimax-h3',ratio:'9:16',resolution:'480p',duration:15,audio:true},...patch});
const h3={id:'minimax-h3',name:'H3',kind:'video',protocol:'metaso-h3',executionMode:'live',capabilities:{ratios:['9:16','16:9','1:1'],resolutions:['480p'],durations:Array.from({length:237},(_,i)=>i+4),maxImages:9,maxVideos:3,maxAudio:3,maxReferenceDuration:15}};
const imageModel={id:'toapis-image',name:'Image',kind:'image',executionMode:'live',capabilities:{ratios:['1:1','9:16'],resolutions:['1k'],durations:[],maxImages:14,maxVideos:0,maxAudio:0}};
const source=await readFile(new URL('../src/CanvasWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CanvasWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),component=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='CanvasWorkspace');
const declarations=component.body.statements.flatMap(n=>ts.isVariableStatement(n)?[...n.declarationList.declarations]:[]);
const compile=(names,context)=>new Function(...Object.keys(context),ts.transpileModule(names.map(name=>'const '+declarations.find(n=>n.name.getText(ast)===name).getText(ast)).join(';')+';return {'+names.join(',')+'};',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText)(...Object.values(context));
function workspace(t,inputNodes,{hold=true,initialAssets=[],failFirst=false,quote,imageDescriptor=imageModel}={}){
 let server={id:id(),type:'canvas',title:'受控画布',updatedAt:'v0',data:{nodes:clone(inputNodes),chatSessions:[]}},revision=0,recordRef={current:null},assetsRef={current:clone(initialAssets)},values=new Map(),posts=[],tasks=new Map(),completed=new Set(),errors=[],notices=[],calls=[],pending;
 const canvasMounted={current:true},state=createCanvasSaveState({scope:'test',writerId:id(),storage:{getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)},
  read:async()=>clone(server),save:async(_id,body)=>{assert.equal(body.expectedUpdatedAt,server.updatedAt,'并行绑定仍须遵守CAS');server={...server,title:body.title,data:clone(body.data),updatedAt:'v'+(++revision)};return clone(server);},onRecord:value=>{recordRef.current=value;},delay:10000});
 const selection=state.open(server.id,server.id);state.adopt(selection,clone(server));t.after(()=>state.leave(selection).catch(()=>{}));
 const quoteReviews=[],quoteQueue={current:createCanvasQuoteQueue(reviews=>quoteReviews.splice(0,quoteReviews.length,...reviews))};
 const freeQuote={enabled:false,chargeable:false,credits:0,availableCredits:0,sufficientBalance:true,components:[],fingerprint:'a'.repeat(64)};
 const context={recordRef,assetsRef,canvasSelection:selection,canvasState:{current:state},canvasMounted,nodes:inputNodes,multi:[],workflowStop:{current:false},nodeSubmissions:{current:new Set()},appliedTasks:{current:new Set()},processingOperations:new Set(['editor','quality','erase','face-privacy']),workflowExecution:{current:null},modelsRef:{current:{images:[imageDescriptor],videos:[h3]}},modelError:'',modelFor:n=>n.type==='image'?imageDescriptor:h3,
  quoteQueue,buildQuoteDisplayContext,provider:{mode:'live'},validCreativeQuote,creativeQuoteNeedsConfirmation,accountApi:{quote:async request=>clone(typeof quote==='function'?await quote(request):quote||freeQuote)},
  runCanvasDag,executionOrder,nodeNeedsExecution,nodeInputs,inputSignature,canvasGenerationKind,modelPromptOptional,canvasTaskInput,canvasTaskDeliverables,canvasEditorAssetIds,recoverCanvasTask,
  setTasks:()=>{},setAssets:()=>{},setError:message=>errors.push(message),setNotice:message=>notices.push(message),setChatTaskId:()=>{},setWorkflowRunning:()=>{},saveNow:()=>state.flush(selection),
  update:patch=>state.stage(selection,{...recordRef.current,data:{...recordRef.current.data,...patch}}),run:(_label,action)=>{pending=action();},setTimeout:(callback)=>setTimeout(callback,1),
  workspaceApi:{async generate(request){posts.push(clone(request));const taskId=id(),final=asset('成品',{id:id(),taskId,mime:request.tool==='image'?'image/png':'video/mp4',outputRole:'final',duration:request.tool==='image'?undefined:request.tool==='editor'?request.clips.reduce((sum,x)=>sum+x.end-x.start,0):request.settings.duration});
    const task={...clone(request),id:taskId,status:failFirst&&posts.length===1?'failed':hold&&request.tool!=='editor'?'running':'succeeded',mode:request.tool==='editor'?'local':'live',outputs:request.tool==='image'?[final]:[asset('中间片段',{taskId,outputRole:'segment'}),asset('末帧',{mime:'image/png',outputRole:'last-frame'}),final],metadata:{finalOutputId:final.id},error:failFirst&&posts.length===1?'受控上游失败':undefined};tasks.set(task.id,task);calls.push(['POST',task.id]);return clone(task);},async task(taskId){const task=tasks.get(taskId);if(completed.has(taskId))task.status='succeeded';return clone(task);},async cancel(){assert.fail('停止调度不能伪装成远端取消');},async resume(taskId){calls.push(['resume',taskId]);return clone(tasks.get(taskId));}}
 };
 const handlers=compile(['confirmCanvasQuote','cancelQuotes','submitNode','submitCanvasNode','applyTask','runWorkflow'],context);
 return{context,handlers,posts,tasks,completed,errors,notices,recordRef,assetsRef,selection,state,calls,quoteQueue,quoteReviews,get server(){return server;},get pending(){return pending;},start(){handlers.runWorkflow();return pending;}};
}

test('真实节点提交等待可见报价确认；拒绝或切换画布都不发送未确认请求',async t=>{
 const quote={enabled:false,chargeable:false,credits:0,availableCredits:0,sufficientBalance:true,components:[],fingerprint:'b'.repeat(64),requiresConfirmation:true,pricing:{currency:'CNY',totalRmb:.3,reservedRmb:.3,estimated:false,outputCount:1,policyVersion:'fixture-v1'}};
 for(const action of ['approve','reject','route']){
  const n=node('quoted-'+action),f=workspace(t,[n],{hold:false,quote}),running=f.start();await until(()=>f.quoteReviews.length===1);assert.equal(f.posts.length,0,'未批准前不得提交');
  if(action==='reject')f.handlers.cancelQuotes();else{if(action==='route'){const other=f.state.open('other','other');f.state.adopt(other,{id:'other',title:'其他画布',updatedAt:'new',data:{nodes:[]}});}f.quoteQueue.current.approve(f.quoteReviews[0].id);}
  if(action==='approve'){await running;assert.equal(f.posts.length,1);assert.equal(f.posts[0].quoteFingerprint,quote.fingerprint);}else{await assert.rejects(running,/取消|切换|停止/);assert.equal(f.posts.length,0);}
 }
});

test('音频节点复用逐项报价确认，携带角色配音指纹并保持原CAS绑定',async t=>{
 const n=node('speech',{type:'audio',prompt:'确认配音内容',settings:{roleId:'role-1'}}),f=workspace(t,[n],{hold:false}),quote={enabled:true,chargeable:true,credits:1000,availableCredits:2000,sufficientBalance:true,components:[{unit:'task',quantity:1,unitPrice:1000,credits:1000}],fingerprint:'c'.repeat(64)};
 let quotes=0;f.context.workspaceApi.quoteRoleSpeech=async(roleId,input)=>{quotes++;assert.equal(roleId,'role-1');assert.deepEqual(input,{text:'确认配音内容',language:'Chinese'});return quote;};f.context.workspaceApi.roleSpeech=async(roleId,input)=>{f.posts.push({roleId,...input});return{id:'speech-task',tool:'speech',status:'queued',outputs:[]};};
 const pending=f.handlers.submitNode(n);await until(()=>f.quoteReviews.length===1);assert.equal(f.posts.length,0);assert.equal(f.quoteReviews[0].quote.credits,1000);f.quoteQueue.current.approve(f.quoteReviews[0].id);await pending;
 assert.equal(quotes,2);assert.deepEqual(f.posts,[{roleId:'role-1',text:'确认配音内容',language:'Chinese',quoteFingerprint:quote.fingerprint}]);assert.equal(f.server.data.nodes[0].taskId,'speech-task');assert.equal(Object.values(f.server.data.submissions)[0].state,'bound');
});

test('音频报价失败或取消零POST，提交402按原逻辑拒绝，未知提交仍只查不重发',async t=>{
 for(const scenario of ['quote503','cancel','402','unknown']){
  const n=node('speech-'+scenario,{type:'audio',prompt:'测试配音',settings:{roleId:'role-1'}}),f=workspace(t,[n],{hold:false});const quote={enabled:true,chargeable:true,credits:1000,availableCredits:2000,sufficientBalance:true,components:[],fingerprint:'d'.repeat(64)};
  f.context.workspaceApi.quoteRoleSpeech=async()=>{if(scenario==='quote503')throw Object.assign(new Error('配音未配置价格'),{status:503});return quote;};f.context.workspaceApi.roleSpeech=async()=>{f.posts.push('speech');throw scenario==='402'?Object.assign(new Error('余额不足'),{status:402}):new TypeError('response lost');};
  const pending=f.handlers.submitNode(n),rejected=assert.rejects(pending,/价格|取消|余额不足|response lost/);if(scenario!=='quote503'){await until(()=>f.quoteReviews.length===1);if(scenario==='cancel')f.handlers.cancelQuotes();else f.quoteQueue.current.approve(f.quoteReviews[0].id);}await rejected;
  assert.equal(f.posts.length,['402','unknown'].includes(scenario)?1:0);if(scenario==='402')assert.equal(Object.values(f.server.data.submissions)[0].state,'rejected');if(scenario==='unknown'){assert.equal(Object.values(f.server.data.submissions)[0].state,'pending');await assert.rejects(f.handlers.submitNode(f.recordRef.current.data.nodes[0]),/未确认/);assert.equal(f.posts.length,1);}
 }
});

test('允许无提示词的生成模型在画布执行，参考素材与原生参数保持不变',async t=>{
 const source=asset('图片',{mime:'image/png',kind:'product',width:1024,height:1024}),descriptor={...imageModel,capabilities:{...imageModel.capabilities,promptOptional:true}},n=node('optional',{type:'image',prompt:'',assetIds:[source.id],settings:{modelId:descriptor.id,ratio:'1:1',resolution:'1k',duration:5,audio:true}}),f=workspace(t,[n],{hold:false,initialAssets:[source],imageDescriptor:descriptor});
 const result=await f.handlers.submitNode(n);assert.equal(result.status,'succeeded');assert.equal(f.posts.length,1);assert.equal(f.posts[0].prompt,'');assert.deepEqual(f.posts[0].assetIds,[source.id]);
});

test('DAG最多16个就绪节点并行，等待所有依赖真正成功再执行拼接，CAS完整绑定且重复执行零新POST',async t=>{
 const roots=Array.from({length:16},(_,i)=>node('shot'+i)),concat=node('concat',{operation:'concat',prompt:'',dependencies:roots.map(n=>n.id),settings:{ratio:'original',resolution:'original',audio:true}}),f=workspace(t,[...roots,concat]);const running=f.start();await until(()=>f.posts.length===16);assert.equal(f.posts.some(p=>p.tool==='editor'),false);
 const sourceTasks=[...f.tasks.values()];for(const task of sourceTasks.slice(0,15))f.completed.add(task.id);await delay(15);assert.equal(f.posts.length,16,'最后上游未成功时不得拼接');f.completed.add(sourceTasks[15].id);await running;
 assert.equal(f.posts.length,17);const request=f.posts.at(-1);assert.equal(request.tool,'editor');assert.equal(request.clips.length,16);assert.equal(request.clips.reduce((sum,c)=>sum+c.end-c.start,0),240);assert.deepEqual(request.clips.map(c=>c.id),sourceTasks.map(task=>task.metadata.finalOutputId));
 assert.equal(Object.values(f.server.data.submissions).length,17);assert(Object.values(f.server.data.submissions).every(item=>item.state==='bound'&&item.taskId));assert(f.recordRef.current.data.nodes.every(n=>n.outputIds?.length===1&&!n.pending));
 await f.start();assert.equal(f.posts.length,17,'已完成成品重开只复用，不再调用模型');
});

test('失败停止新派发和依赖，已绑定的同批任务保留原ID，不调用cancel',async t=>{
 const f=workspace(t,Array.from({length:20},(_,i)=>node('n'+i)),{failFirst:true});await assert.rejects(f.start(),/受控上游失败/);assert(f.posts.length<=16);assert(f.posts.length>0);assert(f.recordRef.current.data.nodes.filter(n=>n.taskId).every(n=>f.tasks.has(n.taskId)));assert(!f.posts.slice(16).length);
});

test('停止或切画布只停止调度，未提交节点不POST；旧任务回执不能改变另一画布',async t=>{
 for(const mode of ['stop','route']){const f=workspace(t,Array.from({length:17},(_,i)=>node('n'+i)));const pending=f.start();await until(()=>f.posts.length===16);if(mode==='stop')f.context.workflowStop.current=true;else{const next=f.state.open('other','other');f.state.adopt(next,{id:'other',title:'其他画布',updatedAt:'new',data:{nodes:[]}});}await assert.rejects(pending,/停止后续派发/);assert.equal(f.posts.length,16);if(mode==='route')assert.equal(f.recordRef.current.id,'other');}
});

test('真实提交处理器：持久化准备后若调度停止，明确标记未提交，不能新建任务',async t=>{
 const n=node('guard'),f=workspace(t,[n]);let checked=0;await assert.rejects(f.handlers.submitCanvasNode(n,()=>assert.fail('禁止新POST'),[n],[],()=>{checked++;throw new Error('前序失败');}),/前序失败/);assert.equal(checked,1);assert.equal(Object.values(f.server.data.submissions)[0].state,'rejected');assert.equal(f.posts.length,0);
});

test('图片→视频→拼接：依赖只收到实际图片/视频成品；中间片段、末帧不回填为节点输出',async t=>{
 const picture=node('picture',{type:'image',settings:{modelId:imageModel.id,ratio:'1:1',resolution:'1k',duration:5,audio:true}}),video=node('video',{dependencies:['picture']}),concat=node('join',{operation:'concat',prompt:'',dependencies:['video'],settings:{ratio:'original',resolution:'original',audio:false}}),f=workspace(t,[picture,video,concat],{hold:false});await f.start();
 assert.deepEqual(f.posts.map(p=>p.tool),['image','video','editor']);const imageTask=[...f.tasks.values()][0],videoTask=[...f.tasks.values()][1];assert.deepEqual(f.posts[1].assetIds,[imageTask.outputs[0].id]);assert.deepEqual(f.posts[2].clips.map(c=>c.id),[videoTask.metadata.finalOutputId]);assert.equal(f.posts[2].settings.audio,false);assert.equal(f.recordRef.current.data.nodes[1].outputIds[0],videoTask.metadata.finalOutputId);
});

test('成品选择依据真实final ID/角色而非数组顺序；损坏final引用或仅末帧不伪装成视频',()=>{
 const segment=asset('片段',{outputRole:'segment'}),final=asset('成品',{outputRole:'final'}),frame=asset('末帧',{mime:'image/png',outputRole:'last-frame'});assert.deepEqual(canvasTaskDeliverables({tool:'video',outputs:[segment,frame,final],metadata:{finalOutputId:final.id}}),[final]);assert.deepEqual(canvasTaskDeliverables({tool:'video',outputs:[segment,frame],metadata:{finalOutputId:final.id}}),[]);assert.deepEqual(canvasTaskDeliverables({tool:'video',outputs:[frame]}),[]);assert.deepEqual(canvasTaskDeliverables({outputs:[segment,final]}),[final]);
});

test('有序拼接保留同素材重复片段，自动上限16/240、手动剪辑原30/300不收紧',()=>{
 const a=asset('a'),b=asset('b'),sources=[node('a',{assetIds:[a.id],prompt:''}),node('b',{assetIds:[b.id],prompt:''}),node('a-again',{assetIds:[a.id],prompt:''})],concat=node('join',{operation:'concat',dependencies:sources.map(n=>n.id),prompt:'',settings:{ratio:'original',resolution:'original',audio:true}}),request=canvasConcatInput(concat,[...sources,concat],[a,b]);assert.deepEqual(request.clips.map(c=>c.id),[a.id,b.id,a.id]);assert.deepEqual(request.assetIds,[a.id,b.id]);assert.deepEqual(canvasEditorAssetIds(concat,[...sources,concat],[a,b]),[a.id,b.id,a.id]);
 assert.throws(()=>canvasConcatInput({...concat,assetIds:Array(17).fill(a.id),dependencies:[]},[],[a]),/1–16/);assert.throws(()=>canvasConcatInput({...concat,assetIds:[a.id],dependencies:[]},[],[{...a,duration:241}]),/240/);assert.throws(()=>canvasConcatInput({...concat,assetIds:[a.id],dependencies:[]},[],[{...a,mime:'image/png'}]),/完整视频/);
 const imported=canvasEditorImport(new URLSearchParams({assetIds:JSON.stringify(Array(20).fill(a.id))}),[a]);assert.equal(imported.clips.length,20);assert.equal(new Set(imported.clips.map(c=>c.uid)).size,20);
});

test('手动剪辑全16段从URL有序导入，任一缺失/损坏参数显式拒绝，不悄悄导入首段',()=>{
 const assets=Array.from({length:16},(_,i)=>asset('c'+i)),ids=assets.map(a=>a.id).reverse(),imported=canvasEditorImport(new URLSearchParams({assetId:ids[0],assetIds:JSON.stringify(ids)}),assets);assert.deepEqual(imported.clips.map(c=>c.id),ids);assert.equal(imported.sourceId,ids[0]);assert.throws(()=>canvasEditorImport(new URLSearchParams({assetIds:JSON.stringify(ids)}),assets.slice(1)),/缺失/);assert.throws(()=>canvasEditorImport(new URLSearchParams({assetIds:'not-json'}),assets),/参数无效/);assert.equal(canvasEditorImport(new URLSearchParams(),assets),null);
});

test('H3画布目标240秒真实进入请求，其他模型目录及未知legacy不能越过60；创建长分镜明确选择已连接H3',()=>{
 const long=node('long',{settings:{modelId:h3.id,ratio:'9:16',resolution:'480p',duration:240,audio:false}});assert.equal(canvasTaskInput(long,[long],[],h3).settings.duration,240);assert.equal(canvasTaskInput(long,[long],[]).settings.duration,240);assert.throws(()=>canvasTaskInput({...long,settings:{...long.settings,modelId:'unknown'}},[],[]),/仅支持H3/);
 const other={...h3,id:'other',protocol:'ark-videos',capabilities:{...h3.capabilities,durations:[4,15,60]}};assert.throws(()=>canvasTaskInput({...long,settings:{...long.settings,modelId:other.id}},[long],[],other),/不支持/);
 const updates=[],errors=[],notices=[],insert=compile(['insertStory'],{modelsRef:{current:{images:[imageModel],videos:[other,h3]}},modelError:'',parseStoryShots,canvasStoryModel,recordRef:{current:{data:{nodes:[]}}},initializeCanvasNodeModel,defaultSettings:()=>({ratio:'9:16',resolution:'480p',duration:5,audio:true}),videoModelMaxTargetDuration,update:patch=>updates.push(patch),setMulti:()=>{},setSelected:()=>{},setNotice:text=>notices.push(text),setError:text=>errors.push(text)}).insertStory;
 insert(JSON.stringify({shots:[{start:0,end:240,description:'完整240秒镜头'}]}));assert.equal(errors.length,0);assert.equal(updates[0].nodes[0].settings.modelId,h3.id);assert.equal(updates[0].nodes[0].settings.duration,240);
});

test('真实HTTP+FFmpeg：画布有序蓝→红→蓝拼接，重复片段/混合静音保留并完整解码',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'canvas-concat-')),ffmpeg=await findFfmpeg(),app=await createApp({dataDir:directory,providerMode:'mock',providerConfig:{ffmpegPath:ffmpeg},fetchImpl:()=>assert.fail('不得调用外部模型')});const base='http://127.0.0.1:'+(await app.listen(0)).port;t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});});
 const files=[];for(const color of ['blue','red']){const path=join(directory,color+'.mp4');await spawn(ffmpeg,['-y','-v','error','-f','lavfi','-i',`color=${color}:s=64x64:r=30:d=0.4`,...(color==='red'?['-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=0.4']:[]),'-t','0.4','-c:v','libx264','-pix_fmt','yuv420p',...(color==='red'?['-c:a','aac']:['-an']),path]);const form=new FormData();form.append('kind','reference');form.append('metadata',JSON.stringify({duration:.4,width:64,height:64}));form.append('file',new Blob([await readFile(path)],{type:'video/mp4'}),color+'.mp4');const response=await fetch(base+'/api/assets',{method:'POST',body:form});const uploaded=await response.json();assert.equal(response.status,201,uploaded.error);files.push(uploaded);}
 const sources=[node('blue',{assetIds:[files[0].id],prompt:''}),node('red',{assetIds:[files[1].id],prompt:''}),node('blue2',{assetIds:[files[0].id],prompt:''})],concat=node('join',{operation:'concat',dependencies:sources.map(n=>n.id),prompt:'',settings:{ratio:'original',resolution:'original',audio:true}}),request=canvasConcatInput(concat,[...sources,concat],files),created=await fetch(base+'/api/creative/jobs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)});let task=await created.json();assert.equal(created.status,202,task.error);
 for(let i=0;i<200&&['queued','running'].includes(task.status);i++){await delay(20);task=await fetch(base+'/api/creative/jobs/'+task.id).then(r=>r.json());}assert.equal(task.status,'succeeded',task.error);assert.equal(task.mode,'local');assert.equal(task.outputs.length,1);assert(Math.abs(task.outputs[0].duration-1.2)<.1);
 const result=join(directory,'verified.mp4');const response=await fetch(base+'/api/assets/'+task.outputs[0].id+'/file');assert.equal(response.status,200);await writeFile(result,new Uint8Array(await response.arrayBuffer()));await spawn(ffmpeg,['-v','error','-i',result,'-f','null','-']);
 for(const [at,color] of [[.1,'blue'],[.5,'red'],[.9,'blue']]){const bytes=(await spawn(ffmpeg,['-v','error','-ss',String(at),'-i',result,'-frames:v','1','-vf','scale=1:1','-f','rawvideo','-pix_fmt','rgb24','pipe:1'],{encoding:'buffer'})).stdout;assert(color==='blue'?bytes[2]>180&&bytes[0]<60:bytes[0]>180&&bytes[2]<60,at+':'+[...bytes]);}
});

test('DAG循环/缺失依赖在任何派发前拒绝，编辑中的上游不继续执行下游',async t=>{
 for(const nodes of [[{id:'a',dependencies:['b']},{id:'b',dependencies:['a']}],[{id:'a',dependencies:['missing']}]] )await assert.rejects(runCanvasDag({nodes,execute:()=>assert.fail('无效图不能派发')}));
 const roots=[node('first'),node('second')],join=node('join',{operation:'concat',dependencies:roots.map(n=>n.id),prompt:'',settings:{ratio:'original',resolution:'original',audio:true}}),f=workspace(t,[...roots,join]),running=f.start();await until(()=>f.posts.length===2);f.context.update({nodes:f.recordRef.current.data.nodes.map(n=>n.id==='first'?{...n,prompt:'执行中修改需求'}:n)});for(const task of f.tasks.values())f.completed.add(task.id);await assert.rejects(running,/输入已改变/);assert.equal(f.posts.length,2);assert.equal(f.posts.some(p=>p.tool==='editor'),false);
});

test('实际多选处理器按选择次序建拼接依赖，可先建未来16镜工作流；混合/超限选择不建节点',()=>{
 const nodes=[node('a',{x:10,y:20}),node('b',{x:50,y:70})],calls=[],errors=[],context={recordRef:{current:{data:{nodes}}},multi:['b','a'],defaultSettings:()=>({duration:5,audio:true}),addNode:(...args)=>calls.push(args),setNotice:()=>{},setError:text=>errors.push(text)},handler=compile(['addConcatNode'],context).addConcatNode;handler();assert.deepEqual(calls[0][3].dependencies,['b','a']);assert.equal(calls[0][3].operation,'concat');assert.equal(calls[0][3].settings.resolution,'original');
 compile(['addConcatNode'],{...context,multi:Array(17).fill('a')}).addConcatNode();assert.equal(calls.length,1);assert.match(errors.at(-1),/1–16/);
});

test('实际整图双击同步合并同一执行意图，不重复提交也不提前清除运行态',async t=>{
 const f=workspace(t,[node('a'),node('b')],{hold:false}),first=f.start(),second=f.start();assert.equal(first,second);await first;assert.equal(f.posts.length,2);assert.equal(f.context.workflowExecution.current,null);
});
