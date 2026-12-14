import { createHash } from 'node:crypto';
import { HttpError } from './validation.mjs';

// Payment-only projection of the existing ecommerce-api contracts. Attribution
// and SDK implementations stay in backend/ecommerce-api (QuantumNous/new-api):
// controller/topup.go / controller/subscription_payment_epay.go (go-epay)
// controller/topup_wechat.go / common/wechat_pay.go (Native QR + verified query).
// This module verifies response shape, not a merchant signature, and grants no
// Go quota or Web credits. Only authenticated private bridge results belong here.
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const FORMFIELDS = new Set(['pid','type','out_trade_no','notify_url','return_url','name','money','device','sitename','param','sign','sign_type']);
const TERMINAL = new Set(['paid','failed','cancelled']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype,null].includes(Object.getPrototypeOf(value));
const fail = message => { throw new HttpError(502,message,'INVALID_CHANNEL_RESPONSE'); };
const controls = /[\u0000-\u001f\u007f]/;

function freeze(value) {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
}

function context(expected = {}) {
  if (!object(expected) || !UUID.test(expected.orderId || '') || !Number.isSafeInteger(expected.amount) || expected.amount < 1 || typeof expected.currency !== 'string' || !/^[A-Z]{3}$/.test(expected.currency)) fail('支付原订单身份、金额或币种无效');
  if (expected.allowExpired !== undefined && typeof expected.allowExpired !== 'boolean') fail('支付展示恢复模式无效');
  const secrets = expected.secrets ?? [];
  if (!Array.isArray(secrets) || secrets.length > 64 || secrets.some(value=>typeof value !== 'string' || value.length > 16384)) fail('支付渠道保密校验配置无效');
  return { ...expected, secrets:secrets.filter(Boolean) };
}

function protectedText(value, name, secrets, max = 4096, optional = false) {
  if (optional && (value === undefined || value === null || value === '')) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > max || controls.test(value)) fail(`${name}格式无效`);
  let decoded=value;
  for(let pass=0;pass<3;pass++) {
    if(secrets.some(secret=>decoded.includes(secret))) fail(`${name}含渠道保密信息`);
    try { const next=decodeURIComponent(decoded); if(next===decoded)break;decoded=next; } catch { break; }
  }
  if(secrets.some(secret=>decoded.includes(secret)))fail(`${name}含渠道保密信息`);
  return value;
}

function httpsUrl(value,name,secrets,optional=false) {
  const text=protectedText(value,name,secrets,4096,optional);if(text===undefined)return undefined;
  if(text!==text.trim()||/\s/.test(text))fail(`${name}须为有效HTTPS链接`);
  let url;try{url=new URL(text);}catch{fail(`${name}须为有效HTTPS链接`);}
  if(url.protocol!=='https:'||!url.hostname||url.username||url.password)fail(`${name}须为无凭据的HTTPS链接`);
  return url.href;
}

function providerId(value,secrets) {
  return protectedText(value,'渠道订单号',secrets,200).trim();
}

function identity(result,expected,status) {
  if(!object(result)||result.orderId!==expected.orderId||result.amount!==expected.amount||result.currency!==expected.currency||(status!==undefined&&result.status!==status))fail('渠道返回的原订单身份、金额、币种或状态不一致');
  const id=providerId(result.providerOrderId,expected.secrets);
  if(expected.providerOrderId!==undefined&&id!==expected.providerOrderId)fail('渠道订单号与原订单不一致');
  if(result.paymentMethod!==undefined&&expected.paymentMethod!==undefined&&result.paymentMethod!==expected.paymentMethod)fail('渠道支付方式与原订单不一致');
  return id;
}

function expiry(value,expected) {
  if(value===undefined)return undefined;
  protectedText(value,'支付过期时间',expected.secrets,80);
  const matched=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if(!matched)fail('支付过期时间须为ISO时间');
  const [year,month,day,hour,minute,second]=matched.slice(1,7).map(Number);
  const days=new Date(Date.UTC(year,month,0)).getUTCDate(),offsetHour=Number(matched[9]||0),offsetMinute=Number(matched[10]||0);
  if(month<1||month>12||day<1||day>days||hour>23||minute>59||second>59||offsetHour>14||offsetMinute>59||(offsetHour===14&&offsetMinute!==0))fail('支付过期时间无效');
  const now=typeof expected.now==='function'?expected.now():expected.now??Date.now(),timestamp=Date.parse(value);
  if(!Number.isFinite(now)||!Number.isFinite(timestamp)||(!expected.allowExpired&&timestamp<=now)||timestamp>now+24*60*60*1000)fail('支付过期时间须在未来24小时内；原单查询恢复可保留已过期展示');
  return new Date(timestamp).toISOString();
}

function wechatQr(value,expected) {
  if(value===undefined)return undefined;
  const text=protectedText(value,'微信付款码',expected.secrets,2048);
  if(!['wechat','wechat_native','wxpay'].includes(expected.paymentMethod)||expected.currency!=='CNY'||text!==text.trim()||/\s/.test(text))fail('微信付款码与支付方式不一致');
  let url;try{url=new URL(text);}catch{fail('微信付款码格式无效');}
  // Official Native response examples also use /bizpayurl/up and groupid:
  // https://pay.wechatpay.cn/doc/v3/merchant/4012791877
  // groupid's example is 00; it does not specify an exact two-digit length.
  const entries=[...url.searchParams],pr=url.searchParams.getAll('pr'),groups=url.searchParams.getAll('groupid');
  if(url.protocol!=='weixin:'||url.hostname!=='wxpay'||url.port||!['/bizpayurl','/bizpayurl/up'].includes(url.pathname)||url.username||url.password||url.hash||entries.some(([key])=>!['pr','groupid'].includes(key))||pr.length!==1||!pr[0].trim()||controls.test(pr[0])||groups.length>1||(groups.length===1&&!/^\d{1,10}$/.test(groups[0])))fail('微信付款码仅接受官方Native付款地址');
  return text;
}

function moneyFen(value) {
  if(typeof value!=='string'||! /^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/.test(value))fail('易支付金额须为有效十进制金额');
  const [whole,fraction='']=value.split('.');
  const amount=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
  if(amount>BigInt(Number.MAX_SAFE_INTEGER)||amount<1n)fail('易支付金额无效');
  return Number(amount);
}

function epayForm(value,expected,id) {
  if(value===undefined)return undefined;
  if(!object(value)||Object.keys(value).some(key=>!['action','method','fields'].includes(key))||value.method!=='POST'||!object(value.fields))fail('易支付表单格式无效');
  const action=httpsUrl(value.action,'易支付提交地址',expected.secrets),entries=Object.entries(value.fields);
  if(entries.length>FORMFIELDS.size||!entries.length)fail('易支付表单字段数量无效');
  const fields={};let bytes=Buffer.byteLength(action);
  for(const [name,raw]of entries) {
    if(!FORMFIELDS.has(name))fail('易支付表单含不支持的字段');
    if(typeof raw!=='string'||raw.length>4096||controls.test(raw))fail('易支付表单字段须为受限文本');
    // Empty optional SDK fields are valid, but must never leak a known secret.
    if(raw)protectedText(raw,'易支付表单字段',expected.secrets,4096);
    fields[name]=raw;bytes+=Buffer.byteLength(name)+Buffer.byteLength(raw);
  }
  if(bytes>16384)fail('易支付表单过大');
  const type={wechat:'wxpay',wxpay:'wxpay',alipay:'alipay'}[expected.paymentMethod];
  if(!type||fields.type!==type||expected.currency!=='CNY')fail('易支付表单支付方式或币种不一致');
  if(!/^[a-f0-9]{32}$/i.test(id)||fields.out_trade_no!==id)fail('易支付表单订单号与渠道订单不一致');
  if(!/^\d{1,32}$/.test(fields.pid||'')||!fields.name?.trim()||fields.name.length>256||moneyFen(fields.money)!==expected.amount)fail('易支付商户、订单名或金额不一致');
  if(!/^[a-f0-9]{32}$/i.test(fields.sign||'')||fields.sign_type!=='MD5')fail('易支付表单缺少有效SDK签名');
  // Validate, but never canonicalize a signed SDK field before form submission.
  httpsUrl(fields.notify_url,'易支付通知地址',expected.secrets);
  httpsUrl(fields.return_url,'易支付返回地址',expected.secrets);
  return {action,method:'POST',fields};
}

/** Validate only a pending server-to-server creation response. Browser returns,
 * HTML strings and client-supplied paid flags never become payment evidence. */
export function validatePaymentPresentation(result,expected) {
  const current=context(expected);
  if(typeof current.paymentMethod!=='string'||!/^[a-z][a-z0-9_-]{0,63}$/.test(current.paymentMethod))fail('原订单支付方式无效');
  const id=identity(result,current,'pending'),payment={};
  for(const name of ['checkoutUrl','qrCodeUrl']) { const value=httpsUrl(result[name],name,current.secrets,true);if(value!==undefined)payment[name]=value; }
  const qr=wechatQr(result.qrCodeText,current);if(qr!==undefined)payment.qrCodeText=qr;
  const form=epayForm(result.checkoutForm,current,id);if(form!==undefined)payment.checkoutForm=form;
  const expiresAt=expiry(result.expiresAt,current);if(expiresAt!==undefined)payment.expiresAt=expiresAt;
  return freeze({providerOrderId:id,payment});
}

/** Shape normalization only. The caller must have authenticated the private
 * bridge and Go must set verified only after its SDK/official-query checks.
 * Route the returned event through Node's existing signed/apply invariants;
 * never invoke this helper on customer JSON as proof of payment. */
export function normalizeVerifiedPaymentQuery(result,expected) {
  const current=context(expected);
  if(current.currency!=='CNY')fail('Web支付确认只接受冻结的人民币订单，不换算Go配额或美元');
  const id=identity(result,current);
  if(result.status==='pending')return null;
  if(!TERMINAL.has(result.status)||result.verified!==true)fail('支付查询尚未获得渠道验证的终态');
  const event={kind:'payment',orderId:current.orderId,providerOrderId:id,status:result.status,amount:current.amount,currency:current.currency};
  if(result.providerPaymentId!==undefined)event.providerPaymentId=protectedText(result.providerPaymentId,'渠道付款流水',current.secrets,200).trim();
  if(result.status==='paid'&&!event.providerPaymentId)fail('渠道支付成功缺少真实付款流水');
  event.eventId=result.eventId===undefined?'query-'+createHash('sha256').update(JSON.stringify(event)).digest('hex'):protectedText(result.eventId,'支付事件号',current.secrets,200).trim();
  return freeze(event);
}
