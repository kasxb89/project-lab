import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {TIMELINE_LABEL_WIDTH,TIMELINE_ORIGIN,timelinePixelsPerSecond,timelinePosition,timelineTimeAt,timelineDragDelta} from '../src/processing-timeline-coordinates.mjs';

const source=await readFile(new URL('../src/ProcessingWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('ProcessingWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ProcessingWorkspace');
const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const compile=(name,input)=>{const context={timelineOrigin:TIMELINE_ORIGIN,...input};return new Function(...Object.keys(context),ts.transpileModule('const '+declarations.find(node=>node.name.getText(ast)===name).getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+name+';')(...Object.values(context));};
const round=value=>Math.round(value*1000)/1000;
const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));

test('标签宽88不变，内容0秒位于108；缩放和滚动后视觉位置反算仍为同一秒',()=>{
 assert.equal(TIMELINE_LABEL_WIDTH,88);assert.equal(TIMELINE_ORIGIN,108);
 const base=timelinePixelsPerSecond(1692,12);assert.equal(base,132);
 assert.equal(9+timelinePosition(0,base),117);assert.equal(9+timelinePosition(4,base),645);
 for(const zoom of [.25,1,2,4])for(const scroll of [0,150,640])for(const time of [0,1.5,4,12]){
  const scale=timelinePixelsPerSecond(1692,12,zoom),client=9+timelinePosition(time,scale)-scroll;
  assert.equal(timelineTimeAt(client,9,scroll,scale),time);
 }
 assert.equal(timelineTimeAt(9+TIMELINE_LABEL_WIDTH,9,0,base),0);
});

test('真实pointer定位与拖动播放头使用同一原点，定位2秒后切割也恰为2秒',()=>{
 const clip={uid:'a',id:'video-a',start:0,end:4,speed:1,volume:1},draftRef={current:{clips:[clip],audioTracks:[]}};
 const playhead={current:0},drag={current:null};let captured=0;
 const context={timeline:{current:{scrollLeft:120,getBoundingClientRect:()=>({left:9})}},pixelsPerSecond:132,timelineTimeAt,timelineDragDelta,drag,playhead,past:{current:[]},future:{current:[]},draftRef,setHistoryTick:()=>{},setSelectedClip:()=>{},seek:value=>playhead.current=value};
 const event=time=>({button:0,clientX:9+timelinePosition(time,132)-120,pointerId:1,target:{closest:()=>null},currentTarget:{setPointerCapture:()=>captured++},preventDefault:()=>{},stopPropagation:()=>{}});
 compile('startTimeline',context)(event(1));assert.equal(playhead.current,1);assert.equal(captured,1);
 compile('moveTimeline',context)(event(2));assert.equal(playhead.current,2);
 compile('cut',{...context,selectedClip:'a',clipDuration:value=>(value.end-value.start)/value.speed,round,update:patch=>Object.assign(draftRef.current,patch),setNotice:message=>assert.fail(message)})();
 assert.deepEqual(draftRef.current.clips.map(({uid,...item})=>item),[{id:'video-a',start:0,end:2,speed:1,volume:1},{id:'video-a',start:2,end:4,speed:1,volume:1}]);
});

test('真实入点/音轨拖动只用同一缩放的像素差，不重复加入20px原点',()=>{
 const clip={uid:'audio-a',id:'source-a',start:1,end:9,speed:2,volume:1,offset:2},state={patch:null};
 const drag={current:{kind:'trim-start',initial:clip,clientX:200}},draftRef={current:{audioTracks:[clip]}};
 const context={drag,draftRef,timelineDragDelta,pixelsPerSecond:132,assets:[{id:'source-a',duration:20}],snap:true,round,clamp,editClip:(uid,patch)=>state.patch=patch};
 const move=compile('moveTimeline',context);move({clientX:332});assert.deepEqual(state.patch,{start:3,offset:3});
 drag.current={kind:'audio-offset',initial:clip,clientX:200};move({clientX:266});assert.deepEqual(state.patch,{offset:2.5});
});

test('真实音频drop以滚动后的指针时间插入，素材库普通添加仍使用播放头',()=>{
 const audio={id:'audio-a',mime:'audio/mpeg',duration:4},draftRef={current:{clips:[],audioTracks:[]}},playhead={current:9};
 const update=patch=>Object.assign(draftRef.current,patch);
 const context={isEditor:true,draftRef,playhead,round,update,setError:()=>{},setSelectedClip:()=>{},setResultPreview:()=>{}};
 const addAsset=compile('addAsset',context),drop=compile('dropAsset',{draftRef,assets:[audio],addAsset,update,timeline:{current:{scrollLeft:200,getBoundingClientRect:()=>({left:9})}},timelineTimeAt,pixelsPerSecond:132});
 drop({clientX:9+timelinePosition(1.75,132)-200,preventDefault:()=>{},dataTransfer:{getData:type=>type==='text/x-media-asset'?audio.id:''}});
 addAsset(audio);
 assert.deepEqual(draftRef.current.audioTracks.map(track=>track.offset),[1.75,9]);
});
