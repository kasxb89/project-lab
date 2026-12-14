import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { validateMediaFile } from '../src/media.ts';

const source=await readFile(new URL('../src/SpeechPromptInput.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('SpeechPromptInput.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='SpeechPromptInput');
const declarations=component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const evaluate=(text,context)=>new Function(...Object.keys(context),ts.transpileModule('return ('+text+');',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText)(...Object.values(context));
const declaration=(name,context)=>evaluate(declarations.find(node=>node.name.getText(ast)===name).initializer.getText(ast),context);
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
function fixture({secure=false,recording=false,request:respond}={}){
  const state={phase:'idle',phases:[],error:'',texts:[],inputs:[],requests:[],permissions:0,stops:0,recorders:[],timers:[],removed:0};
  const stream={getTracks:()=>[{stop:()=>state.stops++}]};
  class Recorder{static isTypeSupported(type){return type==='audio/webm;codecs=opus';}constructor(_stream,options){this.state='inactive';this.mimeType=options?.mimeType||'audio/webm';state.recorders.push(this);}start(){this.state='recording';}stop(){this.state='inactive';this.onstop?.();}}
  const context={current:{current:null},alive:{current:true},callback:{current:text=>state.texts.push(text)},disabled:false,LIMIT:10*1024*1024,AbortController,Blob,FormData,DOMException,validateMediaFile,window:{isSecureContext:secure},navigator:recording?{mediaDevices:{getUserMedia:async()=>{state.permissions++;return stream;}}}:{},MediaRecorder:recording?Recorder:undefined,setPhase:value=>{state.phase=value;state.phases.push(value);},setError:value=>state.error=value,setTimeout:callback=>{state.timers.push(callback);return state.timers.length;},clearTimeout:()=>{},document:{createElement:type=>{assert.equal(type,'input');const input={files:[],clicks:0,removed:false,click(){this.clicks++;},setAttribute(name,value){this[name]=value;},remove(){if(!this.removed){this.removed=true;state.removed++;}}};state.inputs.push(input);return input;},body:{append:()=>{}}},request:async(path,options)=>{state.requests.push({path,options});return respond?respond(path,options):path==='/api/assets'?{id:'audio-id'}:{status:'transcribed',text:'  本地转写正文。  '};}};
  for(const name of['release','cancel','valid','transcribe','stop','selectRecording'])context[name]=declaration(name,context);
  return{state,context,start:()=>declaration('start',context)(),select:file=>{const input=state.inputs.at(-1);input.files=file?[file]:[];input.onchange?.();},cancel:()=>context.cancel()};
}

const audio=(name='录音.wav',type='audio/wav',bytes=20)=>new File([new Uint8Array(bytes)],name,{type});

test('HTTP LAN 点击麦克风同步开启独立隐藏音频选择器，带 capture，绝不调用 getUserMedia',async()=>{
  const f=fixture({secure:false,recording:true});await f.start();
  const input=f.state.inputs[0];assert.equal(input.type,'file');assert.equal(input.capture,'user');assert.equal(input.hidden,true);assert.equal(input.clicks,1);assert.equal(f.state.permissions,0);assert.equal(f.state.phase,'selecting');
  for(const format of['audio/*','.wav','.mp3','.m4a','.ogg','.webm'])assert(input.accept.includes(format));
  await f.start();assert.equal(f.state.inputs.length,1);input.oncancel();assert.equal(f.state.phase,'idle');assert.equal(f.context.current.current,null);assert.equal(input.removed,true);assert.equal(f.state.requests.length,0);
});

test('HTTPS/localhost 原录音流程保留，录制完成复用同一上传和本地 ASR，最多回调一次',async()=>{
  const f=fixture({secure:true,recording:true});await f.start();assert.equal(f.state.inputs.length,0);assert.equal(f.state.permissions,1);assert.equal(f.state.phase,'recording');assert.equal(f.state.timers.length,1);
  const recorder=f.state.recorders[0],session=f.context.current.current;recorder.ondataavailable({data:new Blob(['recording'],{type:'audio/webm'})});f.context.stop();await flush();
  assert.deepEqual(f.state.texts,['本地转写正文。']);assert.deepEqual(f.state.requests.map(item=>item.path),['/api/assets','/api/speech/transcriptions']);assert.equal(f.state.phase,'idle');assert(f.state.stops>0);
  await f.context.transcribe(session);assert.equal(f.state.texts.length,1);assert.equal(f.state.requests.length,2);
});

test('选择 WAV/MP3/M4A/OGG/WebM 上传保留真实文件名和 MIME，明确上传→转写状态',async()=>{
  for(const [name,type] of[['a.wav','audio/wav'],['a.mp3','audio/mpeg'],['a.m4a',''],['a.ogg','audio/ogg'],['a.webm','video/webm']]){
    const f=fixture();await f.start();f.select(audio(name,type));await flush();
    assert.equal(f.state.requests.length,2);const upload=f.state.requests[0].options.body;
    assert.equal(upload.get('kind'),'audio');assert.equal(upload.get('file').name,name);assert.equal(upload.get('file').type,type||'audio/mp4');
    assert.deepEqual(JSON.parse(f.state.requests[1].options.body),{assetId:'audio-id',language:'zh'});assert.deepEqual(f.state.texts,['本地转写正文。']);assert(f.state.phases.includes('uploading'));assert(f.state.phases.includes('transcribing'));assert.equal(f.state.inputs[0].removed,true);
  }
});

test('取消选择、空文件、超过10MB或不支持格式不会上传，server 30 秒错误保留可读反馈',async()=>{
  for(const file of[null,audio('empty.wav','audio/wav',0),audio('large.wav','audio/wav',10*1024*1024+1),audio('fake.png','image/png')]){
    const f=fixture();await f.start();f.select(file);await flush();assert.equal(f.state.requests.length,0);assert.equal(f.state.phase,'idle');assert.equal(f.state.inputs[0].removed,true);
  }
  const f=fixture({request:async path=>{if(path==='/api/assets')return{id:'audio'};throw new Error('语音输入录音最长 30 秒，请重新录制');}});await f.start();f.select(audio());await flush();assert.match(f.state.error,/最长 30 秒/);assert.equal(f.state.texts.length,0);assert.equal(f.state.phase,'idle');
});

test('切会话/禁用会清除原选择器；旧原生 onchange 即使晚到也不能写入新会话',async()=>{
  const f=fixture();await f.start();const old=f.state.inputs[0],late=old.onchange;
  const effect=component.body.statements.find(node=>ts.isExpressionStatement(node)&&node.getText(ast).includes('[contextKey]'));
  evaluate(effect.expression.getText(ast),{useEffect:callback=>callback(),cancel:f.context.cancel,contextKey:'new-conversation'});
  await f.start();old.files=[audio()];late();await flush();assert.equal(f.state.requests.length,0);assert.equal(old.removed,true);assert.equal(f.state.inputs[1].removed,false);
  const disabled=component.body.statements.find(node=>ts.isExpressionStatement(node)&&node.getText(ast).includes('[disabled]'));
  evaluate(disabled.expression.getText(ast),{useEffect:callback=>callback(),cancel:f.context.cancel,disabled:true});assert.equal(f.state.inputs[1].removed,true);assert.equal(f.state.phase,'idle');
});

test('上传和 ASR 期间取消/切会话会 abort，迟到响应不发第二请求也不串入文本',async()=>{
  for(const stage of['upload','asr']){
    const pending=deferred(),f=fixture({request:async path=>stage==='upload'||path==='/api/speech/transcriptions'?pending.promise:{id:'uploaded'}});
    await f.start();f.select(audio());await flush();const signal=f.state.requests.at(-1).options.signal;f.cancel();assert.equal(signal.aborted,true);await f.start();
    pending.resolve(stage==='upload'?{id:'old-upload'}:{status:'transcribed',text:'旧会话内容'});await flush();
    assert.equal(f.state.requests.length,stage==='upload'?1:2);assert.deepEqual(f.state.texts,[]);assert.equal(f.state.phase,'selecting');
  }
});

test('重复 native change 只上传/转写一次，disabled 点击不创建选择器，无法打开有可恢复错误',async()=>{
  const pending=deferred(),f=fixture({request:async path=>path==='/api/assets'?pending.promise:{status:'transcribed',text:'一次'}});await f.start();const input=f.state.inputs[0],change=input.onchange;input.files=[audio()];change();change();assert.equal(f.state.requests.length,1);pending.resolve({id:'saved'});await flush();assert.deepEqual(f.state.texts,['一次']);
  const disabled=fixture();disabled.context.disabled=true;await disabled.start();assert.equal(disabled.state.inputs.length,0);
  const broken=fixture();const create=broken.context.document.createElement;broken.context.document.createElement=type=>{const node=create(type);node.click=()=>{throw new Error('blocked');};return node;};await broken.start();assert.match(broken.state.error,/无法打开/);assert.equal(broken.state.phase,'idle');assert.equal(broken.state.inputs[0].removed,true);
});
