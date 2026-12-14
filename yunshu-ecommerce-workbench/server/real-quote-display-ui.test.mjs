import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate as tick} from 'node:timers/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {buildQuoteDisplayContext,quoteParameterRows,quoteDisplayExpired,quoteTimeLabel,QUOTE_DISPLAY_TTL_MS} from '../src/quote-display-context.mjs';
import {createCanvasQuoteQueue} from '../src/canvas-quote-queue.mjs';
import {agentToolSummary} from '../src/agent-tool-view.mjs';
import {creativeQuoteLabel,creativeQuoteNeedsConfirmation,formatCreativeRmb,validCreativePricing,validCreativeQuote} from '../src/account-api.ts';

const quotedAt='2026-10-28T01:02:03.000Z',receivedAt=Date.parse(quotedAt);
const quote=changes=>({enabled:true,chargeable:true,credits:470,availableCredits:1000,sufficientBalance:true,components:[],tool:'video',modelId:'ycapi-minimax-h3',fingerprint:'a'.repeat(64),requiresConfirmation:true,quotedAt,pricing:{currency:'CNY',totalRmb:0.47,reservedRmb:0.47,estimated:false,outputCount:1,outputDurationSeconds:4,totalOutputSeconds:4,policyVersion:'ycapi-cost-plus-v1'},...changes});
const request={tool:'video',prompt:'private prompt',assetIds:['private-asset-a','private-asset-b'],settings:{modelId:'ycapi-minimax-h3',ratio:'16:9',resolution:'480p',duration:30,targetDuration:240,count:1,audio:true,providerParams:{mode:'reference',duration:15,resolution:'768p',aspect_ratio:'9:16',generate_audio:false,tier:'pro',quality:'high',version:'v3',count:2,cref:'https://private.example/image.png',sref:'https://private.example/style.png',extra:{token:'private-token'},qualityUrl:'https://private.example'}}};
const context=()=>buildQuoteDisplayContext({request,quote:quote(),model:{id:'ycapi-minimax-h3',name:'H3 官方'},receivedAt});
const compile=(source,scope,result)=>new Function(...Object.keys(scope),ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result+';')(...Object.values(scope));
const componentSource=await readFile(new URL('../src/CreativeQuoteDetails.tsx',import.meta.url),'utf8'),exports={};
new Function('React','require','exports',ts.transpileModule(componentSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText)(React,name=>{
 if(name==='./account-api')return {formatCreativeRmb,validCreativePricing,validCreativeQuote};
 if(name==='react')return React;
 if(name.endsWith('.css'))return {};
 throw new Error('Unexpected dependency '+name);
},exports);
const Details=exports.default,html=props=>renderToStaticMarkup(React.createElement(Details,props));
const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CreationWorkspace');
const effects=workspace.body.statements.filter(node=>ts.isExpressionStatement(node)&&node.expression.expression?.getText(ast)==='useEffect').map(node=>node.expression.arguments[0]);

test('真实请求参数以原生模型值为准，区分H3单段与240秒目标；回执不泄露素材、提示词或采购字段',()=>{
 const value=context(),values=Object.fromEntries(value.parameters.map(row=>[row.key,row.value]));
 assert.equal(values.mode,'多模态参考');assert.equal(values.resolution,'768P');assert.equal(values.aspect_ratio,'9:16');assert.equal(values.duration,'15 秒');assert.equal(values.targetDuration,'240 秒');assert.equal(values.generate_audio,'静音');assert.equal(values.count,'2');assert.equal(values.tier,'pro');assert.equal(values.version,'v3');
 assert.equal(value.modelName,'H3 官方');assert.equal(value.referenceCount,2);assert.match(value.sourceLabel,/当前账号接口报价/);assert.match(value.timeLabel,/服务端核价时间.*09:02:03/);
 const rendered=html({quote:quote(),context:value});
 for(const text of ['H3 官方','参考素材：2 项','多模态参考','768P','9:16','240 秒','静音','¥0.47'])assert(rendered.includes(text),text);
 assert.doesNotMatch(rendered,/private|cref|sref|prompt|token|采购|成本|lane|https:/i);
 assert.equal(buildQuoteDisplayContext({request,quote:quote({modelId:'other-model'}),model:{id:'ycapi-minimax-h3',name:'错误名称'},receivedAt}).modelName,'other-model');
 assert.deepEqual(quoteParameterRows({providerParams:{quality:'https://private.example',style:'Bearer abc',version:'sk-abcdef0123456789'}},'image'),[],'即使是可见字段也拒绝URL或凭证');
 assert.deepEqual(request.assetIds,['private-asset-a','private-asset-b'],'回执不能改写实际素材请求');
});

test('核价时间与收到时间明确区分，不进入稳定报价比较；60秒过期后不再展示旧金额',()=>{
 assert.equal(QUOTE_DISPLAY_TTL_MS,60000);assert.equal(quoteDisplayExpired(receivedAt,receivedAt+59999),false);assert.equal(quoteDisplayExpired(receivedAt,receivedAt+60000),true);assert.equal(quoteDisplayExpired(undefined,receivedAt),true);
 assert.match(quoteTimeLabel(quotedAt),/09:02:03/);assert.equal(quoteTimeLabel('bad-time'),undefined);
 assert.match(buildQuoteDisplayContext({quote:quote({quotedAt:undefined}),receivedAt}).timeLabel,/收到报价时间/);
 assert.equal(creativeQuoteNeedsConfirmation(quote({quotedAt:'2026-10-28T02:00:00Z'}),quote()),false,'时钟字段不能导致重复确认');
 const expired=html({quote:quote(),context:context(),expired:true});assert.match(expired,/报价已过期/);assert.doesNotMatch(expired,/¥0\.47|470|1000|本次最多预占|当前余额/);
 const simulated=html({quote:quote(),context:buildQuoteDisplayContext({request,quote:quote(),receivedAt,mock:true}),expired:true});assert.match(simulated,/禁止模拟报价/);assert.doesNotMatch(simulated,/¥|本次最多预占|当前余额/);
});

test('模型没有的旧全局选项不进入核价回执，原生size参数不冒充旧768P分辨率',()=>{
 const settings={modelId:'mj',resolution:'768P',imageResolution:'768P',ratio:'9:16',quality:'old-quality',count:1,providerParams:{bot_type:'MID_JOURNEY',version:'7',quality:1}},model={id:'mj',name:'Midjourney',paramSchema:{bot_type:{},version:{},quality:{}}};
 const receipt=buildQuoteDisplayContext({request:{tool:'image',settings},quote:quote({tool:'image',modelId:'mj'}),model,receivedAt});
 assert.deepEqual(receipt.parameters.map(row=>row.key),['quality','bot_type','version']);
 assert.doesNotMatch(html({quote:quote(),context:receipt}),/768P|9:16|old-quality/);
 const sized=quoteParameterRows({...settings,providerParams:{size:'1792x1024'}},'image',{paramSchema:{size:{enum:['1024x1024','1792x1024']}}});
 assert.deepEqual(sized,[{key:'size',label:'尺寸',value:'1792x1024'}]);
});

test('真实Creation报价effect：手动刷新先清旧价，失败不保留旧金额，异步旧回执不覆盖新参数',async()=>{
 const effect=effects.find(node=>node.getText(ast).includes('accountApi.quote(JSON.parse(quoteSignature)'));
 const create=()=>{
  const state={quoted:{signature:'old',quote:quote(),receivedAt},pending:false,error:'',clock:0,timers:[],calls:[]},pending=Promise.withResolvers();
  const run=compile('const effect='+effect.getText(ast),{setQuoted:value=>state.quoted=value,setQuotePending:value=>state.pending=value,setQuoteError:value=>state.error=value,setQuoteClock:value=>state.clock=value,disabled:false,loading:false,quoteSignature:JSON.stringify(request),accountApi:{quote:(...args)=>{state.calls.push(args);return pending.promise;}},validCreativeQuote,message:reason=>reason.message,AbortController,Date:{now:()=>receivedAt},setTimeout:callback=>{state.timers.push(callback);return state.timers.length;},clearTimeout:()=>{}},'effect');
  return {state,pending,cleanup:run()};
 };
 const successful=create();assert.equal(successful.state.quoted,null);assert.equal(successful.state.pending,true);assert.equal(successful.state.calls.length,0);successful.state.timers[0]();assert.deepEqual(successful.state.calls[0][0],request);successful.pending.resolve(quote());await tick();assert.equal(successful.state.quoted.quote.pricing.totalRmb,.47);assert.equal(successful.state.quoted.receivedAt,receivedAt);assert.equal(successful.state.clock,receivedAt);assert.equal(successful.state.pending,false);
 const failed=create();failed.state.timers[0]();failed.pending.reject(new Error('上游实时报价不可用'));await tick();assert.equal(failed.state.quoted,null);assert.equal(failed.state.error,'上游实时报价不可用');assert.equal(failed.state.pending,false);
 const stale=create();stale.state.timers[0]();stale.cleanup();stale.pending.resolve(quote());await tick();assert.equal(stale.state.quoted,null,'参数切换/卸载后不恢复旧价');
 const invalid=create();invalid.state.timers[0]();invalid.pending.resolve(quote({pricing:{currency:'USD',totalRmb:.47}}));await tick();assert.equal(invalid.state.quoted,null);assert.match(invalid.state.error,/尚未确认/);
});

test('Creation的60秒计时器只使报价失效，不重新请求或提交；两个回执期限均能触发',()=>{
 const effect=effects.find(node=>node.getText(ast).includes('deadlines=[quoted?.receivedAt'));
 let now=receivedAt,clock=now;const timers=[],run=()=>compile('const effect='+effect.getText(ast),{quoted:{receivedAt},creditReview:{receivedAt:receivedAt+1000},quoteClock:clock,QUOTE_DISPLAY_TTL_MS,Date:{now:()=>now},setQuoteClock:value=>clock=value,setTimeout:(callback,ms)=>{timers.push({callback,ms});return timers.length;},clearTimeout:()=>{}},'effect')();
 run();assert.equal(timers[0].ms,60001);now+=60001;timers[0].callback();assert.equal(clock,now);run();assert.equal(timers[1].ms,1000);now+=1000;timers[1].callback();run();assert.equal(timers.length,2,'过期后没有不断轮询');
 assert.equal(quoteDisplayExpired(receivedAt,clock),true);assert.equal(quoteDisplayExpired(receivedAt+1000,clock),true);
});

test('画布真实报价确认链：刷新只重取价格并再次确认，原生参数与素材保持同一快照',async()=>{
 const source=await readFile(new URL('../src/CanvasWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CanvasWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CanvasWorkspace'),declaration=component.body.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]).find(node=>node.name.getText(ast)==='confirmCanvasQuote');
 let visible=[],loads=0;const quoteQueue={current:createCanvasQuoteQueue(items=>visible=items)},confirm=compile('const '+declaration.getText(ast),{validCreativeQuote,creativeQuoteNeedsConfirmation,buildQuoteDisplayContext,quoteQueue},'confirmCanvasQuote');
 const pending=confirm(async()=>{loads++;return quote();},'H3 测试节点',()=>{},{request,model:{id:'ycapi-minimax-h3',name:'H3 官方'}});
 await tick();assert.equal(visible.length,1);assert.equal(loads,1);const old=visible[0].id;assert.equal(visible[0].context.modelName,'H3 官方');assert.equal(visible[0].context.referenceCount,2);assert.equal(visible[0].context.parameters.find(row=>row.key==='targetDuration').value,'240 秒');
 assert.equal(quoteQueue.current.refresh(old),true);await tick();assert.equal(loads,2);assert.equal(visible.length,1);assert.notEqual(visible[0].id,old);assert.equal(quoteQueue.current.approve(old),false);assert.equal(quoteQueue.current.approve(visible[0].id),true);const accepted=await pending;assert.equal(loads,3,'实际确认前仍再次获取同参报价');assert.equal(accepted.fingerprint,quote().fingerprint);assert.equal(visible.length,0);
});

test('Agent显示真实原生分辨率/比例、模式、质量档位、版本与服务端核价时间',()=>{
 const summary=agentToolSummary({tool:'video',modelName:'H3 官方',settings:request.settings,count:2,quote:quote()});
 for(const text of ['H3 官方','分辨率：768P','比例：9:16','目标时长：240秒','单次时长：15 秒','生成数量：2段','生成模式：多模态参考','音频：静音','档位：pro','画质：high','模型版本：v3','服务端核价时间：','允许前会重新核价'])assert(summary.includes(text),text);
 assert.doesNotMatch(summary,/480P|16:9|private|https:|成本|采购/);
 assert.doesNotMatch(agentToolSummary({tool:'video',settings:{},quote:quote({quotedAt:undefined})}),/核价时间/,'旧回执缺时间不得伪称刚核价');
});

test('工作台展示电商后台人民币售价与版本，不展示采购凭据',()=>{
 const revision='b'.repeat(64);
 const pricing={kind:'image',currency:'CNY',priceType:'retail',source:'ecommerce-api',revision,totalRmb:.2,reservedRmb:.2,estimated:true,outputCount:1,policyVersion:'ecommerce-sale-v1:'+revision,lines:[{id:'0',kind:'image',modelId:'toapis-image',unit:'image',quantity:1,unitPriceCny:.2,totalCny:.2}]};
 const value=quote({tool:'image',modelId:'toapis-image',credits:200,pricing});
 assert.equal(validCreativePricing(pricing),true);
 assert.equal(validCreativeQuote(value),true);
 assert.equal(validCreativeQuote({...value,credits:300}),false,'界面报价金额必须与实际预扣积分相同');
 const display=buildQuoteDisplayContext({quote:value,receivedAt});
 assert.equal(display.sourceLabel,'电商-api 当前生效售价');
 const rendered=html({quote:value,context:display});
 for(const text of ['¥0.20','电商-api 统一售价','bbbbbbbbbbbb','toapis-image','实际用量','已确认任务不随后台改价'])assert(rendered.includes(text),text);
 assert.doesNotMatch(rendered,/signature|secret|采购|成本|lane/i);
 assert.equal(creativeQuoteNeedsConfirmation(value,{...value,quotedAt:'2026-10-28T02:00:00Z'}),false);
 assert.equal(creativeQuoteNeedsConfirmation({...value,fingerprint:'c'.repeat(64),credits:300,pricing:{...pricing,revision:'d'.repeat(64),policyVersion:'ecommerce-sale-v1:'+'d'.repeat(64),totalRmb:.3,reservedRmb:.3,lines:[{...pricing.lines[0],unitPriceCny:.3,totalCny:.3}]}},value),true);
});

test('后台售价明细与合计或来源版本不一致时拒绝确认',()=>{
 const revision='b'.repeat(64),line={id:'0',kind:'image',modelId:'toapis-image',unit:'image',quantity:1,unitPriceCny:.2,totalCny:.2};
 const pricing={kind:'image',currency:'CNY',priceType:'retail',source:'ecommerce-api',revision,totalRmb:.2,reservedRmb:.2,estimated:true,outputCount:1,policyVersion:'ecommerce-sale-v1:'+revision,lines:[line]};
 for(const change of [{source:'other-api'},{revision:'not-a-price-version'},{lines:[{...line,totalCny:.3}]},{lines:[{...line,unitPriceCny:0}]},{lines:[line,line]}])assert.equal(validCreativePricing({...pricing,...change}),false);
 const mixed={...pricing,kind:undefined,outputCount:129,totalRmb:25.8,reservedRmb:25.8,lines:[{...line,quantity:128,totalCny:25.6},{...line,id:'1',kind:'video',modelId:'happywan',unit:'second',quantity:1,totalCny:.2}]};
 assert.equal(validCreativePricing(mixed),true,'混合任务按逐项计价，不能被旧单模型100张显示上限拦下');
 assert.match(html({quote:quote({pricing:{...pricing,lines:[{...line,totalCny:.3}]}})}),/费用尚未确认/);
});

test('人物替换报价明确输入与输出，校验模型倍率并以服务端时长显示',()=>{
 const revision='c'.repeat(64),line={id:'edit',kind:'video',modelId:'happywan-prime',unit:'second',quantity:6.6,unitPriceCny:.657,totalCny:4.3362,videoMode:'character-replacement',inputSeconds:4.125,outputSeconds:4.125,inputVideoFactor:.6};
 const pricing={kind:'video',currency:'CNY',priceType:'retail',source:'ecommerce-api',revision,totalRmb:4.3362,reservedRmb:4.3362,estimated:true,outputCount:1,outputDurationSeconds:4.125,totalOutputSeconds:4.125,inputDurationSeconds:4.125,totalInputSeconds:4.125,policyVersion:'ecommerce-sale-v1:'+revision,lines:[line]};
 const value=quote({tool:'clone',modelId:'happywan-prime',credits:4336.2,pricing}),display=buildQuoteDisplayContext({request:{tool:'clone',settings:{characterReplacement:true,ratio:'9:16',duration:20,resolution:'480p'}},quote:value,receivedAt}),parameters=Object.fromEntries(display.parameters.map(row=>[row.label,row.value]));
 assert.equal(validCreativePricing(pricing),true);assert.equal(validCreativeQuote(value),true);assert.equal(parameters['生成模式'],'人物替换');assert.equal(parameters['画面比例'],'沿用原视频');assert.equal(parameters['输出预占时长'],'4.125 秒');
 const rendered=html({quote:value,context:display});for(const text of ['人物替换','原视频输入 4.125 秒','0.6','输出预占 4.125 秒','6.6','等效计费秒','¥4.3362'])assert(rendered.includes(text),text);
 for(const change of [{inputVideoFactor:1},{inputSeconds:undefined},{outputSeconds:undefined},{quantity:4.125},{videoMode:undefined}])assert.equal(validCreativePricing({...pricing,lines:[{...line,...change}]}),false);
 assert.equal(validCreativePricing({...pricing,totalInputSeconds:0}),false);assert.equal(validCreativePricing({...pricing,inputDurationSeconds:20}),false);
});
