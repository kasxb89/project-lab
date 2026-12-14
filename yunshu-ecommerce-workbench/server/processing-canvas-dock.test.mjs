import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {TIMELINE_ORIGIN,timelinePixelsPerSecond,timelinePosition,timelineTimeAt,timelineDragDelta} from '../src/processing-timeline-coordinates.mjs';
const source=await readFile(new URL('../src/ProcessingWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('ProcessingWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ProcessingWorkspace');
const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(name,context)=>new Function(...Object.keys(context),ts.transpileModule('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+name+';')(...Object.values(context));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function fixture(overrides={}){
 const state={actions:[],playing:true,preview:'video',error:'',added:[],paused:0,saves:0,outputs:[]},session={scope:'/editor?canvasId=canvas-a&assetIds=%5B%5D',token:'own'};
 const output={id:'real-output',mime:'video/mp4',url:'/api/assets/real-output',duration:2};
 const context={embeddedCanvas:{expanded:false,onExpand:()=>state.actions.push('expand'),onCollapse:()=>state.actions.push('collapse'),onClose:()=>state.actions.push('close'),onCanvasOutput:async asset=>state.outputs.push(asset)},mounted:{current:true},draftSession:{current:session},path:session.scope,editorHost:{current:{querySelectorAll:()=>[{pause:()=>state.paused++}]}},saveNow:async()=>state.saves++,setPlaying:value=>state.playing=value,setAssetPreviewId:value=>state.preview=value,setPopup:value=>state.popup=value,setBusy:()=>{},setError:value=>state.error=value,query:new URLSearchParams('canvasId=canvas-a'),task:{status:'succeeded',outputs:[output]},canvasOutputPending:{current:new Set()},canvasOutputAdded:{current:new Set()},setCanvasAddedOutputs:updater=>state.added=updater(state.added),setNotice:value=>state.notice=value,...overrides};
 const run=compile('run',context);context.run=(label,action)=>state.pending=run(label,action);
 return {state,context,session,output,transition:compile('changeCanvasEditor',context),add:compile('addCanvasOutput',context)};
}
for(const action of ['expand','collapse','close'])test('画布剪辑'+action+'只在原草稿保存成功后触发，不导航或重建输入',async()=>{
 const saved=deferred(),f=fixture({saveNow:()=>saved.promise});f.transition(action);
 assert.deepEqual(f.state.actions,[]);assert.equal(f.state.playing,false);assert.equal(f.state.paused,1);assert.equal(f.state.preview,'');
 saved.resolve();await f.state.pending;assert.deepEqual(f.state.actions,[action]);assert.equal(f.context.path,f.session.scope);assert.equal(f.context.draftSession.current,f.session);
});
test('收起/关闭保存失败可重试；保存晚到不关闭另一个画布/新草稿',async()=>{
 const failed=deferred(),f=fixture({saveNow:()=>failed.promise});f.transition('close');failed.reject(new Error('保存失败'));await f.state.pending;assert.match(f.state.error,/保存失败/);assert.deepEqual(f.state.actions,[]);
 const saved=deferred(),g=fixture({saveNow:()=>saved.promise});g.transition('collapse');g.context.draftSession.current={scope:'/editor?canvasId=canvas-b'};saved.resolve();await g.state.pending;assert.deepEqual(g.state.actions,[]);
});
test('无目标节点成片仅显式添加：提交中和完成后都防重复，失败可以再次添加',async()=>{
 const waiting=deferred(),f=fixture({embeddedCanvas:{onCanvasOutput:async()=>{f.state.outputs.push(f.output);await waiting.promise;}}});
 assert.deepEqual(f.state.outputs,[]);f.add(f.output);f.add(f.output);await new Promise(resolve=>setImmediate(resolve));assert.equal(f.state.outputs.length,1);
 waiting.reject(new Error('画布保存失败'));await f.state.pending;assert.deepEqual(f.state.added,[]);assert.match(f.state.error,/画布保存失败/);assert(!f.context.canvasOutputAdded.current.has(f.output.id));
 f.context.embeddedCanvas.onCanvasOutput=async asset=>f.state.outputs.push(asset);f.add(f.output);await f.state.pending;assert.deepEqual(f.state.added,[f.output.id]);
 f.add(f.output);assert.equal(f.state.outputs.length,2,'成功后重复点击不能再次添加节点');
});
test('有nodeId沿用CAS替换，不调用追加；非当前完成视频和保存期间切画布不追加',async()=>{
 const target=fixture({query:new URLSearchParams('canvasId=canvas-a&nodeId=target')});target.add(target.output);assert.deepEqual(target.state.outputs,[]);
 for(const task of [{status:'running',outputs:[]},{status:'succeeded',outputs:[]}]){const f=fixture({task});f.add(f.output);assert.deepEqual(f.state.outputs,[]);}
 const waiting=deferred(),f=fixture({saveNow:()=>waiting.promise});f.add(f.output);f.context.draftSession.current={scope:'canvas-b'};waiting.resolve();await f.state.pending;assert.deepEqual(f.state.outputs,[]);
});
test('收起20px/展开108px原点的渲染、缩放、滚动、真实pointer定位与切点一致',()=>{
 for(const origin of [20,108])for(const zoom of [.25,1,4])for(const scroll of [0,80]){
  const scale=timelinePixelsPerSecond(768,30,zoom,origin),left=256,time=2.5,clientX=left+timelinePosition(time,scale,origin)-scroll;
  assert(Math.abs(timelineTimeAt(clientX,left,scroll,scale,origin)-time)<1e-10);
  const playhead={current:0},drag={current:null};
  const context={timelineOrigin:origin,timeline:{current:{scrollLeft:scroll,getBoundingClientRect:()=>({left})}},pixelsPerSecond:scale,timelineTimeAt,timelineDragDelta,drag,playhead,past:{current:[]},future:{current:[]},draftRef:{current:{clips:[],audioTracks:[]}},setHistoryTick:()=>{},setSelectedClip:()=>{},seek:value=>playhead.current=value};
  compile('startTimeline',context)({button:0,clientX,pointerId:1,target:{closest:()=>null},currentTarget:{setPointerCapture:()=>{}},preventDefault:()=>{},stopPropagation:()=>{}});
  assert(Math.abs(playhead.current-time)<1e-10);
 }
});

test('2秒短片最小显示6秒；收起后保留展开视口的pps及当前缩放而不随60vw缩小',()=>{
 const rulerSpan=compile('rulerSpan',{total:2});assert.equal(rulerSpan,6);
 const width=1262,reference={current:width},zoom=1.7;
 const scale=(collapsed,expandedWidth=reference)=>{
  const context={dockCollapsed:collapsed,total:2,expandedTimelineWidth:expandedWidth,window:{innerWidth:1280},timelineWidth:collapsed?766:width};
  const fitTimelineWidth=compile('fitTimelineWidth',context);
  return compile('pixelsPerSecond',{...context,fitTimelineWidth,rulerSpan,zoom,timelineOrigin:collapsed?20:TIMELINE_ORIGIN,TIMELINE_ORIGIN,timelinePixelsPerSecond});
 };
 assert.equal(scale(true),scale(false));assert.equal(scale(true,{current:0}),scale(false));
 assert.equal(compile('rulerSpan',{total:0}),30,'空时间轴仍显示30秒');
});
