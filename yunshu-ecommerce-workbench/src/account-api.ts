import { workspaceFetch } from './workspace-client.mjs';
import { productionResponse } from './production-response.mjs';

export class AccountApiError extends Error {
  status:number;data:Record<string,unknown>;retryAfter?:number;
  constructor(status:number,data:Record<string,unknown>,retryAfter?:number){super(typeof data.error==='string'?data.error:'账户请求失败');this.status=status;this.data=data;if(typeof retryAfter==='number'&&Number.isFinite(retryAfter)&&retryAfter>0)this.retryAfter=retryAfter;}
}
async function workspaceRequest<T>(path:string,init:RequestInit={}):Promise<T>{
  const response=await workspaceFetch(path,{...init,headers:{...(init.body?{'Content-Type':'application/json'}:{}),...init.headers}});
  let result:unknown;try{result=await response.json();}catch{if(response.ok)throw new Error('账户服务返回了无法读取的数据，请刷新核对。');result={error:`账户请求失败（HTTP ${response.status}）`};}
  if(!response.ok)throw new AccountApiError(response.status,result&&typeof result==='object'?result as Record<string,unknown>:{error:`账户请求失败（HTTP ${response.status}）`},Number(response.headers.get('Retry-After')));return productionResponse(path,result) as T;
}

export type ContactChannel='email'|'phone';
export interface VerifiedAccountProfile {authenticated:boolean;configured:boolean;ownerId?:string;nickname?:string;createdAt?:string;contacts:{email?:{bound:true;masked:string};phone?:{bound:true;masked:string}};}
export interface ContactChallenge {challengeId:string;expiresIn:number;retryAfter:number;}
export type AccountClientSource='web'|'miniapp'|'unknown';
export interface AccountSourceTotals {rechargedCredits:number;redeemedCredits:number;consumedCredits:number;refundedCredits:number;netConsumedCredits:number;}

export interface AccountOffer {
  id:string;kind:'subscription'|'recharge';name:string;price:number;amount:number;currency:'CNY';credits:number;days:number|null;
  discount?:string;original?:number;subtitle?:string;benefits?:string[];
}
export interface AccountSummary {
  ownerId:string;balance:number;subscriptionCredits:number;rechargeCredits:number;currency:'CNY';paymentConfigured:boolean;invoiceConfigured:boolean;redeemConfigured:boolean;
  billingEnabled?:boolean;reservedCredits?:number;reviewCredits?:number;
  creditsPerCny?:number;sourceTotals?:Partial<Record<AccountClientSource,AccountSourceTotals>>;
  invoice:{eligibleAmount:number;processingAmount:number;issuedAmount:number};
}
export interface RechargePolicy {kind:'custom';amountUnit:'fen';minAmount:number;maxAmount:number;stepAmount:1;creditsPerCny:1000;days:number|null;}
export interface AccountOffers {subscriptions:AccountOffer[];recharges:AccountOffer[];rechargePolicy?:RechargePolicy;paymentMethods:string[];paymentConfigured:boolean;currency?:'CNY';creditsPerCny?:number;}
export interface AccountOrder {
  id:string;clientSource?:AccountClientSource;clientRequestId:string;status:'creating'|'pending'|'creation_unknown'|'paid'|'cancelled'|'failed';offer:AccountOffer;amount:number;currency:'CNY';paymentMethod:string;
  payment:{checkoutUrl?:string;qrCodeUrl?:string;qrCodeText?:string;expiresAt?:string;checkoutForm?:{action:string;method:'POST';fields:Record<string,string>}};createdAt:string;updatedAt:string;paidAt?:string;invoiceEligible:boolean;invoiceRemainingAmount:number;error?:string;
}
export interface AccountLedger {
  id:string;clientSource?:AccountClientSource;type:'subscription'|'recharge'|'redeem'|'expire'|'consume'|'refund';bucket:'subscription'|'recharge';delta:number;description:string;createdAt:string;expiresAt?:string;orderId?:string;tool?:string;taskId?:string;reservationId?:string;status?:CreditReservation['status'];
}
interface CreativePricingBase {currency:'CNY';totalRmb:number;reservedRmb:number;estimated:boolean;policyVersion:string;}
export interface CreativeRetailPriceLine {id:string;kind:'image'|'video'|'audio';modelId:string;unit:'image'|'second'|'task'|'character';quantity:number;unitPriceCny:number;totalCny:number;videoMode?:'character-replacement';outputSeconds?:number;inputSeconds?:number;inputVideoFactor?:number;}
export interface CreativeMediaPricing extends CreativePricingBase {kind?:'image'|'video'|'audio';outputCount:number;outputDurationSeconds?:number;totalOutputSeconds?:number;inputDurationSeconds?:number;totalInputSeconds?:number;priceType?:'retail';source?:'ecommerce-api';revision?:string;lines?:CreativeRetailPriceLine[];}
export interface CreativeTextUsage {prompt_tokens:number;prompt_cache_hit_tokens?:number;prompt_cache_miss_tokens?:number;completion_tokens:number;total_tokens:number;}
export interface CreativeTextRates {cacheHit:number;cacheMiss:number;output:number;}
export interface CreativeTextPricing extends CreativePricingBase {
  kind:'text';source?:'ecommerce-api';priceType?:'retail';revision?:string;outputModality?:'audio';modelId?:string;billingMode?:'token_metered';costRmb?:number;reserveCostRmb?:number;markupRmb?:0;
  creditsPerCny?:number;credits?:number;reservedCredits?:number;maxInputTokens?:number;maxOutputTokens?:number;reservationBasis?:string;
  inputMode?:'prepared-media';imageCount?:number;imageInputTokenUpperBound?:number;
  ratesPerMillionTokens?:CreativeTextRates|{offPeak:CreativeTextRates;peak:CreativeTextRates};
  retailRatesPerMillionTokens?:{input:number;output:number};
  precision?:{moneyScale:number;creditDecimals:2;creditRounding:'ceil'|'ceil-with-official-ceiling'};
  calendarVersion?:string;calendarExpiresAt?:string;priceSource?:string;calendarSource?:string;
  cacheSettlementBasis?:'reported_cache_usage'|'standard_input_rate';actualUsage?:CreativeTextUsage;actualRatePeriod?:'peak'|'offPeak';unpricedInputTokens?:number;
}
export type CreativePricing=CreativeMediaPricing|CreativeTextPricing;
export interface CreditReservation {id:string;clientSource?:AccountClientSource;taskId:string;status:'reserved'|'review'|'settled'|'refunded';quotedCredits:number;reservedCredits:number;actualCredits?:number;pricing?:CreativePricing;createdAt:string;updatedAt:string;reason?:string;}
export interface CreativeQuote {quotedAt?:string;clientSource?:AccountClientSource;enabled:boolean;chargeable:boolean;credits:number;availableCredits:number;sufficientBalance:boolean;components:{unit:'task'|'image'|'second'|'character';quantity:number;unitPrice:number;credits:number}[];tool:string;modelId?:string;reason?:string;fingerprint:string;pricing?:CreativePricing;requiresConfirmation?:boolean;}
export interface AccountInvoice {
  id:string;clientRequestId:string;status:'creating'|'pending'|'creation_unknown'|'issued'|'failed';amount:number;currency:'CNY';orderIds:string[];
  title:{name:string;customerType:string;invoiceType:string;taxId?:string;email:string};invoiceNumber?:string;downloadUrl?:string;createdAt:string;updatedAt:string;error?:string;
}
export interface OrderIntent {idempotencyKey:string;offerId?:string;amount?:string;paymentMethod:string;orderId?:string;}
export interface InvoiceIntent {idempotencyKey:string;orderIds:string[];invoiceTitleId:string;amount:number;invoiceId?:string;}
const post=(body:unknown)=>({method:'POST',body:JSON.stringify(body)});
export const accountApi={
  profile:()=>workspaceRequest<VerifiedAccountProfile>('/api/auth/profile'),
  sendLinkCode:(channel:ContactChannel,destination:string)=>workspaceRequest<ContactChallenge>('/api/auth/link/code',post({channel,destination})),
  verifyLink:(challengeId:string,code:string)=>workspaceRequest<VerifiedAccountProfile>('/api/auth/link/verify',post({challengeId,code})),
  summary:()=>workspaceRequest<AccountSummary>('/api/account/summary'),
  offers:()=>workspaceRequest<AccountOffers>('/api/account/offers'),
  ledger:()=>workspaceRequest<AccountLedger[]>('/api/account/ledger'),
  reservations:()=>workspaceRequest<CreditReservation[]>('/api/account/credit-reservations'),
  quote:(input:Record<string,unknown>,signal?:AbortSignal)=>workspaceRequest<CreativeQuote>('/api/creative/quote',{...post(input),signal}),
  quoteJob:(id:string,action:'retry'|'resume',signal?:AbortSignal)=>workspaceRequest<CreativeQuote>('/api/creative/jobs/'+encodeURIComponent(id)+'/quote',{...post({action}),signal}),
  orders:()=>workspaceRequest<AccountOrder[]>('/api/account/orders'),
  order:(id:string)=>workspaceRequest<AccountOrder>('/api/account/orders/'+encodeURIComponent(id)),
  createOrder:(intent:OrderIntent)=>workspaceRequest<AccountOrder>('/api/account/orders',post({...((typeof intent.offerId==='string')?{offerId:intent.offerId}:{amount:intent.amount}),paymentMethod:intent.paymentMethod,idempotencyKey:intent.idempotencyKey})),
  redeem:(code:string)=>workspaceRequest<{credits:number;balance:number;duplicate:boolean}>('/api/account/redeem',post({code})),
  invoices:()=>workspaceRequest<AccountInvoice[]>('/api/account/invoices'),
  invoice:(id:string)=>workspaceRequest<AccountInvoice>('/api/account/invoices/'+encodeURIComponent(id)),
  createInvoice:(intent:InvoiceIntent)=>workspaceRequest<AccountInvoice>('/api/account/invoices',post({orderIds:intent.orderIds,invoiceTitleId:intent.invoiceTitleId,amount:intent.amount,idempotencyKey:intent.idempotencyKey})),
};
export const paidOrder=(order:AccountOrder)=>order.status==='paid';
export const eligibleOrder=(order:AccountOrder)=>paidOrder(order)&&order.invoiceEligible&&order.invoiceRemainingAmount>0;
export const terminalOrder=(order:AccountOrder)=>['paid','cancelled','failed'].includes(order.status);
export const terminalInvoice=(invoice:AccountInvoice)=>['issued','failed'].includes(invoice.status);
export const checkoutUrl=(value?:string)=>{try{const url=new URL(value||'');return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?url.href:undefined;}catch{return undefined;}};
const pricingNumber=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
const pricingInteger=(value:unknown):value is number=>pricingNumber(value)&&Number.isSafeInteger(value);
export function validCreativePricing(pricing:CreativePricing):boolean {
  if(!pricing||pricing.currency!=='CNY'||![pricing.totalRmb,pricing.reservedRmb].every(pricingNumber)||pricing.reservedRmb<pricing.totalRmb||typeof pricing.estimated!=='boolean'||typeof pricing.policyVersion!=='string'||!pricing.policyVersion.length)return false;
  if(pricing.kind==='text'){
    const linked=pricing.policyVersion==='ecommerce-text-retail-v1'||pricing.source!==undefined||pricing.priceType!==undefined||pricing.revision!==undefined;
    if(linked){
      const rates=pricing.ratesPerMillionTokens,precision=pricing.precision;
      if(pricing.policyVersion!=='ecommerce-text-retail-v1'||pricing.source!=='ecommerce-api'||pricing.priceType!=='retail'||typeof pricing.revision!=='string'||!/^[a-f0-9]{64}$/.test(pricing.revision)||pricing.billingMode!=='token_metered'||pricing.creditsPerCny!==1000||typeof pricing.modelId!=='string'||!pricing.modelId.length||pricing.modelId.length>300)return false;
      if([pricing.costRmb,pricing.reserveCostRmb,pricing.markupRmb,pricing.priceSource,pricing.calendarSource,pricing.calendarVersion,pricing.calendarExpiresAt,pricing.actualRatePeriod,pricing.retailRatesPerMillionTokens,pricing.outputModality,pricing.unpricedInputTokens].some(value=>value!==undefined)||'lines' in pricing)return false;
      const units=pricing.totalRmb*100000,reservedUnits=pricing.reservedRmb*100000;
      if(![pricing.credits,pricing.reservedCredits].every(pricingNumber)||pricing.reservedCredits!<pricing.credits!||Math.abs(pricing.credits!/1000-pricing.totalRmb)>1e-10||Math.abs(pricing.reservedCredits!/1000-pricing.reservedRmb)>1e-10||![units,reservedUnits].every(value=>Number.isSafeInteger(Math.round(value))&&value<=2147483647&&Math.abs(value-Math.round(value))<=1e-6))return false;
      if(!pricingInteger(pricing.maxInputTokens)||pricing.maxInputTokens>1000000||!pricingInteger(pricing.maxOutputTokens)||pricing.maxOutputTokens<1||pricing.maxOutputTokens>32768||typeof pricing.reservationBasis!=='string'||!pricing.reservationBasis.length||pricing.reservationBasis.length>300)return false;
      if(!rates||Object.keys(rates).length!==3||!('cacheHit' in rates)||!('cacheMiss' in rates)||!('output' in rates)||![rates.cacheHit,rates.cacheMiss,rates.output].every(value=>pricingNumber(value)&&value<=1000000&&Math.abs(value*1000000-Math.round(value*1000000))<=1e-6)||rates.cacheMiss<=0||rates.output<=0||rates.cacheHit>rates.cacheMiss||!precision||precision.moneyScale!==1000000000000||precision.creditDecimals!==2||precision.creditRounding!=='ceil')return false;
      if(pricing.inputMode!==undefined||pricing.imageCount!==undefined||pricing.imageInputTokenUpperBound!==undefined){if(pricing.inputMode!=='prepared-media'||!pricingInteger(pricing.imageCount)||pricing.imageCount>600||!pricingInteger(pricing.imageInputTokenUpperBound)||pricing.imageInputTokenUpperBound!==pricing.imageCount*1024)return false;}
      const usage=pricing.actualUsage;
      if(pricing.cacheSettlementBasis!==undefined&&!['reported_cache_usage','standard_input_rate'].includes(pricing.cacheSettlementBasis)||pricing.estimated&&pricing.cacheSettlementBasis!==undefined||!pricing.estimated&&pricing.cacheSettlementBasis===undefined)return false;
      if(!pricing.estimated&&!usage)return false;
      if(usage&&(![usage.prompt_tokens,usage.prompt_cache_hit_tokens,usage.prompt_cache_miss_tokens,usage.completion_tokens,usage.total_tokens].every(pricingInteger)||usage.prompt_tokens+usage.completion_tokens!==usage.total_tokens||usage.prompt_cache_hit_tokens! + usage.prompt_cache_miss_tokens! !== usage.prompt_tokens||usage.prompt_tokens>pricing.maxInputTokens||usage.completion_tokens>pricing.maxOutputTokens||pricing.cacheSettlementBasis==='standard_input_rate'&&usage.prompt_cache_hit_tokens!==0))return false;
      return true;
    }
    if(pricing.markupRmb!==undefined&&pricing.markupRmb!==0||pricing.creditsPerCny!==undefined&&pricing.creditsPerCny!==1000||pricing.billingMode!==undefined&&pricing.billingMode!=='token_metered')return false;
    if(![pricing.costRmb,pricing.reserveCostRmb,pricing.credits,pricing.reservedCredits].every(value=>value===undefined||pricingNumber(value))||![pricing.maxInputTokens,pricing.maxOutputTokens].every(value=>value===undefined||pricingInteger(value)))return false;
    if(pricing.inputMode!==undefined||pricing.imageCount!==undefined||pricing.imageInputTokenUpperBound!==undefined){
      if(pricing.inputMode!=='prepared-media'||!pricingInteger(pricing.imageCount)||pricing.imageCount>600||!pricingInteger(pricing.imageInputTokenUpperBound)||pricing.imageInputTokenUpperBound!==pricing.imageCount*1024)return false;
    }
    if(pricing.credits!==undefined&&pricing.reservedCredits!==undefined&&pricing.reservedCredits<pricing.credits)return false;
    if(pricing.ratesPerMillionTokens&&(!('offPeak' in pricing.ratesPerMillionTokens)||!('peak' in pricing.ratesPerMillionTokens)||![pricing.ratesPerMillionTokens.offPeak,pricing.ratesPerMillionTokens.peak].every(rate=>rate&&[rate.cacheHit,rate.cacheMiss,rate.output].every(pricingNumber))))return false;
    if(pricing.ratesPerMillionTokens!==undefined&&!pricing.ratesPerMillionTokens)return false;
    if(pricing.precision!==undefined&&(!pricing.precision||!pricingInteger(pricing.precision.moneyScale)||pricing.precision.moneyScale<=0||pricing.precision.creditDecimals!==2||!['ceil','ceil-with-official-ceiling'].includes(pricing.precision.creditRounding)))return false;
    if(pricing.retailRatesPerMillionTokens&&![pricing.retailRatesPerMillionTokens.input,pricing.retailRatesPerMillionTokens.output].every(pricingNumber))return false;
    if(pricing.actualRatePeriod!==undefined&&!['peak','offPeak'].includes(pricing.actualRatePeriod))return false;
    if(pricing.actualUsage!==undefined){const usage=pricing.actualUsage;if(!usage||![usage.prompt_tokens,usage.completion_tokens,usage.total_tokens].every(pricingInteger)||usage.prompt_tokens+usage.completion_tokens!==usage.total_tokens)return false;const cacheKnown=pricingInteger(usage.prompt_cache_hit_tokens)&&pricingInteger(usage.prompt_cache_miss_tokens)&&usage.prompt_cache_hit_tokens+usage.prompt_cache_miss_tokens===usage.prompt_tokens;if(!cacheKnown&&(!pricing.retailRatesPerMillionTokens||pricing.unpricedInputTokens!==usage.prompt_tokens||usage.prompt_cache_hit_tokens!==undefined||usage.prompt_cache_miss_tokens!==undefined))return false;}
    return true;
  }
  const linked=pricing.priceType!==undefined||pricing.source!==undefined||pricing.revision!==undefined||pricing.lines!==undefined;
  if(linked){
    if(pricing.priceType!=='retail'||pricing.source!=='ecommerce-api'||typeof pricing.revision!=='string'||!/^[a-f0-9]{64}$/.test(pricing.revision)||pricing.policyVersion!=='ecommerce-sale-v1:'+pricing.revision||!Array.isArray(pricing.lines)||pricing.lines.length<1||pricing.lines.length>128)return false;
    if(new Set(pricing.lines.map(line=>line?.id)).size!==pricing.lines.length||!pricing.lines.every(line=>line&&typeof line.id==='string'&&line.id.length>0&&line.id.length<=100&&typeof line.modelId==='string'&&line.modelId.length>0&&line.modelId.length<=300&&['image','video','audio'].includes(line.kind)&&['image','second','task','character'].includes(line.unit)&&(line.kind==='audio'?line.unit==='character'&&line.modelId==='qwen3-tts-flash':line.unit!=='character')&&!(line.kind==='image'&&line.unit==='second'||line.kind==='video'&&line.unit==='image')&&[line.quantity,line.unitPriceCny,line.totalCny].every(pricingNumber)&&line.unitPriceCny>0&&(line.unit==='character'?Number.isSafeInteger(line.quantity)&&line.quantity<=153600:line.quantity<=3600&&(line.unit==='second'||Number.isInteger(line.quantity)&&line.quantity<=128))&&Math.abs(line.unitPriceCny*line.quantity-line.totalCny)<=0.000011))return false;
    for(const line of pricing.lines){
      if([line.videoMode,line.outputSeconds,line.inputSeconds,line.inputVideoFactor].every(value=>value===undefined))continue;
      const factor=line.modelId==='happywan-prime'?0.6:line.modelId==='happywan'?1:undefined;
      if(line.videoMode!=='character-replacement'||line.kind!=='video'||line.unit!=='second'||factor===undefined||line.inputVideoFactor!==factor||!pricingNumber(line.outputSeconds)||line.outputSeconds!<=0||line.outputSeconds!>45||!pricingNumber(line.inputSeconds)||line.inputSeconds!<2||line.inputSeconds!>45||Math.abs(line.quantity-(line.outputSeconds!+line.inputSeconds!*factor))>1e-6)return false;
    }
    const editLines=pricing.lines.filter(line=>line.videoMode==='character-replacement');
    if(editLines.length&&(!pricingNumber(pricing.totalInputSeconds)||!pricingNumber(pricing.inputDurationSeconds)||Math.abs(pricing.totalInputSeconds!-editLines.reduce((sum,line)=>sum+line.inputSeconds!,0))>1e-6||Math.abs(pricing.inputDurationSeconds!*pricing.outputCount-pricing.totalInputSeconds!)>1e-6))return false;
    if(Math.abs(pricing.lines.reduce((sum,line)=>sum+line.totalCny,0)-pricing.totalRmb)>0.000011)return false;
  }
  return (pricing.kind===undefined||['image','video','audio'].includes(pricing.kind))&&Number.isInteger(pricing.outputCount)&&pricing.outputCount>=0&&pricing.outputCount<=(linked?16384:100)&&[pricing.outputDurationSeconds,pricing.totalOutputSeconds].every(value=>value===undefined||pricingNumber(value))&&(pricing.outputDurationSeconds===undefined&&pricing.totalOutputSeconds===undefined||pricing.outputDurationSeconds!==undefined&&pricing.totalOutputSeconds!==undefined&&(pricing.outputCount===0?pricing.outputDurationSeconds===0&&pricing.totalOutputSeconds===0:pricing.outputDurationSeconds>0&&Math.abs(pricing.outputDurationSeconds*pricing.outputCount-pricing.totalOutputSeconds)<=1e-6));
}
export const formatCreativeRmb=(value:number,maximumFractionDigits=6)=>'¥'+value.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits,useGrouping:false});
export const validCreativeQuote=(quote:CreativeQuote)=>Boolean(quote&&!['mock','mock_mode','simulation'].includes(quote.reason||'')&&typeof quote.enabled==='boolean'&&typeof quote.chargeable==='boolean'&&Number.isFinite(quote.credits)&&quote.credits>=0&&Number.isFinite(quote.availableCredits)&&typeof quote.sufficientBalance==='boolean'&&typeof quote.fingerprint==='string'&&quote.fingerprint.length>0&&Array.isArray(quote.components)&&quote.components.every(component=>['task','image','second','character'].includes(component.unit)&&[component.quantity,component.unitPrice,component.credits].every(value=>Number.isFinite(value)&&value>=0))&&(quote.requiresConfirmation===undefined||typeof quote.requiresConfirmation==='boolean')&&(quote.pricing===undefined?quote.requiresConfirmation!==true:validCreativePricing(quote.pricing))&&(quote.pricing?.source!=='ecommerce-api'||!quote.chargeable||Math.abs(quote.credits/1000-quote.pricing.totalRmb)<=(quote.pricing.kind==='text'?1e-10:0.000011)));
export function sameCreativePricing(first?:CreativePricing,second?:CreativePricing):boolean {
  if(!first||!second)return first===undefined&&second===undefined;
  if(!(['currency','totalRmb','reservedRmb','estimated','policyVersion'] as const).every(key=>first[key]===second[key]))return false;
  if(first.kind==='text'||second.kind==='text'){
    if(first.kind!=='text'||second.kind!=='text')return false;
    if(first.policyVersion==='ecommerce-text-retail-v1'||second.policyVersion==='ecommerce-text-retail-v1'){
      const a=first.ratesPerMillionTokens,b=second.ratesPerMillionTokens;
      return (['source','priceType','revision','modelId','billingMode','creditsPerCny','credits','reservedCredits','maxInputTokens','maxOutputTokens','reservationBasis','inputMode','imageCount','imageInputTokenUpperBound','cacheSettlementBasis'] as const).every(key=>first[key]===second[key])
        && !!a&&!!b&&'cacheHit' in a&&'cacheHit' in b&&(['cacheHit','cacheMiss','output'] as const).every(key=>a[key]===b[key])
        && (['moneyScale','creditDecimals','creditRounding'] as const).every(key=>first.precision?.[key]===second.precision?.[key])
        && (['prompt_tokens','prompt_cache_hit_tokens','prompt_cache_miss_tokens','completion_tokens','total_tokens'] as const).every(key=>first.actualUsage?.[key]===second.actualUsage?.[key]);
    }
    const firstRates=first.ratesPerMillionTokens&&'peak' in first.ratesPerMillionTokens?first.ratesPerMillionTokens:undefined,secondRates=second.ratesPerMillionTokens&&'peak' in second.ratesPerMillionTokens?second.ratesPerMillionTokens:undefined;
    return (['modelId','billingMode','outputModality','costRmb','reserveCostRmb','markupRmb','creditsPerCny','credits','reservedCredits','maxInputTokens','maxOutputTokens','reservationBasis','inputMode','imageCount','imageInputTokenUpperBound','calendarVersion','calendarExpiresAt','actualRatePeriod','unpricedInputTokens'] as const).every(key=>first[key]===second[key])
      && (['input','output'] as const).every(key=>first.retailRatesPerMillionTokens?.[key]===second.retailRatesPerMillionTokens?.[key])
      && (['offPeak','peak'] as const).every(period=>(['cacheHit','cacheMiss','output'] as const).every(key=>firstRates?.[period]?.[key]===secondRates?.[period]?.[key]))
      && (['moneyScale','creditDecimals','creditRounding'] as const).every(key=>first.precision?.[key]===second.precision?.[key])
      && (['prompt_tokens','prompt_cache_hit_tokens','prompt_cache_miss_tokens','completion_tokens','total_tokens'] as const).every(key=>first.actualUsage?.[key]===second.actualUsage?.[key]);
  }
  return (['outputCount','outputDurationSeconds','totalOutputSeconds','inputDurationSeconds','totalInputSeconds','priceType','source','revision'] as const).every(key=>first[key]===second[key])&&JSON.stringify(first.lines)===JSON.stringify(second.lines);
}
export const creativeQuoteNeedsConfirmation=(quote:CreativeQuote,accepted?:CreativeQuote)=>(quote.requiresConfirmation===true||!!quote.pricing&&quote.reason!=='query_only'||quote.chargeable&&quote.credits>0)&&(!accepted||!validCreativeQuote(accepted)||accepted.fingerprint!==quote.fingerprint||accepted.credits!==quote.credits||!sameCreativePricing(accepted.pricing,quote.pricing)||quote.chargeable&&!quote.sufficientBalance);
export function creativeQuoteLabel(quote:CreativeQuote,mock=false){
  if(!validCreativeQuote(quote))return '积分费用尚未确认';
  if(mock)return '报价不可用：正式环境禁止模拟任务';
  if(quote.pricing?.kind==='text'){
    if(quote.pricing.policyVersion==='ecommerce-text-retail-v1'){
      const pricing=quote.pricing,price=(pricing.inputMode==='prepared-media'?'素材分析':'文本')+(pricing.estimated?'售价预算 ':'实际售价 ')+formatCreativeRmb(pricing.totalRmb,5);
      if(quote.reason==='already_reserved')return price+' · 已预占，不重复扣除';
      if(quote.reason==='already_paid')return price+' · 已结算，不重复扣除';
      return price+' · 最高预占 '+formatCreativeRmb(pricing.reservedRmb,5)+' · 按实际 Token 用量结算';
    }
    if(quote.pricing.retailRatesPerMillionTokens)return (quote.pricing.outputModality==='audio'?'音频':'文本')+(quote.pricing.estimated?'用量预算 ':'实际费用 ')+formatCreativeRmb(quote.pricing.totalRmb,9)+' · 按实际用量结算';
    const pricing=quote.pricing,verified=!pricing.estimated&&!!pricing.actualUsage&&!!pricing.actualRatePeriod;
    const subject=pricing.inputMode==='prepared-media'?'素材分析':'文本';
    const price=subject+(pricing.estimated?'上游原价预算 ':verified?'上游原价 ':'费用待核对 ')+formatCreativeRmb(pricing.totalRmb,9);
    if(quote.reason==='already_reserved')return price+' · 已预占，不重复扣除';
    if(quote.reason==='already_paid')return price+' · 已结算，不重复扣除';
    return price+' · 最高预占 '+formatCreativeRmb(pricing.reservedRmb,9)+(quote.enabled&&quote.chargeable?' · 预占 '+quote.credits.toFixed(2)+' 积分':'')+' · 按实际 tokens 结算，零加价';
  }
  if(quote.pricing){
    const price=(quote.pricing.estimated?'预估售价 ':'售价 ')+formatCreativeRmb(quote.pricing.totalRmb),reserve=quote.pricing.reservedRmb!==quote.pricing.totalRmb?' · 最高预占 '+formatCreativeRmb(quote.pricing.reservedRmb):'';
    if(quote.reason==='already_reserved')return price+' · 已预占，不重复扣除';
    if(quote.reason==='already_paid')return price+' · 已结算，不重复扣除';
    return price+reserve+(quote.enabled&&quote.chargeable?' · 预占 '+quote.credits.toFixed(2)+' 积分':'');
  }
  if(!quote.enabled)return '未启用积分任务计费';
  if(quote.reason==='already_reserved')return '已预占本任务积分，不重复扣除';
  if(quote.reason==='already_paid')return '本任务已结算，不重复扣除';
  return quote.chargeable?`预估 ${quote.credits.toFixed(2)} 积分 · 提交时预占`:'本次 0 积分，不扣除';
}
