import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate as tick} from 'node:timers/promises';
import React from 'react';
import ts from 'typescript';
import {validateMediaFile} from '../src/media.ts';
import {RoleRegistrationState} from '../src/role-registration-state.ts';
import {isKnownSubmissionRejection,WorkspaceRequestError} from '../src/workspace-api.ts';

const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const label=node=>React.Children.toArray(node?.props.children).map(child=>typeof child==='string'||typeof child==='number'?child:React.isValidElement(child)?label(child):'').join('');
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
async function compile(file,name){const source=await readFile(new URL('../src/'+file,import.meta.url),'utf8'),ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);assert.equal(ast.parseDiagnostics.length,0);const selected=name==='PromptLibrary'?ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name):ast.statements.filter(node=>!ts.isImportDeclaration(node));const code=selected.map(node=>node.getText(ast).replace(/^export default\s+/,'')).join('\n');return ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+name+';';}
const promptCode=await compile('CreationWorkspace.tsx','PromptLibrary'),videoCode=await compile('RoleVideoCapture.tsx','RoleVideoCapture'),voiceCode=await compile('RoleVoicePanel.tsx','RoleVoicePanel'),registrationCode=await compile('RoleRegistrationControls.tsx','RoleRegistrationControls');
const quoteSource=await readFile(new URL('../src/account-api.ts',import.meta.url),'utf8'),quoteAst=ts.createSourceFile('account-api.ts',quoteSource,ts.ScriptTarget.Latest,true),quoteDeclarations=quoteAst.statements.filter(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(value=>['validCreativePricing','validCreativeQuote'].includes(value.name.getText(quoteAst))));
const validCreativeQuote=new Function(ts.transpileModule(quoteDeclarations.map(node=>node.getText(quoteAst).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return validCreativeQuote;')();
const CreativeQuoteDetails=()=>null;
const creditQuote=(extra={})=>({enabled:true,chargeable:true,credits:1000,availableCredits:2000,sufficientBalance:true,components:[{unit:'task',quantity:1,unitPrice:1000,credits:1000}],tool:'speech',fingerprint:'a'.repeat(64),...extra});

function harness(code,props,extra={}){
  const slots=[],effects=[],afterUnmount=[],timers=new Map(),listeners=new Map();let cursor=0,tree,live=true,timerId=0;
  const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return[slots[index],next=>{if(!live)afterUnmount.push(index);slots[index]=typeof next==='function'?next(slots[index]):next;}];};
  const useRef=initial=>{const index=cursor++;return slots[index]??={current:initial};};
  const useEffect=(effect,deps)=>{const index=cursor++,before=slots[index];if(!before||deps.some((value,i)=>value!==before.deps[i]))effects.push(()=>{before?.cleanup?.();slots[index]={deps,cleanup:effect()};});};
  const input={value:'',clicks:0,capture:'',files:[],click(){this.clicks++;},removeAttribute(name){delete this[name];}},camera={srcObject:null,play:()=>Promise.resolve()};
  const Icon=props=>React.createElement('svg',props),AssetPicker=()=>null;
  const context={React,useState,useRef,useEffect,validateMediaFile,validCreativeQuote,isKnownSubmissionRejection,CreativeQuoteDetails,message:reason=>reason instanceof Error?reason.message:'失败',window:{isSecureContext:false},navigator:{},document:{addEventListener:(name,listener)=>listeners.set(name,listener),removeEventListener:name=>listeners.delete(name)},Date,File,Blob,setInterval:callback=>{timers.set(++timerId,callback);return timerId;},clearInterval:id=>timers.delete(id),setTimeout:callback=>{timers.set(++timerId,callback);return timerId;},clearTimeout:id=>timers.delete(id),AssetPicker,...Object.fromEntries(['AudioLines','Download','LoaderCircle','RefreshCw','Trash2','ArrowLeft','Check','FolderOpen','Mic','Square','Upload','Video','X'].map(name=>[name,Icon])),...extra};
  const Component=new Function(...Object.keys(context),code)(...Object.values(context));
  const render=()=>{cursor=0;tree=Component(props);for(const item of walk(tree)){const ref=item.props.ref;if(ref&&typeof ref!=='function')ref.current=item.type==='input'?input:camera;}return tree;};
  const flush=async()=>{for(let i=0;i<6;i++){for(const effect of effects.splice(0))effect();await tick();render();}return tree;};
  const find=predicate=>walk(tree).find(predicate),button=text=>find(item=>item.type==='button'&&label(item)===text),field=aria=>find(item=>item.type==='textarea'&&item.props['aria-label']===aria);
  const unmount=()=>{live=false;for(const slot of slots)slot?.cleanup?.();effects.length=0;};
  render();return{render,flush,find,button,field,unmount,props,input,camera,timers,listeners,afterUnmount,context,AssetPicker,get tree(){return tree;},text:()=>label(tree)};
}

test('画布data.text与创作页data.prompt提示词均能完整应用，空或归档记录不会清空当前输入',async()=>{
  const chosen=[],records=[{id:'canvas',title:'画布提示词',data:{text:'保留\n画布完整提示词。'}},{id:'creation',title:'创作提示词',data:{prompt:'原有创作提示词'}},{id:'empty',title:'空记录',data:{}},{id:'archived',title:'已删除',archived:true,data:{text:'不能再选'}}];
  const h=harness(promptCode,{onChoose:text=>chosen.push(text)},{workspaceApi:{records:async()=>records}});await h.flush();h.button('画布提示词').props.onClick();h.button('创作提示词').props.onClick();h.button('空记录').props.onClick();assert.deepEqual(chosen,['保留\n画布完整提示词。','原有创作提示词']);assert.equal(h.button('空记录').props.disabled,true);assert.equal(h.button('已删除'),undefined);
});

test('提示词删除去重、失败保留可重试，卸载后迟到读取或删除不写状态',async()=>{
  const pending=deferred();let calls=0;const record={id:'p',title:'真实记录',data:{text:'正文'}},h=harness(promptCode,{onChoose(){}},{workspaceApi:{records:async()=>[record],archive:async()=>{calls++;return pending.promise;}}});await h.flush();const remove=h.find(item=>item.props['aria-label']==='删除提示词真实记录').props.onClick;remove();remove();await h.flush();assert.equal(calls,1);pending.reject(new Error('网络失败'));await h.flush();assert(h.button('真实记录'));assert.match(h.text(),/网络失败/);
  const late=deferred(),closed=harness(promptCode,{onChoose(){}},{workspaceApi:{records:()=>late.promise}});await closed.flush();closed.unmount();late.resolve([record]);await tick();assert.deepEqual(closed.afterUnmount,[]);
});

const videoAsset=(id='video-a')=>({id,kind:'reference',mime:'video/mp4',name:id+'.mp4',duration:12,width:320,height:240,url:'/video'});
function videoFixture(extra={}){
  const calls={uploads:[],generated:[],assets:[],ready:[],permissions:0},props={assets:[],mode:'camera',onAssets:items=>calls.assets.push(...items),onReady:value=>calls.ready.push(value),onBack(){}};
  const h=harness(videoCode,props,{inspectVideo:async()=>({duration:12,width:320,height:240}),api:{upload:async(file,kind,meta)=>{calls.uploads.push({file,kind,meta});return videoAsset();}},workspaceApi:{generate:async input=>{calls.generated.push(input);return{id:'frames-task',status:'queued',outputs:[]};},tasks:async()=>[],cancel:async id=>({id,status:'cancelled'})},...extra});return{h,calls};
}
const videoFile=()=>new File(['actual video bytes'],'本人.mp4',{type:'video/mp4'});

test('HTTP点击录制同步打开capture=user视频选择器，保留真实文件完成上传；已有视频入口不强制capture',async()=>{
  const {h,calls}=videoFixture({navigator:{mediaDevices:{getUserMedia:()=>{calls.permissions++;throw new Error('HTTP绝不申请网页权限');}}}});await h.flush();h.button('开启摄像头并录制').props.onClick();assert.equal(h.input.clicks,1);assert.equal(h.input.capture,'user');assert.equal(calls.permissions,0);
  const input=h.find(item=>item.type==='input'&&item.props.type==='file');assert(input.props.accept.includes('video/*'));const file=videoFile();input.props.onChange({target:{files:[file]}});await h.flush();assert.equal(calls.uploads.length,1);assert.equal(calls.uploads[0].file,file);assert.deepEqual(calls.assets,[videoAsset()]);
  h.button('上传视频').props.onClick();assert.equal(h.input.capture,undefined);
});

test('设备录制入口超60秒或空/错误格式不上传；正常长视频上传保留原300秒能力',async()=>{
  const {h,calls}=videoFixture({inspectVideo:async()=>({duration:61,width:320,height:240})});await h.flush();h.button('开启摄像头并录制').props.onClick();h.find(item=>item.type==='input').props.onChange({target:{files:[videoFile()]}});await h.flush();assert.equal(calls.uploads.length,0);assert.match(h.text(),/最长60秒/);
  h.button('上传已有视频').props.onClick();h.find(item=>item.type==='input').props.onChange({target:{files:[videoFile()]}});await h.flush();assert.equal(calls.uploads.length,1);
  for(const file of[new File([],'empty.mp4',{type:'video/mp4'}),new File(['x'],'fake.png',{type:'image/png'})]){const f=videoFixture();await f.h.flush();f.h.find(item=>item.type==='input').props.onChange({target:{files:[file]}});await f.h.flush();assert.equal(f.calls.uploads.length,0);}
});

test('抽帧提交期间更换视频被锁定，旧提交/取消结果不会重新绑定已更换的视频',async()=>{
  const pending=deferred(),cancelling=deferred(),{h}=videoFixture({workspaceApi:{generate:()=>pending.promise,tasks:async()=>[],cancel:()=>cancelling.promise}});await h.flush();h.button('从资产库选择').props.onClick();h.render();const oldPicker=h.find(item=>item.type===h.AssetPicker);oldPicker.props.onSelect([videoAsset('a')]);h.render();h.button('抽取候选画面').props.onClick();await h.flush();assert.equal(h.button('更换视频').props.disabled,true);h.button('更换视频').props.onClick();h.render();assert.match(h.text(),/a.mp4/);
  oldPicker.props.onSelect([videoAsset('b')]);h.render();pending.resolve({id:'old-frames',status:'queued',outputs:[]});await h.flush();assert.match(h.text(),/b.mp4/);assert(!h.text().includes('等待'));assert.equal(h.button('取消'),undefined);
});

test('关闭视频创建后迟到媒体检查/上传不发布素材，选择器及摄像头清理',async()=>{
  for(const phase of['inspect','upload']){const pending=deferred(),extra=phase==='inspect'?{inspectVideo:()=>pending.promise}:{api:{upload:()=>pending.promise}},f=videoFixture(extra);await f.h.flush();f.h.find(item=>item.type==='input').props.onChange({target:{files:[videoFile()]}});await f.h.flush();f.h.unmount();pending.resolve(phase==='inspect'?{duration:12,width:320,height:240}:videoAsset());await tick();assert.deepEqual(f.calls.assets,[]);assert.deepEqual(f.h.afterUnmount,[]);assert.equal(f.h.input.oncancel,null);}
});

test('HTTPS原摄像头只在明确点击后申请权限，停止上传原始字节；晚到授权立即释放设备',async()=>{
  let permissions=0,released=0;
  class Recorder{static isTypeSupported(){return true;}constructor(_stream,options){this.mimeType=options.mimeType;this.state='inactive';}start(){this.state='recording';}stop(){this.state='inactive';this.ondataavailable?.({data:new Blob(['real captured boundary bytes'])});this.onstop?.();}}
  const media={getTracks:()=>[{stop:()=>released++}]},extra={window:{isSecureContext:true,MediaRecorder:Recorder},MediaRecorder:Recorder,navigator:{mediaDevices:{getUserMedia:async()=>{permissions++;return media;}}}},f=videoFixture(extra);await f.h.flush();assert.equal(permissions,0);f.h.button('开启摄像头并录制').props.onClick();await f.h.flush();assert.equal(permissions,1);assert.equal(f.h.input.clicks,0);f.h.button('停止并保存').props.onClick();await f.h.flush();assert.equal(f.calls.uploads.length,1);assert.equal(await f.calls.uploads[0].file.text(),'real captured boundary bytes');assert(released>0);
  const pending=deferred(),closed=videoFixture({...extra,navigator:{mediaDevices:{getUserMedia:()=>pending.promise}}});await closed.h.flush();closed.h.button('开启摄像头并录制').props.onClick();await closed.h.flush();closed.h.unmount();const before=released;pending.resolve(media);await tick();assert.equal(released,before+1);assert.deepEqual(closed.h.afterUnmount,[]);assert.deepEqual(closed.calls.assets,[]);
});

const role=(id='role-a',voice='voice-a')=>({id,title:id,data:{authorized:true,audioId:'reference-'+id,voice:{id:voice,referenceText:'原录音逐字稿'}},updatedAt:'2026-10-22T00:00:00Z'});
const speechTask=(id,status='running',extra={})=>({id,tool:'speech',prompt:'原有口播',status,mode:'local',stage:'正在配音',progress:30,createdAt:'2026-10-22T00:00:00Z',outputs:[],metadata:{operation:'single',roleId:'role-a',voiceId:'voice-a',referenceAudioId:'reference-role-a'},...extra});
function voiceFixture({tasks=async()=>[],...extra}={}){const calls={generated:0,cancelled:[],assets:[],busy:[],roles:[],quotes:[],inputs:[]},props={role:role(),assets:[],onRoleChange:value=>calls.roles.push(value),onAssets:items=>calls.assets.push(...items),onBusyChange:value=>calls.busy.push(value)};const workspaceApi={speechConfig:async()=>({configured:true,provider:'qwen-local',capabilities:{synthesis:true,voiceCloning:true},voices:[]}),speechHealth:async()=>({available:true,provider:'qwen-local'}),tasks,record:async()=>props.role,task:async id=>speechTask(id),quoteRoleSpeech:async(id,input)=>{calls.quotes.push({id,input});return creditQuote();},quoteRoleVoice:async(id,input)=>{calls.quotes.push({id,input});return creditQuote({tool:'voice-clone'});},roleSpeech:async(id,input)=>{calls.generated++;calls.inputs.push({id,input});return speechTask('new-task');},cancel:async id=>{calls.cancelled.push(id);return speechTask(id,'cancelled');},...extra.workspaceApi};const h=harness(voiceCode,props,{workspaceApi});return{h,calls};}

test('声音先读取真实积分/余额报价，取消零POST，确认冻结参数与指纹且双击只生成一次',async()=>{
  const {h,calls}=voiceFixture();await h.flush();h.field('新的口播文案').props.onChange({target:{value:'确认的口播'}});h.render();h.button('生成角色配音').props.onClick();await h.flush();assert.equal(calls.generated,0);assert.equal(calls.quotes.length,1);assert.equal(h.find(item=>item.type===CreativeQuoteDetails).props.quote.credits,1000);assert.equal(h.find(item=>item.type===CreativeQuoteDetails).props.quote.availableCredits,2000);h.button('取消费用确认').props.onClick();await h.flush();assert.equal(calls.generated,0);
  h.button('生成角色配音').props.onClick();await h.flush();const confirm=h.button('确认生成配音').props.onClick;confirm();confirm();await h.flush();assert.equal(calls.generated,1);assert.deepEqual(calls.inputs[0],{id:'role-a',input:{text:'确认的口播',language:'Chinese',quoteFingerprint:'a'.repeat(64)}});
});

test('建立音色仅在真实报价确认后提交逐字稿授权和原报价指纹',async()=>{
  const posted=[],f=voiceFixture({workspaceApi:{createRoleVoice:async(id,input)=>{posted.push({id,input});return {...role(),data:{...role().data,voice:{id:'new-voice',referenceText:input.referenceText,referenceAudioId:'reference-role-a'}}};}}});
  f.h.props.role={...role(),data:{...role().data,voice:undefined}};f.h.props.assets=[{id:'reference-role-a',name:'本人录音',mime:'audio/wav',duration:10}];f.h.render();await f.h.flush();f.h.field('参考录音逐字稿').props.onChange({target:{value:'已授权录音原文'}});f.h.find(item=>item.type==='input'&&item.props.type==='checkbox').props.onChange({target:{checked:true}});f.h.render();f.h.button('建立可复用音色').props.onClick();await f.h.flush();assert.equal(posted.length,0);assert.deepEqual(f.calls.quotes[0].input,{referenceText:'已授权录音原文',language:'Chinese',authorizationConfirmed:true,expectedUpdatedAt:'2026-10-22T00:00:00Z'});
  f.h.button('确认建立音色').props.onClick();await f.h.flush();assert.deepEqual(posted,[{id:'role-a',input:{referenceText:'已授权录音原文',language:'Chinese',authorizationConfirmed:true,expectedUpdatedAt:'2026-10-22T00:00:00Z',quoteFingerprint:'a'.repeat(64)}}]);assert.equal(f.calls.roles[0].data.voice.id,'new-voice');
});

test('声音报价503/余额不足不生成，POST的402明确显示且不自动重试',async()=>{
  for(const failure of ['quote','balance','submit']){
    let posts=0;const f=voiceFixture({workspaceApi:{quoteRoleSpeech:async()=>{if(failure==='quote')throw new WorkspaceRequestError(503,{error:'缺少真实价格',code:'CREDIT_PRICE_NOT_CONFIGURED'});return creditQuote({sufficientBalance:failure!=='balance'});},roleSpeech:async()=>{posts++;throw new WorkspaceRequestError(402,{error:'可用积分不足',code:'INSUFFICIENT_CREDITS'});}}});await f.h.flush();f.h.field('新的口播文案').props.onChange({target:{value:'口播'}});f.h.render();f.h.button('生成角色配音').props.onClick();await f.h.flush();
    if(failure==='quote')assert.match(f.h.text(),/缺少真实价格/);else {const confirm=f.h.button('确认生成配音');assert.equal(confirm.props.disabled,failure==='balance');confirm.props.onClick();await f.h.flush();assert.match(f.h.text(),/积分不足/);}assert.equal(posts,failure==='submit'?1:0);
  }
});

test('声音报价晚到或确认期间换角色不会提交旧参数；结果未知仅允许GET核对原提交',async()=>{
  const quote=deferred(),late=voiceFixture({workspaceApi:{quoteRoleSpeech:()=>quote.promise}});await late.h.flush();late.h.field('新的口播文案').props.onChange({target:{value:'旧角色'}});late.h.render();late.h.button('生成角色配音').props.onClick();await late.h.flush();late.h.props.role=role('role-b','voice-b');late.h.render();await late.h.flush();quote.resolve(creditQuote());await late.h.flush();assert.equal(late.calls.generated,0);assert.equal(late.h.button('确认生成配音'),undefined);
  let posts=0,known=false;const f=voiceFixture({tasks:async()=>known?[speechTask('original','running',{prompt:'待核对口播'})]:[],workspaceApi:{roleSpeech:async()=>{posts++;throw new TypeError('response lost');}}});await f.h.flush();f.h.field('新的口播文案').props.onChange({target:{value:'待核对口播'}});f.h.render();f.h.button('生成角色配音').props.onClick();await f.h.flush();f.h.button('确认生成配音').props.onClick();await f.h.flush();assert.equal(f.h.button('生成角色配音').props.disabled,true);assert.equal(f.h.button('确认生成配音').props.disabled,true);known=true;f.h.button('核对原声音提交').props.onClick();await f.h.flush();assert.equal(posts,1);assert(f.h.button('取消配音'));
});

test('已有同文历史配音不能证明新提交成功，也不能解除未知提交锁',async()=>{
  const f=voiceFixture({tasks:async()=>[speechTask('prior','succeeded',{prompt:'同一口播'})],workspaceApi:{roleSpeech:async()=>{throw new TypeError('lost');}}});await f.h.flush();f.h.button('生成角色配音').props.onClick();await f.h.flush();f.h.button('确认生成配音').props.onClick();await f.h.flush();f.h.button('核对原声音提交').props.onClick();await f.h.flush();assert.equal(f.h.button('确认生成配音').props.disabled,true);assert.match(f.h.text(),/原声音提交尚未确认/);
});

test('角色服务未配置不展示5/10折扣假价；真实报价不足禁止创建',async()=>{
  for(const configured of [false,true]){
    const memory=new Map(),calls=[];const props={role:role(),disabled:false,onSave:async()=>role(),onChange(){},onBusyChange(){}};const roleRegistrationApi={config:async()=>({configured,referencePricing:{credits:5,originalCredits:10}}),current:async()=>null,list:async()=>[],quote:async()=>creditQuote({sufficientBalance:false}),create:async(...args)=>{calls.push(args);}};
    const h=harness(registrationCode,props,{RoleRegistrationState,workspaceStorageKey:key=>key,localStorage:{getItem:key=>memory.get(key)||null,setItem:(key,value)=>memory.set(key,value),removeItem:key=>memory.delete(key)},roleRegistrationApi,workspaceApi:{}});await h.flush();assert(!/5\.00|10\.00|5折/.test(h.text()));if(configured){h.button('创建角色按确认报价创建').props.onClick();await h.flush();assert.equal(h.find(item=>item.type===CreativeQuoteDetails).props.quote.credits,1000);const button=h.button('确认创建角色');assert.equal(button.props.disabled,true);button.props.onClick();await h.flush();assert.equal(calls.length,0);}
  }
});

test('重开声音面板恢复该角色当前音色的运行任务，不新建请求并可继续取消',async()=>{
  const active=speechTask('existing'),{h,calls}=voiceFixture({tasks:async()=>[speechTask('other','running',{metadata:{operation:'single',roleId:'other',voiceId:'other'}}),speechTask('newer-completed','succeeded',{createdAt:'2026-10-23T00:00:00Z'}),active]});await h.flush();assert.match(h.text(),/正在配音/);assert.equal(h.field('新的口播文案').props.value,'原有口播');assert.equal(h.button('生成角色配音').props.disabled,true);assert.equal(calls.generated,0);h.button('取消配音').props.onClick();await h.flush();assert.deepEqual(calls.cancelled,['existing']);assert.equal(calls.generated,0);
});

test('已完成配音重开后恢复真实音频且只发布一次，排除别的音色与项目任务',async()=>{
  const audio={id:'actual-audio',name:'口播.wav',mime:'audio/wav',url:'/audio'},done=speechTask('done','succeeded',{outputs:[audio]}),{h,calls}=voiceFixture({tasks:async()=>[speechTask('wrong-voice','succeeded',{createdAt:'2026-10-23',metadata:{operation:'single',roleId:'role-a',voiceId:'other'}}),speechTask('project','running',{metadata:{operation:'project',roleId:'role-a',voiceId:'voice-a'}}),done]});await h.flush();await h.flush();assert.deepEqual(calls.assets,[audio]);assert(h.find(item=>item.type==='audio'&&item.props.src==='/audio'));assert.equal(calls.generated,0);
});

test('读取历史失败先阻止新配音，显式重读仅查询GET；双击生成一次且晚到结果不污染其他角色',async()=>{
  let reads=0;const pending=deferred(),{h,calls}=voiceFixture({tasks:async()=>{if(++reads===1)throw new Error('读取失败');return[];},workspaceApi:{roleSpeech:async()=>{calls.generated++;return pending.promise;}}});await h.flush();assert.equal(h.button('生成角色配音').props.disabled,true);h.button('生成角色配音').props.onClick();await h.flush();assert.equal(calls.generated,0);h.button('重新读取配音任务').props.onClick();await h.flush();assert.equal(reads,2);h.field('新的口播文案').props.onChange({target:{value:'新的真实口播'}});h.render();const generate=h.button('生成角色配音').props.onClick;generate();generate();await h.flush();assert.equal(calls.generated,0);const confirm=h.button('确认生成配音').props.onClick;confirm();confirm();await h.flush();assert.equal(calls.generated,1);
  h.props.role=role('role-b','voice-b');h.render();await h.flush();pending.resolve(speechTask('old'));await h.flush();assert.equal(h.button('取消配音'),undefined);assert.equal(h.field('新的口播文案').props.value,'');
});

test('迟到声音任务列表不能恢复到另一角色，卸载后查询/任务不再写状态',async()=>{
  const pending=deferred(),{h,calls}=voiceFixture({tasks:()=>pending.promise});await h.flush();h.props.role=role('role-b','voice-b');h.render();await h.flush();pending.resolve([speechTask('old')]);await h.flush();assert.equal(h.button('取消配音'),undefined);assert.deepEqual(calls.assets,[]);
  const late=deferred(),closed=voiceFixture({tasks:()=>late.promise});await closed.h.flush();closed.h.unmount();late.resolve([speechTask('old')]);await tick();assert.deepEqual(closed.h.afterUnmount,[]);assert.equal(closed.calls.busy.at(-1),false);
});
