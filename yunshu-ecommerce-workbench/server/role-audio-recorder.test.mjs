import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { validateMediaFile } from '../src/media.ts';
import { validateRoleRecordingDuration } from '../src/audio-recording.ts';

const source=await readFile(new URL('../src/RoleAudioRecorder.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('RoleAudioRecorder.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='RoleAudioRecorder');
const declarations=component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]);
const evaluate=(text,context)=>new Function(...Object.keys(context),ts.transpileModule('return ('+text+');',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText)(...Object.values(context));
const declaration=(name,context)=>evaluate(declarations.find(node=>node.name.getText(ast)===name).initializer.getText(ast),context);
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
const audio=(name='朗读.wav',type='audio/wav',bytes=20)=>new File([new Uint8Array(bytes)],name,{type});

function fixture({secure=false,devices=true,duration=12,inspect,upload,permission}={}){
  const state={recording:false,opening:false,selecting:false,saving:false,elapsed:0,error:'',inputs:[],permissions:0,captureOptions:[],captureCancelled:0,inspections:[],uploads:[],delivered:[],busy:[]};
  const capture={stop(){state.captureOptions.at(-1).onResult(audio('角色朗读.webm','audio/webm'));},cancel(){state.captureCancelled++;}};
  const context={mounted:{current:true},current:{current:null},callbacks:{current:{onRecorded:asset=>{state.delivered.push(asset);},onBusyChange:busy=>state.busy.push(busy)}},disabled:false,window:{isSecureContext:secure},navigator:devices?{mediaDevices:{getUserMedia:async()=>{state.permissions++;return permission?permission():{};}}}:{},MediaRecorder:devices?class Recorder{}:undefined,validateRoleRecordingDuration,
    setRecording:value=>state.recording=value,setOpening:value=>state.opening=value,setSelecting:value=>state.selecting=value,setSaving:value=>state.saving=value,setElapsed:value=>state.elapsed=value,setError:value=>state.error=value,
    inspectAudio:async file=>{state.inspections.push(file);validateMediaFile('audio',file);return inspect?inspect(file):{duration};},
    api:{upload:async(file,kind,meta)=>{state.uploads.push({file,kind,meta});return upload?upload(file,kind,meta):{id:'recorded-audio',kind:'audio',name:file.name,duration:meta.duration};}},
    startAudioCapture:async options=>{state.captureOptions.push(options);await options.acquire();return capture;},
    document:{createElement:type=>{assert.equal(type,'input');const input={files:[],clicks:0,removed:false,click(){this.clicks++;},setAttribute(name,value){this[name]=value;},remove(){this.removed=true;}};state.inputs.push(input);return input;},body:{append:()=>{}}},
  };
  for(const name of['valid','releaseInput','cancel','stop','saveRecording','selectRecording','start'])context[name]=declaration(name,context);
  const runEffect=(dependency,values={})=>{
    const effect=component.body.statements.find(node=>ts.isExpressionStatement(node)&&node.getText(ast).includes(dependency));
    let cleanup;evaluate(effect.expression.getText(ast),{...context,useEffect:callback=>{cleanup=callback();},...values});return cleanup;
  };
  return{state,context,start:()=>declaration('start',context)(),select:file=>{const input=state.inputs.at(-1);input.files=file?[file]:[];input.onchange?.();},unmount:()=>runEffect('},[])')?.(),disable:()=>{context.disabled=true;runEffect('[disabled]');}};
}

test('HTTP LAN 按钮同步打开独立音频选择器并请求设备录音入口，未选择前不申请权限或上传',async()=>{
  const f=fixture();const started=f.start();
  const input=f.state.inputs[0];assert.equal(input.type,'file');assert.equal(input.capture,'user');assert.equal(input.hidden,true);assert.equal(input.clicks,1);assert.equal(f.state.selecting,true);
  for(const format of['audio/*','.wav','.mp3','.m4a','.ogg','.webm','.aac'])assert(input.accept.includes(format));
  await started;await f.start();assert.equal(f.state.inputs.length,1);assert.equal(f.state.permissions,0);assert.equal(f.state.uploads.length,0);
});

test('选择的真实音频经过格式与时长校验后复用原上传回调，保留文件名和字节且仅交付一次',async()=>{
  for(const [name,mime] of[['朗读.wav','audio/wav'],['朗读.mp3','audio/mpeg'],['朗读.m4a',''],['朗读.ogg','audio/ogg'],['朗读.webm','video/webm'],['朗读.aac','audio/aac']]){
    const f=fixture(),file=audio(name,mime);await f.start();const input=f.state.inputs[0],change=input.onchange;input.files=[file];change();change();await flush();
    assert.equal(f.state.inspections.length,1);assert.equal(f.state.uploads.length,1);assert.equal(f.state.uploads[0].file,file);assert.equal(f.state.uploads[0].kind,'audio');assert.deepEqual(f.state.uploads[0].meta,{duration:12});assert.equal(f.state.delivered.length,1);assert.equal(f.state.delivered[0].name,name);assert.equal(input.removed,true);assert.equal(f.state.saving,false);assert.equal(f.context.current.current,null);
    change();await flush();assert.equal(f.state.delivered.length,1);
  }
});

test('空文件、错误格式、超出原有大小或时长限制不会上传，也不会制造录音素材',async()=>{
  for(const options of[
    {file:audio('empty.wav','audio/wav',0)},
    {file:audio('image.png','image/png')},
    {file:audio('oversized.wav','audio/wav',30*1024*1024+1)},
    {duration:2.9},{duration:30.6},{duration:NaN},
  ]){
    const f=fixture(options);await f.start();f.select(options.file||audio());await flush();assert.equal(f.state.uploads.length,0);assert.equal(f.state.delivered.length,0);assert(f.state.error);assert.equal(f.state.saving,false);assert.equal(f.state.selecting,false);assert.equal(f.context.current.current,null);
  }
});

test('取消选择及选择器异常会清理监听器；旧原生 change 不能污染下一次录音',async()=>{
  const f=fixture();await f.start();const first=f.state.inputs[0],late=first.onchange;first.oncancel();assert.equal(first.removed,true);assert.equal(first.onchange,null);assert.equal(f.state.selecting,false);
  await f.start();first.files=[audio()];late();await flush();assert.equal(f.state.uploads.length,0);assert.equal(f.state.inputs[1].removed,false);
  f.context.cancel();assert.equal(f.state.inputs[1].removed,true);assert.equal(f.state.error,'');
  const broken=fixture(),create=broken.context.document.createElement;broken.context.document.createElement=type=>{const input=create(type);input.click=()=>{throw new Error('blocked');};return input;};await broken.start();assert.match(broken.state.error,/无法打开/);assert.equal(broken.state.inputs[0].removed,true);assert.equal(broken.context.current.current,null);
});

test('弹层卸载时移除选择器并取消忙碌状态，迟到选择不会检查或上传',async()=>{
  const f=fixture();await f.start();const input=f.state.inputs[0],late=input.onchange;f.unmount();input.files=[audio()];late();await flush();
  assert.equal(f.context.mounted.current,false);assert.equal(input.removed,true);assert.equal(f.state.inspections.length,0);assert.equal(f.state.uploads.length,0);assert.deepEqual(f.state.busy,[false]);
});

test('卸载或禁用发生在媒体检查/上传期间时，迟到结果不会继续上传或回调已关闭的表单',async()=>{
  for(const stage of['inspect','upload'])for(const action of['unmount','disable']){
    const pending=deferred(),f=fixture(stage==='inspect'?{inspect:()=>pending.promise}:{upload:()=>pending.promise});await f.start();f.select(audio());await flush();f[action]();pending.resolve(stage==='inspect'?{duration:12}:{id:'late-audio'});await flush();
    assert.equal(f.state.uploads.length,stage==='inspect'?0:1);assert.equal(f.state.delivered.length,0);assert.equal(f.context.current.current,null);
  }
});

test('HTTPS 原麦克风录音保留，仅按钮点击申请权限，停止后走同一验证上传链',async()=>{
  const f=fixture({secure:true});assert.equal(f.state.permissions,0);await f.start();assert.equal(f.state.permissions,1);assert.equal(f.state.inputs.length,0);assert.equal(f.state.recording,true);assert.equal(f.state.opening,false);
  const options=f.state.captureOptions[0];options.onElapsed(10);assert.equal(f.state.elapsed,10);f.context.stop();await flush();assert.equal(f.state.uploads.length,1);assert.equal(f.state.delivered.length,1);assert.equal(f.state.recording,false);
  options.onResult(audio());options.onElapsed(20);await flush();assert.equal(f.state.delivered.length,1);assert.equal(f.state.elapsed,10);
});

test('迟到麦克风授权会释放录音，不向已卸载/禁用表单送结果，disabled 点击不创建选择器',async()=>{
  for(const action of['unmount','disable']){
    const pending=deferred(),f=fixture({secure:true,permission:()=>pending.promise});const start=f.start();f[action]();pending.resolve({});await start;assert.equal(f.state.captureCancelled,1);f.state.captureOptions[0].onResult(audio());await flush();assert.equal(f.state.uploads.length,0);assert.equal(f.state.delivered.length,0);
  }
  const disabled=fixture();disabled.context.disabled=true;await disabled.start();assert.equal(disabled.state.inputs.length,0);assert.equal(disabled.state.permissions,0);
});

test('上传失败保留可重试错误，重试由新的明确用户选择触发',async()=>{
  let attempt=0;const f=fixture({upload:async()=>{attempt++;if(attempt===1)throw new Error('音频上传失败，请重试。');return{id:'retry-audio'};}});await f.start();f.select(audio());await flush();assert.equal(f.state.delivered.length,0);assert.match(f.state.error,/音频上传失败/);assert.equal(f.state.saving,false);
  await f.start();assert.equal(f.state.error,'');f.select(audio());await flush();assert.equal(f.state.uploads.length,2);assert.deepEqual(f.state.delivered,[{id:'retry-audio'}]);
});
