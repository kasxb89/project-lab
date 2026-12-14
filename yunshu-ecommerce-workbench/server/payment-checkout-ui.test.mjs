import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {QRCodeSVG} from 'qrcode.react';
import ts from 'typescript';
import {paymentPresentation} from '../src/payment-checkout.mjs';
const source=await readFile(new URL('../src/PaymentCheckout.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('PaymentCheckout.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='PaymentCheckout');
const compile=context=>new Function(...Object.keys(context),ts.transpileModule(component.getText(ast).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return PaymentCheckout;')(...Object.values(context));
const now=Date.parse('2026-10-27T10:00:00Z');
const base={id:'10000000-0000-4000-8000-000000000001',clientRequestId:'synthetic-request',status:'pending',paymentMethod:'wechat_native',currency:'CNY',amount:100,offer:{id:'synthetic',name:'TEST FIXTURE ONLY',credits:1000},payment:{qrCodeText:'weixin://wxpay/bizpayurl?pr=SYNTHETIC_TEST_ONLY',expiresAt:new Date(now+30000).toISOString()}};
const formOrder={...base,paymentMethod:'alipay',payment:{checkoutForm:{action:'https://payments.example.test/submit.php',method:'POST',fields:{pid:'123',type:'alipay',out_trade_no:'0123456789abcdef0123456789abcdef',notify_url:'https://bridge.example.test/notify?x=%2F',return_url:'https://web.example.test/return?x=%2F',name:' 测试 & <商品> ',money:'1.00',param:'a+b=%2F&中文',device:'',sign:'abcdef0123456789abcdef0123456789',sign_type:'MD5'}}}};
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
function harness(order=base){
 const effects=[],timers=new Map(),slots=[];let cursor=0,clock=now,identity=0;
 const FakeDate={now:()=>clock};
 const context={React,QRCodeSVG,paymentPresentation,Date:FakeDate,useState:initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return[slots[index],value=>slots[index]=typeof value==='function'?value(slots[index]):value];},useRef:initial=>{const index=cursor++;if(!(index in slots))slots[index]={current:initial};return slots[index];},useEffect:(effect,deps)=>{const index=cursor++,previous=slots[index];if(!previous||deps.some((value,i)=>value!==previous.deps[i]))effects.push(()=>{previous?.cleanup?.();slots[index]={deps,cleanup:effect()};});},setInterval:callback=>{timers.set(++identity,callback);return identity;},clearInterval:id=>timers.delete(id)};
 const Component=compile(context);
 const render=next=>{if(next)order=next;cursor=0;return Component({order});};
 const flush=()=>{for(const effect of effects.splice(0))effect();return render();};
 return{render,flush,timers,advance:ms=>{clock=ms;for(const callback of timers.values())callback();return render();},cleanup:()=>{for(const slot of slots)slot?.cleanup?.();}};
}
test('只对真实pending原生微信payload生成可扫描SVG，未确认与终态无付款入口',()=>{
 const h=harness();try{const element=h.render(),html=renderToStaticMarkup(element);assert.match(html,/微信支付二维码/);assert.match(html,/<svg/);assert.match(html,/<path/);assert.doesNotMatch(html,/data:image|<img/);assert.equal(walk(element).find(node=>node.type===QRCodeSVG).props.value,base.payment.qrCodeText);
  for(const status of ['creating','creation_unknown','paid','failed','cancelled'])assert.equal(h.render({...base,status}),null);
 }finally{h.cleanup();}
});
test('二维码倒计时采用原expiresAt；真实到期隐藏付款入口且不标paid或自动重建',()=>{
 const h=harness();try{h.render();let tree=h.flush();assert.equal(h.timers.size,1);assert.match(renderToStaticMarkup(tree),/30 秒/);tree=h.advance(now+1000);assert.match(renderToStaticMarkup(tree),/29 秒/);tree=h.advance(now+30000);assert.match(renderToStaticMarkup(tree),/付款码已过期/);assert(!walk(tree).some(node=>node.type===QRCodeSVG||node.type==='form'||node.type==='a'));assert.equal(base.status,'pending');h.cleanup();assert.equal(h.timers.size,0);
 }finally{h.cleanup();}
});
test('Epay仅POST原SDK字段，签名字符串/空字段/中文符号均不重写，无expires不编倒计时',()=>{
 const h=harness(formOrder);try{const tree=h.render(),form=walk(tree).find(node=>node.type==='form');assert(form);assert.equal(form.props.method,'POST');assert.equal(form.props.action,formOrder.payment.checkoutForm.action);assert.equal(form.props.target,'_blank');assert.match(form.props.rel,/noopener/);
  const actual=Object.fromEntries(walk(form).filter(node=>node.type==='input').map(node=>[node.props.name,node.props.value]));assert.deepEqual(actual,formOrder.payment.checkoutForm.fields);assert(!walk(tree).some(node=>node.type==='a'||node.props.className==='ac-payment-countdown'));h.flush();assert.equal(h.timers.size,0);
  let blocked=false;form.props.onSubmit({preventDefault:()=>blocked=true});assert.equal(blocked,false,'仅验证submit handler，不调用实际浏览器submit');
  h.render({...formOrder,status:'paid'});form.props.onSubmit({preventDefault:()=>blocked=true});assert.equal(blocked,true,'旧表单在订单已确认后不能提交');
 }finally{h.cleanup();}
});
test('旧签名表单在同订单服务端参数更新后被阻止，不能提交旧action/fields',()=>{
 const h=harness(formOrder);try{const old=walk(h.render()).find(node=>node.type==='form');h.render({...formOrder,payment:{checkoutForm:{...formOrder.payment.checkoutForm,fields:{...formOrder.payment.checkoutForm.fields,param:'new-signed-payload'}}}});let blocked=false;old.props.onSubmit({preventDefault:()=>blocked=true});assert.equal(blocked,true);
 }finally{h.cleanup();}
});
test('拒绝脚本/非Native码、异常日期及不匹配金额/签名/支付方式，且不提供备用付款入口',()=>{
 for(const qrCodeText of ['javascript:alert(1)','data:image/png;base64,fake','weixin://evil/bizpayurl?pr=bad','weixin://wxpay/bizpayurl?pr=a&other=b'])assert(paymentPresentation({...base,payment:{qrCodeText}},now).error);
 assert(paymentPresentation({...base,payment:{...base.payment,expiresAt:'2026-02-31T00:00:00Z'}},now).error);
 for(const patch of [{action:'http://payments.example.test/submit'},{method:'GET'},{fields:{...formOrder.payment.checkoutForm.fields,money:'0.01'}},{fields:{...formOrder.payment.checkoutForm.fields,sign_type:'NONE'}},{fields:{...formOrder.payment.checkoutForm.fields,unknown:'extra'}}])assert(paymentPresentation({...formOrder,payment:{checkoutForm:{...formOrder.payment.checkoutForm,...patch}}},now).error);
 const invalid=paymentPresentation({...formOrder,paymentMethod:'wechat_native'},now);assert(invalid.error);
});
test('旧桥的HTTP(S)二维码图片/checkout链接仍保留，坏字段不退回假二维码',()=>{
 const h=harness({...base,payment:{qrCodeUrl:'https://pay.example.test/code.png',checkoutUrl:'https://pay.example.test/order'}});try{const tree=h.render();assert.equal(walk(tree).find(node=>node.type==='img').props.src,'https://pay.example.test/code.png');assert.equal(walk(tree).find(node=>node.type==='a').props.href,'https://pay.example.test/order');assert(!walk(tree).some(node=>node.type===QRCodeSVG));
 }finally{h.cleanup();}
});

// Official Native response example: https://pay.wechatpay.cn/doc/v3/merchant/4012791877
test('官方Native /bizpayurl/up+groupid示例原样编码；新旧路径均兼容且重复/未知参数仍拒绝',()=>{
 const official='weixin://wxpay/bizpayurl/up?pr=NwY5Mz9&groupid=00';
 const h=harness({...base,payment:{qrCodeText:official}});try{const tree=h.render(),qr=walk(tree).find(node=>node.type===QRCodeSVG);assert(qr);assert.equal(qr.props.value,official);assert.match(renderToStaticMarkup(tree),/<svg/);
 }finally{h.cleanup();}
 for(const path of ['/bizpayurl','/bizpayurl/up'])for(const query of ['pr=x','pr=x&groupid=0','groupid=1234567890&pr=x','pr=x&groupid=12']){const value='weixin://wxpay'+path+'?'+query;assert.equal(paymentPresentation({...base,payment:{qrCodeText:value}},now).qrText,value);}
 for(const value of [
  'weixin://wxpay/bizpayurl/up?groupid=00',
  'weixin://wxpay/bizpayurl/up?pr=',
  'weixin://wxpay/bizpayurl/up?pr=x&pr=y',
  'weixin://wxpay/bizpayurl/up?pr=x&groupid=00&groupid=01',
  'weixin://wxpay/bizpayurl/up?pr=x&groupid=',
  'weixin://wxpay/bizpayurl/up?pr=x&groupid=12345678901',
  'weixin://wxpay/bizpayurl/up?pr=x&groupid=ab',
  'weixin://wxpay/bizpayurl/up?pr=x&groupid=%2B1',
  'weixin://wxpay/bizpayurl/up?pr=x&groupid=00&redirect=evil',
  'weixin://other/bizpayurl/up?pr=x',
  'weixin://user:password@wxpay/bizpayurl/up?pr=x',
  'weixin://wxpay/bizpayurl/up?pr=x#fragment',
  'weixin://wxpay/bizpayurl/up/other?pr=x',
  'weixin://wxpay/bizpayurl/up?pr=%00',
 ])assert(paymentPresentation({...base,payment:{qrCodeText:value}},now).error,value);
});
