import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.mjs';
import { createCommerce } from './commerce.mjs';
import { withContext } from './tenant-context.mjs';

const token='synthetic-private-bridge-token-only',secret='synthetic-webhook-secret-minimum-32-characters';
const reply=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'yunshu-harnes-payment-'));
  let store=new Store(dir);await store.init();
  const state={configured:true,creates:[],queries:[],queryStatus:'pending',verified:true,badAmount:false,loseCreation:false,recoverPresentation:false,expiryOffset:0};
  const checkout=body=>body.paymentMethod==='wechat_native'
    ?{qrCodeText:'weixin://wxpay/bizpayurl?pr=synthetic-order',expiresAt:new Date(Math.floor(Date.parse(body.expiresAt)/1000)*1000+state.expiryOffset).toISOString()}
    :{checkoutForm:{action:'https://epay.invalid/submit.php',method:'POST',fields:{pid:'123456',type:'alipay',out_trade_no:body.orderId.replaceAll('-',''),notify_url:'https://callbacks.invalid/notify',return_url:'https://checkout.invalid/return',name:body.description,money:'50.00',sign:'1'.repeat(32),sign_type:'MD5'}}};
  const config={payment:{adapter:'ecommerce-api',baseUrl:'https://harnes-payment.invalid',token,webhookSecret:secret}};
  const fetchImpl=async(address,options)=>{
    const url=new URL(address);assert.equal(url.origin,'https://harnes-payment.invalid');
    assert.equal(new Headers(options.headers).get('Authorization'),'Bearer '+token);
    assert.equal(options.redirect,'error');
    if(url.pathname==='/capabilities') {
      assert.equal(options.method,'GET');assert.equal(options.body,undefined);
      return reply({schema:1,configured:state.configured,paymentMethods:state.configured?['wechat_native','alipay']:[]});
    }
    if(options.method==='POST'&&url.pathname==='/orders') {
      const body=JSON.parse(options.body);state.creates.push(body);
      assert.equal(new Headers(options.headers).get('Idempotency-Key'),body.requestId);
      assert.equal(body.currency,'CNY');assert.equal(body.amount,5000);
      assert.equal(Date.parse(body.expiresAt)-Date.now()>29*60*1000,true);
      if(state.loseCreation)throw new Error('Synthetic accepted-order connection loss');
      const id=body.orderId.replaceAll('-','');
      return reply({orderId:body.orderId,providerOrderId:id,paymentMethod:body.paymentMethod,amount:body.amount,currency:body.currency,status:'pending',...checkout(body)});
    }
    if(options.method==='GET'&&url.pathname.startsWith('/orders/')) {
      state.queries.push(url.pathname);assert.equal(options.body,undefined);
      const id=url.pathname.slice('/orders/'.length),body=state.creates.find(value=>value.orderId===id);assert.ok(body);
      assert.equal(url.searchParams.get('paymentMethod'),body.paymentMethod);
      const result={orderId:id,providerOrderId:id.replaceAll('-',''),paymentMethod:body.paymentMethod,amount:state.badAmount?1:body.amount,currency:'CNY',status:state.queryStatus,verified:state.verified,...(state.queryStatus==='paid'?{providerPaymentId:'synthetic-receipt-'+id}:state.recoverPresentation?{presentationVerified:true,...checkout(body)}:{})};
      if(state.queryGate)await state.queryGate();
      return reply(result);
    }
    assert.fail('Unexpected payment transport operation');
  };
  let commerce=createCommerce({store,config,fetchImpl});
  const server=http.createServer(async(req,res)=>{
    const context={alice:{ownerId:'alice',clientSource:'web'},'alice-mini':{ownerId:'alice',clientSource:'miniapp'},bob:{ownerId:'bob',clientSource:'web'}}[req.headers.authorization];
    const path=new URL(req.url,'http://localhost').pathname;
    if(!context&&path!=='/api/commerce/webhook'){res.writeHead(401).end('{}');return;}
    try {const handled=await withContext(context||{ownerId:'local'},()=>commerce.handle(req,res,path,req.method));if(!handled)res.writeHead(404).end('{}');}
    catch(error){res.writeHead(error.status||500,{'Content-Type':'application/json'}).end(JSON.stringify({code:error.code,error:error.message}));}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});await store.close();await rm(dir,{recursive:true,force:true});});
  const call=async(path,{owner='alice',method='GET',body,status=200,headers={}}={})=>{
    const response=await fetch(base+path,{method,headers:{Authorization:owner,'Content-Type':'application/json',...headers},...(body?{body:JSON.stringify(body)}:{})});
    const value=await response.json();assert.equal(response.status,status,JSON.stringify(value));return value;
  };
  const create=(method='wechat_native',key=randomUUID())=>call('/api/account/orders',{method:'POST',status:202,body:{amount:'50.00',paymentMethod:method,idempotencyKey:key}});
  const webhook=async(event)=>{const bytes=JSON.stringify(event),timestamp=String(Math.floor(Date.now()/1000));return call('/api/commerce/webhook',{method:'POST',body:event,headers:{'x-commerce-timestamp':timestamp,'x-commerce-signature':createHmac('sha256',secret).update(timestamp+'.'+bytes).digest('hex')}});};
  return {state,call,create,webhook,
    async ageOriginalIntent(minutes){
      const intent=[...store.maps.records.values()].find(record=>record.type==='commerce-order');assert.ok(intent);
      intent.createdAt=new Date(Date.now()-minutes*60_000).toISOString();
      state.creates.find(body=>body.orderId===intent.id).expiresAt=new Date(Date.parse(intent.createdAt)+30*60_000).toISOString();
      await store.persist();
    },
    async restart(){await store.close();store=new Store(dir);await store.init();commerce=createCommerce({store,config,fetchImpl});}};
}

test('harnes readiness is authoritative; unconfigured channels never create a real or synthetic payable order',async t=>{
  const env=await fixture(t);env.state.configured=false;
  const offers=await env.call('/api/account/offers');assert.equal(offers.paymentConfigured,false);assert.deepEqual(offers.paymentMethods,[]);
  assert.equal((await env.call('/api/account/summary')).paymentConfigured,false);
  await env.call('/api/account/orders',{method:'POST',body:{amount:'50.00',paymentMethod:'wechat_native',idempotencyKey:randomUUID()},status:503});
  assert.deepEqual(env.state.creates,[]);assert.deepEqual(await env.call('/api/account/orders'),[]);
});

test('real HTTP native QR and verified query preserve frozen CNY/source, while pending or forged facts cannot grant credits',async t=>{
  const env=await fixture(t),offers=await env.call('/api/account/offers');assert.equal(offers.creditsPerCny,1000);
  assert.deepEqual(offers.paymentMethods,['wechat_native','alipay']);
  const order=await env.create();assert.equal(order.status,'pending');assert.equal(order.payment.qrCodeText,'weixin://wxpay/bizpayurl?pr=synthetic-order');assert.ok(order.payment.expiresAt);
  assert.equal((await env.call('/api/account/summary')).balance,0);
  await env.call('/api/account/orders/'+order.id,{owner:'bob',status:404});assert.equal(env.state.queries.length,0);
  assert.equal((await env.call('/api/account/orders/'+order.id)).status,'pending');assert.deepEqual(await env.call('/api/account/ledger'),[]);
  env.state.queryStatus='paid';env.state.verified=false;await env.call('/api/account/orders/'+order.id,{status:503});
  env.state.verified=true;env.state.badAmount=true;await env.call('/api/account/orders/'+order.id,{status:503});assert.equal((await env.call('/api/account/summary')).balance,0);
  env.state.badAmount=false;
  const paid=await env.call('/api/account/orders/'+order.id,{owner:'alice-mini'});assert.equal(paid.status,'paid');
  const summary=await env.call('/api/account/summary');assert.equal(summary.balance,50000);assert.equal(summary.sourceTotals.web.rechargedCredits,50000);assert.equal(summary.sourceTotals.miniapp.rechargedCredits,0);
  await env.webhook({kind:'payment',eventId:'official-callback-'+order.id,orderId:order.id,providerOrderId:order.id.replaceAll('-',''),providerPaymentId:'synthetic-receipt-'+order.id,amount:5000,currency:'CNY',status:'paid'});
  assert.equal((await env.call('/api/account/ledger')).length,1);assert.equal((await env.call('/api/account/summary')).balance,50000);
});

test('Epay retains exact signed POST presentation; only verified original payment receipt credits the immutable offer',async t=>{
  const env=await fixture(t),order=await env.create('alipay');
  assert.equal(order.payment.checkoutForm.method,'POST');assert.equal(order.payment.checkoutForm.fields.money,'50.00');assert.equal(order.payment.checkoutForm.fields.out_trade_no,order.id.replaceAll('-',''));
  assert.equal(order.payment.expiresAt,undefined);assert.equal((await env.call('/api/account/summary')).balance,0);
  await env.webhook({kind:'payment',eventId:'epay-'+order.id,orderId:order.id,providerOrderId:order.id.replaceAll('-',''),providerPaymentId:'epay-receipt-'+order.id,amount:5000,currency:'CNY',status:'paid'});
  assert.equal((await env.call('/api/account/summary')).balance,50000);assert.equal((await env.call('/api/account/ledger')).length,1);
});

test('unknown acceptance survives restart and uses only the original GET; duplicate create cannot resubmit or double grant',async t=>{
  const env=await fixture(t),key=randomUUID();env.state.loseCreation=true;
  const unknown=await env.call('/api/account/orders',{method:'POST',body:{amount:'50.00',paymentMethod:'wechat_native',idempotencyKey:key},status:503});
  assert.equal(unknown.order.status,'creation_unknown');assert.equal(env.state.creates.length,1);
  await env.restart();env.state.loseCreation=false;env.state.queryStatus='paid';
  const recovered=await env.call('/api/account/orders/'+unknown.orderId);assert.equal(recovered.status,'paid');
  assert.equal((await env.create('wechat_native',key)).id,recovered.id);assert.equal(env.state.creates.length,1);
  assert.equal((await env.call('/api/account/summary')).balance,50000);assert.equal((await env.call('/api/account/ledger')).length,1);
});

test('lost Native and Epay creation responses recover the original pending checkout by GET without granting or resubmitting',async t=>{
  for(const method of ['wechat_native','alipay'])await t.test(method,async t=>{
    const env=await fixture(t),key=randomUUID();env.state.loseCreation=true;
    const unknown=await env.call('/api/account/orders',{method:'POST',body:{amount:'50.00',paymentMethod:method,idempotencyKey:key},status:503});
    await env.restart();env.state.verified=false;
    // An unverified status without a verified original presentation proves
    // neither checkout availability nor payment and must retain unknown.
    assert.equal((await env.call('/api/account/orders/'+unknown.orderId)).status,'creation_unknown');
    env.state.recoverPresentation=true;env.state.badAmount=true;
    await env.call('/api/account/orders/'+unknown.orderId,{status:503});
    env.state.badAmount=false;
    if(method==='wechat_native'){
      env.state.expiryOffset=60_000;
      const rejected=await env.call('/api/account/orders/'+unknown.orderId,{status:503});
      assert.equal(rejected.order.status,'creation_unknown');env.state.expiryOffset=0;
    }
    const recovered=await env.call('/api/account/orders/'+unknown.orderId);
    assert.equal(recovered.status,'pending');assert.equal(recovered.error,undefined);
    assert.equal(recovered.paymentMethod,method);assert.equal(recovered.id,unknown.orderId);
    if(method==='alipay')assert.equal(recovered.payment.checkoutForm.fields.out_trade_no,unknown.orderId.replaceAll('-',''));
    assert.equal(method==='wechat_native'?recovered.payment.qrCodeText:recovered.payment.checkoutForm.fields.money,method==='wechat_native'?'weixin://wxpay/bizpayurl?pr=synthetic-order':'50.00');
    if(method==='alipay')assert.equal(recovered.payment.expiresAt,undefined);
    assert.equal((await env.create(method,key)).id,recovered.id);assert.equal(env.state.creates.length,1);
    assert.equal((await env.call('/api/account/summary')).balance,0);assert.deepEqual(await env.call('/api/account/ledger'),[]);
    await env.restart();assert.equal((await env.call('/api/account/orders/'+recovered.id)).status,'pending');
    env.state.queryStatus='paid';env.state.verified=false;
    await env.call('/api/account/orders/'+recovered.id,{status:503});
    assert.equal((await env.call('/api/account/summary')).balance,0);
  });
});

test('recovering an expired original Native presentation retains its original deadline and never recreates or credits the order',async t=>{
  const env=await fixture(t);env.state.loseCreation=true;
  const unknown=await env.call('/api/account/orders',{method:'POST',body:{amount:'50.00',paymentMethod:'wechat_native',idempotencyKey:randomUUID()},status:503});
  await env.ageOriginalIntent(31);await env.restart();env.state.recoverPresentation=true;env.state.verified=false;
  const recovered=await env.call('/api/account/orders/'+unknown.orderId);
  assert.equal(recovered.status,'pending');assert.equal(Date.parse(recovered.payment.expiresAt)<Date.now(),true);
  assert.equal(Date.parse(recovered.payment.expiresAt),Math.floor(Date.parse(env.state.creates[0].expiresAt)/1000)*1000);
  assert.equal(env.state.creates.length,1);assert.equal((await env.call('/api/account/summary')).balance,0);assert.deepEqual(await env.call('/api/account/ledger'),[]);
});

test('a late pending checkout recovery cannot overwrite a paid callback or credit twice',async t=>{
  const env=await fixture(t),order=await env.create();env.state.recoverPresentation=true;env.state.verified=false;
  let entered,release;const waiting=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
  env.state.queryGate=async()=>{entered();await gate;};
  const pending=env.call('/api/account/orders/'+order.id);await waiting;
  await env.webhook({kind:'payment',eventId:'racing-callback-'+order.id,orderId:order.id,providerOrderId:order.id.replaceAll('-',''),providerPaymentId:'synthetic-racing-receipt-'+order.id,amount:5000,currency:'CNY',status:'paid'});
  release();assert.equal((await pending).status,'paid');
  assert.equal((await env.call('/api/account/summary')).balance,50000);assert.equal((await env.call('/api/account/ledger')).length,1);assert.equal(env.state.creates.length,1);
});
