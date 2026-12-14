import type { LocalStorage } from './creation';

export interface Offer {id:string;kind:'subscription'|'recharge';name:string;price:number;amount:number;currency:'CNY';credits:number;days:number|null;discount?:string;subtitle?:string;benefits?:string[];pricingPolicy?:string;}
export interface RechargePolicy {kind:'custom';amountUnit:'fen';minAmount:number;maxAmount:number;stepAmount:1;creditsPerCny:1000;days:number|null;}
export type ClientSource='web'|'miniapp'|'unknown';
export interface SourceTotal {rechargedCredits:number;redeemedCredits:number;consumedCredits:number;refundedCredits:number;netConsumedCredits:number;}
export interface Summary {ownerId:string;clientSource?:ClientSource;sourceTotals?:Record<ClientSource,SourceTotal>;creditsPerCny?:number;balance:number;subscriptionCredits:number;rechargeCredits:number;currency:'CNY';paymentConfigured:boolean;invoiceConfigured:boolean;redeemConfigured:boolean;billingEnabled?:boolean;reservedCredits?:number;reviewCredits?:number;invoice:{eligibleAmount:number;processingAmount:number;issuedAmount:number};}
export interface Offers {subscriptions:Offer[];recharges:Offer[];rechargePolicy?:RechargePolicy;paymentMethods:string[];paymentConfigured:boolean;creditsPerCny?:number;}
export interface Order {id:string;clientSource?:ClientSource;clientRequestId:string;status:'creating'|'pending'|'creation_unknown'|'paid'|'cancelled'|'failed';offer:Offer;amount:number;currency:'CNY';paymentMethod:string;payment:{checkoutUrl?:string;qrCodeUrl?:string};createdAt:string;updatedAt:string;paidAt?:string;invoiceEligible:boolean;invoiceRemainingAmount:number;error?:string;}
export interface Ledger {id:string;clientSource?:ClientSource;type:string;bucket:string;delta:number;description:string;createdAt:string;expiresAt?:string;orderId?:string;taskId?:string;status?:string;}
export interface Reservation {id:string;clientSource?:ClientSource;taskId:string;status:string;quotedCredits:number;reservedCredits:number;actualCredits?:number;createdAt:string;updatedAt:string;reason?:string;pricing?:{currency:string;totalRmb:number;reservedRmb:number;estimated:boolean};}
export interface InvoiceTitle {customerType:'company'|'personal';invoiceType:'normal'|'special';name:string;taxId:string;email:string;bank:string;bankAccount:string;address:string;phone:string;isDefault:boolean;[key:string]:unknown;}
export interface TitleRecord {id:string;type:string;title:string;data:InvoiceTitle;archived:boolean;createdAt:string;updatedAt:string;}
export interface Invoice {id:string;clientRequestId:string;status:'creating'|'pending'|'creation_unknown'|'issued'|'failed';amount:number;currency:'CNY';orderIds:string[];title:InvoiceTitle;invoiceNumber?:string;downloadUrl?:string;createdAt:string;updatedAt:string;error?:string;}
export interface Redeemed {redemptionId:string;credits:number;balance:number;duplicate:boolean;}
export interface AccountRequester {request<T>(path:string,options?:{method?:'GET'|'POST'|'PATCH'|'DELETE';body?:unknown}):Promise<T>;}
const uuid=/^[a-f0-9-]{36}$/;
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
const id=(value:string)=>{if(!uuid.test(value))throw new Error('账号业务记录编号无效');return value;};
const amount=(value:number)=>Number.isSafeInteger(value)&&value>=0;
const credits=(value:number)=>Number.isFinite(value)&&value>=0&&Math.abs(value*100-Math.round(value*100))<1e-6;
function checkedClientSource(value:unknown):void {if(value!==undefined&&!['web','miniapp','unknown'].includes(value as string))throw new Error('账户记录来源无法确认');}
function checkedCreditRate(value:unknown):void {if(value!==undefined&&(typeof value!=='number'||!Number.isFinite(value)||value<=0))throw new Error('服务端积分兑换比例无法确认');}
export function checkedRechargePolicy(value:unknown):RechargePolicy {
  if(!object(value)||value.kind!=='custom'||value.amountUnit!=='fen'||!Number.isSafeInteger(value.minAmount)||!Number.isSafeInteger(value.maxAmount)||Number(value.minAmount)<1||Number(value.maxAmount)>10000000||Number(value.maxAmount)<Number(value.minAmount)||value.stepAmount!==1||value.creditsPerCny!==1000||value.days!==null&&(!Number.isSafeInteger(value.days)||Number(value.days)<1||Number(value.days)>7300))throw new Error('充值规则尚未核实，请刷新账户');
  return value as unknown as RechargePolicy;
}
export function rechargeAmountFen(value:string,policy:RechargePolicy):number {
  checkedRechargePolicy(policy);
  if(typeof value!=='string'||! /^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(value))throw new Error('请输入最多两位小数的充值金额');
  const [whole,fraction='']=value.split('.'),fen=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  if(!Number.isSafeInteger(fen)||fen<policy.minAmount||fen>policy.maxAmount)throw new Error('充值金额须在'+money(policy.minAmount)+'–'+money(policy.maxAmount)+'范围内');
  return fen;
}
export const rechargeAmountText=(fen:number):string=>{if(!amount(fen)||fen<=0)throw new Error('充值金额无效');return Math.floor(fen/100)+'.'+String(fen%100).padStart(2,'0');};
export const validityText=(days:number|null):string=>days===null?'长期有效':Number.isSafeInteger(days)&&days>0?days+'天有效':'有效期未核实';
export function customRechargeOffer(value:string,policy:RechargePolicy):Offer {
  const fen=rechargeAmountFen(value,policy);
  return {id:'recharge-custom-'+fen,kind:'recharge',name:'余额充值 ¥'+rechargeAmountText(fen),price:fen/100,amount:fen,currency:'CNY',credits:fen*10,days:policy.days,pricingPolicy:'pay-as-you-go-v1'};
}
export const clientSourceName=(value?:ClientSource):string=>({web:'Web',miniapp:'小程序',unknown:'历史未知'}[value||'unknown']);
export const money=(cents:number):string=>{if(!amount(cents))throw new Error('金额必须是有效的整数分');return '¥'+(cents/100).toFixed(2);};
export const creditText=(value:number):string=>{if(!Number.isFinite(value))throw new Error('积分数值无法确认');return value.toFixed(2);};
export const orderDone=(value:Order)=>['paid','cancelled','failed'].includes(value.status);
export const invoiceDone=(value:Invoice)=>['issued','failed'].includes(value.status);
export const orderStatus=(value:string)=>({creating:'创建中',pending:'待支付',creation_unknown:'创建结果待核对',paid:'已支付',cancelled:'已取消',failed:'未成功'}[value]||'待核对');
export const invoiceStatus=(value:string)=>({creating:'创建中',pending:'开票中',creation_unknown:'申请结果待核对',issued:'已开票',failed:'未成功'}[value]||'待核对');
export function channelUrl(value?:string):string|undefined {
  if(!value||value.length>4000||/[\s\\\u0000-\u001f\u007f]/.test(value)||/%0[ad]/i.test(value))return undefined;
  const match=/^https:\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::([0-9]{1,5}))?(?:[/?#][^\s\\]*)?$/i.exec(value);
  return match&&!match[1].includes('..')&&(!match[2]||Number(match[2])>0&&Number(match[2])<=65535)?value:undefined;
}
function validOffer(value:Offer):Offer {if(!value||!['subscription','recharge'].includes(value.kind)||typeof value.id!=='string'||!value.id||typeof value.name!=='string'||value.currency!=='CNY'||!amount(value.amount)||value.amount<=0||!Number.isFinite(value.price)||Math.abs(value.price*100-value.amount)>1e-6||!credits(value.credits)||value.days!==null&&(!Number.isSafeInteger(value.days)||value.days<1))throw new Error('订单金额或有效期无法确认，请查询原订单');return value;}
export function checkedOrder(value:Order):Order {if(!value||!uuid.test(value.id)||typeof value.clientRequestId!=='string'||!['creating','pending','creation_unknown','paid','cancelled','failed'].includes(value.status)||value.currency!=='CNY'||!amount(value.amount)||!amount(value.invoiceRemainingAmount)||value.invoiceRemainingAmount>value.amount||typeof value.invoiceEligible!=='boolean'||!object(value.payment))throw new Error('订单金额或状态无法确认，请查询原订单');checkedClientSource(value.clientSource);validOffer(value.offer);if(value.offer.amount!==value.amount)throw new Error('订单金额与原确认不一致');for(const url of [value.payment.checkoutUrl,value.payment.qrCodeUrl])if(url!==undefined&&!channelUrl(url))throw new Error('支付渠道链接无法确认');return value;}
export function checkedInvoice(value:Invoice):Invoice {if(!value||!uuid.test(value.id)||typeof value.clientRequestId!=='string'||!['creating','pending','creation_unknown','issued','failed'].includes(value.status)||value.currency!=='CNY'||!amount(value.amount)||!Array.isArray(value.orderIds)||value.orderIds.some(value=>!uuid.test(value))||!object(value.title)||value.downloadUrl!==undefined&&!channelUrl(value.downloadUrl))throw new Error('开票结果无法确认，请查询原申请');return value;}
export const blankTitle=():InvoiceTitle=>({customerType:'company',invoiceType:'normal',name:'',taxId:'',email:'',bank:'',bankAccount:'',address:'',phone:'',isDefault:false});
export function titleInput(raw:InvoiceTitle):InvoiceTitle {
  const value={...raw,name:raw.name.trim(),taxId:raw.customerType==='company'?raw.taxId.trim().toUpperCase():'',email:raw.email.trim()};
  if(!['company','personal'].includes(value.customerType)||!['normal','special'].includes(value.invoiceType)||value.customerType==='personal'&&value.invoiceType==='special'||!value.name||value.name.length>200||value.email.length>200||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)||value.customerType==='company'&&!/^[A-Z0-9]{18}$/.test(value.taxId))throw new Error('请核对抬头名称、企业18位税号及收票邮箱');
  for(const field of ['bank','bankAccount','address','phone'] as const)if(typeof value[field]!=='string'||value[field].length>(field==='address'?300:120))throw new Error('发票抬头选填资料过长');
  return value;
}
export function invoiceInput(ids:string[],titleId:string,orders:Order[],titles:TitleRecord[],requested?:number):{orderIds:string[];invoiceTitleId:string;amount:number} {
  if(!ids.length||ids.length>50||new Set(ids).size!==ids.length||!titles.some(title=>title.id===titleId&&!title.archived))throw new Error('请选择1至50个可开票订单及有效抬头');
  const selected=ids.map(value=>orders.find(order=>order.id===value));if(selected.some(order=>!order||order.status!=='paid'||!order.invoiceEligible||!amount(order.invoiceRemainingAmount)||order.invoiceRemainingAmount<=0))throw new Error('所选订单尚未支付或可开票金额已变化，请刷新核对');
  const total=selected.reduce((sum,order)=>sum+order!.invoiceRemainingAmount,0),value=requested??total;if(!Number.isSafeInteger(total)||!amount(value)||value<=0||value>total)throw new Error('开票金额超过可开票余额');
  return {orderIds:[...ids],invoiceTitleId:id(titleId),amount:value};
}
export class AccountApi {
  constructor(private readonly api:AccountRequester){}
  async summary():Promise<Summary>{const value=await this.api.request<Summary>('/api/account/summary');if(!value||value.currency!=='CNY'||typeof value.ownerId!=='string'||![value.balance,value.subscriptionCredits,value.rechargeCredits,value.reservedCredits??0,value.reviewCredits??0].every(credits)||![value.paymentConfigured,value.invoiceConfigured,value.redeemConfigured].every(item=>typeof item==='boolean')||!value.invoice||!Object.values(value.invoice).every(amount))throw new Error('账户余额或开票金额无法确认');checkedClientSource(value.clientSource);checkedCreditRate(value.creditsPerCny);if(value.sourceTotals!==undefined){if(!object(value.sourceTotals))throw new Error('分端积分来源统计无法确认');for(const source of ['web','miniapp','unknown'] as const){const total=value.sourceTotals[source];if(!object(total)||!['rechargedCredits','redeemedCredits','consumedCredits','refundedCredits','netConsumedCredits'].every(field=>credits(total[field] as number)))throw new Error('分端积分来源统计无法确认');}}return value;}
  async offers():Promise<Offers>{const value=await this.api.request<Offers>('/api/account/offers');if(!value||!Array.isArray(value.subscriptions)||!Array.isArray(value.recharges)||!Array.isArray(value.paymentMethods)||value.paymentMethods.some(method=>!['wechat','wechat_native','wxpay','alipay'].includes(method))||typeof value.paymentConfigured!=='boolean')throw new Error('充值渠道无法确认');checkedCreditRate(value.creditsPerCny);value.subscriptions.forEach(validOffer);value.recharges.forEach(validOffer);if(value.rechargePolicy!==undefined){checkedRechargePolicy(value.rechargePolicy);if(value.creditsPerCny!==undefined&&value.creditsPerCny!==value.rechargePolicy.creditsPerCny)throw new Error('充值兑换比例不一致');}return value;}
  async ledger():Promise<Ledger[]>{const values=await this.api.request<Ledger[]>('/api/account/ledger');if(!Array.isArray(values)||values.some(value=>!object(value)))throw new Error('积分流水无法确认');values.forEach(value=>checkedClientSource(value.clientSource));return values;}
  async reservations():Promise<Reservation[]>{const values=await this.api.request<Reservation[]>('/api/account/credit-reservations');if(!Array.isArray(values)||values.some(value=>!object(value)))throw new Error('预占记录无法确认');values.forEach(value=>checkedClientSource(value.clientSource));return values;}
  async orders():Promise<Order[]>{const values=await this.api.request<Order[]>('/api/account/orders');if(!Array.isArray(values))throw new Error('订单列表无法确认');return values.map(checkedOrder);}
  async order(value:string):Promise<Order>{const result=checkedOrder(await this.api.request<Order>('/api/account/orders/'+id(value)));if(result.id!==value)throw new Error('订单身份已变化');return result;}
  async invoices():Promise<Invoice[]>{const values=await this.api.request<Invoice[]>('/api/account/invoices');if(!Array.isArray(values))throw new Error('开票列表无法确认');return values.map(checkedInvoice);}
  async invoice(value:string):Promise<Invoice>{const result=checkedInvoice(await this.api.request<Invoice>('/api/account/invoices/'+id(value)));if(result.id!==value)throw new Error('发票身份已变化');return result;}
  titles():Promise<TitleRecord[]>{return this.api.request('/api/records/invoice-title');}
  async createOrder(intent:AccountIntent):Promise<Order>{const body=orderRequest(intent),result=checkedOrder(await this.api.request<Order>('/api/account/orders',{method:'POST',body}));if(!matchesOrder(intent,result))throw new Error('订单回执与本次确认内容不一致，请查询原订单');return result;}
  async createInvoice(intent:AccountIntent):Promise<Invoice>{const result=checkedInvoice(await this.api.request<Invoice>('/api/account/invoices',{method:'POST',body:{...intent.payload,idempotencyKey:intent.clientRequestId}}));if(!matchesInvoice(intent,result))throw new Error('开票回执与本次申请不一致，请查询原申请');return result;}
  async saveTitle(intent:AccountIntent):Promise<TitleRecord>{const payload=intent.payload as unknown as {recordId:string;value:InvoiceTitle},value=titleInput(payload.value);const result=await this.api.request<TitleRecord>('/api/records/invoice-title'+(payload.recordId?'/'+id(payload.recordId):''),{method:payload.recordId?'PATCH':'POST',body:{title:value.name,data:{...value,clientRequestId:intent.clientRequestId}}});if(!result||!uuid.test(result.id)||result.type!=='invoice-title'||payload.recordId&&result.id!==payload.recordId)throw new Error('抬头保存结果无法确认');return result;}
  async archiveTitle(value:string):Promise<TitleRecord>{const result=await this.api.request<TitleRecord>('/api/records/invoice-title/'+id(value),{method:'DELETE'});if(result?.id!==value||result.archived!==true)throw new Error('归档结果无法确认');return result;}
  async redeem(code:string):Promise<Redeemed>{if(!code.trim()||code.length>100)throw new Error('请输入有效充值卡卡密');const result=await this.api.request<Redeemed>('/api/account/redeem',{method:'POST',body:{code:code.trim().toUpperCase()}});if(!result||!uuid.test(result.redemptionId)||!credits(result.credits)||!credits(result.balance)||typeof result.duplicate!=='boolean')throw new Error('兑换结果无法确认，请核对余额和流水');return result;}
}
export interface OrderPayload {offer:Offer;amount?:string;paymentMethod:string;}
export function orderRequest(intent:AccountIntent):{amount?:string;offerId?:string;paymentMethod:string;idempotencyKey:string} {
  const payload=intent.payload as unknown as OrderPayload;
  if(!object(payload)||!['wechat','wechat_native','wxpay','alipay'].includes(payload.paymentMethod)||typeof intent.clientRequestId!=='string'||intent.clientRequestId.length<8)throw new Error('原充值请求无法确认，请核对后台订单');
  validOffer(payload.offer);
  if(Object.prototype.hasOwnProperty.call(payload,'amount')) {
    const policy:RechargePolicy={kind:'custom',amountUnit:'fen',minAmount:1,maxAmount:10000000,stepAmount:1,creditsPerCny:1000,days:payload.offer.days},fen=rechargeAmountFen(payload.amount!,policy);
    if(payload.offer.id!=='recharge-custom-'+fen||payload.offer.kind!=='recharge'||payload.offer.amount!==fen||payload.offer.credits!==fen*10||payload.offer.pricingPolicy!=='pay-as-you-go-v1')throw new Error('原充值金额与确认内容不一致');
    return {amount:rechargeAmountText(fen),paymentMethod:payload.paymentMethod,idempotencyKey:intent.clientRequestId};
  }
  return {offerId:payload.offer.id,paymentMethod:payload.paymentMethod,idempotencyKey:intent.clientRequestId};
}
export interface AccountIntent {state:'submitting'|'unknown'|'known'|'rejected';nonce:string;clientRequestId:string;startedAt:number;payload:Record<string,unknown>;resultId?:string;rejectionCode?:string;rejectionStatus?:number;}
export type IntentKind='order'|'invoice'|'title'|'redeem';
/** These exact route/code/status combinations fail before commerce creates a record.
 * Bridge failures, existing idempotency conflicts and identity changes stay unknown. */
export function accountRejection(kind:IntentKind,error:unknown):{code:string;status:number}|undefined {
  if(!object(error)||typeof error.code!=='string'||typeof error.status!=='number')return undefined;
  const beforeCreate:Record<IntentKind,Record<string,number>>={
    order:{UNKNOWN_OFFER:400,OFFER_RETIRED:400,INVALID_RECHARGE_AMOUNT:400,INVALID_RECHARGE_REQUEST:400,PAYMENT_NOT_CONFIGURED:503,INVALID_COMMERCE_REQUEST:400},
    invoice:{INVOICE_NOT_CONFIGURED:503,ORDER_NOT_PAID:409,INVOICE_AMOUNT_EXCEEDED:409,INVALID_COMMERCE_REQUEST:400,NOT_FOUND:404},
    redeem:{REDEEM_NOT_CONFIGURED:503,INVALID_REDEMPTION_CODE:400,REDEMPTION_ALREADY_USED:409},title:{},
  };
  return beforeCreate[kind][error.code]===error.status?{code:error.code,status:error.status}:undefined;
}
export function matchesOrder(intent:AccountIntent,value:Order):boolean {try{const payload=intent.payload as unknown as OrderPayload,body=orderRequest(intent);return value.clientRequestId===intent.clientRequestId&&value.offer.id===payload.offer.id&&value.amount===payload.offer.amount&&value.offer.amount===value.amount&&value.currency==='CNY'&&value.paymentMethod===payload.paymentMethod&&(!body.amount||value.offer.kind==='recharge'&&value.offer.credits===value.amount*10&&value.offer.pricingPolicy==='pay-as-you-go-v1');}catch{return false;}}
export function matchesInvoice(intent:AccountIntent,value:Invoice):boolean {const payload=intent.payload;return value.clientRequestId===intent.clientRequestId&&value.amount===payload.amount&&Array.isArray(payload.orderIds)&&[...value.orderIds].sort().join(',')===[...payload.orderIds].sort().join(',');}
export class AccountStore {
  constructor(private readonly storage:LocalStorage,private readonly base:string){}
  private key(owner:string,kind:IntentKind):string{if(!this.base||!/^[A-Za-z0-9_-]{1,100}$/.test(owner)||owner==='anonymous')throw new Error('请先登录账号中心');return 'yunshu.mp.account.v1:'+encodeURIComponent(this.base)+':'+owner+':'+kind;}
  read(owner:string,kind:IntentKind):AccountIntent|undefined {const value=this.storage.getStorageSync(this.key(owner,kind));if(value===undefined||value===null||value==='')return undefined;if(!object(value)||!['submitting','unknown','known','rejected'].includes(String(value.state))||typeof value.nonce!=='string'||typeof value.clientRequestId!=='string'||value.clientRequestId.length<8||typeof value.startedAt!=='number'||!Number.isFinite(value.startedAt)||!object(value.payload)||(value.state==='known'||value.resultId!==undefined)&&(typeof value.resultId!=='string'||!uuid.test(value.resultId))||value.state==='rejected'&&!accountRejection(kind,{code:value.rejectionCode,status:value.rejectionStatus}))throw new Error('本机业务申请记录无法确认，请先核对后台列表');return clone(value) as unknown as AccountIntent;}
  clear(owner:string,kind:IntentKind):void{this.storage.removeStorageSync(this.key(owner,kind));}
  async resumeOrder<T>(owner:string,post:(intent:AccountIntent)=>Promise<T>,resultId:(value:T)=>string):Promise<T>{
    const intent=this.read(owner,'order');if(!intent||!['submitting','unknown'].includes(intent.state)||intent.resultId)throw new Error('请只读核对已有订单，不会重新提交');orderRequest(intent);
    const mark=(state:AccountIntent['state'],value?:string,rejection?:{code:string;status:number})=>{if(this.read(owner,'order')?.nonce===intent.nonce)this.storage.setStorageSync(this.key(owner,'order'),{...intent,state,...(value?{resultId:id(value)}:{}),...(rejection?{rejectionCode:rejection.code,rejectionStatus:rejection.status}:{})});};
    try{const value=await post(clone(intent));mark('known',resultId(value));return value;}catch(error){const rejection=accountRejection('order',error);mark(rejection?'rejected':'unknown',undefined,rejection);throw error;}
  }
  async mutate<T>(owner:string,kind:IntentKind,payload:Record<string,unknown>,post:(intent:AccountIntent)=>Promise<T>,resultId:(value:T)=>string):Promise<T>{
    if(this.read(owner,kind))throw new Error('已有原申请记录，请先核对，不会重复提交');
    if(JSON.stringify(payload).length>20000)throw new Error('业务申请资料过长');
    const request='mp-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+'-'+Math.random().toString(36).slice(2),intent:AccountIntent={state:'submitting',nonce:request,clientRequestId:request,startedAt:Date.now(),payload:clone(payload)};this.storage.setStorageSync(this.key(owner,kind),intent);
    const mark=(state:AccountIntent['state'],value?:string,rejection?:{code:string;status:number})=>{try{if(this.read(owner,kind)?.nonce===intent.nonce)this.storage.setStorageSync(this.key(owner,kind),{...intent,state,...(value?{resultId:id(value)}:{}),...(rejection?{rejectionCode:rejection.code,rejectionStatus:rejection.status}:{})});}catch{/* Keep the durable pre-request lock. */}};
    try{const value=await post(intent),result=resultId(value);id(result);mark('known',result);return value;}catch(error){const rejection=accountRejection(kind,error);mark(rejection?'rejected':'unknown',undefined,rejection);throw error;}
  }
}
