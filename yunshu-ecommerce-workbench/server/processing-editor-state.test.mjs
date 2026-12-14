import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {processingTimelineDuration} from '../src/processing-audio-clock.mjs';
import {preparedEraseRegions} from '../src/processing-source-preparation.mjs';
import {processingInputIssue} from '../src/processing-tool-inputs.mjs';
import {processingTaskSettings} from '../src/processing-task-settings.mjs';
import {prepareEditorProcessingInput,processedClipReplacement} from '../src/processing-editor-processing.mjs';
const source=await readFile(new URL('../src/ProcessingWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('ProcessingWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ProcessingWorkspace');
const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(name,context)=>new Function(...Object.keys(context),ts.transpileModule('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+name+';')(...Object.values(context));

test('读取剪辑草稿会停止旧播放/音轨并清理旧任务预览，同时保留保存的片段、设置和区域绑定',()=>{
 const state={playing:true,taskId:'previous-job',pending:{taskId:'previous-job'},result:{output:'previous-output'},assetPreview:'old-asset',selected:'old-clip',position:3,preparing:'old-preparation',creditReview:{request:'old-request'}};
 let videoPaused=0,audioPaused=0;const nativeEditOperation={current:{clipUid:'old-clip'}};
 const draftRef={current:{clips:[]}},draftSession={current:{scope:'/editor'}},session={scope:'/editor'};
 const record={id:'draft-2',title:'saved',data:{tool:'editor',clips:[{uid:'a',id:'video-a',start:0,end:4,speed:1}],audioTracks:[],regions:[{id:'region-a',x:.2,y:.3,width:.2,height:.1}],settings:{resolution:'4K'},editorRegionBinding:{clipUid:'a',sourceId:'video-a'},editorRegionTab:'watermark',playhead:2}};
 const setters={setBusy:value=>state.busy=value,setSourcePreparing:value=>state.sourcePreparing=value,setEditorPreparing:value=>state.preparing=value,setEditorCreditReview:value=>state.creditReview=value,setDraft:value=>state.draft=value,setPlaying:value=>state.playing=value,setTaskId:value=>state.taskId=value,setEditorPending:value=>state.pending=value,setEditorResult:value=>state.result=value,setAssetPreviewId:value=>state.assetPreview=value,setEditorPrompt:()=>{},setEditorReferences:()=>{},setHistoryTick:()=>{},setSelectedClip:value=>state.selected=value,setPosition:value=>state.position=value,setSaved:()=>{},setPopup:()=>{},setResultPreview:value=>state.resultPreview=value};
 const restore=compile('restore',{processingTimelineDuration,pendingQualityRecovery:{current:null},mounted:{current:true},sourceSelection:{current:0},sourcePreparation:{current:null},preparedSourceIds:{current:new Set()},inlineProcessingOperation:{current:null},nativeEditOperation,draftSession,path:'/editor',initialDraft:()=>({clips:[],audioTracks:[],regions:[],settings:{}}),tool:'editor',subtitle:false,saver:{current:{open:()=>session}},draftRef,preview:{current:{pause:()=>videoPaused++}},audioRefs:{current:new Map([['audio',{pause:()=>audioPaused++}]])},past:{current:[1]},future:{current:[1]},playhead:{current:0},clamp:(value,min,max)=>Math.min(max,Math.max(min,value)),clipDuration:clip=>(clip.end-clip.start)/clip.speed,...setters});
 restore(record);assert.equal(state.busy,'');
 assert.equal(state.playing,false);assert.equal(videoPaused,1);assert.equal(audioPaused,1);
 assert.equal(state.taskId,'');assert.equal(state.pending,null);assert.equal(state.result,null);assert.equal(state.assetPreview,'');assert.equal(state.resultPreview,false);
 assert.equal(nativeEditOperation.current,null);assert.equal(state.preparing,'');assert.equal(state.creditReview,null);assert.equal(state.selected,'');assert.equal(state.position,2);
 restore({...record,data:{...record.data,clips:[],audioTracks:[{uid:'audio-a',id:'audio-owned',start:0,end:2,speed:1,offset:1}],playhead:1.25}});assert.equal(state.position,1.25,'音频独立草稿恢复已保存播放头');
 restore({...record,data:{...record.data,clips:[{uid:'video-b',id:'video-b',start:0,end:2,speed:1}],audioTracks:[{uid:'audio-b',start:0,end:10,speed:1,offset:20}],playhead:10}});assert.equal(state.position,2,'混合草稿播放头仍按视频导出总长截取');
 restore(record);
 assert.deepEqual(draftRef.current.clips,record.data.clips);assert.deepEqual(draftRef.current.regions,record.data.regions);assert.deepEqual(draftRef.current.editorRegionBinding,record.data.editorRegionBinding);assert.equal(draftRef.current.settings.resolution,'4K');
});



const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
function sourceFixture({tool='erase',sourceId='video-o',regions,prepare,save,generate}={}){
 const video=(id,width=1280,height=720)=>({id,mime:'video/mp4',duration:4,width,height});
 const assetsRef={current:[video('video-o'),video('video-a',4096,2160),video('video-b')]};
 const state={busy:'',sourcePreparing:'',error:'',taskId:'old-task',resultPreview:false,tasks:[],generated:[]};
 const draftRef={current:{tool,sourceId,settings:{resolution:'original',ratio:'original',fps:'original',audio:true},regions:regions||[{id:'region',unit:'normalized',x:.1,y:.1,width:.2,height:.2}],clips:[],audioTracks:[]}};
 const sourceSelection={current:0},sourcePreparation={current:null},preparedSourceIds={current:new Set(['video-o'])},draftSession={current:{ready:true,scope:'/tool',token:'draft-token'}};
 const context={isEditor:false,isQuality:tool==='quality',privacy:false,subtitle:false,regionTool:tool==='erase',tool,path:'/tool',title:'test',mounted:{current:true},draftSession,sourceSelection,sourcePreparation,preparedSourceIds,assetsRef,draftRef,preparedEraseRegions,processingTaskSettings,processingInputIssue,aiInfo:null,total:0,api:{prepareVideo:prepare||(async(id)=>assetsRef.current.find(asset=>asset.id===id))},update:patch=>Object.assign(draftRef.current,patch),setSourcePreparing:value=>state.sourcePreparing=value,setBusy:value=>state.busy=value,setAssets:value=>state.assets=value,setSourceSize:value=>state.size=value,setTaskId:value=>state.taskId=value,setResultPreview:value=>state.resultPreview=value,setError:value=>state.error=value,setNotice:value=>state.notice=value,setPopup:()=>{},setPlaying:()=>{},setTasks:updater=>state.tasks=updater(state.tasks),saveNow:save||(async()=>{}),workspaceApi:{generate:async request=>{state.generated.push(request);return generate?generate(request):{id:'new-job',outputs:[]};}}};
 const actualRun=compile('run',context);context.run=(label,action)=>state.lastRun=actualRun(label,action);
 const selectToolSource=compile('selectToolSource',context);context.selectToolSource=selectToolSource;
 return {state,context,draftRef,assetsRef,draftSession,sourceSelection,sourcePreparation,preparedSourceIds,selectToolSource,addAsset:compile('addAsset',context),process:compile('process',context)};
}

test('A完成不能释放更新的B准备锁或提交旧源O，B完成后才可提交B',async()=>{
 const a=deferred(),b=deferred(),f=sourceFixture({prepare:id=>id==='video-a'?a.promise:b.promise});
 const first=f.addAsset(f.assetsRef.current[1]),second=f.addAsset(f.assetsRef.current[2]);
 f.state.busy='unrelated-save';a.resolve({...f.assetsRef.current[1],id:'prepared-a',width:2048,height:1080});await first;
 assert.equal(f.state.busy,'unrelated-save');assert(f.sourcePreparation.current);assert(f.state.sourcePreparing);assert.equal(f.draftRef.current.sourceId,'video-o');
 f.process();await f.state.lastRun;assert.equal(f.state.generated.length,0);assert.match(f.state.error,/准备中/);assert(f.state.sourcePreparing);
 b.resolve(f.assetsRef.current[2]);await second;assert.equal(f.sourcePreparation.current,null);assert.equal(f.state.sourcePreparing,'');assert.equal(f.draftRef.current.sourceId,'video-b');
 f.process();await f.state.lastRun;assert.equal(f.state.generated.length,1);assert.deepEqual(f.state.generated[0].assetIds,['video-b']);assert.equal(f.state.taskId,'new-job');
});

test('提交保存期间出现新选择时，内部epoch检查阻止旧源POST',async()=>{
 const saved=deferred(),prepared=deferred(),f=sourceFixture({save:()=>saved.promise,prepare:()=>prepared.promise});
 f.process();const submission=f.state.lastRun;const selecting=f.addAsset(f.assetsRef.current[2]);saved.resolve();await submission;
 assert.equal(f.state.generated.length,0);assert.match(f.state.error,/视频选择已变更/);
 prepared.resolve(f.assetsRef.current[2]);await selecting;assert.equal(f.draftRef.current.sourceId,'video-b');
});

test('已提交旧源的迟到响应保留任务历史，但不会挂到新选择的预览',async()=>{
 const generated=deferred(),prepared=deferred(),f=sourceFixture({generate:()=>generated.promise,prepare:()=>prepared.promise});
 f.process();const submission=f.state.lastRun;await new Promise(resolve=>setImmediate(resolve));assert.equal(f.state.generated.length,1);
 const selecting=f.addAsset(f.assetsRef.current[2]);generated.resolve({id:'old-source-job',outputs:[]});await submission;
 assert(f.state.tasks.some(task=>task.id==='old-source-job'));assert.notEqual(f.state.taskId,'old-source-job');
 prepared.resolve(f.assetsRef.current[2]);await selecting;assert.equal(f.state.taskId,'');assert.equal(f.state.resultPreview,false);
});

const automaticSourceEffect=workspace.body.statements.find(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='useEffect'&&node.expression.arguments[0].getText(ast).includes('preparedSourceIds.current.has(draft.sourceId)')).expression.arguments[0];
const invokeAutomaticSource=context=>new Function(...Object.keys(context),ts.transpileModule('const effect='+automaticSourceEffect.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return effect();')(...Object.values(context));
for(const origin of ['Canvas query.assetId','恢复的旧4K草稿'])test(origin+'经过相同自动准备入口并转换真实像素区域',async()=>{
 const prepared={id:'prepared-4k',mime:'video/mp4',duration:4,width:2048,height:1080,processing:{sourceMetadata:{width:4096,height:2160}}};
 const id=origin.startsWith('Canvas')?new URLSearchParams('assetId=video-a').get('assetId'):JSON.parse('{"sourceId":"video-a"}').sourceId;
 const f=sourceFixture({sourceId:id,regions:[{id:'pixels',unit:'pixels',x:409.6,y:216,width:819.2,height:432}],prepare:async()=>prepared});
 let pending;invokeAutomaticSource({...f.context,draft:f.draftRef.current,selectToolSource:asset=>pending=f.selectToolSource(asset)});await pending;
 assert.equal(f.draftRef.current.sourceId,prepared.id);assert.deepEqual(f.state.size,{width:2048,height:1080});assert(f.preparedSourceIds.current.has(prepared.id));
 assert.deepEqual(f.draftRef.current.regions,[{id:'pixels',unit:'normalized',x:.1,y:.1,width:.2,height:.2}]);
});

test('未验证源即使绕开disabled直接调用process也不能创建擦除任务',async()=>{
 const f=sourceFixture({sourceId:'video-a'});f.process();await f.state.lastRun;assert.equal(f.state.generated.length,0);assert.match(f.state.error,/尚未准备完成/);
});

test('画质源不走擦除准备，按真实尺寸推荐720P',async()=>{
 const f=sourceFixture({tool:'quality',prepare:()=>assert.fail('Quality must not be downscaled')});
 await f.addAsset({id:'portrait',mime:'video/mp4',duration:4,width:480,height:853});assert.equal(f.draftRef.current.sourceId,'portrait');assert.equal(f.draftRef.current.settings.resolution,'720p');
});

test('内联实际提交回调仅将准备后的选片送入擦除，并标记结果按真实时间基替换',async()=>{
 const clip={uid:'clip-a',id:'long-source',start:50,end:54,speed:2,volume:.4};
 const asset={id:clip.id,mime:'video/mp4',duration:90,width:3840,height:2160};
 const cropped={id:'actual-crop',mime:'video/mp4',duration:2,width:3840,height:2160};
 const prepared={id:'actual-2k-crop',mime:'video/mp4',duration:2,width:2048,height:1152};
 const draftRef={current:{clips:[clip],regions:[{id:'r',unit:'normalized',x:.2,y:.3,width:.4,height:.1}],settings:{resolution:'768P',ratio:'original',audio:true,fps:'original'}}};
 const assetsRef={current:[asset]},inlineProcessingOperation={current:null},state={tasks:[],requests:[],preparedIds:[]};
 const context={draftRef,assetsRef,selectedClipRef:{current:clip.uid},assetPreviewId:'',inspectorTab:'watermark',aiInfo:{models:{erase:{ready:true}}},initialDraft:()=>({settings:{}}),editorRegionsMatchClip:()=>true,processingTaskSettings,prepareEditorProcessingInput,path:'/editor',inlineProcessingOperation,mounted:{current:true},draftSession:{current:{scope:'/editor'}},saveNow:async()=>{},workspaceApi:{generate:async request=>{state.requests.push(request);return {id:request.tool==='editor'?'prep-job':'erase-job',status:'running',outputs:[]};},task:async()=>({id:'prep-job',status:'succeeded',outputs:[cropped]})},api:{prepareVideo:async id=>{state.preparedIds.push(id);return prepared;}},setTasks:updater=>state.tasks=updater(state.tasks),setAssets:assets=>state.assets=assets,setEditorPreparing:value=>state.preparing=value,setTaskId:value=>state.taskId=value,setEditorPending:value=>state.pending=value,setEditorResult:value=>state.result=value,setPlaying:()=>{},setNotice:()=>{},setBusy:()=>{},setError:value=>state.error=value};
 const actualRun=compile('run',context);context.run=(label,action)=>state.submission=actualRun(label,action);
 compile('submitEditorProcessing',context)();await state.submission;
 assert.equal(state.error,'');assert.deepEqual(state.requests[0].clips,[{id:asset.id,start:50,end:54,speed:2,volume:.4}]);
 assert.deepEqual(state.preparedIds,['actual-crop']);assert.deepEqual(state.requests[1].assetIds,['actual-2k-crop']);
 assert.deepEqual(state.requests[1].settings.regions,[{unit:'normalized',x:.2,y:.3,width:.4,height:.1}]);
 assert.equal(state.pending.replacement,'prepared-clip');assert.equal(state.pending.sourceId,'long-source');assert.equal(state.pending.snapshot,JSON.stringify(clip));
 assert.equal(inlineProcessingOperation.current,null);
 const output={id:'processed-output',mime:'video/mp4',duration:2.04};
 const editorResult={output,clipUid:clip.uid,snapshot:JSON.stringify(clip),scope:'/editor',clipPatch:{start:0,end:2.04,speed:1,volume:1}};
 compile('applyEditorResult',{...context,selectedClip:clip.uid,editorResult,processedClipReplacement,update:patch=>Object.assign(draftRef.current,patch)})();
 assert.deepEqual(draftRef.current.clips,[{...clip,id:output.id,start:0,end:2.04,speed:1,volume:1}]);
});

test('实际应用回调拒绝在任务期间修改过的片段，即使uid保持不变也不覆盖',()=>{
 const original={uid:'a',id:'source-a',start:0,end:4,speed:1,volume:1},changed={...original,speed:2};
 let error='';
 compile('applyEditorResult',{editorResult:{output:{id:'processed-output',duration:4},clipUid:'a',snapshot:JSON.stringify(original),scope:'/editor'},path:'/editor',selectedClip:'a',draftRef:{current:{clips:[changed]}},setError:value=>error=value,update:()=>assert.fail('Cannot replace changed clip'),processedClipReplacement})();
 assert.match(error,/处理期间已修改/);
});
