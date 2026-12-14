const controls=/[\u0000-\u001f\u007f]/;
const fields=new Set(['pid','type','out_trade_no','notify_url','return_url','name','money','device','sitename','param','sign','sign_type']);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
function link(value,httpsOnly=false){
  if(typeof value!=='string'||!value||value.length>4096||value!==value.trim()||controls.test(value))return undefined;
  try{const url=new URL(value);if(url.username||url.password||!(httpsOnly?url.protocol==='https:':['https:','http:'].includes(url.protocol)))return undefined;return value;}catch{return undefined;}
}
function nativeQr(value,order){
  if(typeof value!=='string'||value.length>2048||!['wechat','wechat_native','wxpay'].includes(order.paymentMethod)||order.currency!=='CNY'||/\s/.test(value)||controls.test(value))return undefined;
  try{const url=new URL(value),entries=[...url.searchParams],pr=url.searchParams.getAll('pr'),groups=url.searchParams.getAll('groupid');if(url.protocol!=='weixin:'||url.hostname!=='wxpay'||url.port||!['/bizpayurl','/bizpayurl/up'].includes(url.pathname)||url.username||url.password||url.hash||entries.some(([key])=>!['pr','groupid'].includes(key))||pr.length!==1||!pr[0].trim()||controls.test(pr[0])||groups.length>1||groups.length===1&&!/^\d{1,10}$/.test(groups[0]))return undefined;return value;}catch{return undefined;}
}
function moneyFen(value){
  if(typeof value!=='string'||!/^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/.test(value))return undefined;
  const [whole,fraction='']=value.split('.'),amount=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
  return amount>0n&&amount<=BigInt(Number.MAX_SAFE_INTEGER)?Number(amount):undefined;
}
function signedForm(value,order){
  if(!object(value)||Object.keys(value).some(key=>!['action','method','fields'].includes(key))||value.method!=='POST'||!object(value.fields)||!link(value.action,true))return undefined;
  const entries=Object.entries(value.fields),type={wechat:'wxpay',wxpay:'wxpay',alipay:'alipay'}[order.paymentMethod];
  if(!type||order.currency!=='CNY'||!entries.length||entries.length>fields.size)return undefined;
  let bytes=new TextEncoder().encode(value.action).length;
  for(const [name,raw] of entries){if(!fields.has(name)||typeof raw!=='string'||raw.length>4096||controls.test(raw))return undefined;bytes+=new TextEncoder().encode(name+raw).length;}
  const data=value.fields;
  if(bytes>16384||data.type!==type||!/^[a-f0-9]{32}$/i.test(data.out_trade_no||'')||!/^\d{1,32}$/.test(data.pid||'')||!data.name?.trim()||data.name.length>256||moneyFen(data.money)!==order.amount||!/^[a-f0-9]{32}$/i.test(data.sign||'')||data.sign_type!=='MD5'||!link(data.notify_url,true)||!link(data.return_url,true))return undefined;
  // React submits the original SDK values. Do not trim, decode or normalize a signed field.
  return {action:value.action,method:'POST',fields:{...data}};
}
function expiresMs(value){
  if(typeof value!=='string')return undefined;
  const match=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);if(!match)return undefined;
  const [year,month,day,hour,minute,second]=match.slice(1,7).map(Number),offsetHour=Number(match[9]||0),offsetMinute=Number(match[10]||0);
  if(month<1||month>12||day<1||day>new Date(Date.UTC(year,month,0)).getUTCDate()||hour>23||minute>59||second>59||offsetHour>14||offsetMinute>59||offsetHour===14&&offsetMinute!==0)return undefined;
  const time=Date.parse(value);return Number.isFinite(time)?time:undefined;
}
export function paymentPresentation(order,nowMs=Date.now()){
  const result={expired:false};if(!order||order.status!=='pending')return result;
  const payment=order.payment||{};
  if(payment.qrCodeText!==undefined){const qrText=nativeQr(payment.qrCodeText,order);if(!qrText)return {...result,error:'付款码格式无法核对，请刷新原订单。'};result.qrText=qrText;}
  if(payment.checkoutForm!==undefined){const form=signedForm(payment.checkoutForm,order);if(!form)return {...result,error:'付款表单与原订单不一致，请刷新原订单。'};result.form=form;}
  if(payment.expiresAt!==undefined){
    if(expiresMs(payment.expiresAt)===undefined||!Number.isFinite(nowMs))return {...result,error:'付款有效期无法核对，请刷新原订单。'};
    result.expiresAtMs=Date.parse(payment.expiresAt);result.expired=nowMs>=result.expiresAtMs;
    if(result.qrText)result.secondsRemaining=Math.max(0,Math.floor((result.expiresAtMs-nowMs)/1000));
  }
  result.qrImage=link(payment.qrCodeUrl);result.checkoutUrl=link(payment.checkoutUrl);
  return result;
}
