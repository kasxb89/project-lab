import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {NATIVE_QUALITY_LIMITS,nativeQualityRequest,nativeQualitySnapshot,isNativeQualityTask} from '../src/processing-native-quality.mjs';
import {createProcessingTaskReceipt,readProcessingTaskReceipt,readProcessingTaskPending} from '../src/processing-task-receipt.mjs';
import {processingTaskSettings} from '../src/processing-task-settings.mjs';
import {processedClipReplacement} from '../src/processing-editor-processing.mjs';

const source=await readFile(new URL('../src/ProcessingWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('ProcessingWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ProcessingWorkspace');
const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(name,context)=>new Function(...Object.keys(context),ts.transpileModule('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+name+';')(...Object.values(context));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const model={id:'ycapi-aliyun-video-superres',kind:'video',protocol:'ycapi',configured:true,configurationStatus:'ready',executionMode:'live'};
const quote=(changes={})=>({enabled:true,chargeable:true,credits:2,availableCredits:10,sufficientBalance:true,components:[{unit:'second',quantity:2,unitPrice:1,credits:2}],tool:'video',modelId:model.id,fingerprint:'price-1',requiresConfirmation:true,pricing:{currency:'CNY',totalRmb:.22,reservedRmb:.22,estimated:true,outputCount:1,outputDurationSeconds:2,totalOutputSeconds:2,policyVersion:'test-local'},...changes});
const validCreativeQuote=value=>Boolean(value&&value.fingerprint&&value.pricing?.currency==='CNY'&&typeof value.availableCredits==='number');
const creativeQuoteNeedsConfirmation=(first,accepted)=>!accepted||first.fingerprint!==accepted.fingerprint||JSON.stringify(first.pricing)!==JSON.stringify(accepted.pricing)||first.credits!==accepted.credits;

function fixture({inline=false,quoteImpl,generateImpl,saveImpl,prepareImpl}={}){
 const asset={id:crypto.randomUUID(),kind:'reference',mime:'video/mp4',name:'owned synthetic',size:1000,width:720,height:480,duration:4,fps:24,url:'/api/assets/owned/file'},clip={uid:'clip-a',id:asset.id,start:1,end:3,speed:1,volume:.5};
 const settings={version:'model',modelBitrate:10,resolution:'1080p',ratio:'9:16',fps:60,audio:false,category:'老电影',processingMethod:'ai',denoise:true,sharpen:true};
 const path=inline?'/editor?canvasId=canvas-a':'/toolbox/video-quality-enhance?uiAudit=native-quality';
 const draft={tool:inline?'editor':'quality',sourceId:asset.id,clips:inline?[clip]:[],audioTracks:[],regions:[],settings:inline?{audio:true,resolution:'original',ratio:'original',fps:'original'}:settings,...(inline?{inlineQualitySettings:settings}:{})};
 const session={scope:path,token:'scope-a',recordId:'draft-a',ready:true,version:0};
 const state={busy:'',error:'',quotes:[],requests:[],tasks:[],reads:0,review:null,popup:null,taskId:'',pending:null,preview:false,preparations:0};
 const storage=new Map(),context={isEditor:inline,qualityModel:model,qualityModelReady:true,draftSession:{current:session},draftRef:{current:draft},sourceSelection:{current:0},assetsRef:{current:[asset]},selectedClipRef:{current:inline?clip.uid:''},assetPreviewId:'',nativeQualityOperation:{current:null},nativeQualityUiEpoch:{current:0},mounted:{current:true},path,NATIVE_QUALITY_LIMITS,nativeQualityRequest,nativeQualitySnapshot,isNativeQualityTask,validCreativeQuote,creativeQuoteNeedsConfirmation,createProcessingTaskReceipt,taskReceiptKey:(scope,id)=>scope+'#'+id,localStorage:{setItem:(key,value)=>storage.set(key,value)},
  setBusy:value=>state.busy=typeof value==='function'?value(state.busy):value,setError:value=>state.error=value,setQualityCreditReview:value=>state.review=value,setPopup:value=>state.popup=value,setTasks:updater=>state.tasks=typeof updater==='function'?updater(state.tasks):updater,setTaskId:value=>state.taskId=value,setPlaying:()=>{},setResultPreview:value=>state.preview=value,setEditorPending:value=>state.pending=value,setEditorPreparing:()=>{},setNotice:value=>state.notice=value,setAssets:updater=>context.assetsRef.current=typeof updater==='function'?updater(context.assetsRef.current):updater,
  saveNow:()=>{session.version++;return saveImpl?saveImpl():Promise.resolve();},accountApi:{quote:async request=>{state.quotes.push(structuredClone(request));return quoteImpl?quoteImpl(request,state.quotes.length):quote();}},workspaceApi:{generate:async request=>{state.requests.push(structuredClone(request));return generateImpl?generateImpl(request):{id:crypto.randomUUID(),...request,status:'queued',outputs:[]};},tasks:async()=>{state.reads++;return state.tasks;}},
  prepareEditorProcessingInput:async(input,dependencies)=>{state.preparations++;if(prepareImpl)return prepareImpl(input,dependencies);const video={...asset,id:crypto.randomUUID(),duration:(input.clip.end-input.clip.start)/input.clip.speed};dependencies.onAsset(video);return video;},api:{prepareVideo:()=>assert.fail('Native quality must not erase/compress the source')},
 };
 context.qualityOperationCurrent=compile('qualityOperationCurrent',context);context.commitNativeQuality=compile('commitNativeQuality',context);
 const run=compile('runNativeQualityAction',context);context.runNativeQualityAction=(label,action)=>state.operation=run(label,action);
 return {state,context,storage,session,asset,clip,settings,draft,submit:compile('submitNativeQuality',context),confirm:()=>context.commitNativeQuality(state.review.operation,state.review.quote)};
}

for(const inline of [false,true])test((inline?'剪辑片段':'独立画质页')+'超分只在真实报价确认后提交精确bitrate和fresh fingerprint，旧全局参数不进入请求',async()=>{
 const f=fixture({inline});f.submit();await f.state.operation;assert.equal(f.state.error,'');assert.equal(f.state.requests.length,0);assert.equal(f.state.popup,'quality-credit');
 const request=f.state.quotes[0];assert.equal(request.tool,'video');assert.equal(request.skill,'视频超分');assert.equal(request.prompt,'');assert.deepEqual(request.settings,{modelId:model.id,providerParams:{bitrate:10}});assert.equal(request.assetIds.length,1);
 assert.equal(f.state.preparations,inline?1:0);if(inline)assert.notEqual(request.assetIds[0],f.asset.id);else assert.equal(request.assetIds[0],f.asset.id);
 await f.confirm();assert.equal(f.state.requests.length,1);assert.deepEqual(f.state.requests[0],{...request,quoteFingerprint:'price-1'});assert.equal(f.state.quotes.length,2);assert.equal(f.state.taskId,f.state.tasks[0].id);
 const raw=f.storage.get(f.context.path+'#draft-a');assert.equal(readProcessingTaskReceipt(raw,{scope:f.context.path,recordId:'draft-a',draft:f.draft}),f.state.taskId);
 const pending=readProcessingTaskPending(raw,{scope:f.context.path,recordId:'draft-a',draft:f.draft});if(inline){assert.equal(pending.clipUid,f.clip.uid);assert.equal(pending.sourceId,f.asset.id);assert.equal(f.state.pending.taskId,f.state.taskId);}else assert.equal(pending,null);
});

test('确认时价格/指纹变化必须重批，双击确认不能重复报价或提交',async()=>{
 const waiting=deferred(),f=fixture({quoteImpl:(_request,index)=>index===1?quote():index===2?quote({fingerprint:'price-2',pricing:{...quote().pricing,totalRmb:.24,reservedRmb:.24}}):waiting.promise});
 f.submit();await f.state.operation;await f.confirm();assert.equal(f.state.requests.length,0);assert.equal(f.state.review.quote.fingerprint,'price-2');
 const first=f.confirm(),second=f.confirm();await second;assert.equal(f.state.quotes.length,3);waiting.resolve(quote({fingerprint:'price-2',pricing:{...quote().pricing,totalRmb:.24,reservedRmb:.24}}));await first;assert.equal(f.state.requests.length,1);assert.equal(f.state.requests[0].quoteFingerprint,'price-2');
});

for(const changes of [{availableCredits:0,sufficientBalance:true},{availableCredits:10,sufficientBalance:false},{availableCredits:1,sufficientBalance:true},{availableCredits:0,sufficientBalance:true,chargeable:false}])test('零余额/余额不足即使其他标志宽松也不能执行 '+JSON.stringify(changes),async()=>{
 const f=fixture({quoteImpl:()=>quote(changes)});f.submit();await f.state.operation;assert.equal(f.state.requests.length,0);await f.confirm();assert.equal(f.state.requests.length,0);assert.equal(f.state.popup,'quality-credit');
});

for(const change of ['bitrate','source','metadata','project','same-path-new-draft','version-flip-back'])test(change+'变化后旧审批不得提交',async()=>{
 const f=fixture();f.submit();await f.state.operation;
 if(change==='bitrate')f.settings.modelBitrate=20;
 if(change==='source')f.draft.sourceId=crypto.randomUUID();
 if(change==='metadata')f.asset.fps=30;
 if(change==='project')f.context.draftSession.current={...f.session,scope:'/other'};
 if(change==='same-path-new-draft')f.context.draftSession.current={...f.session,token:'new',recordId:'draft-b'};
 if(change==='version-flip-back'){f.settings.version='standard';f.session.version++;f.settings.version='model';f.session.version++;}
 await assert.rejects(f.confirm(),/已变更/);assert.equal(f.state.requests.length,0);assert.equal(f.state.quotes.length,1);
});

test('保存/免费报价迟到不把旧来源审批放进新草稿；错模型报价不能提交',async()=>{
 const saving=deferred(),f=fixture({saveImpl:()=>saving.promise});f.submit();f.context.draftSession.current={...f.session,token:'new'};saving.resolve();await f.state.operation;assert.equal(f.state.quotes.length,0);assert.equal(f.state.requests.length,0);
 const pricing=deferred(),g=fixture({quoteImpl:()=>pricing.promise});g.submit();await new Promise(resolve=>setImmediate(resolve));g.settings.modelBitrate=12;g.session.version++;pricing.resolve(quote());await g.state.operation;assert.equal(g.state.review,null);assert.equal(g.state.requests.length,0);
 const wrong=fixture({quoteImpl:()=>quote({modelId:'some-other-model'})});wrong.submit();await wrong.state.operation;assert.match(wrong.state.error,/真实报价/);assert.equal(wrong.state.requests.length,0);
});

test('accepted响应晚到仍绑定原scope receipt，不污染另一个草稿或重新提交',async()=>{
 const waiting=deferred(),f=fixture();f.context.workspaceApi.generate=async request=>{f.state.requests.push(request);return waiting.promise;};f.submit();await f.state.operation;const confirming=f.confirm();await new Promise(resolve=>setImmediate(resolve));
 f.context.draftSession.current={...f.session,token:'new',recordId:'draft-b'};f.state.taskId='new-scope-task';const job={id:crypto.randomUUID(),...f.state.requests[0],status:'queued',outputs:[]};waiting.resolve(job);await confirming;
 assert.equal(f.state.taskId,'new-scope-task');assert.equal(f.state.tasks.length,0);assert.equal(readProcessingTaskReceipt(f.storage.get(f.context.path+'#draft-a'),{scope:f.context.path,recordId:'draft-a',draft:f.draft}),job.id);assert(!f.storage.has(f.context.path+'#draft-b'));assert.equal(f.state.requests.length,1);
});

test('提交响应未知只GET核对历史，不能从同一确认重复POST',async()=>{
 const f=fixture({generateImpl:async()=>{throw new TypeError('connection reset');}});f.submit();await f.state.operation;const accepted=f.state.review;
 await assert.rejects(f.confirm(),/核对任务队列/);await new Promise(resolve=>setImmediate(resolve));assert.equal(f.state.requests.length,1);assert.equal(f.state.reads,1);assert.equal(f.state.review,null);
 await assert.rejects(f.context.commitNativeQuality(accepted.operation,accepted.quote),/未重复提交/);assert.equal(f.state.requests.length,1);
});

test('超分模式不进入旧本地quality接口；native历史失败只GET重新读取',async()=>{
 const f=fixture();let submits=0;compile('process',{isEditor:false,isQuality:true,draftRef:{current:{settings:{version:'model'}}},submitNativeQuality:()=>submits++,run:()=>assert.fail('不能走本地quality接口')})();assert.equal(submits,1);
 let local=0;compile('submitEditorProcessing',{inspectorTab:'quality',draftRef:{current:{inlineQualitySettings:{version:'model'}}},submitNativeQuality:()=>local++})();assert.equal(local,1);
 const task={id:crypto.randomUUID(),tool:'video',skill:'视频超分',settings:{modelId:model.id},status:'failed',outputs:[]};const context={...f.context,workspaceApi:{task:async id=>{f.state.reads++;assert.equal(id,task.id);return task;},retry:()=>assert.fail('不能POST重试原超分')}};
 context.run=(_label,action)=>f.state.recovery=action();compile('rereadQualityTask',context)(task);await f.state.recovery;assert.equal(f.state.reads,1);assert.equal(f.state.taskId,task.id);assert.equal(f.state.requests.length,0);assert.equal(f.state.quotes.length,0);
});

test('已受理inline receipt刷新后仅用GET同任务恢复替换，任务kind不匹配则不挂pending',async()=>{
 const f=fixture({inline:true});f.submit();await f.state.operation;await f.confirm();
 const raw=f.storage.get(f.context.path+'#draft-a'),pending=readProcessingTaskPending(raw,{scope:f.context.path,recordId:'draft-a',draft:f.draft});assert(pending);
 const effects=workspace.body.statements.filter(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='useEffect');
 const recovery=effects.find(node=>node.expression.arguments[0].getText(ast).includes('const pending=pendingQualityRecovery.current'));
 const selection=effects.find(node=>node.expression.arguments[0].getText(ast).includes('lastEditorSelection.current===key'));
 const completion=effects.find(node=>node.expression.arguments[0].getText(ast).includes('if(!editorPending)return'));
 assert(effects.indexOf(selection)<effects.indexOf(recovery));assert(effects.indexOf(recovery)<effects.indexOf(completion));
 const executeEffect=(node,context)=>new Function(...Object.keys(context),ts.transpileModule('const effect='+node.expression.arguments[0].getText(ast)+';effect();',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText)(...Object.values(context));
 let selected='',tab='',restored=null,result=null;
 const ownedJob=f.state.tasks[0],recoveryRef={current:{...pending,token:f.session.token}},context={pendingQualityRecovery:recoveryRef,draftSession:f.context.draftSession,path:f.context.path,tasks:[ownedJob],isNativeQualityTask,setSelectedClip:value=>selected=value,setInspectorTab:value=>tab=value,setEditorPending:value=>restored=value};
 executeEffect(recovery,context);assert.equal(selected,f.clip.uid);assert.equal(tab,'quality');assert.equal(restored.taskId,ownedJob.id);assert.equal(recoveryRef.current,null);
 const output={...f.asset,id:crypto.randomUUID(),width:1440,height:960,duration:2};
 executeEffect(completion,{editorPending:restored,tasks:[{...ownedJob,status:'succeeded',outputs:[output]}],activeTask:job=>['queued','running'].includes(job.status),setAssets:f.context.setAssets,path:f.context.path,selected:f.clip,setEditorResult:value=>result=value,setNotice:()=>{},setError:message=>assert.fail(message),nativeEditOperation:{current:null},setEditorPending:()=>{}});
 assert.equal(result.output.id,output.id);assert.deepEqual(result.clipPatch,{start:0,end:2,speed:1,volume:1});
 compile('applyEditorResult',{editorResult:result,path:f.context.path,selectedClip:f.clip.uid,draftRef:f.context.draftRef,processedClipReplacement,update:patch=>Object.assign(f.draft,patch),setEditorResult:()=>{},setNotice:()=>{},setError:message=>assert.fail(message)})();assert.equal(f.draft.clips[0].id,output.id);assert.equal(f.draft.clips[0].end,2);
 assert.equal(f.state.requests.length,1);assert.equal(f.state.quotes.length,2,'恢复和替换不得再报价/新建模型任务');
 restored=null;recoveryRef.current={...pending,token:f.session.token};executeEffect(recovery,{...context,tasks:[{...ownedJob,skill:'其他任务'}]});assert.equal(restored,null);
});

test('旧免费报价或关闭动作完成不能清掉新动作的busy状态',async()=>{
 const f=fixture(),first=deferred(),second=deferred(),{runNativeQualityAction:unused,...context}=f.context,run=compile('runNativeQualityAction',context);
 const old=run('正在核对固定2倍超分',()=>first.promise),fresh=run('新的超分动作',()=>second.promise);first.resolve();await old;assert.equal(f.state.busy,'新的超分动作');second.resolve();await fresh;assert.equal(f.state.busy,'');
 const waiting=deferred(),action=run('正在核对并提交固定2倍超分',()=>waiting.promise);compile('closeQualityCredit',f.context)();f.state.busy='新的本地裁剪';waiting.resolve();await action;assert.equal(f.state.busy,'新的本地裁剪');
});
