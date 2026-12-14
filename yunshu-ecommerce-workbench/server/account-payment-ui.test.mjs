import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {accountOrderMatchesIntent,mergeAccountOrder,mergeAccountOrders,orderCreationRejected} from '../src/account-payment-state.mjs';
const source=await readFile(new URL('../src/AccountWorkspace.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('AccountWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AccountWorkspace');
const compile=(name,context)=>new Function(...Object.keys(context),ts.transpileModule(component.body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name).getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText+';return '+name)(...Object.values(context));
const offer={id:'recharge-custom-100',kind:'recharge',name:'fixture',amount:100,price:1,currency:'CNY',credits:1000,days:365};
const order=(intent,patch={})=>({id:'10000000-0000-4000-8000-000000000001',clientRequestId:intent.idempotencyKey,offer,paymentMethod:intent.paymentMethod,currency:'CNY',amount:100,payment:{},status:'pending',createdAt:'2026-10-27T01:00:00Z',updatedAt:'2026-10-27T01:00:00Z',...patch});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const settle=()=>new Promise(resolve=>setImmediate(resolve));
class AccountApiError extends Error{constructor(status,data){super(data.error||'request failed');this.status=status;this.data=data;}}
function fixture(){
 const sent=deferred(),storage=new Map(),state={busy:false,error:'',notice:'',orders:[],active:null,pending:null,review:null,modal:null,gets:0,posts:0,events:0};
 const context={accountOrderMatchesIntent,mergeAccountOrder,mergeAccountOrders,orderCreationRejected,AccountApiError,reviewOffer:offer,accepted:true,paymentReady:true,paymentStyle:'wechat',activeOrder:null,mounted:{current:true},owner:{current:'owner-a'},orderSubmission:{current:null},orderStates:{current:new Map()},mutation:{current:false},pendingOrderRef:{current:null},setBusy:value=>state.busy=value,setError:value=>state.error=value,setNotice:value=>state.notice=value,setPendingOrder:value=>state.pending=value,setActiveOrder:value=>state.active=value,setReviewOffer:value=>state.review=value,setModal:value=>state.modal=value,setOrders:next=>state.orders=typeof next==='function'?next(state.orders):next,terminalOrder:value=>['paid','cancelled','failed'].includes(value.status),orderLabels:{paid:'paid',failed:'failed',cancelled:'cancelled'},intentKey:()=>context.owner.current,storeIntent:(key,value)=>{if(value)storage.set(key,structuredClone(value));else storage.delete(key);},window:{dispatchEvent:()=>state.events++},refreshCommerce:async()=>{},accountApi:{createOrder:async()=>{state.posts++;return sent.promise;},orders:async()=>{state.gets++;return[];},order:async()=>{state.gets++;return null;}}};
 context.rememberOrder=compile('rememberOrder',context);context.applyOrder=compile('applyOrder',context);context.checkOrder=compile('checkOrder',context);
 return{state,storage,context,sent,pay:()=>compile('pay',context)(),restore:()=>compile('restorePendingOrder',context)()};
}
test('同订单paid不可被迟到pending快照回退，refresh缺单不丢新受理订单',()=>{
 const intent={idempotencyKey:'request-one',offerId:offer.id,paymentMethod:'wechat'},pending=order(intent),paid={...pending,status:'paid',updatedAt:'2026-10-27T01:00:02Z'},cache=new Map([[paid.id,paid]]);
 assert.equal(mergeAccountOrder(paid,pending),paid);assert.equal(mergeAccountOrders(cache,[pending])[0].status,'paid');assert.equal(mergeAccountOrders(cache,[]).length,1);
 assert.equal(mergeAccountOrder({...pending,status:'cancelled'},pending).status,'cancelled');assert.equal(mergeAccountOrder({...pending,status:'failed'},paid).status,'paid');
});
for(const outcome of ['resolve','reject'])test('创建订单迟到'+outcome+'不污染新owner/新intent或释放新请求的锁',async()=>{
 const f=fixture(),running=f.pay(),old=f.context.pendingOrderRef.current;
 f.context.owner.current='owner-b';f.context.pendingOrderRef.current={idempotencyKey:'new-request',offerId:'other',paymentMethod:'alipay'};f.context.orderSubmission.current={ownerId:'owner-b',requestId:'new-request'};f.state.error='new-owner';f.state.busy=true;
 outcome==='resolve'?f.sent.resolve(order(old)):f.sent.reject(new AccountApiError(503,{error:'old unknown'}));await running;
 assert.equal(f.state.active,null);assert.equal(f.state.error,'new-owner');assert.equal(f.state.busy,true);assert.equal(f.context.mutation.current,true);assert.equal(f.context.pendingOrderRef.current.idempotencyKey,'new-request');assert(f.storage.has('owner-a'));
});
test('创建结果未知时关弹层后保留原intent，仅GET核对且直接再点不会重复POST',async()=>{
 const f=fixture(),running=f.pay(),intent=f.context.pendingOrderRef.current;f.state.modal=null;f.sent.reject(new AccountApiError(408,{error:'gateway timed out'}));await running;await settle();
 assert.equal(f.state.posts,1);assert.equal(f.context.pendingOrderRef.current.idempotencyKey,intent.idempotencyKey);assert(f.storage.has('owner-a'));assert.match(f.state.error,/已保留本次请求/);assert(f.state.gets>=1);
 await f.pay();assert.equal(f.state.posts,1);
});
test('可信创建前校验失败可重新选择，裸HTTP400/429不假定未受理',async()=>{
 assert.equal(orderCreationRejected(new AccountApiError(400,{code:'UNKNOWN_OFFER'})),true);assert.equal(orderCreationRejected(new AccountApiError(400,{})),false);assert.equal(orderCreationRejected(new AccountApiError(429,{})),false);
 const f=fixture(),running=f.pay();f.sent.reject(new AccountApiError(400,{code:'UNKNOWN_OFFER',error:'套餐不存在'}));await running;assert.equal(f.context.pendingOrderRef.current,null);assert(!f.storage.has('owner-a'));assert.equal(f.state.busy,false);
});
test('创建或GET响应绑定原offer/method/request，错单不替换pending或展示支付链接',async()=>{
 const f=fixture(),running=f.pay(),intent=f.context.pendingOrderRef.current;f.sent.resolve(order(intent,{offer:{...offer,id:'other'}}));await running;await settle();assert.equal(f.state.active,null);assert(f.context.pendingOrderRef.current);assert.match(f.state.error,/原购买请求不一致/);
 f.context.accountApi.orders=async()=>[order(intent,{paymentMethod:'alipay'})];await assert.rejects(f.context.checkOrder(),/订单与已保存的原请求不一致/);assert.equal(f.state.active,null);
});
test('恢复已下架套餐的unknown intent打开原核对弹层，不借用当前新套餐金额',async()=>{
 const f=fixture(),intent={idempotencyKey:'old-request',offerId:'removed-offer',paymentMethod:'wechat'};f.context.pendingOrderRef.current=intent;
 f.context.orders=[];f.context.plans=[];f.context.recharges=[offer];f.context.open=value=>f.state.modal=value;
 compile('resumePendingOrder',f.context)();assert.equal(f.state.modal,'review');assert.equal(f.state.review,null);assert.equal(f.state.active,null);await settle();assert.equal(f.state.posts,0);assert.equal(f.state.gets,1);
});
test('浏览器存储失败必须显示错误且不发创建请求',async()=>{
 const f=fixture();f.context.rememberOrder=()=>{throw new Error('无法保存订单核对信息');};await f.pay();assert.equal(f.state.posts,0);assert.match(f.state.error,/无法保存订单核对信息/);assert.equal(f.state.busy,false);
});

test('网络未抵达后只有人工恢复才同key重发原金额，不使用后来输入金额或方式',async()=>{
 const f=fixture(),running=f.pay(),saved=structuredClone(f.context.pendingOrderRef.current);
 f.sent.reject(new AccountApiError(408,{error:'request not delivered'}));await running;
 f.context.reviewOffer={...offer,amount:50000,id:'recharge-custom-50000',credits:500000};f.context.paymentStyle='alipay';
 let actual;f.context.accountApi.createOrder=async intent=>{f.state.posts++;actual=structuredClone(intent);return order(intent);};
 await f.restore();assert.deepEqual(actual,saved);assert.equal(actual.amount,'1.00');assert.equal(actual.paymentMethod,'wechat');assert.equal(actual.idempotencyKey,saved.idempotencyKey);assert.equal(f.state.posts,2);assert.equal(f.state.active.amount,100);
});
test('人工恢复前查到原单就只GET；已有orderId或活动单不再POST',async()=>{
 const f=fixture();f.context.pendingOrderRef.current={amount:'1.00',idempotencyKey:'recover-existing',paymentMethod:'wechat'};
 f.context.accountApi.orders=async()=>{f.state.gets++;return[order(f.context.pendingOrderRef.current)];};await f.restore();assert.equal(f.state.posts,0);assert.equal(f.state.gets,1);assert.equal(f.state.active.amount,100);
 f.context.pendingOrderRef.current={...f.context.pendingOrderRef.current,orderId:'known'};await f.restore();assert.equal(f.state.gets,1);assert.equal(f.state.posts,0);
});
test('已下架legacy原请求未受理时确证失败解锁，不把旧套餐转换成新充值',async()=>{
 const f=fixture();f.context.pendingOrderRef.current={offerId:'retired-monthly',idempotencyKey:'old-unreceived',paymentMethod:'wechat'};
 let sent;f.context.accountApi.createOrder=async intent=>{sent=structuredClone(intent);throw new AccountApiError(400,{code:'OFFER_RETIRED',error:'原购买方式已下架'});};
 await f.restore();assert.equal(sent.offerId,'retired-monthly');assert.equal(sent.amount,undefined);assert.equal(f.context.pendingOrderRef.current,null);assert.equal(f.state.modal,'recharge');
});
test('恢复响应错金额仍保留原intent且不展示付款入口',async()=>{
 const f=fixture();f.context.pendingOrderRef.current={amount:'1.00',idempotencyKey:'restore-amount',paymentMethod:'wechat'};
 f.context.accountApi.createOrder=async intent=>order(intent,{amount:500});await f.restore();assert.equal(f.state.active,null);assert.equal(f.context.pendingOrderRef.current.amount,'1.00');assert.match(f.state.error,/原请求不一致/);
});
test('人工恢复跨owner迟到不创建旧请求、不释放新owner的锁',async()=>{
 const f=fixture(),query=deferred();f.context.pendingOrderRef.current={amount:'1.00',idempotencyKey:'restore-old',paymentMethod:'wechat'};f.context.accountApi.orders=()=>query.promise;
 const running=f.restore();f.context.owner.current='owner-b';f.context.pendingOrderRef.current={amount:'50.00',idempotencyKey:'restore-new',paymentMethod:'alipay'};f.context.orderSubmission.current={ownerId:'owner-b',requestId:'restore-new'};f.state.busy=true;f.state.error='new-owner';query.resolve([]);await running;
 assert.equal(f.state.posts,0);assert.equal(f.state.busy,true);assert.equal(f.context.mutation.current,true);assert.equal(f.state.error,'new-owner');assert.equal(f.context.pendingOrderRef.current.amount,'50.00');
});
