import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate as tick} from 'node:timers/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';

// Run the production TSX and its real handlers; media/Fullscreen APIs are
// deterministic browser boundaries. No model service or media download is used.
const source=await readFile(new URL('../src/SourceVideoPlayer.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('SourceVideoPlayer.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const stripped=ast.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(ast).replace(/^export\s+(?:default\s+)?/,'' )).join('\n');
const compiled=ts.transpileModule(stripped,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const close=(actual,expected)=>assert(Math.abs(actual-expected)<1e-8,`${actual} should be approximately ${expected}`);

function harness(props={},options={}){
 const slots=[],effects=[],listeners=new Map(),afterUnmount=[],network=[];
 let cursor=0,tree,live=true,clock=1700000000000,propsNow={src:'/api/assets/actual/file',name:'真实片段',...props};
 const calls={play:0,pause:0,blurPause:0,load:0,frames:0,requestFullscreen:0,exitFullscreen:0,webkitFullscreen:0,onError:0};
 const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return[slots[index],value=>{if(!live)afterUnmount.push(index);slots[index]=typeof value==='function'?value(slots[index]):value;}];};
 const useRef=initial=>{const index=cursor++;return slots[index]??={current:initial};};
 const useEffect=(effect,deps)=>{const index=cursor++,previous=slots[index];if(!previous||deps.some((value,i)=>value!==previous.deps[i]))effects.push(()=>{previous?.cleanup?.();slots[index]={deps,cleanup:effect()};});};
 const emit=name=>{for(const listener of listeners.get(name)||[])listener();};
 const document={fullscreenElement:null,addEventListener:(name,listener)=>{if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(listener);},removeEventListener:(name,listener)=>listeners.get(name)?.delete(listener),exitFullscreen:async()=>{calls.exitFullscreen++;document.fullscreenElement=null;emit('fullscreenchange');}};
 const host={requestFullscreen:async()=>{calls.requestFullscreen++;document.fullscreenElement=host;emit('fullscreenchange');}};
 let media,background;
 const makeMedia=()=>{const attributes={};return{paused:true,ended:false,currentTime:0,duration:0,volume:1,muted:false,videoWidth:0,videoHeight:0,readyState:4,get src(){return attributes.src||'';},set src(value){attributes.src=value;},getAttribute:name=>attributes[name]??null,removeAttribute:name=>delete attributes[name],load:()=>{calls.load++;},play:()=>{calls.play++;return options.play?options.play():Promise.resolve();},pause:()=>{calls.pause++;media.paused=true;}};};
 media=makeMedia();background={width:160,height:90,getContext:()=>({drawImage:()=>{calls.frames++;}})};
 const context={React,useState,useRef,useEffect,document,DOMException,Date:{now:()=>clock},SourceIcon:({name,...props})=>React.createElement('svg',{'data-source-icon':name,...props}),fetch:(...args)=>{network.push(args);throw new Error('A player must not create network/model requests');}};
 const Component=new Function(...Object.keys(context),compiled+';return SourceVideoPlayer;')(...Object.values(context));
 const render=()=>{cursor=0;tree=Component({...propsNow,onError:()=>{calls.onError++;propsNow.onError?.();}});for(const node of walk(tree)){if(!node.props.ref)continue;if(node.type==='div'&&String(node.props.className||'').startsWith('source-video-player'))node.props.ref.current=host;if(node.type==='video'){node.props.ref.current=media;media.src=node.props.src;}if(node.type==='canvas')node.props.ref.current=background;}return tree;};
 const flush=()=>{for(let i=0;i<4;i++){for(const effect of effects.splice(0))effect();render();}return tree;};
 const settle=async()=>{await tick();return flush();};
 const find=predicate=>walk(tree).find(predicate);
 const button=label=>find(node=>node.type==='button'&&node.props['aria-label']===label);
 const input=label=>find(node=>node.type==='input'&&node.props['aria-label']===label);
 const main=()=>find(node=>node.type==='video'&&node.props.className==='svp-video');
 const event=(name)=>{main().props[name]({currentTarget:media});return flush();};
 const key=(key,child=false)=>{let prevented=false;tree.props.onKeyDown({key,target:child?{}:host,currentTarget:host,preventDefault:()=>prevented=true});flush();return prevented;};
 const update=(next,{replaceMedia=false}={})=>{if(replaceMedia)media=makeMedia();propsNow={...propsNow,...next};render();flush();};
 const unmount=()=>{live=false;for(const slot of slots)slot?.cleanup?.();effects.length=0;};
 render();flush();return{render,flush,settle,event,key,button,input,main,find,update,unmount,advance:ms=>clock+=ms,calls,network,listeners,afterUnmount,document,host,get media(){return media;},get background(){return background;},get tree(){return tree;},html:()=>renderToStaticMarkup(tree)};
}

test('播放/暂停/结束与真实媒体事件一致，结束后再次播放从头开始且不创建模型请求',async()=>{
 const h=harness();assert.equal(h.main().props.src,'/api/assets/actual/file');assert.equal(h.main().props.controls,undefined,'使用自定义控制条');assert(h.button('播放视频 真实片段'));assert(h.input('播放进度').props.disabled);
 h.button('播放视频 真实片段').props.onClick();await h.settle();assert.equal(h.calls.play,1);h.media.paused=false;h.event('onPlay');assert.match(h.tree.props.className,/svp-started/);assert.match(h.tree.props.className,/svp-playing/);assert(h.button('暂停'));assert.equal(h.button('播放视频 真实片段'),undefined);
 h.button('暂停').props.onClick();await h.settle();assert.equal(h.calls.pause,1);h.event('onPause');assert(h.button('播放'));assert(h.button('播放视频 真实片段'));
 h.media.ended=true;h.media.currentTime=12;h.event('onEnded');h.button('播放').props.onClick();await h.settle();assert.equal(h.media.currentTime,0);assert.equal(h.calls.play,2);assert.deepEqual(h.network,[]);
});

test('元数据/播放时钟驱动进度与可读时间；拖动、键盘seek均受实际时长边界约束',()=>{
 const h=harness();Object.assign(h.media,{duration:100,videoWidth:640,videoHeight:360,currentTime:10});h.event('onLoadedMetadata');h.event('onTimeUpdate');assert.equal(h.input('播放进度').props.disabled,false);assert.equal(h.input('播放进度').props.value,10);assert.equal(h.input('播放进度').props['aria-valuetext'],'00:10 / 01:40');assert.equal(h.calls.frames,1,'背景只绘制同一video的低分辨率canvas帧');
 h.input('播放进度').props.onChange({target:{value:'55.5'}});h.flush();close(h.media.currentTime,55.5);assert.equal(h.calls.frames,2);close(h.input('播放进度').props.value,55.5);
 assert.equal(h.key('ArrowLeft'),true);close(h.media.currentTime,50.5);assert.equal(h.key('ArrowRight',true),false,'输入/按钮自己的键盘事件不抢占');close(h.media.currentTime,50.5);
 h.media.currentTime=99;h.event('onTimeUpdate');h.key('ArrowRight');assert.equal(h.media.currentTime,100);h.media.currentTime=1;h.event('onTimeUpdate');h.key('ArrowLeft');assert.equal(h.media.currentTime,0);
 h.media.duration=Infinity;h.event('onDurationChange');assert.equal(h.input('播放进度').props.disabled,true);h.input('播放进度').props.onChange({target:{value:'50'}});assert.equal(h.media.currentTime,0);
});

test('音量、静音与恢复保留最后非零音量，并响应原生volumechange',()=>{
 const h=harness();h.input('音量').props.onChange({target:{value:'.25'}});assert.equal(h.media.volume,.25);assert.equal(h.media.muted,false);h.event('onVolumeChange');assert.equal(h.input('音量').props.value,.25);assert.match(h.html(),/svp-volume-low/);
 h.button('静音').props.onClick();assert.equal(h.media.muted,true);h.event('onVolumeChange');assert.equal(h.input('音量').props.value,0);assert(h.button('取消静音'));h.button('取消静音').props.onClick();assert.equal(h.media.muted,false);assert.equal(h.media.volume,.25);
 h.input('音量').props.onChange({target:{value:'0'}});h.event('onVolumeChange');h.button('取消静音').props.onClick();assert.equal(h.media.volume,.25,'零音量取消静音恢复先前非零值');h.event('onVolumeChange');assert.equal(h.key('m'),true);assert.equal(h.media.muted,true);
 h.media.muted=false;h.media.volume=.5;h.event('onVolumeChange');assert.match(h.html(),/svp-volume-mid/);h.media.volume=.9;h.event('onVolumeChange');assert.match(h.html(),/svp-volume-high/);
});

test('全屏进入/退出由fullscreenchange更新，移动webkit回退与不支持/拒绝有明确反馈',async()=>{
 const h=harness();h.button('全屏').props.onClick();await h.settle();assert.equal(h.calls.requestFullscreen,1);assert(h.button('退出全屏'));h.button('退出全屏').props.onClick();await h.settle();assert.equal(h.calls.exitFullscreen,1);assert(h.button('全屏'));
 delete h.host.requestFullscreen;h.media.webkitEnterFullscreen=()=>h.calls.webkitFullscreen++;h.key('f');await h.settle();assert.equal(h.calls.webkitFullscreen,1);delete h.media.webkitEnterFullscreen;h.button('全屏').props.onClick();await h.settle();assert.match(h.html(),/当前浏览器无法全屏/);
 h.host.requestFullscreen=async()=>{throw new Error('device rejected');};h.button('全屏').props.onClick();await h.settle();assert.match(h.html(),/未能进入全屏，请重试/);
});

test('播放失败和媒体错误如实反馈，AbortError不误报；成功重试清除播放错误',async()=>{
 let failure=new Error('blocked');const h=harness({}, {play:async()=>{if(failure)throw failure;}});h.button('播放视频 真实片段').props.onClick();await h.settle();assert.match(h.html(),/视频暂时无法播放/);failure=null;h.button('播放').props.onClick();await h.settle();assert(!h.html().includes('视频暂时无法播放'));
 h.event('onError');assert.equal(h.calls.onError,1);assert.match(h.html(),/视频无法播放，可以下载后查看/);
 const aborted=harness({}, {play:async()=>{throw new DOMException('changing source','AbortError');}});aborted.button('播放').props.onClick();await aborted.settle();assert.equal(aborted.find(node=>node.props.role==='alert'),undefined);
});

test('换源重置时间/播放状态并隔离旧play拒绝；卸载暂停媒体、移除监听且不写状态',async()=>{
 const pending=deferred(),h=harness({}, {play:()=>pending.promise});Object.assign(h.media,{duration:20,currentTime:7});h.event('onLoadedMetadata');h.event('onTimeUpdate');h.event('onPlay');h.media.paused=true;h.button('暂停').props.onClick();h.update({src:'/api/assets/next/file',name:'新片段'});assert.equal(h.main().props.src,'/api/assets/next/file');assert.equal(h.input('播放进度').props.value,0);assert.equal(h.input('播放进度').props['aria-valuetext'],'00:00 / 00:00');assert(h.button('播放视频 新片段'));assert.equal(h.calls.pause,1);assert.equal(h.calls.blurPause,0);
 pending.reject(new Error('old playback rejected'));await h.settle();assert.equal(h.find(node=>node.props.role==='alert'),undefined);
 const late=deferred(),closed=harness({}, {play:()=>late.promise});closed.button('播放').props.onClick();closed.unmount();late.reject(new Error('late rejected'));await tick();assert.deepEqual(closed.afterUnmount,[]);assert.equal(closed.calls.pause,1);assert.equal(closed.calls.blurPause,0);assert.equal(closed.calls.load,1,'卸载移除src并load以取消取流');assert.equal([...closed.listeners.values()].reduce((total,set)=>total+set.size,0),0);assert.deepEqual(closed.network,[]);
});

test('换源/卸载后的旧全屏拒绝不污染新视频或写已卸载状态',async()=>{
 const request=deferred(),h=harness();h.host.requestFullscreen=()=>request.promise;h.button('全屏').props.onClick();h.update({src:'/api/assets/next/file'});request.reject(new Error('old fullscreen rejected'));await h.settle();assert.equal(h.find(node=>node.props.role==='alert'),undefined);
 const late=deferred(),closed=harness();closed.host.requestFullscreen=()=>late.promise;closed.button('全屏').props.onClick();closed.unmount();late.reject(new Error('late fullscreen rejected'));await tick();assert.deepEqual(closed.afterUnmount,[]);
});

test('intrinsic模式使用实际视频尺寸且只渲染一个媒体源，非intrinsic背景不含可操作控件',()=>{
 const h=harness({intrinsic:true});Object.assign(h.media,{duration:2,videoWidth:480,videoHeight:854});h.event('onLoadedMetadata');assert.equal(h.tree.props.style['--svp-ratio'],480/854);assert.equal(walk(h.tree).filter(node=>node.type==='video').length,1);
 const normal=harness(),background=normal.find(node=>node.props.className==='svp-blur');assert.equal(background.type,'canvas');assert.equal(walk(normal.tree).filter(node=>node.type==='video').length,1);assert.equal(background.props['aria-hidden'],'true');assert.equal(background.props.src,undefined);assert.equal(background.props.controls,undefined);assert.deepEqual(normal.network,[]);
});


test('展示URL只转换自家UUID文件，保留查询参数与hash，local和外站地址不变',()=>{
 const get=new Function(compiled+';return videoDisplayUrl;')(),id='11111111-1111-4111-8111-111111111111',path='/api/assets/'+id+'/file';
 assert.equal(get(path,'https://owned.example'),path+'?playback=display');
 assert.equal(get(path+'?token=keep&foo=one#frame','https://owned.example'),path+'?token=keep&foo=one&playback=display#frame');
 assert.equal(get(path+'?playback=local&foo=one','https://owned.example'),path+'?playback=local&foo=one');
 assert.equal(get('https://owned.example'+path,'https://owned.example'),'https://owned.example'+path+'?playback=display');
 for(const source of ['https://other.example'+path,path+'/download','/api/outputs/'+id+'.mp4','/source/example.mp4',path+'?playback=local&playback=display'])assert.equal(get(source,'https://owned.example'),source);
});

test('背景timeupdate低频绘制，不开第二视频、不seek背景；页面隐藏时不绘制',()=>{
 const h=harness();Object.assign(h.media,{duration:20,videoWidth:1920,videoHeight:1080,currentTime:1});h.event('onLoadedData');
 assert.equal(h.calls.frames,1);assert.equal(h.background.width,160);assert.equal(h.background.height,90);
 for(let i=0;i<5;i++){h.advance(50);h.media.currentTime+=.05;h.event('onTimeUpdate');}assert.equal(h.calls.frames,1);
 h.advance(300);h.event('onTimeUpdate');assert.equal(h.calls.frames,2);
 h.document.hidden=true;h.advance(1000);h.event('onTimeUpdate');assert.equal(h.calls.frames,2);
 assert.equal(walk(h.tree).filter(node=>node.type==='video').length,1);assert.deepEqual(h.network,[]);
});

test('签名超过10分钟与媒体error只在用户再次播放时reload稳定display路由，不自动重试',async()=>{
 const path='/api/assets/11111111-1111-4111-8111-111111111111/file',h=harness({src:path});
 assert.equal(h.main().props.src,path+'?playback=display');h.advance(10*60*1000+1);assert.equal(h.calls.load,0);
 Object.assign(h.media,{currentTime:4,duration:9});h.button('播放').props.onClick();await h.settle();assert.equal(h.calls.load,1);assert.equal(h.calls.play,1);h.media.currentTime=0;h.event('onLoadedMetadata');assert.equal(h.media.currentTime,4);
 h.event('onError');await h.settle();assert.equal(h.calls.load,1,'error事件不自动重复网络请求');h.button('播放').props.onClick();await h.settle();assert.equal(h.calls.load,2);assert.equal(h.calls.play,2);
 const external=harness({src:'https://other.example/file.mp4?playback=display'});external.advance(20*60*1000);external.button('播放').props.onClick();await external.settle();assert.equal(external.calls.load,0,'外站URL不应用私有签名刷新策略');
});


test('签名过期后拖动进度先重新load稳定展示路由，恢复目标时间并保留暂停或播放状态',async()=>{
 const path='/api/assets/11111111-1111-4111-8111-111111111111/file';
 for(const playing of [false,true]){
  const h=harness({src:path});Object.assign(h.media,{duration:100,currentTime:10,paused:!playing});h.event('onLoadedMetadata');if(playing)h.event('onPlay');
  h.advance(11*60*1000);h.input('播放进度').props.onChange({target:{value:'65'}});await h.settle();
  assert.equal(h.calls.load,1);assert.equal(h.calls.play,playing?1:0,'暂停状态拖动不能自动开始播放');assert.equal(h.main().props.src,path+'?playback=display');
  h.media.currentTime=0;h.event('onLoadedMetadata');assert.equal(h.media.currentTime,65);assert.equal(h.find(node=>node.props.role==='alert'),undefined);
 }
});


test('背景canvas同时限制横竖边长，极端竖屏不生成大位图也不读取跨域像素',()=>{
 const paint=new Function(compiled+';return paintVideoFrame;')();let drawn=0;
 const canvas={width:1,height:1,getContext:()=>({drawImage:()=>drawn++})},node={readyState:4,videoWidth:240,videoHeight:1920};
 assert.equal(paint(canvas,node),true);assert.equal(canvas.width,20);assert.equal(canvas.height,160);assert.equal(drawn,1);
 node.readyState=1;assert.equal(paint(canvas,node),false);assert.equal(drawn,1);
});
