import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import {validCreativeQuote} from '../src/account-api.ts';
import {isKnownSubmissionRejection,WorkspaceRequestError} from '../src/workspace-api.ts';

const compile=(text,context,result)=>new Function(...Object.keys(context),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result+';')(...Object.values(context));
async function speechElements(file){const text=await readFile(new URL('../src/'+file,import.meta.url),'utf8'),ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),nodes=[];const visit=node=>{if(ts.isJsxSelfClosingElement(node)&&node.tagName.getText(ast)==='SpeechPromptInput')nodes.push(node.getText(ast));ts.forEachChild(node,visit);};visit(ast);return {text,nodes};}
const canvas=await speechElements('CanvasWorkspace.tsx'),agent=await speechElements('AgentWorkspace.tsx');
const SpeechPromptInput=()=>null;

const appSource=await readFile(new URL('../src/App.tsx',import.meta.url),'utf8'),appAst=ts.createSourceFile('App.tsx',appSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),app=appAst.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='App'),projectSpeech=app.body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='generateSpeech');
const speechQuote={enabled:true,chargeable:true,credits:1000,availableCredits:2000,sufficientBalance:true,components:[],fingerprint:'a'.repeat(64)};
function projectSpeechFixture({quote=async()=>speechQuote,post}={}){
 const project={id:'project-a',updatedAt:'2026-10-27T00:00:00Z',title:'原项目',assetIds:[],frameIds:[],settings:{audio:true},speech:{enabled:true,roleId:'role-a'},analysis:{scenes:[{id:'scene',dialogue:'当前对白'}]}},calls=[],notices=[];let review=null,task=null,tasks=[];
 const context={speechAlive:{current:true},speechOperation:{current:false},projectRef:{current:project},speechTask:null,workspaceStorageKey:key=>'owner-a:'+key,editable:value=>value,saveNow:async()=>context.projectRef.current,validCreativeQuote,setBusy(){},setSpeechReview:value=>{review=value;},setSpeechTask:value=>{task=value;},notify:(...args)=>notices.push(args),workspaceApi:{tasks:async()=>tasks,quoteProjectSpeech:async(...args)=>{calls.push(['quote',...args]);return quote();},projectSpeech:async(...args)=>{calls.push(['POST',...args]);return post?post():{id:'original-speech',tool:'speech',status:'queued',prompt:'当前对白',metadata:{projectId:'project-a'}};}}};
 return{context,calls,notices,get review(){return review;},get task(){return task;},setTasks(value){tasks=value;},run(accepted){return compile(projectSpeech.getText(appAst),{...context,speechReview:review},'generateSpeech')(accepted);}};
}

test('项目配音保存后先报价，只有确认同一项目和报价指纹才POST',async()=>{
 const f=projectSpeechFixture();await f.run();assert.equal(f.calls.filter(call=>call[0]==='POST').length,0);assert.equal(f.review.quote.credits,1000);assert.equal(f.review.quote.availableCredits,2000);assert.equal(f.calls[0][2].expectedUpdatedAt,'2026-10-27T00:00:00Z');await f.run(f.review);assert.deepEqual(f.calls.filter(call=>call[0]==='POST'),[['POST','project-a',{language:'Chinese',quoteFingerprint:speechQuote.fingerprint,expectedUpdatedAt:'2026-10-27T00:00:00Z'}]]);assert.equal(f.task.id,'original-speech');
 const changed=projectSpeechFixture();await changed.run();const original=changed.review;changed.context.projectRef.current={...changed.context.projectRef.current,title:'已经修改'};await changed.run(original);assert.equal(changed.calls.filter(call=>call[0]==='POST').length,0);
});

test('项目配音报价503/不足不POST，未知回执只GET核对原项目而不重发',async()=>{
 for(const mode of ['503','balance']){const f=projectSpeechFixture({quote:async()=>{if(mode==='503')throw Object.assign(new Error('价格未提供'),{status:503});return {...speechQuote,sufficientBalance:false};}});await f.run();if(f.review)await f.run(f.review);assert.equal(f.calls.filter(call=>call[0]==='POST').length,0);}
 const f=projectSpeechFixture({post:async()=>{throw new TypeError('network lost');}});await f.run();await f.run(f.review);assert.equal(f.review.unknown,true);await f.run();assert.equal(f.calls.filter(call=>call[0]==='POST').length,1);f.setTasks([{id:'original-speech',tool:'speech',status:'queued',prompt:'当前对白',metadata:{projectId:'project-a'}}]);await f.run();assert.equal(f.task.id,'original-speech');assert.equal(f.calls.filter(call=>call[0]==='POST').length,1);
});

test('明确未接纳的语音渠道503可重新报价，钱包与网络未知结果仍须核对',async()=>{
 const rejected=['MODEL_CHANNEL_DISABLED','WORKBENCH_CONTROL_UNAVAILABLE','CHANNEL_CONFIGURATION_PENDING','MODEL_AVAILABILITY_UNAVAILABLE','SPEECH_NOT_CONFIGURED','SPEECH_PRESETS_UNAVAILABLE','CREDIT_PRICE_NOT_CONFIGURED','SALE_PRICE_UNAVAILABLE'];
 for(const code of rejected)assert.equal(isKnownSubmissionRejection(new WorkspaceRequestError(503,{code,error:'明确拒绝'})),true,code);
 for(const status of [400,401,402,403,404,409,422,429])assert.equal(isKnownSubmissionRejection(new WorkspaceRequestError(status,{})),true);
 for(const reason of [new TypeError('network lost'),new WorkspaceRequestError(503,{code:'WALLET_UNAVAILABLE'}),new WorkspaceRequestError(503,{code:'UPSTREAM_ERROR'}),new WorkspaceRequestError(504,{code:'MODEL_CHANNEL_DISABLED'}),new WorkspaceRequestError(500,{code:'MODEL_CHANNEL_DISABLED'})])assert.equal(isKnownSubmissionRejection(reason),false);
 const source=await readFile(new URL('../src/TextAudioWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('TextAudioWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='TextAudioWorkspace'),submit=component.body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='submit');
 for(const reason of [new WorkspaceRequestError(503,{code:'MODEL_CHANNEL_DISABLED',error:'渠道已暂停'}),new WorkspaceRequestError(503,{code:'WALLET_UNAVAILABLE',error:'钱包结果不明'})]){
  const storage=new Map(),signature='confirmed-preset-input';let quote={signature,value:{sufficientBalance:true,fingerprint:'frozen-price'}},unknown=null,calls=0;
  const context={locked:{current:false},alive:{current:true},unknown,current:{current:signature},quote,preset:true,pendingKey:'synthetic-pending',localStorage:{setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},setBusy(){},setError(){},presetRequest:()=>({text:'云枢语音测试。',presetVoiceId:'Cherry'}),workspaceRequest:async()=>{calls++;throw reason;},request(){throw Error('Qwen must use preset endpoint');},workspaceApi:{generate(){throw Error('Qwen must use preset endpoint');}},setTask(){throw Error('a rejected submission has no task');},setQuote:value=>{quote=value;},setUnknown:value=>{unknown=value;},isKnownSubmissionRejection};
  await compile(submit.getText(ast),context,'submit')();assert.equal(calls,1);
  if(reason.code==='MODEL_CHANNEL_DISABLED'){assert.equal(storage.size,0);assert.equal(quote,null);assert.equal(unknown,null);}
  else{assert.equal(storage.size,1);assert.equal(unknown.signature,signature);assert(quote);}
 }
 const role=await readFile(new URL('../src/RoleVoicePanel.tsx',import.meta.url),'utf8');assert.match(role,/if\(!isKnownSubmissionRejection\(reason\)\)/);
});

test('语音接线：Canvas节点/聊天与旧Agent全部复用本地Whisper组件，没有SR捷径',()=>{
 assert.equal(canvas.nodes.length,3);assert.equal(agent.nodes.length,1);
 for(const {text} of [canvas,agent]){assert.doesNotMatch(text,/SpeechRecognition|webkitSpeechRecognition|\.transcript/);assert.match(text,/import SpeechPromptInput from '\.\/SpeechPromptInput'/);}
});
test('Canvas实际语音回调：读取节点最新文字，聊天会话/节点切换具有不同取消context',()=>{
 const node={id:'node',prompt:'原文字'},record={id:'canvas-a'},recordRef={current:{data:{nodes:[node]}}};let patch;
 const element=compile('const element='+canvas.nodes[0],{React,SpeechPromptInput,busy:'',workflowRunning:false,record,node,recordRef,patchNode:(_id,value)=>patch=value},'element');
 node.prompt='录音期间修改后的文字';element.props.onText('真实转写');assert.equal(patch.prompt,'录音期间修改后的文字真实转写');assert.equal(element.props.contextKey,'canvas-a:node');
 let text='聊天草稿';
 const chat=(id,busy='')=>compile('const element='+canvas.nodes[1],{React,SpeechPromptInput,busy,chatTaskId:'',record,activeSession:{id},setChatPrompt:update=>text=update(text)},'element');
 chat('conversation-a').props.onText('追加识别');assert.equal(text,'聊天草稿追加识别');assert.notEqual(chat('conversation-a').props.contextKey,chat('conversation-b').props.contextKey);assert.equal(chat('conversation-a','正在提交').props.disabled,true);
 const expanded=compile('const element='+canvas.nodes[2],{React,SpeechPromptInput,busy:'',workflowRunning:false,record,expanded:'node',expandedField:'text',recordRef,patchNode:(_id,value)=>patch=value},'element');node.outputText='展开后的最新正文';expanded.props.onText('继续识别');assert.deepEqual(patch,{text:'展开后的最新正文继续识别',outputText:''});assert.equal(expanded.props.contextKey,'canvas-a:node:text:expanded');
});
test('旧Agent实际语音回调：追加到最新草稿，发送中禁用；新对话revision可取消原录音',()=>{
 let data={draft:'原草稿',attachmentIds:['retained-id']};
 const element=revision=>compile('const element='+agent.nodes[0],{React,SpeechPromptInput,loading:false,submitting:false,running:null,activeId:'',speechContext:revision,currentData:()=>data,editData:next=>data=next},'element');
 data={...data,draft:'最新草稿'};element(0).props.onText('本地识别');assert.deepEqual(data,{draft:'最新草稿本地识别',attachmentIds:['retained-id']});assert.notEqual(element(0).props.contextKey,element(1).props.contextKey);
});
test('套图来源筛选：image-set真实产物和legacy suite都能匹配“商详套图”，普通图片保持独立',async()=>{
 const source=await readFile(new URL('../src/asset-tools.ts',import.meta.url),'utf8'),exports={};
 new Function('exports',ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(exports);
 const selected=exports.toolOptions.find(([,label])=>label==='商详套图')[0];assert.equal(selected,'image-set');
 for(const asset of [{tool:'image-set'},{tool:'suite'},{processing:{tool:'suite'}},{processing:{tool:'image-set'}}])assert.equal(exports.assetTool(asset),selected);
 assert.notEqual(exports.assetTool({tool:'image'}),selected);
});
