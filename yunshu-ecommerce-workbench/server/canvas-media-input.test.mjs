import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {readCanvasMediaReceipts,persistCanvasMediaReceipt,removeCanvasMediaReceipt} from '../src/canvas-media-receipts.mjs';
import {createCanvasQuoteQueue} from '../src/canvas-quote-queue.mjs';

const source=await readFile(new URL('../src/CanvasWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CanvasWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CanvasWorkspace');
const declaration=name=>component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]).find(node=>node.name.getText(ast)===name);
const compile=(names,context,returned)=>new Function(...Object.keys(context),ts.transpileModule(names.map(name=>'const '+declaration(name).getText(ast)+';').join('\n')+'return '+returned,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText)(...Object.values(context));
const deferred=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve};};
const png=name=>new File(['valid image'],name,{type:'image/png'});
function fixture(options={}){
 const a={id:'a'},b={id:'b'},canvasSelection=a,canvasMounted={current:true},current={entry:a},nodes=[{id:'one',type:'image',assetIds:[]},{id:'two',type:'image',assetIds:[]}],recordRef={current:{id:'a',data:{nodes}}},assetsRef={current:[]},uploadTarget={current:'one'},uploadIntent={current:null},audioSession={current:null},recorder={current:null},stream={current:null};
 const calls=[],patches=[],notices=[],errors=[],published=[],pending=[],values=new Map(),storage={getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
 const canvasState={current:{isCurrent:entry=>entry===current.entry}},window=Object.assign(new EventTarget(),{isSecureContext:true});
 const context={canvasSelection,canvasMounted,canvasState,recordRef,assetsRef,nodes,uploadTarget,uploadIntent,audioSession,recorder,stream,readonly:false,recordingNode:'',input:{current:null},window,quoteQueue:{current:createCanvasQuoteQueue(()=>{})},
  api:{upload:async(file,kind,meta)=>{calls.push({file,kind,meta});return {id:file.name,kind,mime:file.type,name:file.name};}},validateMediaFile:()=>{},inspectImage:async()=>({width:10,height:10}),inspectVideo:async()=>({duration:4}),inspectAudio:async()=>({duration:2}),
  setAssets:value=>published.push(value),setNotice:value=>notices.push(value),setError:value=>errors.push(value),setRecordingNode:()=>{},
  patchNode:(id,patch)=>{patches.push({id,patch});recordRef.current.data.nodes=recordRef.current.data.nodes.map(node=>node.id===id?{...node,...patch}:node);},addNode:()=>{},resultNodeType:()=> 'image',
  persistCanvasMediaReceipt,readCanvasMediaReceipts,removeCanvasMediaReceipt,mediaReceiptKey:'test-receipts',localStorage:storage,
  run:(_label,action)=>{const work=action().catch(reason=>errors.push(reason.message));pending.push(work);return work;},...options};
 return {a,b,current,context,calls,patches,notices,errors,published,pending,storage,drain:async()=>{for(let n=0;n<pending.length;n++)await pending[n];}};
}

test('实际画布上传：更换选中节点不会改变已开始的上传目标',async()=>{
 const wait=deferred(),f=fixture({inspectImage:()=>wait.promise}),handlers=mediaHandlers(f);handlers.selectUpload('one');handlers.uploadFiles([png('first.png')]);handlers.selectUpload('two');wait.resolve({width:10,height:10});await f.drain();
 assert.deepEqual(f.patches.map(item=>item.id),['one']);assert.equal(f.context.recordRef.current.data.nodes[1].assetIds.length,0);
});
test('实际画布上传：中间坏文件不吞已保存项，且继续上传后续文件',async()=>{
 const f=fixture({validateMediaFile:(_kind,file)=>{if(file.name==='bad.png')throw new Error('图片损坏');}}),handlers=mediaHandlers(f);handlers.selectUpload('one');handlers.uploadFiles([png('first.png'),png('bad.png'),png('last.png')]);await f.drain();
 assert.deepEqual(f.calls.map(item=>item.file.name),['first.png','last.png']);assert.deepEqual(f.context.recordRef.current.data.nodes[0].assetIds,['first.png','last.png']);assert.match(f.errors.join('\n'),/bad.png.*图片损坏/);
});

function mediaHandlers(f){return compile(['cancelAudioRecording','attachCanvasMedia','publishCanvasMedia','uploadFiles','selectUpload','recordAudio'],f.context,'({uploadFiles,selectUpload,recordAudio,cancelAudioRecording,attachCanvasMedia})');}

test('实际画布上传：A上传在B到达时只留A恢复回执，不能挂B或继续批次',async()=>{
 const wait=deferred(),f=fixture();f.context.api.upload=async file=>{f.calls.push(file.name);await wait.promise;return {id:file.name,mime:file.type,name:file.name};};
 const handlers=mediaHandlers(f);handlers.selectUpload('one');handlers.uploadFiles([png('saved.png'),png('never.png')]);await Promise.resolve();await Promise.resolve();
 f.current.entry=f.b;f.context.recordRef.current={id:'b',data:{nodes:[{id:'one',assetIds:[]}]}};wait.resolve();await f.drain();
 assert.deepEqual(f.calls,['saved.png']);assert.equal(f.published.length,0);assert.equal(f.patches.length,0);
 const [receipt]=readCanvasMediaReceipts(f.storage,'test-receipts','a');assert.deepEqual(receipt.assetIds,['saved.png']);assert.equal(receipt.nodeId,'one');assert.equal(readCanvasMediaReceipts(f.storage,'test-receipts','b').length,0);
 f.current.entry=f.a;f.context.recordRef.current={id:'a',data:{nodes:[{id:'one',assetIds:['old']}]}};f.context.assetsRef.current=[{id:'saved.png'}];assert.equal(handlers.attachCanvasMedia(receipt),true);
 assert.deepEqual(f.context.recordRef.current.data.nodes[0].assetIds,['old','saved.png']);assert.equal(readCanvasMediaReceipts(f.storage,'test-receipts','a').length,0);assert.equal(f.calls.length,1,'恢复只挂已知素材，不能重新上传或发模型请求');
});
test('实际画布上传：读元数据时离开A，尚未发送的上传必须取消',async()=>{
 const wait=deferred(),f=fixture({inspectImage:()=>wait.promise}),handlers=mediaHandlers(f);handlers.selectUpload('one');handlers.uploadFiles([png('cancelled.png')]);f.current.entry=f.b;wait.resolve({width:10,height:10});await f.drain();assert.equal(f.calls.length,0);assert.equal(f.patches.length,0);
});
test('实际画布上传：原节点删掉后文件保存在资产库，不能改挂另一节点',async()=>{
 const wait=deferred(),f=fixture({inspectImage:()=>wait.promise}),handlers=mediaHandlers(f);handlers.selectUpload('one');handlers.uploadFiles([png('orphan.png')]);f.context.recordRef.current.data.nodes=f.context.nodes.filter(node=>node.id!=='one');wait.resolve({width:10,height:10});await f.drain();
 assert.equal(f.calls.length,1);assert.equal(f.patches.length,0);assert.equal(f.context.assetsRef.current[0].id,'orphan.png');assert.match(f.notices.join('\n'),/原目标节点已删除/);
});
function audioFixture(options={}){
 const tracks=[{stopped:0,stop(){this.stopped++;}}],media={getTracks:()=>tracks},instances=[];
 class Recorder {static isTypeSupported(mime){return mime==='audio/mp4';}constructor(_media,settings){this.mimeType=settings?.mimeType||'audio/mp4';this.state='inactive';instances.push(this);}start(){this.state='recording';}stop(){this.state='inactive';this.ondataavailable?.({data:new Blob(['actual recorded bytes'],{type:this.mimeType})});this.onstop?.();}}
 const f=fixture({navigator:{mediaDevices:{getUserMedia:async()=>media}},MediaRecorder:Recorder,...options}),handlers=mediaHandlers(f);return {...f,handlers,media,tracks,instances};
}
test('实际画布录音：授权晚于路由离开时释放麦克风，不启动录制也不上传',async()=>{
 const permission=deferred(),f=audioFixture({navigator:{mediaDevices:{getUserMedia:()=>permission.promise}}});f.handlers.recordAudio({id:'one'});f.current.entry=f.b;f.handlers.cancelAudioRecording();permission.resolve(f.media);await f.drain();assert.equal(f.instances.length,0);assert.equal(f.tracks[0].stopped,1);assert.equal(f.calls.length,0);
});
test('实际画布录音：cleanup丢弃录音并解绑停止回调，不能自动上传',async()=>{
 const f=audioFixture();f.handlers.recordAudio({id:'one'});await f.drain();assert.equal(f.instances[0].state,'recording');const lateStop=f.instances[0].onstop;f.handlers.cancelAudioRecording();lateStop();await f.drain();assert.equal(f.instances[0].state,'inactive');assert(f.tracks[0].stopped>0);assert.equal(f.instances[0].onstop,null);assert.equal(f.calls.length,0);assert.equal(f.patches.length,0);
});
test('实际画布录音：主动停止保存真实数据，Safari音频使用m4a扩展且挂原节点',async()=>{
 const f=audioFixture();f.handlers.recordAudio({id:'one'});await f.drain();f.handlers.recordAudio({id:'one'});await f.drain();assert.equal(f.calls.length,1);assert.equal(f.calls[0].file.name,'画布录音.m4a');assert.equal(f.calls[0].file.type,'audio/mp4');assert(f.calls[0].file.size>0);assert.equal(f.calls[0].kind,'audio');assert.equal(f.patches[0].id,'one');assert.equal(f.context.audioSession.current,null);
});
test('实际画布录音：停止后读取元数据过程中离页，不能再发送上传',async()=>{
 const wait=deferred(),f=audioFixture({inspectAudio:()=>wait.promise});f.handlers.recordAudio({id:'one'});await f.drain();f.handlers.recordAudio({id:'one'});f.current.entry=f.b;f.handlers.cancelAudioRecording();wait.resolve({duration:2});await f.drain();assert.equal(f.calls.length,0);assert.equal(f.patches.length,0);
});
test('实际画布录音：上传已在途时离页，响应只留原画布回执',async()=>{
 const wait=deferred(),f=audioFixture();f.context.api.upload=async(file,kind)=>{f.calls.push({file,kind});await wait.promise;return {id:'audio-result',mime:file.type};};f.handlers.recordAudio({id:'one'});await f.drain();f.handlers.recordAudio({id:'one'});await Promise.resolve();f.current.entry=f.b;f.handlers.cancelAudioRecording();wait.resolve();await f.drain();assert.equal(f.calls.length,1);assert.equal(f.patches.length,0);assert.equal(f.published.length,0);assert.deepEqual(readCanvasMediaReceipts(f.storage,'test-receipts','a')[0].assetIds,['audio-result']);
});
test('实际画布录音：构造录音器失败仍释放已取得的麦克风并明确报错',async()=>{
 class BrokenRecorder {static isTypeSupported(){return true;}constructor(){throw new Error('设备已占用');}}
 const f=audioFixture({MediaRecorder:BrokenRecorder});f.handlers.recordAudio({id:'one'});await f.drain();assert.equal(f.tracks[0].stopped,1);assert.match(f.errors.join('\n'),/设备已占用/);assert.equal(f.calls.length,0);
});
test('实际画布录音：局域网HTTP同步打开capture=user chooser，选择音频后仍走检验和真实上传',async()=>{
 const attrs=new Map(),element={value:'',accept:'',clicks:0,setAttribute:(key,value)=>attrs.set(key,value),removeAttribute:key=>attrs.delete(key),click(){this.clicks++;}},validations=[],f=audioFixture({window:{isSecureContext:false},input:{current:element},validateMediaFile:(kind,file)=>validations.push([kind,file.name])});f.context.nodes[0].type='audio';f.handlers.recordAudio({id:'one'});
 assert.equal(element.clicks,1);assert.equal(attrs.get('capture'),'user');assert.match(element.accept,/m4a/);assert.equal(f.instances.length,0);f.handlers.uploadFiles([new File(['real audio'],'phone.m4a',{type:'audio/mp4'})]);await f.drain();assert.deepEqual(validations,[['audio','phone.m4a']]);assert.equal(f.calls[0].kind,'audio');assert.equal(f.patches[0].id,'one');f.handlers.selectUpload('one');assert.equal(attrs.has('capture'),false,'普通上传不能继承录音capture');
});
test('实际画布拖动：pointercancel/lostcapture清除节点拖动、连线和侧栏拖动状态',()=>{
 const drag={current:{positions:[{id:'one'}]}},links=[],points=[],cancel=compile(['cancelPointer'],{drag,setLinkFrom:value=>links.push(value),setLinkPoint:value=>points.push(value)},'cancelPointer');cancel();assert.equal(drag.current,null);assert.deepEqual(links,['']);assert.deepEqual(points,[null]);
 const elements=[];const visit=node=>{if(ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node))elements.push(node);ts.forEachChild(node,visit);};visit(component);
 const attr=(node,name)=>node.attributes.properties.find(property=>property.name?.getText(ast)===name)?.initializer?.getText(ast),viewport=elements.find(node=>attr(node,'onPointerMove')==='{pointerMove}'),resizer=elements.find(node=>attr(node,'role')==='"separator"');
 assert.equal(attr(viewport,'onPointerCancel'),'{cancelPointer}');assert.equal(attr(viewport,'onLostPointerCapture'),'{cancelPointer}');
 for(const name of ['onPointerCancel','onLostPointerCapture']){const chatResize={current:{clientX:10,width:400}},handler=compileExpression(resizer.attributes.properties.find(property=>property.name?.getText(ast)===name).initializer.expression,{chatResize});handler();assert.equal(chatResize.current,null);}
});
function compileExpression(expression,context){return new Function(...Object.keys(context),ts.transpileModule('return '+expression.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText)(...Object.values(context));}

const effectFor=dependencies=>component.body.statements.find(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='useEffect'&&node.expression.arguments[1]?.getText(ast)===dependencies).expression.arguments[0];
test('实际画布恢复effect：回到A后才到达的旧A上传即时恢复到A，B不接收',async()=>{
 const wait=deferred(),f=fixture(),handlers=mediaHandlers(f);f.context.api.upload=async file=>{await wait.promise;return {id:'late-A',mime:file.type};};handlers.selectUpload('one');handlers.uploadFiles([png('late.png')]);await Promise.resolve();await Promise.resolve();
 const a2={id:'a'},record={id:'a',data:{nodes:[{id:'one',assetIds:[]}]}};f.current.entry=a2;f.context.recordRef.current=record;
 const recovery=compileExpression(effectFor('[record?.id,modelCatalog,assets]'),{...f.context,record,canvasSelection:a2,attachCanvasMedia:handlers.attachCanvasMedia});const cleanup=recovery();wait.resolve();await f.drain();
 assert.deepEqual(f.context.recordRef.current.data.nodes[0].assetIds,['late-A']);assert.equal(readCanvasMediaReceipts(f.storage,'test-receipts','a').length,0);assert.match(f.notices.join('\n'),/已恢复 1 项/);
 const published=f.published.length;cleanup();f.context.window.dispatchEvent(new CustomEvent('canvas-media-uploaded',{detail:{canvasId:'a',assets:[{id:'must-ignore'}]}}));assert.equal(f.published.length,published,'卸载后必须注销恢复监听');
});
test('实际画布恢复effect：素材尚未可读取时保留原回执，不能宣称已恢复',()=>{
 const f=fixture(),handlers=mediaHandlers(f),record=f.context.recordRef.current;persistCanvasMediaReceipt(f.storage,'test-receipts',{id:'receipt',canvasId:'a',nodeId:'one',assetIds:['not-ready']});
 const recovery=compileExpression(effectFor('[record?.id,modelCatalog,assets]'),{...f.context,record,attachCanvasMedia:handlers.attachCanvasMedia}),cleanup=recovery();assert.equal(readCanvasMediaReceipts(f.storage,'test-receipts','a').length,1);assert.equal(f.patches.length,0);assert.equal(f.notices.length,0);cleanup();
});
test('实际画布上传：恢复记录存储失败也保留当前节点成功素材，并报告具体失败',async()=>{
 const f=fixture(),handlers=mediaHandlers(f);f.context.localStorage.setItem=()=>{throw new Error('存储空间已满');};handlers.selectUpload('one');handlers.uploadFiles([png('saved.png')]);await f.drain();
 assert.equal(f.calls.length,1);assert.deepEqual(f.context.recordRef.current.data.nodes[0].assetIds,['saved.png']);assert.match(f.errors.join('\n'),/文件已保存.*恢复记录.*存储空间已满/);
});
test('画布恢复回执按工作区和canvas隔离，去重移除不会误删其他画布',()=>{
 const f=fixture(),receipt={id:'receipt-a',canvasId:'a',nodeId:'one',assetIds:['asset-a']};persistCanvasMediaReceipt(f.storage,'owner-one',receipt);persistCanvasMediaReceipt(f.storage,'owner-one',{id:'receipt-b',canvasId:'b',nodeId:null,assetIds:['asset-b']});persistCanvasMediaReceipt(f.storage,'owner-one',receipt);
 assert.equal(readCanvasMediaReceipts(f.storage,'owner-one','a').length,1);assert.equal(readCanvasMediaReceipts(f.storage,'owner-two','a').length,0);removeCanvasMediaReceipt(f.storage,'owner-one','receipt-a');assert.equal(readCanvasMediaReceipts(f.storage,'owner-one','b')[0].assetIds[0],'asset-b');
 f.storage.setItem('broken','invalid json');assert.throws(()=>readCanvasMediaReceipts(f.storage,'broken','a'),/恢复记录无法读取.*资产库/);
});
test('实际画布pagehide/cleanup接线都会释放录音，不能将离页当主动保存',async()=>{
 const f=audioFixture(),listeners=new Map();f.context.window.addEventListener=(name,fn)=>listeners.set(name,fn);f.context.window.removeEventListener=name=>listeners.delete(name);let leaves=0;
 const routeEffect=compileExpression(effectFor('[routeKey]'),{...f.context,cancelAudioRecording:f.handlers.cancelAudioRecording,canvasState:{current:{isCurrent:()=>true,leave:async()=>{leaves++;},canLeaveWithoutLoss:()=>true}},refresh:async()=>{},workflowStop:{current:false},drag:{current:null},chatResize:{current:null},...Object.fromEntries(['setRecord','setBusy','setError','setMenu','setSaving','setSelected','setMulti','setRecordingNode'].map(name=>[name,()=>{}]))}),cleanup=routeEffect();
 f.handlers.recordAudio({id:'one'});await f.drain();listeners.get('pagehide')();await f.drain();assert.equal(f.instances[0].onstop,null);assert(f.tracks[0].stopped>0);assert.equal(f.calls.length,0);assert.equal(leaves,1);
 const waitingQuote=f.context.quoteQueue.current.request('未确认的图片任务',{fingerprint:'pending-price'}),cancelled=assert.rejects(waitingQuote,/画布已切换/);cleanup();await cancelled;assert.equal(listeners.size,0);assert.equal(f.calls.length,0,'路由清理不能把未确认报价提交为媒体请求');
});
