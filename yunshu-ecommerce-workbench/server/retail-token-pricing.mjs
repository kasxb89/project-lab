import {createHash} from 'node:crypto';
import {HttpError} from './validation.mjs';
import {retailTokenPrice,RETAIL_POLICY_VERSION} from './retail-policy.mjs';
const SCALE=1_000_000_000_000n;
const ordered=value=>Array.isArray(value)?value.map(ordered):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered(value[key])])):value;
const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(ordered(value))).digest('hex');
const fail=message=>{throw new HttpError(503,message,'TEXT_PRICE_UNAVAILABLE');};
const integer=(value,max)=>Number.isSafeInteger(value)&&value>=0&&value<=max;
const amount=(tokens,rate)=>BigInt(tokens)*BigInt(Math.round(rate*1e6));
const units=(picos,credits)=>Number((picos*BigInt(credits*100)+SCALE-1n)/SCALE);
export const RETAIL_TOKEN_POLICY=RETAIL_POLICY_VERSION+'-tokens';
export function createRetailAudioPriceSnapshot({modelId,baseUrl,requestBody,procurementReserveRmb,creditsPerCny=1000,nowMs=Date.now()}={}){
  const rate=retailTokenPrice(modelId);let body;try{body=JSON.parse(requestBody);}catch{fail('音频冻结请求无效');}
  if(rate.category!=='audio'||baseUrl!=='https://ycapi.token6688.com'||body.model_id!==rate.modelId||body.lane_id!==rate.laneId||body.modality!=='audio'||body.operation!=='speech'||typeof body.params?.input!=='string'||!body.params.input.trim()||body.params.input.length>2000||!Number.isFinite(procurementReserveRmb)||procurementReserveRmb<0||procurementReserveRmb>1000||!integer(creditsPerCny,1e6)||!creditsPerCny)fail('音频请求与已上架渠道、输入或预算不一致');
  const identity={version:1,policyVersion:RETAIL_TOKEN_POLICY,kind:'text',outputModality:'audio',currency:'CNY',billingMode:'token_metered',modelId:rate.modelId,baseUrl,endpoint:baseUrl+'/api/v1/model-runtime/invoke',laneId:rate.laneId,requestHash:hash(requestBody),requestBytes:Buffer.byteLength(requestBody),maxInputTokens:32000,maxOutputTokens:1_000_000,creditsPerCny,procurementReserveRmb,ratesPerMillionTokens:{cacheMiss:rate.input,cacheHit:0,output:rate.output},costRates:{input:rate.costInput,output:rate.costOutput},officialRates:{input:rate.officialInput,output:rate.officialOutput},priceSource:rate.source,reservationBasis:'pinned_upstream_audio_estimate_with_bounded_reserve',precision:{moneyScale:1e12,creditDecimals:2,creditRounding:'ceil-with-official-ceiling'}};
  return priced(identity,nowMs);
}
export function createRetailTextPriceSnapshot({modelId,baseUrl,requestBody,creditsPerCny=1000,nowMs=Date.now()}={}){
  const rate=retailTokenPrice(modelId);
  let base,body;try{base=new URL(baseUrl);body=JSON.parse(requestBody);}catch{fail('文字模型请求或接口无效');}
  if(base.protocol!=='https:'||base.hostname!=='ycapi.token6688.com'||base.pathname.replace(/\/$/,'')!=='/v1'||base.username||base.password||base.search||base.hash||rate.category!=='chat'||body.model!==rate.modelId||body.lane_id!==rate.laneId)fail('文字请求未固定已核验的低价渠道');
  const allowed=new Set(['model','messages','max_tokens','max_completion_tokens','stream','stream_options','response_format','temperature','top_p','reasoning_effort','lane_id']);
  if(Object.keys(body).some(key=>!allowed.has(key))||!Array.isArray(body.messages)||!body.messages.length||body.messages.some(message=>!['system','user','assistant'].includes(message.role)||typeof message.content!=='string'&&(!Array.isArray(message.content)||message.content.some(part=>part.type!=='text'||typeof part.text!=='string'))))fail('此上架文字价格仅支持纯文本、无工具调用');
  const requestBytes=Buffer.byteLength(requestBody),maxInputTokens=requestBytes+4096,maxOutputTokens=body.max_completion_tokens??body.max_tokens;
  if(maxInputTokens>32000||!integer(maxOutputTokens,8192)||!maxOutputTokens||!integer(creditsPerCny,1e6)||!creditsPerCny)fail('文字输入须在32K保守预算内，输出上限为8192 Token');
  const identity={version:1,policyVersion:RETAIL_TOKEN_POLICY,kind:'text',currency:'CNY',billingMode:'token_metered',modelId:rate.modelId,baseUrl:base.href.replace(/\/$/,''),endpoint:base.href.replace(/\/$/,'')+'/chat/completions',laneId:rate.laneId,requestHash:hash(requestBody),requestBytes,maxInputTokens,maxOutputTokens,creditsPerCny,ratesPerMillionTokens:{cacheMiss:rate.input,cacheHit:0,output:rate.output},costRates:{input:rate.costInput,output:rate.costOutput},officialRates:{input:rate.officialInput,output:rate.officialOutput},priceSource:rate.source,reservationBasis:'serialized_utf8_bytes_plus_4096_framing',precision:{moneyScale:1e12,creditDecimals:2,creditRounding:'ceil-with-official-ceiling'}};
  return priced(identity,nowMs);
}
function priced(identity,createdAtMs){
  const audio=identity.outputModality==='audio';
  const cost=audio?BigInt(Math.ceil(identity.procurementReserveRmb*1e12)):amount(identity.maxInputTokens,identity.costRates.input)+amount(identity.maxOutputTokens,identity.costRates.output);
  const retail=audio?BigInt(Math.ceil(Number(cost)*Math.max(identity.ratesPerMillionTokens.cacheMiss/identity.costRates.input,identity.ratesPerMillionTokens.output/identity.costRates.output))):amount(identity.maxInputTokens,identity.ratesPerMillionTokens.cacheMiss)+amount(identity.maxOutputTokens,identity.ratesPerMillionTokens.output);
  const reservedCreditUnits=units(retail,identity.creditsPerCny);
  return {...identity,costRmb:Number(cost)/1e12,reserveCostRmb:Number(cost)/1e12,totalRmb:Number(retail)/1e12,reservedRmb:reservedCreditUnits/(identity.creditsPerCny*100),markupRmb:Number(retail-cost)/1e12,estimated:true,estimatedCreditUnits:reservedCreditUnits,totalCreditUnits:reservedCreditUnits,reservedCreditUnits,fingerprint:hash(identity),createdAtMs};
}
export function validateRetailTextPriceSnapshot(snapshot){
  const audio=snapshot?.outputModality==='audio';
  if(snapshot?.policyVersion!==RETAIL_TOKEN_POLICY||!integer(snapshot.maxInputTokens,32000)||(!audio&&snapshot.maxInputTokens!==snapshot.requestBytes+4096)||!integer(snapshot.maxOutputTokens,audio?1_000_000:8192)||!snapshot.maxOutputTokens||!integer(snapshot.creditsPerCny,1e6)||!snapshot.creditsPerCny||!(audio?snapshot.baseUrl==='https://ycapi.token6688.com'&&Number.isFinite(snapshot.procurementReserveRmb)&&snapshot.procurementReserveRmb>=0&&snapshot.procurementReserveRmb<=1000:/^https:\/\/ycapi\.token6688\.com\/v1$/.test(snapshot.baseUrl))||!/^[a-f0-9]{64}$/.test(snapshot.requestHash||''))fail('文字或音频价格快照无效');
  const keys=['version','policyVersion','kind','currency','billingMode','modelId','baseUrl','endpoint','laneId','requestHash','requestBytes','maxInputTokens','maxOutputTokens','creditsPerCny','ratesPerMillionTokens','costRates','officialRates','priceSource','reservationBasis','precision'];
  if(audio){keys.splice(4,0,'outputModality');keys.splice(keys.indexOf('ratesPerMillionTokens'),0,'procurementReserveRmb');}
  const identity=Object.fromEntries(keys.map(key=>[key,snapshot[key]]));
  for(const group of ['costRates','officialRates','ratesPerMillionTokens'])for(const rate of Object.values(identity[group]||{}))if(!Number.isFinite(rate)||rate<0||rate>10000)fail('文字费率无效');
  const expected=priced(identity,snapshot.createdAtMs);
  if(Object.keys(expected).some(key=>JSON.stringify(expected[key])!==JSON.stringify(snapshot[key])))fail('文字价格快照指纹不一致');
  return structuredClone(expected);
}
export function publicRetailTextPricing(snapshot){
  const s=validateRetailTextPriceSnapshot(snapshot);
  const {laneId,costRates,officialRates,fingerprint,costRmb,reserveCostRmb,procurementReserveRmb,markupRmb,ratesPerMillionTokens,...rest}=s;
  return {...rest,retailRatesPerMillionTokens:{input:ratesPerMillionTokens.cacheMiss,output:ratesPerMillionTokens.output},credits:s.estimatedCreditUnits/100,reservedCredits:s.reservedCreditUnits/100};
}
export function settleRetailTextPrice(snapshot,evidence){
  let s;try{s=validateRetailTextPriceSnapshot(snapshot);}catch{return undefined;}
  if(s.outputModality==='audio'){
    if(evidence?.requestedModel!==s.modelId||evidence.requestHash!==s.requestHash||evidence.statusFinal!==true||!Number.isFinite(evidence.actualCostRmb)||evidence.actualCostRmb<0||evidence.actualCostRmb>s.reserveCostRmb)return undefined;
    const cost=evidence.actualCostRmb,usage=evidence.usage;
    const validUsage=usage&&integer(usage.prompt_tokens,s.maxInputTokens)&&integer(usage.completion_tokens,s.maxOutputTokens)&&usage.total_tokens===usage.prompt_tokens+usage.completion_tokens;
    const retail=validUsage?Number(amount(usage.prompt_tokens,s.ratesPerMillionTokens.cacheMiss)+amount(usage.completion_tokens,s.ratesPerMillionTokens.output))/1e12:cost*Math.min(s.ratesPerMillionTokens.cacheMiss/s.costRates.input,s.ratesPerMillionTokens.output/s.costRates.output);
    const official=validUsage?Number(amount(usage.prompt_tokens,s.officialRates.input)+amount(usage.completion_tokens,s.officialRates.output))/1e12:cost*Math.min(s.officialRates.input/s.costRates.input,s.officialRates.output/s.costRates.output);
    const charge=Math.min(units(BigInt(Math.ceil(retail*1e12)),s.creditsPerCny),Math.max(0,units(BigInt(Math.ceil(official*1e12)),s.creditsPerCny)-1));
    if(charge>s.reservedCreditUnits)return undefined;
    const totalRmb=charge/(s.creditsPerCny*100);
    return {units:charge,actualCostRmb:cost,markupRmb:totalRmb-cost,pricing:{...publicRetailTextPricing(s),totalRmb,credits:charge/100,estimated:false,...(validUsage?{actualUsage:{...usage,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:usage.prompt_tokens}}:{settlementBasis:'verified_cny_cost_at_lower_rate_ratio'})}};
  }
  const usage=evidence?.usage;
  if(evidence?.requestedModel!==s.modelId||evidence.requestHash!==s.requestHash||!usage||!integer(usage.prompt_tokens,s.maxInputTokens)||!integer(usage.completion_tokens,s.maxOutputTokens)||usage.total_tokens!==usage.prompt_tokens+usage.completion_tokens)return undefined;
  const cacheKnown=usage.prompt_cache_hit_tokens!==undefined||usage.prompt_cache_miss_tokens!==undefined;
  const cached=usage.prompt_cache_hit_tokens??(cacheKnown?usage.prompt_tokens-usage.prompt_cache_miss_tokens:0);
  if(!integer(cached,usage.prompt_tokens)||usage.prompt_cache_miss_tokens!==undefined&&usage.prompt_cache_miss_tokens!==usage.prompt_tokens-cached)return undefined;
  // Only noncached input is listed. Unpriced cache hits are never charged.
  const input=cacheKnown?usage.prompt_tokens-cached:0,output=usage.completion_tokens;
  const retail=amount(input,s.ratesPerMillionTokens.cacheMiss)+amount(output,s.ratesPerMillionTokens.output);
  const official=amount(input,s.officialRates.input)+amount(output,s.officialRates.output);
  const ceiling=official?Math.max(0,units(official,s.creditsPerCny)-1):0;
  const charge=Math.min(units(retail,s.creditsPerCny),ceiling);
  if(charge>s.reservedCreditUnits)return undefined;
  const cost=amount(usage.prompt_tokens,s.costRates.input)+amount(output,s.costRates.output),actualCostRmb=Number(cost)/1e12;
  const totalRmb=charge/(s.creditsPerCny*100);
  return {units:charge,actualCostRmb,procurementCostEstimated:true,markupRmb:totalRmb-actualCostRmb,pricing:{...publicRetailTextPricing(s),totalRmb,credits:charge/100,estimated:false,actualUsage:{...usage,...(cacheKnown?{prompt_cache_hit_tokens:cached,prompt_cache_miss_tokens:input}:{})},unpricedCachedInputTokens:cacheKnown?cached:0,...(!cacheKnown?{unpricedInputTokens:usage.prompt_tokens}:{})}};
}
