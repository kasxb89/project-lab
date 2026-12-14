import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { HttpError } from './validation.mjs';
const book=JSON.parse(readFileSync(new URL('./retail-price-book.json',import.meta.url),'utf8'));
export const RETAIL_POLICY_VERSION=book.version;
const rowsByModel=Map.groupBy(book.rows,row=>row.modelId);
const idOf=id=>id?.replace(/^ycapi-/,'');
const canonical=value=>Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)));
const offerId=row=>createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.entries(row.params).filter(([key])=>key!=='prompt')))).digest('hex').slice(0,16);
export function retailRows(modelId){return structuredClone(rowsByModel.get(idOf(modelId))||[]);}
export function retailMediaOfferById(quoteId,modelId){
  const row=rowsByModel.get(idOf(modelId))?.find(row=>row.quoteId===quoteId&&['image','video'].includes(row.category));
  if(!row)throw new HttpError(503,'上架规格与报价记录不一致','RETAIL_PRICE_CHANGED');
  return structuredClone(row);
}
export function retailMediaPrice(modelId,settings){
  const rows=rowsByModel.get(idOf(modelId));
  const row=rows?.find(row=>['image','video'].includes(row.category)&&offerId(row)===settings.providerParams?.retail_spec);
  if(!row)throw new HttpError(400,'此模型或参数组合尚未上架','RETAIL_PARAMETERS_UNAVAILABLE');
  return structuredClone(row);
}
export function retailTokenPrice(modelId){
  const rows=rowsByModel.get(idOf(modelId)),input=rows?.find(row=>row.direction==='input'),output=rows?.find(row=>row.direction==='output');
  if(!input||!output||input.laneId!==output.laneId)throw new HttpError(400,'此文字或音频模型尚未上架','RETAIL_MODEL_UNAVAILABLE');
  if([input,output].some(row=>![row.procurementCny,row.retailCny,row.officialCny].every(Number.isFinite)||row.procurementCny<0||!(row.procurementCny<row.retailCny&&row.retailCny<row.officialCny)||row.category==='audio'&&row.procurementCny===0))throw new HttpError(503,'文字或音频价目表未通过优惠核验','RETAIL_PRICE_CHANGED');
  return {modelId:idOf(modelId),category:input.category,laneId:input.laneId,input:input.retailCny,output:output.retailCny,costInput:input.procurementCny,costOutput:output.procurementCny,officialInput:input.officialCny,officialOutput:output.officialCny,source:input.source,version:book.version};
}
const verifiedTokenClients=new WeakMap();
export async function verifyRetailTokenChannel(modelId,client){
  const rate=retailTokenPrice(modelId),cached=verifiedTokenClients.get(client)?.get(rate.modelId);
  if(cached&&Date.now()-cached<15000)return rate;
  const [estimate,pricing]=await Promise.all([client.estimate({model:rate.modelId,params:{},pinnedLaneId:rate.laneId}),client.currentRates({model:rate.modelId})]);
  const vendor=rate.laneId.split('@')[1].split(':')[0];
  const same=(a,b)=>Number.isFinite(a)&&Math.abs(a-b)<=Math.max(1e-12,Math.abs(b)*1e-9);
  if(estimate.laneId!==rate.laneId||estimate.billingMode!=='token_metered'||estimate.requiresConfirmation||!same(estimate.effectiveTotalRmb,(rate.costInput+rate.costOutput)*10/1e6)||!pricing.channel_groups?.some(row=>row.is_active&&row.vendor===vendor&&same(row.user_price_per_million_input_rmb,rate.costInput)&&same(row.user_price_per_million_output_rmb,rate.costOutput)))throw new HttpError(503,'固定渠道费率已变化，当前型号暂停售卖，请刷新价目表','RETAIL_PRICE_CHANGED');
  if(!verifiedTokenClients.has(client))verifiedTokenClients.set(client,new Map());verifiedTokenClients.get(client).set(rate.modelId,Date.now());
  return rate;
}
export function assertRetailMediaQuote(row,quote){
  const cost=quote.effectiveTotalRmb;
  if(quote.laneId!==row.laneId||quote.billingMode!=='fixed_amount'||quote.requiresConfirmation||!Number.isFinite(cost)||cost<0||cost>row.procurementTotalCny+0.000001||!(row.retailTotalCny<row.officialTotalCny))throw new HttpError(503,'当前固定渠道成本或规格已变化，暂停售卖此规格，请刷新报价','RETAIL_PRICE_CHANGED');
}
export function retailPriceBook(){return structuredClone(book);}
