import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {processingTaskSettings} from '../src/processing-task-settings.mjs';
import {createProcessingTaskReceipt,readProcessingTaskReceipt} from '../src/processing-task-receipt.mjs';
import {editorShortcutAction} from '../src/processing-editor-inputs.mjs';

const source=await readFile(new URL('../src/ProcessingWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('ProcessingWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ProcessingWorkspace');
const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const evaluate=(expression,context)=>new Function(...Object.keys(context),ts.transpileModule('return ('+expression+');',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText)(...Object.values(context));
const declaration=(name,context)=>evaluate(declarations.find(node=>node.name.getText(ast)===name).initializer.getText(ast),context);
const jsx=[];const visit=node=>{if(ts.isJsxElement(node)||ts.isJsxSelfClosingElement(node))jsx.push(node);ts.forEachChild(node,visit);};visit(workspace);
const opening=node=>ts.isJsxElement(node)?node.openingElement:node;
const attribute=(node,name)=>opening(node).attributes.properties.find(item=>ts.isJsxAttribute(item)&&item.name.text===name)?.initializer;
const label=node=>attribute(node,'aria-label')?.text;

test('倍速控制保留原站0.01精度，左侧工具顺序不被额外重做按钮挤偏',async()=>{
 const evidence=JSON.parse(await readFile(new URL('../verification/tools-round6-2026-10-22/source-editor-controls.json',import.meta.url),'utf8'));
 assert.match(evidence.buttons.find(button=>button.i===40).name,/增加0\.01/);
 for(const name of ['片段速度倍数','片段速度'])assert.equal(attribute(jsx.find(node=>label(node)===name),'step').expression.getText(ast),'.01');
 const timeline=jsx.find(node=>attribute(node,'className')?.expression?.getText(ast).startsWith("'pc-timeline '"));
 const header=timeline.children.find(node=>ts.isJsxElement(node)&&opening(node).tagName.getText(ast)==='header');
 const left=header.children.find(node=>ts.isJsxElement(node)&&opening(node).tagName.getText(ast)==='div');
 assert.deepEqual(left.children.filter(node=>ts.isJsxElement(node)).map(label),['撤销剪辑','在播放头切割片段','编辑选中片段','删除选中片段']);
 assert.equal(editorShortcutAction({key:'z',metaKey:true,shiftKey:true},{blocked:false,editable:false,interactive:false,nativePreview:false}),'redo');
});

test('源站retake笔形按钮依真实编辑模型可用性禁用，不再错误打开变速裁剪',()=>{
 const button=jsx.find(node=>label(node)==='编辑选中片段'),disabled=attribute(button,'disabled').expression.getText(ast);
 assert.equal(evaluate(disabled,{selected:{uid:'clip'},editingReady:false}),true);
 assert.equal(evaluate(disabled,{selected:undefined,editingReady:true}),true);
 assert.equal(evaluate(disabled,{selected:{uid:'clip'},editingReady:true}),false);
 let tab='';evaluate(attribute(button,'onClick').expression.getText(ast),{selectInspector:value=>tab=value})();assert.equal(tab,'ai');
 assert(jsx.some(node=>attribute(node,'className')?.text==='pc-advanced-trim'),'高级数值裁剪入口仍可独立访问');
});

const draft=()=>({tool:'editor',sourceId:'',clips:[{uid:'v1',id:'v1',start:0,end:2,speed:1,volume:.3},{uid:'v2',id:'v2',start:0,end:2,speed:1,volume:.8}],audioTracks:[{uid:'a1',id:'a1',start:0,end:1,speed:1,volume:.6,offset:.5}],regions:[],settings:{resolution:'original',ratio:'original',fps:'original',audio:true}});
test('轨道静音是可撤销的草稿设置，切换静音不会破坏每段原音量或另一条轨道',()=>{
 const draftRef={current:draft()},snapshots=[];const before=structuredClone(draftRef.current);
 const toggle=declaration('toggleTrackMute',{draftRef,update:(patch,remember)=>{assert.equal(remember,true);snapshots.push(structuredClone(draftRef.current));Object.assign(draftRef.current,patch);}});
 toggle('video');assert.equal(draftRef.current.settings.videoTrackMuted,true);assert.equal(draftRef.current.settings.audioTrackMuted,undefined);
 toggle('audio');assert.equal(draftRef.current.settings.audioTrackMuted,true);
 toggle('video');assert.equal(draftRef.current.settings.videoTrackMuted,false);
 assert.deepEqual(draftRef.current.clips,before.clips);assert.deepEqual(draftRef.current.audioTracks,before.audioTracks);
 assert.equal(snapshots.length,3);assert.equal(snapshots[0].settings.videoTrackMuted,undefined);
});

function submission(settings){
 const state={requests:[],tasks:[]},value=draft(),session={scope:'/editor?uiAudit=parity',recordId:'isolated-draft'};
 Object.assign(value.settings,settings);
 const context={mounted:{current:true},draftSession:{current:session},path:session.scope,draftRef:{current:value},sourceSelection:{current:0},sourcePreparation:{current:null},preparedSourceIds:{current:new Set()},isEditor:true,isQuality:false,regionTool:false,tool:'editor',title:'剪辑台',total:4,aiInfo:null,assetsRef:{current:[{id:'v1'},{id:'v2'},{id:'a1'}]},processingTaskSettings,saveNow:async()=>{},workspaceApi:{generate:async request=>{state.requests.push(request);return {id:'local-task',status:'queued',outputs:[]};}},taskReceiptKey:()=>'',createProcessingTaskReceipt,localStorage:{setItem:()=>{}},setBusy:()=>{},setError:value=>{if(value)throw new Error(value);},setTasks:updater=>state.tasks=updater(state.tasks),setTaskId:()=>{},setResultPreview:()=>{},setPopup:()=>{},setPlaying:()=>{}};
 context.run=(_label,action)=>state.pending=action();
 return {state,value,process:declaration('process',context)};
}
for(const kind of ['video','audio','both'])test(kind+'轨道静音传入真正导出参数，未静音轨保留每段音量',async()=>{
 const f=submission({videoTrackMuted:kind!=='audio',audioTrackMuted:kind!=='video'}),before=structuredClone(f.value);
 f.process();await f.state.pending;assert.equal(f.state.requests.length,1);
 const request=f.state.requests[0];
 assert.deepEqual(request.clips.map(clip=>clip.volume),kind==='audio'?[.3,.8]:[0,0]);
 assert.equal(request.settings.audioTracks[0].volume,kind==='video'?.6:0);
 assert.equal(request.settings.audio,true);assert(!Object.hasOwn(request.settings,'videoTrackMuted'));assert(!Object.hasOwn(request.settings,'audioTrackMuted'));
 assert.deepEqual(f.value,before,'effective volume conversion must not replace saved per-clip values');
 const raw=JSON.stringify(createProcessingTaskReceipt({id:'local-task'},{scope:'/editor',recordId:'own-draft',draft:f.value}));
 assert.equal(readProcessingTaskReceipt(raw,{scope:'/editor',recordId:'own-draft',draft:f.value}),'local-task');
 assert.equal(readProcessingTaskReceipt(raw,{scope:'/editor',recordId:'own-draft',draft:{...f.value,settings:{...f.value.settings,videoTrackMuted:!f.value.settings.videoTrackMuted}}}),'');
});

test('音轨实时试听只跟随自己的静音设置，视频轨道静音不吞掉独立配音',()=>{
 const value=draft(),audio={currentTime:0,readyState:1,play:async()=>{},pause:()=>{}};
 const sync=declaration('syncAudio',{audioPlayReady:{current:new WeakMap()},audioPlayPending:{current:new WeakMap()},draftSession:{current:{scope:'/editor'}},path:'/editor',mounted:{current:true},previewPlayback:{current:0},setPlaying:()=>{},setError:message=>assert.fail(message),audioMixer:{current:{setVolume:(element,volume)=>element.volume=Math.min(1,volume)}},draftRef:{current:value},audioRefs:{current:new Map([['a1',audio]])},clipDuration:clip=>(clip.end-clip.start)/clip.speed});
 value.settings.videoTrackMuted=true;sync(.75,true);assert.equal(audio.volume,.6);
 value.settings.audioTrackMuted=true;sync(.75,true);assert.equal(audio.volume,0);
 value.settings.audioTrackMuted=false;sync(.75,false);assert.equal(audio.volume,.6);
 value.settings.audio=false;sync(.75,true);assert.equal(audio.volume,0);
});

test('擦除源播放位置跟随真实timeupdate，播放状态由媒体事件更新而非固定播放图标',()=>{
 const media=jsx.find(node=>attribute(node,'ref')?.expression?.getText(ast)==='sourceVideo');
 const state={position:0,playing:false};
 const context={setSourcePosition:value=>state.position=value,setSourceIsPlaying:value=>state.playing=value};
 evaluate(attribute(media,'onTimeUpdate').expression.getText(ast),context)({currentTarget:{currentTime:1.25}});
 assert.equal(state.position,1.25);
 evaluate(attribute(media,'onPlay').expression.getText(ast),context)();assert.equal(state.playing,true);
 evaluate(attribute(media,'onPause').expression.getText(ast),context)();assert.equal(state.playing,false);
 evaluate(attribute(media,'onPlay').expression.getText(ast),context)();
 evaluate(attribute(media,'onEnded').expression.getText(ast),context)();assert.equal(state.playing,false);
 const slider=jsx.find(node=>label(node)==='擦除源视频播放位置');
 assert.equal(attribute(slider,'value').expression.getText(ast),'sourcePosition');assert.equal(attribute(slider,'defaultValue'),undefined);
});

test('源视频实际seek限在可解码时长内，播放失败可重试且旧源迟到错误不污染新草稿',async()=>{
 const state={position:0,error:''},video={duration:2,currentTime:0,paused:true,ended:true};
 const sourceVideo={current:video},draftSession={current:{scope:'/erase'}},mounted={current:true};
 const context={sourceVideo,draftSession,mounted,source:{duration:9},clamp:(value,min,max)=>Math.min(max,Math.max(min,value)),setSourcePosition:value=>state.position=value,setError:value=>state.error=value};
 declaration('seekSource',context)(8);assert.equal(video.currentTime,2);assert.equal(state.position,2);
 let reject;video.play=()=>new Promise((_resolve,no)=>reject=no);
 const toggle=declaration('toggleSourcePlayback',context);toggle();assert.equal(video.currentTime,0);
 draftSession.current={scope:'/erase',fresh:true};reject(new Error('old decode'));await new Promise(resolve=>setImmediate(resolve));assert.equal(state.error,'');
 toggle();reject(new Error('current decode'));await new Promise(resolve=>setImmediate(resolve));assert.match(state.error,/无法播放/);
});
