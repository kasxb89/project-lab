import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {creationTaskCover,creationTaskOutputs,creationPreviewTask,relatedCreationVideoTask,creationVideoToolPath,creationVideoInfo} from '../src/creation-task-preview.mjs';
import {canvasEditorImport} from '../src/processing-canvas-import.mjs';

const video={id:'0f06a0b7-c4bf-4861-acbd-f54b4ad931b0',name:'门店成片.mp4',mime:'video/mp4',url:'/api/assets/0f06a0b7-c4bf-4861-acbd-f54b4ad931b0/file',width:480,height:854,duration:25.06,size:19307078};
const segment={...video,id:'segment',name:'第1片段.mp4',outputRole:'segment',segmentIndex:0,start:0,end:15};
const final={...video,outputRole:'final'};
const task={id:'video-task',tool:'video',mode:'live',status:'succeeded',skill:'门店发现',assetIds:['image-a','image-b'],outputs:[segment,final],createdAt:'2026-10-28T07:13:59.552Z'};

test('受理任务与草稿绑定：等待、运行及结束均恢复同一任务，刷新不能跳回旧成片或别的项目',()=>{
 const previous={...task,id:'previous',createdAt:'2026-10-27T07:13:59Z'};
 const draft={generationTaskId:task.id,restoreVideo:true,selected:task.assetIds,skill:task.skill};
 for(const status of ['queued','running','succeeded','failed','cancelled']){
  const current={...task,status,outputs:status==='succeeded'?[final]:[]};
  assert.equal(creationPreviewTask([previous,current],draft),current);
  assert.equal(creationPreviewTask([previous,current],{...draft,selectedTaskId:previous.id}),previous);
 }
 assert.equal(creationPreviewTask([previous],draft),undefined,'指定任务不在当前账号任务清单中时不回退其他成片');
 assert.equal(creationPreviewTask([task],{restoreVideo:true,selected:[],skill:task.skill}),undefined,'空白新建草稿不关联上一项目');
 assert.equal(creationPreviewTask([task],{restoreVideo:true,selected:task.assetIds,skill:task.skill}),task,'旧草稿仍兼容原有成片恢复');
 const image={...task,id:'image-task',tool:'image',status:'running',outputs:[]};
 assert.equal(creationPreviewTask([task,image],{generationTaskId:image.id}),image,'图片等待状态同样随草稿恢复');
});

test('最近任务封面来自最终产物，原素材不能冒充成片；归档和不存在的产物不会播放',()=>{
 assert.equal(creationTaskCover(task).id,final.id);
 assert.equal(creationTaskCover({...task,outputs:[segment]}).id,segment.id);
 assert.equal(creationTaskCover({...task,outputs:[],assetIds:[video.id]},[video]),undefined);
 assert.equal(creationTaskCover({...task,mode:'mock'}),undefined);
 assert.deepEqual(creationTaskOutputs(task,[{...video,archived:true}]),[]);
 assert.deepEqual(creationTaskOutputs(task,[]),[]);
 const actual=creationTaskCover(task,[{...video,url:'/api/assets/owned-current/file',size:1}]);
 assert.equal(actual.url,'/api/assets/owned-current/file');assert.equal(actual.outputRole,'final');assert.equal(actual.size,1);
});

test('刷新恢复仅匹配相同技能与全部素材，不把别的项目或未合成片段当作当前成片',()=>{
 const draft={selected:['image-b','image-a'],skill:'门店发现'};
 const newer={...task,id:'newer',createdAt:'2026-10-28T08:13:59Z'};
 const unrelated={...newer,id:'unrelated',assetIds:['other-image']};
 assert.equal(relatedCreationVideoTask([task,unrelated,newer],draft).id,'newer');
 for(const changed of[{selected:[],skill:'门店发现'},{...draft,skill:'到店实录'},{...draft,selected:['image-a']}])assert.equal(relatedCreationVideoTask([task],changed),undefined);
 assert.equal(relatedCreationVideoTask([{...task,status:'failed'}],draft),undefined);
 assert.equal(relatedCreationVideoTask([{...task,outputs:[segment]}],draft),undefined);
 assert.equal(relatedCreationVideoTask([task],draft,[{...video,archived:true}]),undefined);
});

test('成片的四个工具入口携带同一原产物ID，剪辑台使用真实完整时长而非新建任务',()=>{
 const routes={editor:'/editor',quality:'/toolbox/video-quality-enhance',subtitle:'/toolbox/video-subtitle-erase',watermark:'/toolbox/video-watermark-remove'};
 for(const [tool,route]of Object.entries(routes)){const url=new URL(creationVideoToolPath(tool,video),'http://workspace.local');assert.equal(url.pathname,route);assert.equal(url.searchParams.get('assetId'),video.id);if(tool==='editor'){const restored=canvasEditorImport(url.searchParams,[video],()=> 'clip');assert.equal(restored.sourceId,video.id);assert.deepEqual(restored.clips,[{uid:'clip',id:video.id,start:0,end:25.06,speed:1,volume:1}]);}}
 assert.throws(()=>creationVideoToolPath('quality',{...video,archived:true}));assert.throws(()=>creationVideoToolPath('quality',{...video,mime:'image/png'}));assert.throws(()=>creationVideoToolPath('unknown',video));
});

test('预览尺寸按真实媒体元数据更新，不用请求中的分辨率冒充文件规格',()=>{
 const info=creationVideoInfo(video);assert.equal(info.ratio,'竖屏 9:16');assert.equal(info.resolution,'480p');assert.equal(info.format,'MP4');assert.equal(info.size,'18.41 MB');
 const decoded=creationVideoInfo({...video,width:undefined,height:undefined},{width:496,height:864});assert.equal(decoded.width,496);assert.equal(decoded.height,864);assert.equal(decoded.ratio,'竖屏 9:16');assert.equal(decoded.resolution,'480p');
 const absent=creationVideoInfo({...video,width:undefined,height:undefined,size:0});assert.equal(absent.ratio,'待读取');assert.equal(absent.size,'待读取');
});

const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
async function compileComponent(file,name,context){const text=await readFile(new URL('../src/'+file,import.meta.url),'utf8'),ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);assert.equal(ast.parseDiagnostics.length,0);const stripped=ast.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(ast).replace(/^export\s+(?:default\s+)?/,'' )).join('\n'),compiled=ts.transpileModule(stripped,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;return new Function(...Object.keys(context),compiled+';return '+name)(...Object.values(context));}
const icon=()=>null,SourceVideoPlayer=()=>null,MediaThumbnail=()=>null;

test('等待组件以真实排队/运行状态显示上下滚动素材，不提供独立演示或编造上游进度',async()=>{
 const Component=await compileComponent('CreationTaskStage.tsx','CreationTaskStage',{React,useState:initial=>[typeof initial==='function'?initial():initial,()=>{}],useRef:initial=>({current:initial}),useEffect:()=>{},createPixelFilm:()=>assert.fail('SSR must not create a canvas effect'),ChevronRight:icon,Clock3:icon,Pause:icon,Play:icon,RotateCcw:icon,Square:icon});
 for(const status of ['queued','running']){
  const value={...task,status,settings:{ratio:'16:9',resolution:'720p',duration:15},progress:null,stage:'等待服务商返回',events:[]};
  const nodes=walk(Component({task:value,modelName:'HappyWan Prime',referenceAssets:[]}));
  assert.equal(nodes[0].props['aria-label'],'生成任务状态');
  assert(nodes.some(node=>node.type==='h3'&&node.props.children==='HappyWan Prime'+(status==='queued'?' 等待生成':' 生成中')));
  assert(nodes.some(node=>node.type==='canvas'));
  const progress=nodes.find(node=>node.props.role==='progressbar');assert.equal(progress.props['aria-valuenow'],undefined);
  assert.equal(progress.props['aria-valuetext'],status==='queued'?'等待执行':'等待生成结果');
  assert(!nodes.some(node=>typeof node.props.children==='string'&&/动效预览|不扣费/.test(node.props.children)));
 }
});

test('真实预览组件：默认播最终成片、切片段立即换源，下载与工具操作跟随选中的同一文件',async()=>{
 const slots=[];let cursor=0;const useState=initial=>{const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return[slots[i],value=>slots[i]=typeof value==='function'?value(slots[i]):value];};
 const Component=await compileComponent('CreationVideoPreview.tsx','CreationVideoPreview',{React,useState,SourceIcon:icon,SourceVideoPlayer,MediaThumbnail,creationVideoInfo});
 const calls=[],render=()=>{cursor=0;return Component({outputs:[segment,final],onTool:(...values)=>calls.push(values)});};
 let tree=render(),nodes=walk(tree),player=nodes.find(node=>node.type===SourceVideoPlayer);assert.equal(player.props.src,video.url);assert(player.key.endsWith(video.id+video.url));
 const actions=nodes.find(node=>node.props['aria-label']==='视频结果操作'),buttons=walk(actions).filter(node=>node.type==='button');assert.equal(buttons.length,4);for(const button of buttons)button.props.onClick();assert.deepEqual(calls.map(([tool])=>tool),['editor','quality','subtitle','watermark']);assert(calls.every(([,asset])=>asset.id===video.id));assert.equal(nodes.find(node=>node.type==='a').props.href,video.url+'?download=1');assert.equal(nodes.find(node=>node.type==='a').props.download,video.name);
 player.props.onMetadata({width:496,height:864,duration:25.1});tree=render();assert.equal(tree.props.children[1].props.style.aspectRatio,496/864);
 walk(tree).find(node=>node.type==='button'&&node.props['aria-label']==='预览 片段 1').props.onClick();tree=render();nodes=walk(tree);player=nodes.find(node=>node.type===SourceVideoPlayer);assert.equal(player.props.src,segment.url);assert.equal(player.props.name,segment.name);assert.equal(tree.props.children[1].props.style.aspectRatio,480/854,'旧成片的解码尺寸不污染新片段');assert(nodes.some(node=>node.type==='p'&&node.props.className==='creation-video-part-note'));
 walk(nodes.find(node=>node.props['aria-label']==='视频结果操作')).find(node=>node.type==='button').props.onClick();assert.equal(calls.at(-1)[1].id,segment.id);assert(!nodes.some(node=>typeof node.props.children==='string'&&/示意|模拟/.test(node.props.children)));
});

async function thumbnailHarness(initial=video){
 const helpers={};for(const name of ['videoDisplayUrl','paintVideoFrame','releaseVideoSource'])helpers[name]=await compileComponent('SourceVideoPlayer.tsx',name,{});
 const slots=[],pending=[];let cursor=0,tree,asset=initial,observed,disconnected=0,mediaRef;
 const calls={pause:0,load:0,draw:0};const attributes={};
 const media={duration:25,currentTime:0,readyState:4,videoWidth:640,videoHeight:360,seeking:false,pause:()=>calls.pause++,getAttribute:name=>attributes[name]??null,removeAttribute:name=>delete attributes[name],load:()=>calls.load++};
 const canvas={width:1,height:1,getContext:()=>({drawImage:()=>calls.draw++})},host={};
 const useState=initial=>{const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return[slots[i],value=>slots[i]=typeof value==='function'?value(slots[i]):value];};
 const useRef=initial=>{const i=cursor++;return slots[i]??={current:initial};};
 const useEffect=(effect,deps)=>{const i=cursor++,old=slots[i];if(!old||deps.some((value,index)=>old.deps[index]!==value))pending.push(()=>{old?.cleanup?.();slots[i]={deps,cleanup:effect()};});};
 class IntersectionObserver{constructor(callback){observed=callback;}observe(){}disconnect(){disconnected++;}}
 const Component=await compileComponent('MediaThumbnail.tsx','MediaThumbnail',{React,useState,useRef,useEffect,IntersectionObserver,AudioLines:icon,LoaderCircle:icon,...helpers});
 const render=()=>{cursor=0;if(mediaRef)mediaRef.current=null;tree=Component({asset});for(const node of walk(tree))if(node.props.ref){if(node.type==='canvas')node.props.ref.current=canvas;else if(node.type==='video'){node.props.ref.current=media;mediaRef=node.props.ref;attributes.src=node.props.src;}else node.props.ref.current=host;}return tree;};
 const flush=()=>{for(let i=0;i<4;i++){render();for(const effect of pending.splice(0))effect();}return render();};
 flush();return{flush,observe:visible=>{observed([{isIntersecting:visible}]);return flush();},update:next=>{asset=next;return flush();},frame:()=>walk(tree).find(node=>node.type==='video'),get tree(){return tree;},media,canvas,calls,get disconnected(){return disconnected;},unmount:()=>{for(const slot of slots)slot?.cleanup?.();}};
}

test('封面按视口取真实首帧，转换本地canvas后卸载视频并释放src，跨域只显示不readback',async()=>{
 const h=await thumbnailHarness();assert.equal(h.frame(),undefined);h.observe(true);let frame=h.frame();
 assert.equal(frame.props.src,video.url+'?playback=display');assert.equal(frame.props.muted,true);assert.equal(frame.props.autoPlay,undefined);assert.equal(frame.props.crossOrigin,undefined);assert.equal(frame.props.controls,undefined);assert.equal(h.disconnected,0,'持续观察离屏而不是首次可见后disconnect');
 frame.props.onLoadedMetadata({currentTarget:h.media});assert.equal(h.media.currentTime,.1);frame.props.onSeeked({currentTarget:h.media});h.flush();
 assert.equal(h.calls.draw,1);assert.equal(h.canvas.width,320);assert.equal(h.canvas.height,180);assert.equal(h.frame(),undefined);assert.equal(h.calls.load,1);assert.equal(h.media.getAttribute('src'),null);
 const poster=walk(h.tree).find(node=>node.type==='canvas');assert.equal(poster.props.hidden,false);assert.match(h.tree.props.className,/ready/);
 frame.props.onError();h.flush();assert(!walk(h.tree).some(node=>node.props.children==='封面读取失败'),'主动释放src后的晚到错误不污染已保存首帧');
 h.observe(false);h.observe(true);assert.equal(h.frame(),undefined);assert.equal(h.calls.load,1,'离屏后返回继续用现canvas，不重新拉视频');h.unmount();assert.equal(h.disconnected,1);
});

test('未完成的封面离屏立即取消取流，重新可见才重试，失败提示不冒用其他图片',async()=>{
 const h=await thumbnailHarness();h.observe(true);assert(h.frame());h.observe(false);assert.equal(h.frame(),undefined);assert.equal(h.calls.load,1);assert.equal(h.media.getAttribute('src'),null);
 h.observe(true);const frame=h.frame();assert(frame);frame.props.onError();h.flush();assert(walk(h.tree).some(node=>node.props.children==='封面读取失败'));assert(!walk(h.tree).some(node=>node.type==='img'));h.unmount();
});

test('换素材立即隐藏旧canvas，并等新素材进入视口后才解码；旧回调不污染新封面',async()=>{
 const h=await thumbnailHarness();h.observe(true);const old=h.frame();old.props.onSeeked({currentTarget:h.media});h.flush();assert.match(h.tree.props.className,/ready/);
 const next={...video,id:'22222222-2222-4222-8222-222222222222',url:'/api/assets/22222222-2222-4222-8222-222222222222/file'};h.update(next);assert.equal(h.frame(),undefined);assert.equal(walk(h.tree).find(node=>node.type==='canvas').props.hidden,true);old.props.onSeeked({currentTarget:h.media});h.flush();assert(!h.tree.props.className.includes(' ready'));h.observe(true);assert.equal(h.frame().props.src,next.url+'?playback=display');h.unmount();
});

test('原片对照折叠时不挂播放器，展开才显示真实原片与下载，关闭立即卸载',async()=>{
 const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let details;
 const visit=node=>{if(ts.isJsxElement(node)&&node.openingElement.tagName.getText(ast)==='details'&&node.openingElement.attributes.properties.some(property=>property.name?.text==='className'&&ts.isStringLiteral(property.initializer)&&property.initializer.text==='creation-replacement-source-compare'))details=node;ts.forEachChild(node,visit);};visit(ast);assert(details);
 const compiled=ts.transpileModule('const element='+details.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
 const Media=()=>null;let sourceCompareOpen='';const task={id:'owned-selected-task'},taskReference={...video,id:'original-video',url:'/api/assets/original-video/file'};
 const render=()=>new Function('React','task','taskReference','sourceCompareOpen','setSourceCompareOpen','Media','Download',compiled+';return element;')(React,task,taskReference,sourceCompareOpen,value=>sourceCompareOpen=value,Media,icon);
 let tree=render();assert.equal(tree.props.open,false);assert(!walk(tree).some(node=>node.type===Media));tree.props.onToggle({currentTarget:{open:true}});tree=render();assert.equal(tree.props.open,true);assert.equal(walk(tree).find(node=>node.type===Media).props.asset,taskReference);assert.equal(walk(tree).find(node=>node.type==='a').props.href,taskReference.url+'?download=1');assert.equal(walk(tree).find(node=>node.type==='a').props.download,taskReference.name);
 tree.props.onToggle({currentTarget:{open:false}});tree=render();assert.equal(tree.props.open,false);assert(!walk(tree).some(node=>node.type===Media));
});

test('资产库与选择器的视频卡片委托同一按需首帧封面，不立即创建裸video',async()=>{
 for(const [file,name,context] of [['AssetsWorkspace.tsx','AssetPreview',{mediaType:asset=>asset.mime.startsWith('video/')?'video':'image'}],['AssetPicker.tsx','Preview',{kindOf:asset=>asset.mime.startsWith('video/')?'video':'image'}]]){
  const source=await readFile(new URL('../src/'+file,import.meta.url),'utf8'),ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),declaration=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name),Thumbnail=()=>null;
  const compiled=ts.transpileModule(declaration.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
  const Component=new Function('React','MediaThumbnail',...Object.keys(context),compiled+';return '+name)(React,Thumbnail,...Object.values(context));
  const element=Component({asset:video});assert.equal(element.type,Thumbnail);assert.equal(element.props.asset,video);assert.deepEqual(element.props.style,{width:'100%',height:'100%',borderRadius:'inherit'});assert(!walk(element).some(node=>node.type==='video'));
 }
});
