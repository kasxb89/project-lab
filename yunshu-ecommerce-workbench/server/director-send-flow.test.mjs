import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { validCreativeQuote, creativeQuoteNeedsConfirmation } from '../src/account-api.ts';
import { createTextPriceSnapshot, publicTextPricing } from './text-pricing.mjs';

const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CreationWorkspace');
const fn=component.body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='runCreditAction');
const code=ts.transpileModule(fn.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const pricing=publicTextPricing(createTextPriceSnapshot({modelId:'deepseek-flash',baseUrl:'https://api.deepseek.com/v1',requestBody:JSON.stringify({model:'deepseek-flash',stream:false,max_tokens:64,messages:[{role:'user',content:'受控编导确认流程'}]})}));
const quote={enabled:true,chargeable:true,credits:pricing.reservedCredits,availableCredits:10000,sufficientBalance:true,components:[],tool:'director',modelId:'deepseek-flash',fingerprint:'a'.repeat(64),pricing,requiresConfirmation:true};
function fixture({quoted=quote,quoteFn}={}){
 const calls=[],form={current:{prompt:'保留当前编导需求',selected:['original'],settings:{duration:25}}},epoch={current:1},mounted={current:true},creditSubmitting={current:false};
 let error='',review;
 const context={modelsReady:true,modelRequest:{current:{}},submissionContext:{current:0},form,epoch,mounted,creditSubmitting,creditReview:null,creditTrigger:{current:null},document:{activeElement:null},setBusy:value=>calls.push(['busy',value]),setError:value=>error=value,flush:async()=>calls.push(['flush']),accountApi:{quote:quoteFn||(async()=>quoted),quoteJob:async()=>quoted},validCreativeQuote,creativeQuoteNeedsConfirmation,setQuoteClock:()=>{},setCreditReview:value=>{review=value;},setQuoted:()=>{},setQuoteReload:()=>{},message:reason=>reason.message,structuredClone,workspaceApi:{generate:async request=>{calls.push(['post',request]);return{id:'original-new-task',tool:request.tool,status:'queued',mode:'live',settings:request.settings,outputs:[]};},tasks:async()=>[]},workspaceRequest:async()=>{throw Error('unexpected task retry');},setTasks:change=>change([]),setSelectedTask:()=>{},update:change=>form.current=change(form.current),setPreviewTab:()=>{}};
 const run=new Function(...Object.keys(context),code+';return runCreditAction;')(...Object.values(context));
 return{run,calls,form,get error(){return error;},get review(){return review;},creditSubmitting};
}
const action=tool=>({kind:'generate',request:{tool,prompt:'原始需求',assetIds:['original'],settings:{duration:25}}});

test('编导发送自动取得真实新报价并提交其指纹，不再打开积分弹窗',async()=>{
 const latest={...quote,fingerprint:'b'.repeat(64)},f=fixture({quoted:latest});await f.run(action('director'),quote);
 const posts=f.calls.filter(call=>call[0]==='post');assert.equal(posts.length,1);assert.equal(posts[0][1].quoteFingerprint,latest.fingerprint);assert.equal(f.review,null);assert.equal(f.error,'');assert.equal(f.form.current.directorTaskId,'original-new-task');
});
test('余额不足和无效报价在会话中报错并保留素材，不提交生成',async()=>{
 for(const quoted of [{...quote,sufficientBalance:false},{...quote,fingerprint:''}]){
  const f=fixture({quoted}),before=structuredClone(f.form.current);await f.run(action('director'));
  assert.equal(f.calls.filter(call=>call[0]==='post').length,0);assert(f.error);assert.deepEqual(f.form.current,before);assert.equal(f.review,null);
 }
});
test('图/视频生成仍按原规则确认；编导发送防重复，切换草稿时不会提交旧请求',async()=>{
 const video=fixture();await video.run(action('video'));assert(video.review);assert.equal(video.calls.filter(call=>call[0]==='post').length,0);
 let release;const pending=new Promise(resolve=>release=resolve),f=fixture({quoteFn:()=>pending});const first=f.run(action('director'));await f.run(action('director'));release(quote);await first;assert.equal(f.calls.filter(call=>call[0]==='post').length,1);
 let resolve;const switched=fixture({quoteFn:()=>new Promise(yes=>resolve=yes)}),run=switched.run(action('director'));await Promise.resolve();await Promise.resolve();switched.form.current={...switched.form.current,prompt:'另一份草稿'};resolve(quote);await run;assert.equal(switched.calls.filter(call=>call[0]==='post').length,0);
});

test('从空白页面恢复另一技能草稿保留原编导任务；用户实际编辑才清除旧关联',()=>{
 const declarations=component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]),updateNode=declarations.find(node=>node.name.getText(ast)==='update');
 const compile=(text,context,result)=>new Function(...Object.keys(context),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+result+';')(...Object.values(context));
 const form={current:{prompt:'',skill:'',selected:[],assetRoles:{},roleIds:[],settings:{duration:25}}};let rendered;
 const update=compile('const '+updateNode.getText(ast),{form,isSet:false,setData:value=>rendered=value},'update');
 const replaceNode=component.body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='replaceDraft');
 const reset=()=>{};const replace=compile(replaceNode.getText(ast),{update,setSelectedTask:reset,setPreviewTab:reset,setPopup:reset,setPicker:reset,setDirectorPreview:reset,setExampleIndex:reset,setCreditReview:reset,setQuoted:reset,setQuoteError:reset,setQuotePending:reset},'replaceDraft');
 const saved={prompt:'原来的探店需求',skill:'门店发现',selected:['owned-room','owned-person'],assetRoles:{'owned-room':'reference','owned-person':'person'},roleIds:[],settings:{duration:25},director:true,directorTaskId:'original-paid-director'};
 replace(structuredClone(saved));assert.deepEqual(rendered,saved);assert.equal(form.current.directorTaskId,'original-paid-director');
 update(draft=>({...draft,selected:[...draft.selected],assetRoles:{...draft.assetRoles},roleIds:[]}));assert.equal(form.current.directorTaskId,'original-paid-director');
 update({prompt:'用户明确修改的新需求'});assert.equal(form.current.directorTaskId,undefined);
});
