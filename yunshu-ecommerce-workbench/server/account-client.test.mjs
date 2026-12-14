import { RechargeAmountForm, RechargeOrderDetails } from './testing/recharge-components.mjs';
import {accountOrderMatchesIntent,mergeAccountOrder,mergeAccountOrders,orderCreationRejected} from '../src/account-payment-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountApi, AccountApiError, checkoutUrl, creativeQuoteLabel, creativeQuoteNeedsConfirmation, eligibleOrder, terminalInvoice, terminalOrder, validCreativeQuote } from '../src/account-api.ts';
import { initializeWorkspaceClient } from '../src/workspace-client.mjs';
import { readFile } from 'node:fs/promises';
import { setImmediate as tick } from 'node:timers/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

initializeWorkspaceClient('client-test-owner');
const originalFetch=globalThis.fetch;
test.afterEach(()=>{globalThis.fetch=originalFetch;});

test('账户客户端：创建订单只提交商品和原请求标识，带固定工作区身份，不提交自报到账金额',async()=>{
  let request;
  globalThis.fetch=async(path,init)=>{request={path,init};return Response.json({id:'order-1',status:'pending'});};
  await accountApi.createOrder({offerId:'monthly',paymentMethod:'wechat',idempotencyKey:'stable-request',orderId:'old-order',amount:1,credits:999999});
  assert.equal(request.path,'/api/account/orders');assert.equal(request.init.method,'POST');
  assert.deepEqual(JSON.parse(request.init.body),{offerId:'monthly',paymentMethod:'wechat',idempotencyKey:'stable-request'});
  assert.equal(request.init.headers.get('X-Workspace-Owner'),'client-test-owner');assert.equal(request.init.credentials,'same-origin');
});

test('自选充值客户端只提交元金额和原请求标识，到账额仍由服务端计算',async()=>{
  let sent;
  globalThis.fetch=async(path,init)=>{sent={path,init};return Response.json({id:'amount-order',status:'pending'});};
  await accountApi.createOrder({amount:'12.34',paymentMethod:'wechat',idempotencyKey:'amount-request',orderId:'must-not-submit',credits:999999,days:null,discount:'must-not-submit'});
  assert.deepEqual(JSON.parse(sent.init.body),{amount:'12.34',paymentMethod:'wechat',idempotencyKey:'amount-request'});
  assert.equal(sent.init.headers.get('X-Workspace-Owner'),'client-test-owner');
});

test('账户客户端：未知提交的503保留原订单和请求标识，后续查询原ID没有重发POST',async()=>{
  const order={id:'known-order',clientRequestId:'stable-request',status:'creation_unknown'},calls=[];
  globalThis.fetch=async(path,init)=>{calls.push({path,method:init.method||'GET'});return init.method==='POST'?Response.json({error:'上游结果待确认',orderId:order.id,order},{status:503}):Response.json(order);};
  await assert.rejects(accountApi.createOrder({offerId:'monthly',paymentMethod:'wechat',idempotencyKey:'stable-request'}),error=>{
    assert(error instanceof AccountApiError);assert.equal(error.status,503);assert.deepEqual(error.data.order,order);return true;
  });
  assert.deepEqual(await accountApi.order(order.id),order);
  assert.deepEqual(calls,[{path:'/api/account/orders',method:'POST'},{path:'/api/account/orders/known-order',method:'GET'}]);
});

test('账户客户端：代理非JSON错误仍保留HTTP状态，可区分确定拒绝和未知提交',async()=>{
  globalThis.fetch=async()=>new Response('gateway unavailable',{status:503,headers:{'Content-Type':'text/plain'}});
  await assert.rejects(accountApi.orders(),error=>error instanceof AccountApiError&&error.status===503&&/503/.test(error.message));
  globalThis.fetch=async()=>Response.json(null,{status:401});
  await assert.rejects(accountApi.summary(),error=>error instanceof AccountApiError&&error.status===401);
});

test('账户身份：读取服务端掩码信息，绑定验证码与确认绑定均固定当前工作区，不提交客户端owner或已验证标记',async()=>{
  const calls=[],profile={authenticated:true,configured:true,ownerId:'client-test-owner',createdAt:'2026-10-01T00:00:00.000Z',contacts:{email:{bound:true,masked:'c***@example.test'}}};
  globalThis.fetch=async(path,init)=>{calls.push({path,init});return Response.json(path.endsWith('/code')?{challengeId:'server-challenge',expiresIn:300,retryAfter:60}:profile);};
  assert.deepEqual(await accountApi.profile(),profile);
  assert.deepEqual(await accountApi.sendLinkCode('email','creator@example.test'),{challengeId:'server-challenge',expiresIn:300,retryAfter:60});
  assert.deepEqual(await accountApi.verifyLink('server-challenge','123456'),profile);
  assert.deepEqual(calls.map(call=>[call.path,call.init.method||'GET']),[['/api/auth/profile','GET'],['/api/auth/link/code','POST'],['/api/auth/link/verify','POST']]);
  assert.equal(calls[0].init.body,undefined);assert.deepEqual(JSON.parse(calls[1].init.body),{channel:'email',destination:'creator@example.test'});assert.deepEqual(JSON.parse(calls[2].init.body),{challengeId:'server-challenge',code:'123456'});
  for(const call of calls){assert.equal(call.init.headers.get('X-Workspace-Owner'),'client-test-owner');assert.equal(call.init.credentials,'same-origin');}
});

test('账户绑定：保留真实Retry-After用于倒计时，未知发送错误不会自动重复请求',async()=>{
  let attempts=0;globalThis.fetch=async()=>{attempts++;return Response.json({error:'请稍后重试',code:'OTP_RATE_LIMIT'},{status:429,headers:{'Retry-After':'47'}});};
  await assert.rejects(accountApi.sendLinkCode('phone','13800000000'),error=>error instanceof AccountApiError&&error.retryAfter===47&&error.data.code==='OTP_RATE_LIMIT');assert.equal(attempts,1);
  globalThis.fetch=async()=>{attempts++;throw new Error('Controlled connection loss');};
  await assert.rejects(accountApi.sendLinkCode('email','creator@example.test'),/Controlled connection loss/);assert.equal(attempts,2);
});

test('账户客户端：开票保留整数分金额、已选订单和同一请求标识，查询编码服务器ID',async()=>{
  const calls=[];
  globalThis.fetch=async(path,init)=>{calls.push({path,init});return Response.json({id:'invoice-1',status:'pending'});};
  await accountApi.createInvoice({orderIds:['paid-order'],invoiceTitleId:'title-1',amount:9900,idempotencyKey:'invoice-request',invoiceId:'old-invoice'});
  assert.deepEqual(JSON.parse(calls[0].init.body),{orderIds:['paid-order'],invoiceTitleId:'title-1',amount:9900,idempotencyKey:'invoice-request'});
  await accountApi.invoice('id/with spaces');assert.equal(calls[1].path,'/api/account/invoices/id%2Fwith%20spaces');
});

test('账户客户端：只有已支付且有剩余可开票金额的订单可选，不将等待付款视为成功',()=>{
  const order={status:'paid',invoiceEligible:true,invoiceRemainingAmount:9900};assert.equal(eligibleOrder(order),true);
  for(const status of ['creating','pending','creation_unknown','cancelled','failed'])assert.equal(eligibleOrder({...order,status}),false);
  assert.equal(eligibleOrder({...order,invoiceRemainingAmount:0}),false);assert.equal(eligibleOrder({...order,invoiceEligible:false}),false);
  assert.equal(terminalOrder({status:'creation_unknown'}),false);assert.equal(terminalOrder({status:'paid'}),true);
  assert.equal(terminalInvoice({status:'pending'}),false);assert.equal(terminalInvoice({status:'issued'}),true);
});

test('账户客户端：来源、当前积分比例和历史账单额度原样读取，不按当前比例重算',async()=>{
  const values={
    '/api/account/summary':{balance:123.45,creditsPerCny:1000,sourceTotals:{web:{consumedCredits:7.25},miniapp:{consumedCredits:3},unknown:{consumedCredits:1}}},
    '/api/account/offers':{creditsPerCny:1000,recharges:[{amount:9900,credits:99000}]},
    '/api/account/orders':[{id:'historical-order',amount:9900,offer:{credits:103}}],
    '/api/account/ledger':[{id:'old-ledger',delta:103},{id:'mini-refund',type:'refund',delta:2.5,clientSource:'miniapp'}],
    '/api/account/credit-reservations':[{id:'web-task',clientSource:'web',reservedCredits:1.03}],
  },calls=[];
  globalThis.fetch=async(path,init)=>{calls.push({path,init});return Response.json(values[path]);};
  for(const [name,path] of [['summary','/api/account/summary'],['offers','/api/account/offers'],['orders','/api/account/orders'],['ledger','/api/account/ledger'],['reservations','/api/account/credit-reservations']])assert.deepEqual(await accountApi[name](),values[path]);
  assert.equal(calls.length,5);for(const {init} of calls){assert.equal(init.method,undefined);assert.equal(init.body,undefined);assert.equal(init.headers.get('X-Client-Source'),null);}
});

test('账户客户端：支付和发票链接只显示真实HTTP地址，拒绝脚本、内嵌伪二维码和URL凭据',()=>{
  assert.equal(checkoutUrl('https://pay.example.test/order/1'),'https://pay.example.test/order/1');
  for(const value of [undefined,'javascript:alert(1)','data:image/png;base64,fake','https://secret:token@pay.example.test','/fake-qr.png'])assert.equal(checkoutUrl(value),undefined);
});

const creditQuote={enabled:true,chargeable:true,credits:2.5,availableCredits:10,sufficientBalance:true,components:[{unit:'second',quantity:5,unitPrice:.5,credits:2.5}],tool:'video',modelId:'seedance-2.5',fingerprint:'current-rate-and-quantity'};

test('积分预估：读取报价完整保留最终生成参数和信号，不创建任务或客户端自报扣费',async()=>{
  const calls=[],controller=new AbortController(),payload={tool:'image-set',prompt:'保留商品包装',assetIds:['actual-product'],settings:{modelId:'lc-image-2.5-pro',resolution:'2k'},modules:[{name:'首图',count:2}],moduleIndex:0,itemIndex:1,sourceImageId:'existing-output',editInstruction:'仅改背景',imagePlan:{productName:'商品'},planConfirmed:true};
  globalThis.fetch=async(path,init)=>{calls.push({path,init});return Response.json(creditQuote);};
  assert.deepEqual(await accountApi.quote(payload,controller.signal),creditQuote);assert.equal(calls.length,1);assert.equal(calls[0].path,'/api/creative/quote');assert.deepEqual(JSON.parse(calls[0].init.body),payload);assert.equal(calls[0].init.signal,controller.signal);
  assert.equal(calls[0].init.headers.get('X-Workspace-Owner'),'client-test-owner');
});

test('积分预估：重试和继续任务各查原任务费用，预占列表仅用GET读取',async()=>{
  const calls=[];globalThis.fetch=async(path,init)=>{calls.push({path,init});return Response.json(path.endsWith('credit-reservations')?[]:creditQuote);};
  await accountApi.quoteJob('original/id','retry');await accountApi.quoteJob('original/id','resume');await accountApi.reservations();
  assert.deepEqual(calls.slice(0,2).map(call=>[call.path,JSON.parse(call.init.body)]),[['/api/creative/jobs/original%2Fid/quote',{action:'retry'}],['/api/creative/jobs/original%2Fid/quote',{action:'resume'}]]);
  assert.equal(calls[2].path,'/api/account/credit-reservations');assert.equal(calls[2].init.method,undefined);assert.equal(calls[2].init.body,undefined);
});

test('积分费用确认：费率或数额变更、余额不足都要求重新确认，旧确认不能直接提交新价',()=>{
  assert.equal(creativeQuoteNeedsConfirmation(creditQuote),true);assert.equal(creativeQuoteNeedsConfirmation(creditQuote,{...creditQuote}),false);
  assert.equal(creativeQuoteNeedsConfirmation({...creditQuote,fingerprint:'changed'},creditQuote),true);
  assert.equal(creativeQuoteNeedsConfirmation({...creditQuote,credits:3},creditQuote),true);
  assert.equal(creativeQuoteNeedsConfirmation({...creditQuote,sufficientBalance:false,availableCredits:1},creditQuote),true);
  for(const quote of [{...creditQuote,chargeable:false,credits:0},{...creditQuote,enabled:false,chargeable:false,credits:0}])assert.equal(creativeQuoteNeedsConfirmation(quote),false);
});

test('积分费用展示：mock不可报价、disabled不编造费率、已有预占不提示重复扣除，坏报价不显示假数',()=>{
  assert.equal(validCreativeQuote(creditQuote),true);assert.match(creativeQuoteLabel(creditQuote),/2\.50/);
  const free={...creditQuote,chargeable:false,credits:0};assert.match(creativeQuoteLabel(free,true),/报价不可用.*禁止模拟/);assert.doesNotMatch(creativeQuoteLabel(free,true),/0 积分|不扣除/);assert.equal(validCreativeQuote({...free,reason:'mock'}),false);
  assert.equal(creativeQuoteLabel({...free,enabled:false}),'未启用积分任务计费');assert.match(creativeQuoteLabel({...free,reason:'already_reserved'}),/不重复扣除/);assert.match(creativeQuoteLabel({...free,reason:'already_paid'}),/已结算/);
  for(const bad of [null,{...creditQuote,credits:NaN},{...creditQuote,fingerprint:''},{...creditQuote,components:[{unit:'second',quantity:5,credits:2.5}]}]){assert.equal(validCreativeQuote(bad),false);assert.equal(creativeQuoteLabel(bad),'积分费用尚未确认');}
});

// Exercise the real account component and its read-only API wiring with a small
// hook scheduler, without a browser, payment bridge, or persistent account data.
const accountSource=await readFile(new URL('../src/AccountWorkspace.tsx',import.meta.url),'utf8');
const accountAst=ts.createSourceFile('AccountWorkspace.tsx',accountSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(accountAst.parseDiagnostics.length,0);
const accountCode=ts.transpileModule(accountAst.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(accountAst).replace(/^export\s+(?:default\s+)?/,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
const accountWalk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(accountWalk)];
const accountText=node=>React.Children.toArray(node?.props.children).map(child=>typeof child==='string'||typeof child==='number'?child:React.isValidElement(child)?accountText(child):'').join('');
const sourceAmounts=(overrides={})=>({rechargedCredits:100,redeemedCredits:20,consumedCredits:12.5,refundedCredits:2.5,netConsumedCredits:10,...overrides});
const accountFixture=()=>({summary:{ownerId:'fixture-owner',balance:4321.25,subscriptionCredits:3000,rechargeCredits:1321.25,currency:'CNY',creditsPerCny:1000,paymentConfigured:false,invoiceConfigured:false,redeemConfigured:false,billingEnabled:true,reservedCredits:9,reviewCredits:0,invoice:{eligibleAmount:0,processingAmount:0,issuedAmount:0},sourceTotals:{web:sourceAmounts(),miniapp:sourceAmounts({rechargedCredits:200}),unknown:sourceAmounts({netConsumedCredits:3.5})}},offers:{subscriptions:[],recharges:[],rechargePolicy:{kind:'custom',amountUnit:'fen',minAmount:1,maxAmount:10000000,stepAmount:1,creditsPerCny:1000,days:730},paymentMethods:[],paymentConfigured:false,creditsPerCny:1000},ledger:[],orders:[],reservations:[]});
function accountHarness(data=accountFixture()){
 const slots=[],effects=[],calls=[],listeners=new EventTarget(),storage=new Map();let cursor=0,tree;
 const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return[slots[index],next=>{slots[index]=typeof next==='function'?next(slots[index]):next;}];};
 const useRef=initial=>{const index=cursor++;if(!(index in slots))slots[index]={current:initial};return slots[index];};
 const useEffect=(effect,deps)=>{const index=cursor++,previous=slots[index];if(!previous||!deps||deps.some((value,i)=>value!==previous.deps[i]))effects.push(()=>{previous?.cleanup?.();slots[index]={deps,cleanup:effect()};});};
 const api=Object.fromEntries(['summary','offers','ledger','orders','reservations'].map(name=>[name,async()=>{calls.push(name);return structuredClone(data[name]);}]));
 api.invoices=async()=>[];api.profile=async()=>({authenticated:true,configured:true,ownerId:'fixture-owner',contacts:{}});
 for(const name of ['createOrder','createInvoice','redeem'])api[name]=async()=>{calls.push(name);throw new Error('Unexpected account mutation');};
 const icon=props=>React.createElement('svg',props),context={React,RechargeAmountForm,RechargeOrderDetails,useState,useRef,useEffect,accountOrderMatchesIntent,mergeAccountOrder,mergeAccountOrders,orderCreationRejected,accountApi:api,AccountApiError,checkoutUrl,eligibleOrder,terminalInvoice,terminalOrder,workspaceApi:{tasks:async()=>[],records:async()=>[]},window:Object.assign(listeners,{setInterval:()=>1,clearInterval:()=>{}}),document:Object.assign(new EventTarget(),{hidden:false,activeElement:null,body:{style:{overflow:''}}}),setInterval:()=>1,clearInterval:()=>{},localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)}};
 context.sessionStorage=context.localStorage;
 for(const name of ['ArrowLeft','Check','ChevronLeft','Clock3','CreditCard','FileText','Pencil','Plus','RefreshCw','Sparkles','Trash2','UserRound','X'])context[name]=icon;
 const Component=new Function(...Object.keys(context),accountCode+';return AccountWorkspace;')(...Object.values(context));
 const render=()=>{cursor=0;tree=Component({});return tree;};
 const flush=async()=>{for(let i=0;i<5;i++){for(const effect of effects.splice(0))effect();await tick();render();}return tree;};
 const button=text=>accountWalk(tree).find(node=>node.type==='button'&&accountText(node)===text);
 render();return{data,calls,render,flush,button,get tree(){return tree;},html:()=>renderToStaticMarkup(tree),cleanup:()=>{for(const slot of slots)slot?.cleanup?.();}};
}

test('账户展示：Web与小程序共享一个余额，三类来源分账使用服务端积分，退回不冒充现金退款',async()=>{
 const data=accountFixture(),sources=['web','miniapp',undefined],date='2026-10-27T00:00:00.000Z';
 data.ledger=sources.map((source,index)=>({id:'entry-'+index,type:index===1?'refund':'consume',bucket:'recharge',delta:index===1?7.25:-12.5,description:'流水-'+index,createdAt:date,clientSource:source}));
 data.orders=sources.map((source,index)=>({id:'old-order-'+index,clientRequestId:'old-request-'+index,status:'paid',offer:{id:'legacy-offer',kind:'recharge',price:99,amount:9900,currency:'CNY',days:30,name:'历史套餐-'+index,credits:123.45},amount:9900,currency:'CNY',paymentMethod:'wechat',payment:{},createdAt:date,updatedAt:date,invoiceEligible:false,invoiceRemainingAmount:0,clientSource:source}));
 data.reservations=sources.map((source,index)=>({id:'reservation-'+index,taskId:'task-'+index,status:'reserved',quotedCredits:8.5,reservedCredits:3.25,createdAt:date,updatedAt:date,clientSource:source}));
 const h=accountHarness(data);try{await h.flush();const nodes=accountWalk(h.tree),html=h.html();
  assert.equal(nodes.filter(node=>node.props.className==='ac-total-credit').length,1);assert.match(html,/4321\.25/);assert.match(html,/共用同一余额/);
  const sourceTable=nodes.find(node=>node.type==='table'&&node.props['aria-label']==='按来源统计积分');assert(sourceTable);const rows=accountWalk(sourceTable).filter(node=>node.type==='tr').slice(1);
  assert.match(accountText(sourceTable),/累计扣款积分.*净扣款积分/);assert.match(html,/扣款包含任务预占与待核对积分/);
  assert.deepEqual(rows.map(row=>accountText(accountWalk(row).find(node=>node.type==='th'))),['Web','小程序','历史 / 未知']);assert.match(accountText(rows[0]),/100\.00.*20\.00.*12\.50.*2\.50.*10\.00/);assert.match(accountText(rows[1]),/200\.00/);
  for(const className of ['ac-ledger-table','ac-reservation-table']){const table=nodes.find(node=>node.type==='table'&&node.props.className.includes(className));assert(table);assert.deepEqual(accountWalk(table).filter(node=>node.props.className==='ac-client-source').map(accountText),['来源：Web','来源：小程序','来源：历史 / 未知']);}
  assert.match(html,/积分退回/);assert.match(html,/不是现金退款/);assert.match(html,/1 元 = 1000 积分/);
  const history=nodes.find(node=>node.type==='details'&&node.props.className==='ac-purchase-history');assert.equal(accountWalk(history).filter(node=>node.type==='article').length,3);assert.match(accountText(history),/99\.00.*123\.45 积分/);assert.doesNotMatch(accountText(history),/99000/);
  h.button('积分退回').props.onClick();h.render();const filtered=accountWalk(h.tree).find(node=>node.type==='table'&&node.props.className.includes('ac-ledger-table'));assert.equal(accountWalk(filtered).filter(node=>node.type==='tr').length,2);assert.match(accountText(filtered),/来源：小程序/);assert.match(accountText(filtered),/\+7\.25/);
  assert(!h.calls.some(name=>['createOrder','createInvoice','redeem'].includes(name)));
 }finally{h.cleanup();}
});

test('账户展示：缺省统计和规则不显示假零或猜测比例，部分缺失值明确为空',async()=>{
 const data=accountFixture();delete data.summary.sourceTotals;delete data.summary.creditsPerCny;delete data.offers.creditsPerCny;
 const h=accountHarness(data);try{await h.flush();assert.match(h.html(),/来源统计暂未提供/);assert.doesNotMatch(h.html(),/按来源统计积分|1 元 =|1000 积分/);assert.match(h.html(),/4321\.25/);
  data.summary.sourceTotals={web:sourceAmounts({consumedCredits:undefined}),miniapp:sourceAmounts(),unknown:sourceAmounts()};data.summary.creditsPerCny=NaN;data.offers.creditsPerCny=1250;
  await h.button('刷新').props.onClick();await h.flush();const html=h.html();assert.match(html,/1 元 = 1250 积分/);const table=accountWalk(h.tree).find(node=>node.type==='table'&&node.props['aria-label']==='按来源统计积分');assert.match(accountText(table),/12\.50/);assert.match(accountText(table),/—/);assert.doesNotMatch(html,/NaN/);
 }finally{h.cleanup();}
});

test('账户展示：充值自选金额与等额积分，支付未接通时不能发起订单',async()=>{
 const h=accountHarness();try{await h.flush();h.button('充值').props.onClick();h.render();let form=accountWalk(h.tree).find(node=>node.type===RechargeAmountForm);assert(form);let inner=RechargeAmountForm(form.props);
  accountWalk(inner).find(node=>node.type==='button'&&accountText(node)==='¥50').props.onClick();h.render();form=accountWalk(h.tree).find(node=>node.type===RechargeAmountForm);inner=RechargeAmountForm(form.props);
  const html=h.html();assert.match(html,/1 元 = 1000 积分/);assert.match(html,/50000\.00/);assert.match(html,/支付渠道尚未配置/);assert.doesNotMatch(html,/套餐|折扣|赠送/);
  const submit=accountWalk(inner).find(node=>node.type==='button'&&node.props.className?.includes('ac-recharge-submit'));assert.equal(submit.props.disabled,true);accountWalk(inner).find(node=>node.type==='form').props.onSubmit({preventDefault(){}});await h.flush();assert(!h.calls.includes('createOrder'));
 }finally{h.cleanup();}
});
