import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import {processingTimelineDuration,startAudioPreviewClock} from '../src/processing-audio-clock.mjs';
import {createProcessingAudioMixer} from '../src/processing-audio-mixer.mjs';

const source=await readFile(new URL('../src/ProcessingWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('ProcessingWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ProcessingWorkspace');
const declarations=workspace.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const evaluate=(text,context)=>new Function(...Object.keys(context),ts.transpileModule('return ('+text+');',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText)(...Object.values(context));
const declaration=(name,context)=>evaluate(declarations.find(node=>node.name.getText(ast)===name).initializer.getText(ast),context);
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const duration=clip=>(clip.end-clip.start)/clip.speed,clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('audio-only总长包含真实速度/offset；mixed延迟音轨不扩大视频成片长度',()=>{
 const audioTracks=[{start:1,end:5,speed:2,offset:2},{start:0,end:2,speed:1,offset:1}];
 assert.equal(declaration('total',{processingTimelineDuration,draft:{clips:[],audioTracks},clipDuration:duration}),4);
 assert.equal(declaration('total',{processingTimelineDuration,draft:{clips:[{start:0,end:2,speed:1}],audioTracks:[{start:0,end:10,speed:1,offset:20}]},clipDuration:duration}),2);
 assert.equal(declaration('total',{processingTimelineDuration,draft:{clips:[],audioTracks:[]},clipDuration:duration}),0);
});

function clockFixture(canAdvance=()=>true){
 let frame=0;const pending=new Map(),state={position:0,ended:0,valid:true};
 const stop=startAudioPreviewClock({canAdvance,duration:2,position:()=>state.position,isCurrent:()=>state.valid,onTime:value=>state.position=value,onEnded:()=>state.ended++,now:()=>1000,requestFrame:callback=>{pending.set(++frame,callback);return frame;},cancelFrame:id=>pending.delete(id)});
 const tick=time=>{const [id,callback]=pending.entries().next().value||[];if(callback){pending.delete(id);callback(time);}};
 return{state,pending,stop,tick};
}
test('独立音频时钟按真实经过时间前进、seek重置基准、自然结束保持末帧',()=>{
 const f=clockFixture();f.tick(1220);assert(Math.abs(f.state.position-.22)<1e-6);
 f.state.position=1.25;f.tick(1300);assert.equal(f.state.position,1.25);f.tick(1550);assert.equal(f.state.position,1.5);
 f.tick(2100);assert.equal(f.state.position,2);assert.equal(f.state.ended,1);assert.equal(f.pending.size,0);
});
test('音频时钟切scope/unmount或显式暂停后不再写入播放头',()=>{
 const f=clockFixture();f.tick(1200);f.state.valid=false;f.tick(1300);assert(Math.abs(f.state.position-.2)<1e-6);assert.equal(f.state.ended,0);assert.equal(f.pending.size,0);
 const g=clockFixture();g.stop();g.tick(1500);assert.equal(g.state.position,0);assert.equal(g.pending.size,0);
});

function graphFixture(){
 const sources=[],gains=[],state={contexts:0,resumes:0,closes:0};
 const context={state:'suspended',destination:{id:'speakers'},resume:async()=>{state.resumes++;context.state='running';},close:async()=>{state.closes++;context.state='closed';},createMediaElementSource:element=>{assert(!sources.some(source=>source.element===element),'同元素不得重复createMediaElementSource');const node={element,links:new Set(),connect:target=>node.links.add(target),disconnect:()=>node.links.clear()};sources.push(node);return node;},createGain:()=>{const node={gain:{value:1},links:new Set(),connect:target=>node.links.add(target),disconnect:()=>node.links.clear()};gains.push(node);return node;}};
 const mixer=createProcessingAudioMixer({createContext:()=>{state.contexts++;return context;}});
 const media=()=>{let volume=1;const state={pauses:0};return{state,get volume(){return volume;},set volume(value){assert(value>=0&&value<=1,'HTMLMediaElement.volume不能写入2');volume=value;},pause:()=>state.pauses++};};
 return{state,context,sources,gains,mixer,media};
}
test('200%真实走Gain=2，native volume保持1；视频/音轨独立mute且不双连输出',async()=>{
 const f=graphFixture(),video=f.media(),audio=f.media();f.mixer.setVolume(video,.5);f.mixer.setVolume(audio,2);assert.equal(f.state.contexts,0,'仅挂载/改参数不激活音频上下文');
 await f.mixer.activate();assert.equal(f.state.contexts,1);assert.equal(f.sources.length,2);assert.equal(f.gains[0].gain.value,.5);assert.equal(f.gains[1].gain.value,2);assert.equal(video.volume,1);assert.equal(audio.volume,1);
 for(let index=0;index<5;index++){f.mixer.setVolume(audio,2);await f.mixer.activate();}assert.equal(f.sources.length,2);assert(f.sources.every(node=>node.links.size===1));assert(f.gains.every(node=>node.links.size===1));
 f.mixer.setVolume(audio,0);assert.equal(f.gains[1].gain.value,0);assert.equal(f.gains[0].gain.value,.5);f.mixer.setVolume(video,0);assert.equal(f.gains[0].gain.value,0);
});
test('移除/重挂同一media只重连已有source，卸载关闭并停止旧音频',async()=>{
 const f=graphFixture(),audio=f.media();f.mixer.setVolume(audio,1);await f.mixer.activate();f.mixer.release(audio);assert.equal(audio.state.pauses,1);assert.equal(f.sources[0].links.size,0);
 f.mixer.setVolume(audio,1.5);assert.equal(f.sources.length,1);assert.equal(f.gains[0].gain.value,1.5);assert.equal(f.sources[0].links.size,1);
 f.mixer.close();f.mixer.close();assert.equal(f.state.closes,1);assert.equal(f.sources[0].links.size,0);assert(audio.state.pauses>=2);assert.equal(await f.mixer.activate(),false);
});
test('不支持WebAudio时只允许原生0–100%，200%明确失败而不假生效',async()=>{
 const audio={volume:1,pause:()=>{}},mixer=createProcessingAudioMixer({createContext:()=>null});mixer.setVolume(audio,.5);assert.equal(await mixer.activate(),false);assert.equal(audio.volume,.5);mixer.setVolume(audio,2);await assert.rejects(mixer.activate(),/不支持超过100%/);
});

test('音频速度/目标时长与0–200%音量控件修改真实clip参数',()=>{
 const selected={uid:'audio-a',id:'source',start:0,end:4,speed:1,volume:1},patches=[];
 const context={React,selected,selectedAsset:{duration:4},audioInspectorTab:'speed',clipDuration:duration,clamp,editClip:(uid,patch)=>patches.push({uid,patch}),trimOpen:false,setTrimOpen:()=>{},ChevronDown:()=>null};
 const rendered=declaration('renderAudioInspector',context)(),nodes=walk(rendered),input=name=>nodes.find(node=>node.props['aria-label']===name);
 input('音频片段速度').props.onChange({target:{value:'2'}});assert.deepEqual(patches.pop(),{uid:'audio-a',patch:{speed:2}});
 input('音频片段目标时长').props.onChange({target:{value:'1'}});assert.deepEqual(patches.pop(),{uid:'audio-a',patch:{speed:4}});
 const volume=walk(declaration('renderAudioInspector',{...context,audioInspectorTab:'volume'})()),range=volume.find(node=>node.props['aria-label']==='片段音量'),number=volume.find(node=>node.props['aria-label']==='音频片段音量数值');assert.equal(range.props.min,0);assert.equal(range.props.max,2);assert.equal(range.props.step,.01);assert.equal(number.props.max,200);number.props.onChange({target:{value:'150'}});assert.deepEqual(patches.pop(),{uid:'audio-a',patch:{volume:1.5}});
});

test('audio-only clock不用于mixed，时钟回调绑定真实session/path',()=>{
 const effect=workspace.body.statements.find(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='useEffect'&&node.expression.arguments[0].getText(ast).includes('return startAudioPreviewClock'));
 const session={scope:'/editor?canvasId=a'},context={isEditor:true,audioOnly:true,playing:true,total:2,path:session.scope,draftSession:{current:session},mounted:{current:true},playhead:{current:0},setPlayhead:()=>{},audioClockCanAdvance:()=>true,syncAudio:()=>{},setPlaying:()=>{}};let settings=null;
 evaluate(effect.expression.arguments[0].getText(ast),{...context,startAudioPreviewClock:input=>settings=input})();assert.equal(settings.isCurrent(),true);context.draftSession.current={scope:'/editor?canvasId=b'};assert.equal(settings.isCurrent(),false);
 evaluate(effect.expression.arguments[0].getText(ast),{...context,audioOnly:false,startAudioPreviewClock:()=>assert.fail('mixed必须继续用video timeupdate')})();
});

test('音频延迟play成功/失败不污染新scope，也不会让移除的旧元素继续响',async()=>{
 const pending=deferred(),session={scope:'/editor?a'},audio={currentTime:0,readyState:4,paused:true,play:()=>pending.promise,pause:()=>state.pauses++},clip={uid:'a',start:0,end:2,speed:1,volume:2},state={pauses:0,playing:true,error:''};
 const context={audioPlayReady:{current:new WeakMap()},audioPlayPending:{current:new WeakMap()},draftSession:{current:session},previewPlayback:{current:1},draftRef:{current:{audioTracks:[clip],settings:{audio:true}}},audioRefs:{current:new Map([['a',audio]])},audioMixer:{current:{setVolume:(_element,volume)=>assert.equal(volume,2)}},clipDuration:duration,mounted:{current:true},path:session.scope,setPlaying:value=>state.playing=value,setError:value=>state.error=value};
 declaration('syncAudio',context)(.5,true);context.draftSession.current={scope:'/editor?b'};pending.resolve();await settle();assert.equal(state.pauses,1);assert.equal(state.error,'');assert.equal(state.playing,true);
});

test('自绘preview metadata自动续播也按video/session/intent隔离旧拒绝',async()=>{
 const jsx=[];const visit=node=>{if(ts.isJsxSelfClosingElement(node)||ts.isJsxElement(node))jsx.push(node);ts.forEachChild(node,visit);};visit(workspace);
 const opening=node=>ts.isJsxElement(node)?node.openingElement:node,attr=(node,name)=>opening(node).attributes.properties.find(item=>ts.isJsxAttribute(item)&&item.name.text===name)?.initializer;
 const videoNode=jsx.find(node=>attr(node,'ref')?.expression?.getText(ast)==='previewBinding.current');assert.equal(attr(videoNode,'crossOrigin').text,'anonymous');
 const pending=deferred(),video={videoWidth:1280,videoHeight:720,play:()=>pending.promise,pause:()=>{}},session={scope:'/editor?old'},state={playing:true,error:''};
 const context={mounted:{current:true},draftSession:{current:session},previewPlayback:{current:1},preview:{current:video},path:session.scope,setEditorSourceSize:()=>{},clamp,displayClip:{start:0,end:2,speed:1,volume:1},displayBase:0,playhead:{current:0},audioMixer:{current:{setVolume:()=>{}}},draft:{settings:{audio:true}},playing:true,setPlaying:value=>state.playing=value,setError:value=>state.error=value};
 evaluate(attr(videoNode,'onLoadedMetadata').expression.getText(ast),context)({currentTarget:video});context.draftSession.current={scope:'/editor?new'};pending.reject(new Error('old metadata play'));await settle();assert.equal(state.playing,true);assert.equal(state.error,'');
});

function audioFixture(){
 const session={scope:'/editor?audio-only'},pending=[],state={position:0,playing:true,error:'',pauses:0};
 const clip={uid:'audio-a',id:'owned-a',start:0,end:2,speed:1,volume:1,offset:0};
 const audio={currentTime:0,readyState:0,paused:true,ended:false,play:()=>{const next=deferred();pending.push(next);audio.paused=false;return next.promise;},pause:()=>{audio.paused=true;state.pauses++;}};
 const context={draftSession:{current:session},mounted:{current:true},path:session.scope,previewPlayback:{current:1},audioPlayReady:{current:new WeakMap()},audioPlayPending:{current:new WeakMap()},audioRefs:{current:new Map([[clip.uid,audio]])},audioMixer:{current:{setVolume:()=>{},ready:()=>true}},draftRef:{current:{clips:[],audioTracks:[clip],settings:{audio:true}}},clipDuration:duration,setPlaying:value=>state.playing=value,setError:value=>state.error=value};
 return{session,pending,state,clip,audio,context,sync:(...args)=>declaration('syncAudio',context)(...args),advance:time=>declaration('audioClockCanAdvance',context)(time)};
}
test('音频play延迟超过总长及buffering不伪推进，真实ready后重新计时不补跑等待时间',async()=>{
 const a=audioFixture(),clock=clockFixture(a.advance);a.sync(0,true);assert.equal(a.pending.length,1);
 clock.tick(1500);clock.tick(3500);assert.equal(clock.state.position,0);assert.equal(clock.state.ended,0);
 a.audio.readyState=4;a.pending[0].resolve();await settle();clock.tick(3600);assert(Math.abs(clock.state.position-.1)<1e-6);
 a.audio.readyState=2;clock.tick(3900);clock.tick(5000);assert(Math.abs(clock.state.position-.1)<1e-6);
 a.audio.readyState=4;clock.tick(5200);assert(Math.abs(clock.state.position-.3)<1e-6);assert.equal(clock.state.ended,0);
});
test('RAF阻塞到原生音频自然结束后，从1.7秒同步到2秒并只结束一次',()=>{
 const a=audioFixture(),clock=clockFixture(a.advance);clock.state.position=1.7;a.audio.readyState=4;a.audio.currentTime=2;a.audio.ended=true;a.audio.paused=true;
 clock.tick(3200);clock.tick(3400);assert.equal(clock.state.position,2);assert.equal(clock.state.ended,1);assert.equal(clock.pending.size,0);
});
test('多个音频片段真实结束按先后终点推进，不跳过下一未就绪音频',()=>{
 const a=audioFixture();a.context.draftRef.current.audioTracks.push({...a.clip,uid:'audio-b',offset:2});a.audio.currentTime=2;a.audio.ended=true;
 assert.equal(a.advance(1.7),2);assert.equal(a.advance(2),false);assert.equal(a.advance(4),true);
});
test('显式seek精确重定位并换play意图，旧play成功不暂停新意图拥有的同一音频',async()=>{
 const a=audioFixture();a.audio.readyState=4;a.sync(0,true);assert.equal(a.pending.length,1);
 const context={...a.context,playing:true,total:2,lockedPreview:false,displayClip:null,displayBase:0,preview:{current:null},clamp,setResultPreview:()=>{},setPlayhead:value=>a.state.position=value,syncAudio:(...args)=>a.sync(...args)};
 declaration('seek',context)(.1);assert.equal(a.context.previewPlayback.current,2);assert.equal(a.audio.currentTime,.1);assert.equal(a.pending.length,2);
 a.pending[0].resolve();await settle();assert.equal(a.audio.paused,false);assert.equal(a.context.audioPlayReady.current.get(a.audio),undefined);
 a.pending[1].resolve();await settle();assert.equal(a.context.audioPlayReady.current.get(a.audio),2);assert.equal(a.advance(.1),true);
});
test('暂停的WebAudio context阻止假播放，恢复后才允许时钟前进',async()=>{
 const a=audioFixture();a.audio.readyState=4;a.sync(0,true);a.pending[0].resolve();await settle();a.context.audioMixer.current.ready=()=>false;assert.equal(a.advance(0),false);a.context.audioMixer.current.ready=()=>true;assert.equal(a.advance(0),true);
});
