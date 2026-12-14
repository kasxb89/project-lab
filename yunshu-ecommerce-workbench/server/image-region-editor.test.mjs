import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import * as region from '../src/image-region-edit.mjs';
import { withRegionSubmitLock } from '../src/region-submit-lock.mjs';
import { IDBFactory } from 'fake-indexeddb';

const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const asset=n=>({id:id(n),name:`图片${n}.png`,mime:'image/png',kind:'product',url:`/api/assets/${id(n)}/file`,size:1024,createdAt:'2026-10-21T00:00:00Z'});
const model={id:'actual-image-model',name:'真实图片模型',kind:'image',executionMode:'live',capabilities:{maxImages:4,resolutions:['1k'],ratios:['1:1','16:9']}};
const quote={enabled:true,chargeable:true,credits:2,availableCredits:10,sufficientBalance:true,components:[],fingerprint:'verified-quote'};
const storage=()=>{const values=new Map();return{getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value),values};};
function serialLocks(){const tails=new Map();let held=0;return{get held(){return held;},request(key,callback){const pending=(tails.get(key)||Promise.resolve()).then(async()=>{held++;try{return await callback();}finally{held--;}});tails.set(key,pending.catch(()=>{}));return pending;}};}

test('画布坐标按实际显示尺寸和缩放还原到原始像素，边界钳制；损坏或过量笔画不恢复',()=>{
  assert.deepEqual(region.regionPoint(210,120,{left:10,top:20,width:400,height:200},1600,800),{x:800,y:400});
  assert.deepEqual(region.regionPoint(410,220,{left:10,top:20,width:800,height:400},1600,800),{x:800,y:400});
  assert.deepEqual(region.regionPoint(-10,999,{left:10,top:20,width:400,height:200},1600,800),{x:0,y:800});
  const stroke={size:20,points:[{x:5,y:6}]};assert.deepEqual(region.normalizeRegionStrokes([stroke],20,20),[stroke]);assert.notEqual(region.normalizeRegionStrokes([stroke],20,20)[0],stroke);
  for(const value of [[{...stroke,points:[{x:21,y:2}]}],[{...stroke,size:NaN}],Array(301).fill(stroke)])assert.deepEqual(region.normalizeRegionStrokes(value,20,20),[]);
  assert.throws(()=>region.validateRegionSource(asset(1),4097,1),/4096/);assert.deepEqual(region.validateRegionSource(asset(1),4096,4096),{width:4096,height:4096});assert.throws(()=>region.canonicalRegionAssetUrl({...asset(1),id:'../../secret'}),/已保存/);
});

test('实际Canvas绘制路径没有背景填充，点击有圆形笔迹、连线使用round caps，颜色按蒙版/guide明确传入',()=>{
  const calls=[],context=new Proxy({}, {set(target,key,value){calls.push([key,value]);target[key]=value;return true;},get(target,key){return target[key]||((...args)=>calls.push([key,...args]));}});
  region.drawRegionStrokes(context,[{size:40,points:[{x:100,y:120},{x:200,y:220}]}],'#ffffff');
  assert(calls.some(item=>item[0]==='arc'&&item[1]===100&&item[2]===120&&item[3]===20));assert(calls.some(item=>item[0]==='lineTo'&&item[1]===200));assert(calls.some(item=>item[0]==='lineCap'&&item[1]==='round'));assert(!calls.some(item=>item[0]==='fillRect'),'透明蒙版绝不填充背景');
});

test('请求保留真实原图/mask/guide UUID与会话；mask不占上游参考额度，whole-image也带安全region上下文',()=>{
  const request=region.buildRegionRequest({source:asset(1),sessionId:id(20),prompt:'只修改杯把',model,mask:asset(2),guide:asset(3),references:[asset(4),asset(5)]});
  assert.deepEqual(request.assetIds,[id(1),id(2),id(3),id(4),id(5)]);assert.deepEqual(request.regionEdit,{sourceId:id(1),sessionId:id(20),maskId:id(2),guideId:id(3)});assert.equal(request.settings.ratio,'auto');assert.equal(request.settings.imageResolution,'1k');assert.equal(request.settings.format,'png');
  const whole=region.buildRegionRequest({source:asset(1),sessionId:id(20),prompt:'全图调亮',model,references:[asset(4)]});assert.deepEqual(whole.regionEdit,{sourceId:id(1),sessionId:id(20)});assert.deepEqual(whole.assetIds,[id(1),id(4)]);assert(!('composited'in whole.regionEdit));
  assert.throws(()=>region.buildRegionRequest({source:asset(1),prompt:'修改',model,mask:asset(2)}),/同时/);
  assert.throws(()=>region.buildRegionRequest({source:asset(1),prompt:'修改',model,guide:asset(3),mask:asset(2),references:[asset(4),asset(5),asset(6)]}),/最多/);
  assert.throws(()=>region.buildRegionRequest({source:asset(1),prompt:'修改',model:{...model,executionMode:'mock'}}),/真实图片模型/);
});

test('提交先复核报价、持久化意图再POST，双击不重入；known任务保存失败仍不能重POST',async()=>{
  const calls=[];let resolveGenerate;
  const submitter=region.createRegionSubmitter({quote:async()=>{calls.push('quote');return quote;},writeIntent:async()=>calls.push('durable-intent'),generate:async request=>{calls.push('post');assert.equal(request.quoteFingerprint,quote.fingerprint);return new Promise(resolve=>{resolveGenerate=resolve;});},saveTask:async()=>{calls.push('task-id');throw new Error('保存暂时失败');}});
  const pending=submitter.submit({tool:'image'},quote);await delay(0);await assert.rejects(submitter.submit({},quote),/不要重复/);assert.deepEqual(calls,['quote','durable-intent','post']);resolveGenerate({id:id(30)});await assert.rejects(pending,/保存暂时失败/);assert.equal(submitter.state,'known');await assert.rejects(submitter.submit({},quote),/不要重复/);assert.equal(calls.filter(value=>value==='post').length,1);
});

test('持久化失败/报价变化/余额不足零POST；未知POST、关闭后创建意图不能自动重发',async()=>{
  for(const variation of ['persist','changed','balance']){
    let posts=0;const current={...quote,...(variation==='changed'?{fingerprint:'changed'}:{}),...(variation==='balance'?{sufficientBalance:false}:{})};
    const submitter=region.createRegionSubmitter({quote:async()=>current,writeIntent:async()=>{if(variation==='persist')throw new Error('磁盘失败');},generate:async()=>{posts++;return{id:id(31)};},saveTask:async()=>{}});
    await assert.rejects(submitter.submit({},quote),variation==='persist'?/磁盘失败/:/报价已变化/);assert.equal(posts,0);assert.equal(submitter.state,'idle');
  }
  let posts=0;const unknown=region.createRegionSubmitter({quote:async()=>quote,writeIntent:async()=>{},generate:async()=>{posts++;throw new Error('网络响应丢失');},saveTask:async()=>{}});await assert.rejects(unknown.submit({},quote),/丢失/);assert.equal(unknown.state,'unknown');await assert.rejects(unknown.submit({},quote),/不要重复/);assert.equal(posts,1);
  let active=true;const closed=region.createRegionSubmitter({quote:async()=>quote,writeIntent:async()=>{active=false;},generate:async()=>{posts++;},saveTask:async()=>{},isActive:()=>active});await assert.rejects(closed.submit({},quote),/编辑器已关闭/);assert.equal(posts,1);assert.equal(closed.state,'unknown');
});

test('跨窗口意图检查和重启查询恢复不允许以编辑草稿覆盖已提交状态',()=>{
  const saved=storage(),checkpoint={operationId:id(40),updatedAt:new Date().toISOString(),submissionIntent:true};region.claimRegionIntent(saved,'scope',checkpoint);assert.throws(()=>region.claimRegionIntent(saved,'scope',checkpoint),/已经保存/);
  assert.throws(()=>region.claimRegionIntent(saved,'scope',{...checkpoint,operationId:id(41),updatedAt:new Date(Date.now()+60000).toISOString()}),/另一窗口/,'不同operationId也不能覆盖已有意图');
  assert.equal(region.regionRecoveryState(checkpoint),'unknown');assert.equal(region.regionRecoveryState({...checkpoint,taskId:id(30)}),'query');assert.equal(region.regionRecoveryState({}),'editing');saved.setItem('scope','{bad');assert.throws(()=>region.claimRegionIntent(saved,'scope',checkpoint),/无法读取/);
});

test('交错并发：B读取旧草稿→A持久claim并POST→B延迟autosave不能擦掉意图，同操作两controller总共一次POST',async()=>{
  const local=storage(),locks=serialLocks(),key='interleaving',state=region.createRegionCheckpointStorage({storage:local,key,withLock:locks.request});
  const original={tool:'region-edit',sourceId:id(1),operationId:id(70),updatedAt:new Date().toISOString(),prompt:'最初描述'};await state.saveEditing(original);const staleB={...state.read(),prompt:'B窗口延迟自动保存'};
  let didClaim;const claimed=new Promise(resolve=>{didClaim=resolve;});let posts=0;
  const submitter=()=>region.createRegionSubmitter({quote:async()=>quote,writeIntent:async request=>{await state.claim({...original,submissionIntent:true,request});didClaim();},generate:async()=>{posts++;return{id:id(30)};},saveTask:async task=>{await state.patch(original.operationId,{taskId:task.id});}});
  const a=submitter(),b=submitter(),pendingA=a.submit({prompt:'确认描述'},quote);await claimed;
  await assert.rejects(state.saveEditing(staleB),/已经保存/);await assert.rejects(b.submit({},quote),/已经保存/);await pendingA;
  assert.equal(state.read().submissionIntent,true);assert.equal(state.read().taskId,id(30));assert.equal(posts,1);assert.equal(state.read().prompt,'最初描述');
  await state.patch(original.operationId,{deliveredTaskId:id(30)});await assert.rejects(state.saveEditing(staleB),/已经保存/);assert.equal(state.read().deliveredTaskId,id(30));
});

test('所有同key写都在同锁：读旧草稿时插入claim请求只能排队，迟到restore/patch不能回退task/delivery',async()=>{
  const local=storage(),locks=serialLocks(),key='atomic-writers';let inject,request;
  const protectedStorage={getItem:key=>{assert(locks.held,'get/parse/set复合操作必须处在锁内');const value=local.getItem(key);if(inject){const callback=inject;inject=null;callback();}return value;},setItem:(key,value)=>{assert(locks.held,'每一种实际写必须持锁');local.setItem(key,value);}};
  const state=region.createRegionCheckpointStorage({storage:protectedStorage,key,withLock:locks.request}),original={sourceId:id(1),operationId:id(71),updatedAt:new Date().toISOString()};await state.saveEditing(original);
  inject=()=>{request=state.claim({...original,submissionIntent:true});};await state.saveEditing({...original,prompt:'旧草稿写入先于claim完成'});await request;
  await state.patch(original.operationId,{recordId:id(50),taskId:id(30)});await state.patch(original.operationId,{deliveredTaskId:id(30)});await state.restore(original);
  const actual=JSON.parse(local.getItem(key));assert.equal(actual.submissionIntent,true);assert.equal(actual.taskId,id(30));assert.equal(actual.deliveredTaskId,id(30));await assert.rejects(state.patch(original.operationId,{taskId:id(31)}),/不能替换/);
});

test('新操作锁内重新查询安全终态；query未知/已有upstream ID、状态变running或刷新失败均不能清除旧intent',async()=>{
  const local=storage(),locks=serialLocks(),key='new-operation',state=region.createRegionCheckpointStorage({storage:local,key,withLock:locks.request});const original={sourceId:id(1),sessionId:id(20),operationId:id(72),taskId:id(30),submissionIntent:true,updatedAt:new Date().toISOString()};await state.restore(original);
  const next={sourceId:id(1),sessionId:id(20),operationId:id(73),updatedAt:new Date().toISOString()};
  for(const task of [{id:id(30),status:'running'},{id:id(30),status:'failed',billingSubmission:'unknown'},{id:id(30),status:'cancelled',billingSubmission:'none',checkpoint:{taskIds:{'image:0':'submitted-upstream'}}}]){await assert.rejects(state.startNew(original.operationId,next,async()=>{assert(locks.held);return task;}),/未核对/);assert.equal(state.read().submissionIntent,true);}
  await assert.rejects(state.startNew(original.operationId,next,async()=>{throw new Error('GET响应丢失');}),/GET响应丢失/);assert.equal(state.read().operationId,original.operationId);
  let release,started;const querying=new Promise(resolve=>{started=resolve;});const fresh=state.startNew(original.operationId,next,async taskId=>{assert.equal(taskId,id(30));started();return new Promise(resolve=>{release=()=>resolve({id:taskId,status:'succeeded'});});});await querying;
  const lateAutosave=state.saveEditing({...original,submissionIntent:false,taskId:undefined});release();await fresh;await assert.rejects(lateAutosave,/另一窗口/);assert.equal(state.read().operationId,next.operationId);assert.equal(state.read().submissionIntent,undefined);
});

test('稳定用户引用编号：仅@图片N映射一次，有mask原图1/标注2/额外3；普通数字不动，重新规划不累加',()=>{
  const prompt='参考@图片1 的杯子和@图片2 的背景，再用@图片3 的颜色；图片2不是引用，2026、2.5、12都保留。';
  const input={source:asset(1),prompt,model,references:[asset(4),asset(5)]},whole=region.buildRegionRequest(input),masked=region.buildRegionRequest({...input,mask:asset(2),guide:asset(3)});
  assert.equal(whole.prompt,prompt);assert.equal(masked.prompt,'参考@图片1 的杯子和@图片3 的背景，再用@图片4 的颜色；图片2不是引用，2026、2.5、12都保留。');assert.equal(input.prompt,prompt);assert.equal(region.buildRegionRequest({...input,mask:asset(2),guide:asset(3)}).prompt,masked.prompt);
  assert.throws(()=>region.buildRegionRequest({...input,prompt:'@图片4 不存在'}),/不存在/);
});

// Exercise the real TSX handlers with fake browser Canvas/HTTP surfaces. The
// generated blobs stay local; no browser automation or upstream is invoked.
const source=await readFile(new URL('../src/ImageRegionEditor.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('ImageRegionEditor.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);assert.equal(ast.parseDiagnostics.length,0);
const code=ast.statements.filter(node=>!ts.isImportDeclaration(node)&&!ts.isExportAssignment(node)).map(node=>node.getText(ast).replace(/^export\s+(?:default\s+)?/,'')).join('\n');
const compiled=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const text=node=>React.Children.toArray(node.props.children).map(child=>typeof child==='string'||typeof child==='number'?child:React.isValidElement(child)?text(child):'').join('');
function harness({saved,generate,initialTask,operationTask,localStore,lockManager,indexedDBFactory,records=[]}={}){
  const slots=[],effects=[],calls=[],contexts=[],local=localStore||storage(),locks=indexedDBFactory?undefined:lockManager||serialLocks();if(saved)local.setItem('image-region.'+id(1)+'.standalone',JSON.stringify(saved));let cursor=0,tree,focusRuns=0;
  const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return[slots[index],value=>{slots[index]=typeof value==='function'?value(slots[index]):value;}];};
  const useRef=initial=>{const index=cursor++;if(!(index in slots))slots[index]={current:initial};return slots[index];};
  const useEffect=(effect,deps)=>{const index=cursor++,previous=slots[index];if(!previous||!deps||deps.some((value,i)=>value!==previous.deps[i]))effects.push(()=>{previous?.cleanup?.();slots[index]={deps,cleanup:effect()};});};
  class Image {naturalWidth=800;naturalHeight=600;set src(value){if(value)queueMicrotask(()=>this.onload?.());}}
  const document={activeElement:null,body:{style:{overflow:''}},addEventListener:()=>{focusRuns++;},removeEventListener:()=>{},createElement:kind=>{assert.equal(kind,'canvas');const draws=[],context={save:()=>{},restore:()=>{},clearRect:(...args)=>draws.push(['clear',...args]),drawImage:(...args)=>draws.push(['image',...args]),beginPath:()=>{},arc:()=>{},fill:()=>{},moveTo:()=>{},lineTo:()=>{},stroke:()=>{}};contexts.push({draws,context});return{width:0,height:0,getContext:()=>context,toBlob:callback=>callback(new Blob(['local-canvas-png'],{type:'image/png'}))};}};
  const workspaceApi={records:async()=>records,create:async(type,value)=>{calls.push(['persist',value]);return{id:id(50),data:value.data};},save:async(type,recordId,value)=>{calls.push(['save',value]);return{id:recordId,...value};},generate:async request=>{calls.push(['generate',request]);return generate?generate(request):{id:id(30),tool:'image',status:'succeeded',progress:100,stage:'编辑完成',outputs:[asset(8)],mode:'live',metadata:{regionEdit:{sourceId:id(1),composited:!!request.regionEdit.maskId,wholeImage:!request.regionEdit.maskId}}};},task:async taskId=>{calls.push(['get',taskId]);return initialTask||{id:taskId,status:'failed',outputs:[],progress:0,error:'保留失败记录'};},cancel:async()=>{}};
  const api={assets:async()=>[asset(1),asset(4)],upload:async(file,kind,metadata)=>{calls.push(['upload',{file,kind,metadata}]);return{...asset(calls.filter(item=>item[0]==='upload').length+100),name:file.name};}};
  const Icon=props=>React.createElement('svg',props),Empty=()=>null;
  const context={React,useState,useRef,useEffect,createPortal:value=>value,Image,document,HTMLElement:class{},localStorage:local,navigator:{locks},crypto,Blob,File,api,workspaceApi,workspaceStorageKey:value=>value,workspaceRequest:async path=>{if(path.startsWith('/api/creative/region-operations/')){calls.push(['get-operation',path]);if(!operationTask)throw new Error('未找到已创建的任务，不会自动发送');return operationTask;}return{images:[model],videos:[]};},accountApi:{quote:async request=>{calls.push(['quote',request]);return quote;}},validCreativeQuote:value=>!!value?.fingerprint,creativeQuoteLabel:value=>'预估 '+value.credits+' 积分',AssetPicker:Empty,MediaPreviewDialog:Empty,SpeechPromptInput:Empty,...region,withRegionSubmitLock:(key,callback)=>withRegionSubmitLock(key,callback,{navigator:{locks},indexedDB:indexedDBFactory}),...Object.fromEntries(['ArrowUp','Check','LoaderCircle','Plus','RotateCcw','Undo2','X'].map(name=>[name,Icon]))};
  const Component=new Function(...Object.keys(context),compiled+';return ImageRegionEditor;')(...Object.values(context));
  const props={asset:asset(1),onClose:()=>calls.push(['close']),onResult:(output,task)=>calls.push(['result',output,task])};
  const render=()=>{cursor=0;tree=Component(props);return tree;};
  const flush=async()=>{for(let i=0;i<5;i++){for(const effect of effects.splice(0))effect();await delay(0);render();}};
  const find=predicate=>walk(tree).find(predicate),button=label=>find(node=>node.type==='button'&&(node.props['aria-label']===label||text(node)===label));render();
  return{props,calls,contexts,local,render,flush,find,button,focusRuns:()=>focusRuns,html:()=>renderToStaticMarkup(tree),cleanup:()=>{for(const slot of slots)slot?.cleanup?.();}};
}

test('实际TSX无笔画不伪造mask：报价后仍零生成，用户确认后一次POST，全图结果先实际decode再回调',async()=>{
  const h=harness();try{await h.flush();assert.match(h.html(),/尚未涂抹/);h.find(node=>node.type==='textarea').props.onChange({target:{value:'将背景改为赤陶橙'}});await h.flush();h.button('发送图片编辑').props.onClick();await h.flush();assert.equal(h.calls.filter(item=>item[0]==='generate').length,0);assert.equal(h.calls.filter(item=>item[0]==='upload').length,0);assert.match(h.html(),/确认全图精修/);
    h.button('确认并发送一次').props.onClick();h.button('确认并发送一次').props.onClick();await h.flush();const post=h.calls.find(item=>item[0]==='generate');assert.equal(h.calls.filter(item=>item[0]==='generate').length,1);assert.deepEqual(post[1].regionEdit,{sourceId:id(1)});assert.deepEqual(post[1].assetIds,[id(1)]);assert(h.calls.findIndex(item=>item[0]==='persist')<h.calls.findIndex(item=>item[0]==='generate'));assert.equal(h.calls.filter(item=>item[0]==='result').length,1);assert.equal(h.calls.find(item=>item[0]==='result')[1].id,id(8));
    const focus=h.focusRuns();h.props.onClose=()=>{};h.render();await h.flush();assert.equal(h.focusRuns(),focus,'父组件poll重渲染不抢焦点');
  }finally{h.cleanup();}
});

test('实际TSX涂抹导出同源像素mask/红guide且透明清底，撤销/清空真实改变发送模式',async()=>{
  const h=harness();try{await h.flush();const canvas=h.find(node=>node.type==='canvas'),target={getBoundingClientRect:()=>({left:0,top:0,width:400,height:300}),setPointerCapture:()=>{},releasePointerCapture:()=>{}};const event={button:0,clientX:100,clientY:120,pointerId:1,currentTarget:target,preventDefault:()=>{}};
    canvas.props.onPointerDown(event);canvas.props.onPointerMove({...event,clientX:180});canvas.props.onPointerUp(event);await h.flush();assert.match(h.html(),/仅涂抹区域将替换/);h.button('撤销上一笔').props.onClick();await h.flush();assert.match(h.html(),/尚未涂抹/);h.find(node=>node.type==='canvas').props.onPointerDown(event);h.find(node=>node.type==='canvas').props.onPointerUp(event);await h.flush();
    h.find(node=>node.type==='textarea').props.onChange({target:{value:'把涂抹的背景改成橙色'}});await h.flush();h.button('发送图片编辑').props.onClick();await h.flush();const uploads=h.calls.filter(item=>item[0]==='upload');assert.equal(uploads.length,2);assert(uploads.every(item=>item[1].file.type==='image/png'));assert.deepEqual(uploads[0][1].metadata,{width:800,height:600});assert.deepEqual(h.contexts[0].draws[0],['clear',0,0,800,600]);assert.equal(h.contexts[0].context.fillStyle,'#ffffff');assert.equal(h.contexts[1].draws[0][0],'image');assert.equal(h.contexts[1].context.fillStyle,'rgba(255,0,0,.45)');
    const request=h.calls.find(item=>item[0]==='quote')[1];assert.deepEqual(request.regionEdit,{sourceId:id(1),maskId:id(101),guideId:id(102)});assert.deepEqual(request.assetIds,[id(1),id(101),id(102)]);assert.equal(h.calls.filter(item=>item[0]==='generate').length,0);
  }finally{h.cleanup();}
});

test('实际TSX重开known任务只GET；未知意图保持封闭，不通过重新渲染自动POST',async()=>{
  for(const known of [false,true]){const saved={tool:'region-edit',sourceId:id(1),operationId:id(60),prompt:'保存输入',strokes:[],referenceIds:[],updatedAt:new Date().toISOString(),submissionIntent:true,...(known?{taskId:id(30)}:{})},h=harness({saved});try{await h.flush();h.render();await h.flush();assert.equal(h.calls.filter(item=>item[0]==='generate').length,0);assert.equal(h.calls.filter(item=>item[0]==='get').length,known?1:0);assert.equal(h.button('发送图片编辑').props.disabled,true);if(!known)assert.match(h.html(),/结果未知/);}finally{h.cleanup();}}
});

test('已经交付的成功任务重开不会再次自动回调关闭；已知结果仍可查看并显式开始新操作',async()=>{
  const saved={tool:'region-edit',sourceId:id(1),operationId:id(60),prompt:'保存输入',strokes:[],referenceIds:[],updatedAt:new Date().toISOString(),submissionIntent:true,taskId:id(30),deliveredTaskId:id(30)};
  const h=harness({saved,initialTask:{id:id(30),tool:'image',status:'succeeded',progress:100,outputs:[asset(8)],mode:'live'}});
  try{await h.flush();assert.equal(h.calls.filter(item=>item[0]==='result').length,0);assert(h.button('查看结果'));assert(h.button('开始新操作'));assert.equal(h.calls.filter(item=>item[0]==='generate').length,0);h.button('开始新操作').props.onClick();await h.flush();assert.equal(h.button('发送图片编辑').props.disabled,false);assert.equal(h.calls.filter(item=>item[0]==='generate').length,0);}finally{h.cleanup();}
});

for(const order of ['先引用后绘制','先绘制后引用'])test('实际TSX '+order+'：显示始终图片2，masked提交为图片3且quote/confirm不二次映射，清空后恢复2',async()=>{
  const h=harness();try{
    await h.flush();h.button('添加参考素材').props.onClick();await h.flush();h.find(node=>node.props.accept==='image'&&typeof node.props.onSelect==='function').props.onSelect([asset(4)]);await h.flush();
    const prompt='借鉴@图片2 的背景，保留@图片1 形状；普通图片2、2个杯子不变。';
    const input=async()=>{h.find(node=>node.type==='textarea').props.onChange({target:{value:prompt}});await h.flush();};
    const draw=async()=>{const canvas=h.find(node=>node.type==='canvas'),target={getBoundingClientRect:()=>({left:0,top:0,width:400,height:300}),setPointerCapture:()=>{},releasePointerCapture:()=>{}},event={button:0,clientX:100,clientY:120,pointerId:1,currentTarget:target,preventDefault:()=>{}};canvas.props.onPointerDown(event);canvas.props.onPointerUp(event);await h.flush();};
    if(order==='先引用后绘制'){await input();await draw();}else{await draw();await input();}
    assert.equal(h.find(node=>node.type==='textarea').props.value,prompt);h.button('发送图片编辑').props.onClick();await h.flush();const first=h.calls.filter(item=>item[0]==='quote').at(-1)[1];assert.equal(first.prompt,'借鉴@图片3 的背景，保留@图片1 形状；普通图片2、2个杯子不变。');assert.equal(h.find(node=>node.type==='textarea').props.value,prompt);
    h.button('返回修改').props.onClick();await h.flush();h.button('清空涂抹').props.onClick();await h.flush();h.button('发送图片编辑').props.onClick();await h.flush();assert.equal(h.calls.filter(item=>item[0]==='quote').at(-1)[1].prompt,prompt);h.button('返回修改').props.onClick();await h.flush();await draw();h.button('发送图片编辑').props.onClick();await h.flush();h.button('确认并发送一次').props.onClick();await h.flush();
    const post=h.calls.find(item=>item[0]==='generate')[1];assert.equal(post.prompt,first.prompt);assert.equal(h.calls.filter(item=>item[0]==='quote').at(-1)[1].prompt,first.prompt);const local=[...h.local.values.values()].map(value=>JSON.parse(value))[0];assert.equal(local.prompt,prompt,'保存用户原提示词，不保存已偏移后的文案作为编辑输入');
  }finally{h.cleanup();}
});

test('只有server draft时重开成功结果也先在锁内恢复marker，交付后保留taskId且零POST',async()=>{
  const data={tool:'region-edit',sourceId:id(1),operationId:id(60),prompt:'保存输入',strokes:[],referenceIds:[],updatedAt:new Date().toISOString(),submissionIntent:true,taskId:id(30)};
  const h=harness({records:[{id:id(50),data,archived:false}],initialTask:{id:id(30),tool:'image',status:'succeeded',progress:100,outputs:[asset(8)],mode:'live'}});
  try{await h.flush();assert.equal(h.calls.filter(item=>item[0]==='generate').length,0);assert.equal(h.calls.filter(item=>item[0]==='result').length,1);const local=JSON.parse(h.local.getItem('image-region.'+id(1)+'.standalone'));assert.equal(local.taskId,id(30));assert.equal(local.deliveredTaskId,id(30));}finally{h.cleanup();}
});

test('实际 TSX 在 HTTP 无 Web Locks 时可编辑并确认一次，operationId 随请求与意图保存',async()=>{
  const h=harness({indexedDBFactory:new IDBFactory()});
  try{
    for(let i=0;i<3;i++)await h.flush();assert.equal(h.find(node=>node.type==='textarea').props.disabled,false);
    h.find(node=>node.type==='textarea').props.onChange({target:{value:'保留杯子，改成淡蓝背景'}});for(let i=0;i<2;i++)await h.flush();
    h.button('发送图片编辑').props.onClick();await h.flush();assert(h.button('确认并发送一次'));assert.equal(h.calls.filter(item=>item[0]==='generate').length,0);
    h.button('确认并发送一次').props.onClick();for(let i=0;i<3;i++)await h.flush();
    const posts=h.calls.filter(item=>item[0]==='generate');assert.equal(posts.length,1);
    const saved=JSON.parse(h.local.getItem('image-region.'+id(1)+'.standalone'));assert.equal(posts[0][1].regionOperationId,saved.operationId);assert.equal(saved.request.regionOperationId,saved.operationId);assert.equal(saved.submissionIntent,true);assert.equal(saved.taskId,id(30));
  }finally{h.cleanup();}
});

test('实际 TSX 新版请求响应丢失后，重开只按 operationId GET 找回原任务，零重新生成',async()=>{
  const local=storage(),h=harness({localStore:local,generate:async()=>{throw new Error('模拟响应丢失');}});
  try{await h.flush();h.find(node=>node.type==='textarea').props.onChange({target:{value:'背景改为绿色'}});await h.flush();h.button('发送图片编辑').props.onClick();await h.flush();h.button('确认并发送一次').props.onClick();await h.flush();assert.equal(h.calls.filter(item=>item[0]==='generate').length,1);}finally{h.cleanup();}
  const saved=JSON.parse(local.getItem('image-region.'+id(1)+'.standalone')),original={id:id(90),regionOperationId:saved.operationId,regionEdit:{sourceId:id(1)},tool:'image',status:'failed',billingSubmission:'unknown',stage:'上游结果未知',progress:0,outputs:[]};
  const reopened=harness({localStore:local,operationTask:original});
  try{await reopened.flush();assert.equal(reopened.calls.filter(item=>item[0]==='generate').length,0);assert.equal(reopened.calls.filter(item=>item[0]==='get-operation').length,1);assert.equal(reopened.button('发送图片编辑').props.disabled,true);assert.equal(JSON.parse(local.getItem('image-region.'+id(1)+'.standalone')).taskId,original.id);assert(reopened.button('查询任务'));assert.equal(reopened.button('开始新操作').props.disabled,true);}finally{reopened.cleanup();}
});

test('实际 TSX 操作ID尚无任务或返回错误归属时保持未知锁，不发新请求',async()=>{
  for(const mismatch of [false,true]){
    const operationId=id(80),saved={tool:'region-edit',sourceId:id(1),operationId,prompt:'保存输入',strokes:[],referenceIds:[],updatedAt:new Date().toISOString(),submissionIntent:true,request:{regionOperationId:operationId}};
    const h=harness({saved,...(mismatch?{operationTask:{id:id(90),regionOperationId:operationId,regionEdit:{sourceId:id(2)},status:'failed',outputs:[]}}:{})});
    try{await h.flush();assert.equal(h.calls.filter(item=>item[0]==='generate').length,0);assert.equal(h.button('发送图片编辑').props.disabled,true);assert.equal(JSON.parse(h.local.getItem('image-region.'+id(1)+'.standalone')).taskId,undefined);assert.match(h.html(),/结果未知/);}finally{h.cleanup();}
  }
});
