import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {processingTaskSettings} from '../src/processing-task-settings.mjs';
import {createProcessingTaskReceipt,readProcessingTaskReceipt} from '../src/processing-task-receipt.mjs';
const source=await readFile(new URL('../src/ProcessingWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('ProcessingWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ProcessingWorkspace');
const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(name,context)=>new Function(...Object.keys(context),ts.transpileModule('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+name+';')(...Object.values(context));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const draft=()=>({tool:'editor',sourceId:'',clips:[{uid:'clip-1',id:'video-1',start:0,end:2,speed:2,volume:0},{uid:'clip-2',id:'video-2',start:1,end:3,speed:1,volume:1}],audioTracks:[{uid:'audio-1',id:'audio-1',start:0,end:1,offset:.5,speed:1,volume:.5}],regions:[],settings:{resolution:'480p',ratio:'1:1',fps:30,audio:true}});
function fixture(overrides={}){
 const state={busy:'',error:'',taskId:'',preview:false,popup:'export',playing:true,tasks:[],requests:[],navigation:[]},session={scope:'/editor',token:'A',recordId:'draft-a'},storage=new Map();
 const context={mounted:{current:true},draftSession:{current:session},path:'/editor',draftRef:{current:draft()},sourceSelection:{current:0},sourcePreparation:{current:null},preparedSourceIds:{current:new Set()},isEditor:true,isQuality:false,regionTool:false,tool:'editor',title:'剪辑台',total:3,aiInfo:null,assetsRef:{current:[{id:'video-1'},{id:'video-2'},{id:'audio-1'}]},processingTaskSettings,saveNow:async()=>{},workspaceApi:{generate:async request=>{state.requests.push(request);return {id:'job-a',status:'queued',outputs:[]};}},taskReceiptKey:(scope,id)=>scope+':'+id,createProcessingTaskReceipt,readProcessingTaskReceipt,localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)},
  setBusy:value=>state.busy=value,setError:value=>state.error=value,setTasks:updater=>state.tasks=updater(state.tasks),setTaskId:value=>state.taskId=value,setResultPreview:value=>state.preview=value,setPopup:value=>state.popup=value,setPlaying:value=>state.playing=value,...overrides};
 const actualRun=compile('run',context);context.run=(label,action)=>state.operation=actualRun(label,action);
 return {context,state,session,storage,process:compile('process',context),switchDraft(scope='/editor'){context.draftSession.current={scope,token:'B',recordId:'draft-b'};state.busy='B操作';state.popup='B设置';},run:actualRun};
}
test('剪辑真实提交接线：多片裁剪/变速/混音参数不丢，task receipt绑定原draft',async()=>{
 const f=fixture();f.process();await f.state.operation;
 assert.equal(f.state.requests.length,1);assert.deepEqual(f.state.requests[0].clips,[{id:'video-1',start:0,end:2,speed:2,volume:0},{id:'video-2',start:1,end:3,speed:1,volume:1}]);assert.deepEqual(f.state.requests[0].settings.audioTracks,[{id:'audio-1',start:0,end:1,offset:.5,speed:1,volume:.5}]);assert.equal(f.state.taskId,'job-a');
 assert.equal(readProcessingTaskReceipt(f.storage.get('/editor:draft-a'),{scope:'/editor',recordId:'draft-a',draft:f.context.draftRef.current}),'job-a');
});
test('剪辑保存等待时新建同路径草稿或切路由，原导出尚未POST便停止',async()=>{
 for(const scope of ['/editor','/toolbox/video-quality-enhance']){
  const waiting=deferred(),f=fixture({saveNow:()=>waiting.promise});f.process();f.switchDraft(scope);waiting.resolve();await f.state.operation;
  assert.equal(f.state.requests.length,0);assert.equal(f.state.taskId,'');assert.equal(f.state.busy,'B操作');assert.equal(f.state.popup,'B设置');
 }
});
test('剪辑POST晚到：不改变新草稿预览/弹层/忙状态，真实taskId保留在原draft receipt',async()=>{
 const waiting=deferred(),started=deferred(),jobs=[];const f=fixture({workspaceApi:{generate:async request=>{jobs.push({id:'known-job-a',request});started.resolve();return waiting.promise;}}});f.process();await started.promise;f.switchDraft();waiting.resolve({id:'known-job-a',status:'queued',outputs:[]});await f.state.operation;
 assert.equal(f.state.taskId,'');assert.equal(f.state.tasks.length,0);assert.equal(f.state.preview,false);assert.equal(f.state.busy,'B操作');assert.equal(f.state.popup,'B设置');assert.equal(jobs.length,1);
 assert.equal(readProcessingTaskReceipt(f.storage.get('/editor:draft-a'),{scope:'/editor',recordId:'draft-a',draft:f.context.draftRef.current}),'known-job-a');assert.equal(f.storage.has('/editor:draft-b'),false);
});
test('旧本地处理错误不污染新路径，卸载后不写UI',async()=>{
 for(const unmount of [false,true]){const waiting=deferred(),f=fixture();const op=f.run('A处理',()=>waiting.promise);if(unmount)f.context.mounted.current=false;else f.switchDraft('/toolbox/video-watermark-remove');f.state.error='B错误';f.state.busy='B操作';waiting.reject(new Error('A旧错误'));await op;assert.equal(f.state.error,'B错误');assert.equal(f.state.busy,'B操作');}
});
test('上传素材响应晚到不向新建同路径草稿追加片段',async()=>{
 const waiting=deferred(),started=deferred(),added=[],f=fixture({isQuality:false,privacy:false,validateMediaFile:()=>{},inspectVideo:async()=>({duration:2}),inspectAudio:async()=>({duration:2}),api:{upload:async()=>{started.resolve();return waiting.promise;}},setAssets:()=>assert.fail('不能改新页资产状态'),addAsset:asset=>added.push(asset)});
 const upload=compile('upload',f.context);upload([{type:'video/mp4',name:'a.mp4'}]);await started.promise;f.switchDraft();waiting.resolve({id:'uploaded-a',mime:'video/mp4',duration:2});await f.state.operation;assert.deepEqual(added,[]);assert.equal(f.state.busy,'B操作');
});
function applyFixture({get,save}={}){
 const f=fixture(),canvas={id:'canvas-a',updatedAt:'v1',data:{nodes:[{id:'node-a',dependencies:[]},{id:'child',dependencies:['node-a'],outputIds:['old']}]}};
 Object.assign(f.context,{query:new URLSearchParams('canvasId=canvas-a&nodeId=node-a&canvasVersion=v1'),task:{id:'result-job',status:'succeeded',outputs:[{id:'output-a'}]},workspaceApi:{record:get||(async()=>canvas),save:save||(async(...args)=>{f.state.saved=args;})},onNavigate:path=>f.state.navigation.push(path)});
 return {...f,apply:compile('applyToCanvas',f.context),canvas};
}
test('应用回画布GET晚到：新草稿/路由不能触发旧canvas PATCH',async()=>{
 const waiting=deferred(),f=applyFixture({get:()=>waiting.promise,save:()=>assert.fail('旧操作不应回写画布')});f.apply();f.switchDraft('/toolbox/video-subtitle-erase');waiting.resolve(f.canvas);await f.state.operation;assert.deepEqual(f.state.navigation,[]);assert.equal(f.state.busy,'B操作');
});
test('应用回画布已合法PATCH：保持原taskId和CAS，新页不被旧完成强制导航',async()=>{
 const waiting=deferred(),started=deferred(),writes=[],f=applyFixture({save:async(...args)=>{writes.push(args);started.resolve();await waiting.promise;}});f.apply();await started.promise;f.switchDraft();waiting.resolve();await f.state.operation;
 assert.equal(writes.length,1);assert.equal(writes[0][1],'canvas-a');assert.equal(writes[0][2].expectedUpdatedAt,'v1');assert.equal(writes[0][2].data.nodes[0].taskId,'result-job');assert.equal(writes[0][2].data.nodes[1].outdated,true);assert.deepEqual(f.state.navigation,[]);assert.equal(f.state.busy,'B操作');
});
test('task receipt不跨scope/draft/输入签名恢复，损坏备份被忽略',()=>{
 const value=draft(),raw=JSON.stringify(createProcessingTaskReceipt({id:'actual-task'},{scope:'/editor',recordId:'draft-a',draft:value}));
 for(const context of [{scope:'/editor',recordId:'draft-b',draft:value},{scope:'/toolbox/video-quality-enhance',recordId:'draft-a',draft:value},{scope:'/editor',recordId:'draft-a',draft:{...value,clips:[{...value.clips[0],end:1}]}}])assert.equal(readProcessingTaskReceipt(raw,context),'');
 assert.equal(readProcessingTaskReceipt('{bad',{scope:'/editor',recordId:'draft-a',draft:value}),'');
});
test('历史本地重试/取消响应晚到不改新草稿任务或错误',async()=>{
 const waiting=deferred(),f=fixture({workspaceApi:{retry:()=>waiting.promise}});compile('retryLocalTask',f.context)({id:'old-task'});f.switchDraft();waiting.resolve({id:'retried-known-task',status:'queued'});await f.state.operation;assert.equal(f.state.taskId,'');assert.equal(f.state.tasks.length,0);
 const canceled=deferred(),g=fixture({workspaceApi:{cancel:()=>canceled.promise}}),op=compile('cancelLocalTask',g.context)({id:'old-task'});g.switchDraft();g.state.error='B错误';canceled.reject(new Error('A取消失败'));await op;assert.equal(g.state.error,'B错误');
});
test('实际剪辑切点→移动→撤销/重做→删除→撤销保持视频时间和独立音轨',async()=>{
 const {editorRegionSelectionAfterRestore}=await import('../src/processing-editor-regions.mjs');const f=fixture(),past={current:[]},future={current:[]},scheduled=[];f.context.draftSession.current.ready=true;
 Object.assign(f.context,{past,future,playhead:{current:.5},selectedClip:'clip-1',clipDuration:clip=>(clip.end-clip.start)/clip.speed,round:value=>Math.round(value*1000)/1000,saver:{current:{schedule:(_session,body)=>scheduled.push(body)}},draftBody:()=>({title:'剪辑',data:structuredClone(f.context.draftRef.current)}),setHistoryTick:()=>{},setDraft:()=>{},setSelectedClip:()=>{},setNotice:message=>assert.fail(message),setInspectorTab:()=>{},setEditorPrompt:()=>{},setEditorReferences:()=>{},setAssetPreviewId:()=>{},editorRegionSelectionAfterRestore});
 f.context.update=compile('update',f.context);const original=structuredClone(f.context.draftRef.current);compile('cut',f.context)();
 const cut=structuredClone(f.context.draftRef.current);assert.equal(cut.clips.length,3);assert.equal(cut.clips[0].end,1);assert.equal(cut.clips[1].start,1);assert.equal(cut.clips.reduce((sum,clip)=>sum+(clip.end-clip.start)/clip.speed,0),3);assert.deepEqual(cut.audioTracks,original.audioTracks);
 compile('dropAsset',{...f.context,assets:[],addAsset:()=>assert.fail('移动片段不应追加素材')})({preventDefault:()=>{},dataTransfer:{getData:()=>cut.clips[0].uid}});assert.equal(f.context.draftRef.current.clips.at(-1).uid,'clip-1');
 const undo=compile('undo',f.context);undo();assert.deepEqual(f.context.draftRef.current,cut);undo();assert.deepEqual(f.context.draftRef.current,original);undo(true);assert.deepEqual(f.context.draftRef.current,cut);
 compile('deleteSelected',f.context)();assert.equal(f.context.draftRef.current.clips.length,2);undo();assert.deepEqual(f.context.draftRef.current,cut);assert(scheduled.length>=7,'每次有效编辑/撤销都有草稿快照');
});
test('顶栏导出直接提交一次；导出设置次入口只打开参数且保留设置内导出',()=>{
 const buttons=[];const visit=node=>{if(ts.isJsxElement(node)&&node.openingElement.tagName.getText(ast)==='button')buttons.push(node);ts.forEachChild(node,visit);};visit(workspace);
 const attr=(node,name)=>node.openingElement.attributes.properties.find(item=>ts.isJsxAttribute(item)&&item.name.text===name)?.initializer;
 const byLabel=label=>buttons.find(node=>attr(node,'aria-label')?.text===label);
 const invoke=(node,context)=>{const expression=attr(node,'onClick').expression.getText(ast);return new Function(...Object.keys(context),ts.transpileModule('const handler='+expression+';handler();',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText)(...Object.values(context));};
 let submissions=0,popup='none';const context={process:()=>submissions++,setPopup:value=>popup=value,popup:null};
 invoke(byLabel('导出剪辑视频'),context);assert.equal(submissions,1);assert.equal(popup,'none');
 invoke(byLabel('导出设置'),context);assert.equal(submissions,1);assert.equal(popup,'export');
 const configuredExport=buttons.find(node=>node.children.some(child=>ts.isJsxText(child)&&child.text.includes('开始导出')));
 assert(configuredExport);invoke(configuredExport,context);assert.equal(submissions,2);
});
test('独立字幕和水印页面按实际taskList声明隔离队列，持久类别优先且保留旧prompt回退',async()=>{
 const {editorTaskCategory}=await import('../src/processing-native-edit.mjs');
 const tasks=[
  {id:'subtitle-new',tool:'erase',status:'running',prompt:'',settings:{eraseCategory:'subtitle'}},
  {id:'watermark-new',tool:'erase',status:'queued',prompt:'字幕',settings:{eraseCategory:'watermark'}},
  {id:'subtitle-priority',tool:'erase',status:'succeeded',prompt:'水印',settings:{eraseCategory:'subtitle'}},
  {id:'subtitle-legacy',tool:'erase',status:'failed',prompt:'字幕擦除',settings:{}},
  {id:'watermark-legacy',tool:'erase',status:'succeeded',prompt:'水印擦除',settings:{}},
  {id:'watermark-blank-legacy',tool:'erase',status:'cancelled',prompt:'',settings:{}},
  {id:'quality-job',tool:'quality',status:'succeeded',prompt:'字幕',settings:{}},
  {id:'editor-job',tool:'editor',status:'succeeded',prompt:'字幕',settings:{}},
 ];
 const before=structuredClone(tasks),filtered=(tool,subtitle)=>compile('taskList',{tasks,tool,subtitle,editorTaskCategory}).map(task=>task.id);
 assert.deepEqual(filtered('erase',true),['subtitle-new','subtitle-priority','subtitle-legacy']);
 assert.deepEqual(filtered('erase',false),['watermark-new','watermark-legacy','watermark-blank-legacy']);
 assert.deepEqual(filtered('quality',true),['quality-job']);assert.deepEqual(filtered('editor',false),['editor-job']);
 assert.deepEqual(tasks,before,'分类不得重写历史任务或其类别');
});
