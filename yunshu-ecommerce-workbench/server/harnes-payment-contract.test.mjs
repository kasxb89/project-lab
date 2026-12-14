import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePaymentPresentation, normalizeVerifiedPaymentQuery } from './ecommerce-payment-contract.mjs';

// Entirely synthetic contracts: no merchant configuration, network or payment.
const orderId='10000000-0000-4000-8000-000000000001';
const tradeNo=orderId.replaceAll('-','');
const now=Date.parse('2026-10-27T00:00:00.000Z');
const expected={orderId,amount:12345,currency:'CNY',paymentMethod:'alipay',now,secrets:['bridge-test-secret-56','merchant-key-never-public']};
const pending=(extra={})=>({orderId,providerOrderId:tradeNo,status:'pending',amount:12345,currency:'CNY',...extra});
const form=()=>({action:'https://epay.example/submit.php',method:'POST',fields:{pid:'12345',type:'alipay',out_trade_no:tradeNo,notify_url:'https://callback.example:443',return_url:'https://web.example/checkout/return?order='+orderId,name:'云枢积分充值',money:'123.45',device:'pc',sitename:'云枢视频',param:'',sign:'0123456789abcdef0123456789abcdef',sign_type:'MD5'}});
const invalid=work=>assert.throws(work,{status:502,code:'INVALID_CHANNEL_RESPONSE'});

test('legacy generic pending bridge keeps HTTPS links and nonUUID provider identity, strips unrelated/client paid fields',()=>{
  const result=pending({providerOrderId:'legacy-pay:'+orderId,checkoutUrl:'https://checkout.example/pay/'+orderId,qrCodeUrl:'https://checkout.example/qr.png',paid:true,credits:999999,merchantKey:'must-not-be-returned',html:'<script>bad()</script>'});
  const value=validatePaymentPresentation(result,expected);
  assert.deepEqual(value,{providerOrderId:result.providerOrderId,payment:{checkoutUrl:result.checkoutUrl,qrCodeUrl:result.qrCodeUrl}});
  assert(Object.isFrozen(value));assert(Object.isFrozen(value.payment));
  invalid(()=>validatePaymentPresentation({...result,status:'paid'},expected));
  assert.deepEqual(validatePaymentPresentation(pending({checkoutUrl:'',qrCodeUrl:null}),expected).payment,{});
});

test('Native WeChat accepts only official QR payload, optional bounded RFC3339 expiry and matching method',()=>{
  const result=pending({qrCodeText:'weixin://wxpay/bizpayurl?pr=syntheticNativeToken',expiresAt:'2026-10-27T09:00:00+08:00'});
  const value=validatePaymentPresentation(result,{...expected,paymentMethod:'wechat'});
  assert.deepEqual(value.payment,{qrCodeText:result.qrCodeText,expiresAt:'2026-10-27T01:00:00.000Z'});
  for(const qrCodeText of ['weixin://wxpay/bizpayurl/up?pr=NwY5Mz9&groupid=00','weixin://wxpay/bizpayurl/up?groupid=1234567890&pr=synthetic','weixin://wxpay/bizpayurl?pr=synthetic&groupid=1'])assert.equal(validatePaymentPresentation(pending({qrCodeText}),{...expected,paymentMethod:'wechat_native'}).payment.qrCodeText,qrCodeText);
  invalid(()=>validatePaymentPresentation(result,expected));
  for(const qrCodeText of ['https://wxpay/bizpayurl?pr=x','javascript:alert(1)','weixin://elsewhere/bizpayurl?pr=x','weixin://wxpay:443/bizpayurl?pr=x','weixin://user:pass@wxpay/bizpayurl?pr=x','weixin://wxpay/other?pr=x','weixin://wxpay/bizpayurl?pr=','weixin://wxpay/bizpayurl?pr=%20','weixin://wxpay/bizpayurl?pr=x&pr=y','weixin://wxpay/bizpayurl?pr=x&token=y','weixin://wxpay/bizpayurl?pr=x#other','weixin://wxpay/bizpayurl?pr=%0a','weixin://wxpay/bizpayurl/up?pr=x&groupid=00&groupid=01','weixin://wxpay/bizpayurl/up?pr=x&groupid=00x','weixin://wxpay/bizpayurl/up?pr=x&groupid=12345678901','weixin://wxpay/bizpayurl/up?groupid=00'])invalid(()=>validatePaymentPresentation(pending({qrCodeText}),{...expected,paymentMethod:'wechat'}));
});

test('creation identity and money are frozen, expired/unbounded/invalid calendar dates fail closed',()=>{
  for(const patch of [{orderId:crypto.randomUUID()},{amount:12344},{amount:'12345'},{currency:'USD'},{status:'success'},{providerOrderId:''},{paymentMethod:'wechat'}])invalid(()=>validatePaymentPresentation(pending(patch),expected));
  for(const expiresAt of ['not-a-date','2026-10-27','2026-10-27T00:00:00Z','2026-10-28T00:00:01Z','2026-10-27T25:00:00Z','2026-10-27T01:00:00+15:00','2026-10-27T01:00:00+14:30'])invalid(()=>validatePaymentPresentation(pending({expiresAt}),expected));
  invalid(()=>validatePaymentPresentation(pending({expiresAt:'2028-02-30T01:00:00Z'}),{...expected,now:Date.parse('2028-02-29T02:00:00Z')}));
  assert.equal(validatePaymentPresentation(pending({expiresAt:'2026-10-28T00:00:00Z'}),expected).payment.expiresAt,'2026-10-28T00:00:00.000Z');
});

test('Epay SDK POST form preserves exact signed string values and cloned immutable fields',()=>{
  const checkoutForm=form(),result=pending({checkoutForm}),value=validatePaymentPresentation(result,expected);
  assert.deepEqual(value.payment.checkoutForm,checkoutForm);
  assert.equal(value.payment.checkoutForm.fields.notify_url,'https://callback.example:443','URL normalization would invalidate the SDK signature');
  checkoutForm.fields.money='999.99';assert.equal(value.payment.checkoutForm.fields.money,'123.45');
  assert(Object.isFrozen(value.payment.checkoutForm));assert(Object.isFrozen(value.payment.checkoutForm.fields));
  assert.throws(()=>{value.payment.checkoutForm.fields.money='0.01';},TypeError);
  const wechatForm=form();wechatForm.fields.type='wxpay';
  assert.equal(validatePaymentPresentation(pending({checkoutForm:wechatForm}),{...expected,paymentMethod:'wechat'}).payment.checkoutForm.fields.type,'wxpay');
});

test('Epay rejects executable envelopes, credentials, wrong order/type/signature, unknown fields and imprecise money',()=>{
  const corruptions=[
    value=>{value.method='GET';},value=>{value.action='javascript:alert(1)';},value=>{value.action='http://epay.example/submit.php';},value=>{value.action='https://user:pass@epay.example/submit.php';},value=>{value.html='<form>bad</form>';},
    value=>{value.fields.merchantKey='private';},value=>{value.fields.out_trade_no='different';},value=>{value.fields.type='wxpay';},value=>{value.fields.sign='merchant-key-never-public';},value=>{value.fields.sign_type='RSA';},value=>{delete value.fields.sign;},
    value=>{value.fields.money='123.44';},value=>{value.fields.money='123.450';},value=>{value.fields.money='1.2345e2';},value=>{value.fields.money=123.45;},value=>{value.fields.money='00123.45';},value=>{value.fields.money='NaN';},value=>{value.fields.money='0';},
    value=>{value.fields.notify_url='https://secret:password@callback.example';},value=>{value.fields.return_url='javascript:alert(1)';},value=>{value.fields.pid='';},value=>{value.fields.name='';},value=>{value.fields.device={script:'bad'};},
  ];
  for(const corrupt of corruptions){const value=form();corrupt(value);invalid(()=>validatePaymentPresentation(pending({checkoutForm:value}),expected));}
  invalid(()=>validatePaymentPresentation(pending({providerOrderId:'legacy-order',checkoutForm:form()}),expected));
  const oversized=form();oversized.fields.param='汉'.repeat(4096);oversized.fields.sitename='汉'.repeat(4096);
  invalid(()=>validatePaymentPresentation(pending({checkoutForm:oversized}),expected));
});

test('all public presentation locations reject known secrets including percent-encoded copies',()=>{
  const secret=expected.secrets[0],encoded=[...secret].map(char=>'%'+char.charCodeAt(0).toString(16)).join('');
  for(const checkoutUrl of ['https://checkout.example/?x='+secret,'https://checkout.example/?x='+encoded,'https://checkout.example/?x='+encodeURIComponent(encoded)])invalid(()=>validatePaymentPresentation(pending({checkoutUrl}),expected));
  invalid(()=>validatePaymentPresentation(pending({qrCodeUrl:'https://checkout.example/'+secret}),expected));
  invalid(()=>validatePaymentPresentation(pending({qrCodeText:'weixin://wxpay/bizpayurl?pr='+secret}),{...expected,paymentMethod:'wechat'}));
  for(const field of ['name','param','notify_url','sign']) {const value=form();value.fields[field]=field==='notify_url'?'https://callback.example/?key='+secret:secret;invalid(()=>validatePaymentPresentation(pending({checkoutForm:value}),expected));}
  const value=form();value.action='https://epay.example/'+secret;invalid(()=>validatePaymentPresentation(pending({checkoutForm:value}),expected));
});

test('verified provider query normalizes only frozen payment facts, with stable order-bound event identity',()=>{
  const result=pending({status:'paid',verified:true,providerPaymentId:'official-synthetic-receipt',credits:999999,ownerId:'someone-else'});
  const binding={...expected,providerOrderId:tradeNo};
  const event=normalizeVerifiedPaymentQuery(result,binding);
  assert.deepEqual(event,{kind:'payment',orderId,providerOrderId:tradeNo,status:'paid',amount:12345,currency:'CNY',providerPaymentId:'official-synthetic-receipt',eventId:event.eventId});
  assert.match(event.eventId,/^query-[a-f0-9]{64}$/);assert(Object.isFrozen(event));
  assert.equal(normalizeVerifiedPaymentQuery({...result,updatedAt:'different-clock'},binding).eventId,event.eventId);
  const differentOrder=crypto.randomUUID();assert.notEqual(normalizeVerifiedPaymentQuery({...result,orderId:differentOrder},{...binding,orderId:differentOrder}).eventId,event.eventId);
  assert.equal(normalizeVerifiedPaymentQuery({...result,eventId:'official-event-id'},binding).eventId,'official-event-id');
  const {paymentMethod,...identityOnly}=binding;
  assert.equal(normalizeVerifiedPaymentQuery({...result,paymentMethod:'alipay'},identityOnly).providerOrderId,tradeNo);
});

test('query pending cannot grant, terminal facts require provider verification and exact amount/currency/receipt',()=>{
  assert.equal(normalizeVerifiedPaymentQuery(pending({paid:true,verified:true}),expected),null);
  for(const patch of [{status:'paid',verified:false,providerPaymentId:'receipt'},{status:'paid',verified:true},{status:'paid',verified:true,providerPaymentId:''},{status:'paid',verified:true,providerPaymentId:'receipt',amount:1},{status:'paid',verified:true,providerPaymentId:'receipt',currency:'USD'},{status:'paid',verified:true,providerPaymentId:'receipt',orderId:crypto.randomUUID()},{status:'success',verified:true},{status:'failed',verified:false},{status:'cancelled'}])invalid(()=>normalizeVerifiedPaymentQuery(pending(patch),expected));
  for(const status of ['failed','cancelled'])assert.equal(normalizeVerifiedPaymentQuery(pending({status,verified:true}),expected).status,status);
  invalid(()=>normalizeVerifiedPaymentQuery(pending({status:'paid',verified:true,providerPaymentId:'receipt'}),{...expected,providerOrderId:'other'}));
  invalid(()=>normalizeVerifiedPaymentQuery(pending({status:'paid',verified:true,providerPaymentId:expected.secrets[0]}),expected));
  invalid(()=>normalizeVerifiedPaymentQuery(pending({currency:'USD'}),{...expected,currency:'USD'}));
});

test('invalid expected server-side bindings cannot relax the response contract',()=>{
  for(const patch of [{amount:NaN},{amount:Infinity},{amount:1.2},{amount:0},{amount:-1},{orderId:'not-an-order'},{currency:'cny'},{paymentMethod:'javascript:bad'},{secrets:'not-an-array'}])invalid(()=>validatePaymentPresentation(pending(),{...expected,...patch}));
});

test('only trusted GET recovery context may retain expired original presentation; creation still rejects it',()=>{
  const result=pending({qrCodeText:'weixin://wxpay/bizpayurl/up?pr=original&groupid=00',expiresAt:'2026-10-26T23:59:00Z',allowExpired:true});
  const current={...expected,paymentMethod:'wechat_native'};
  invalid(()=>validatePaymentPresentation(result,current));
  assert.equal(validatePaymentPresentation(result,{...current,allowExpired:true}).payment.expiresAt,'2026-10-26T23:59:00.000Z');
  invalid(()=>validatePaymentPresentation({...result,expiresAt:'2026-10-28T00:00:01Z'},{...current,allowExpired:true}));
  invalid(()=>validatePaymentPresentation(result,{...current,allowExpired:'true'}));
});
