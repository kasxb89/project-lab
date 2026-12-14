import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { creativeQuoteLabel, creativeQuoteNeedsConfirmation, formatCreativeRmb, sameCreativePricing, validCreativePricing, validCreativeQuote } from '../src/account-api.ts';
import { createTextPriceSnapshot, publicTextPricing, settleTextPrice } from './text-pricing.mjs';
import { createEcommerceTextPriceSnapshot, publicEcommerceTextPricing, settleEcommerceTextPrice } from './ecommerce-text-pricing.mjs';

const now = Date.parse('2026-10-27T02:00:00Z');
const requestBody = JSON.stringify({ model:'deepseek-flash', messages:[{role:'user',content:'受控报价界面测试'}], max_tokens:64, stream:false, thinking:{type:'disabled'} });
const snapshot = createTextPriceSnapshot({modelId:'deepseek-flash',baseUrl:'https://api.deepseek.com',requestBody,nowMs:now});
const pricing = () => publicTextPricing(snapshot);
const quote = (changes={}) => ({enabled:true,chargeable:true,credits:pricing().reservedCredits,availableCredits:1000,sufficientBalance:true,components:[],tool:'chat',modelId:'deepseek-flash',fingerprint:'a'.repeat(64),requiresConfirmation:true,pricing:pricing(),...changes});
const source = await readFile(new URL('../src/CreativeQuoteDetails.tsx',import.meta.url),'utf8');
const ast = ts.createSourceFile('CreativeQuoteDetails.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const code = ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText;
const componentExports={};
new Function('React','require','exports',code)(React,id=>{
  if(id==='./account-api')return {formatCreativeRmb,validCreativePricing,validCreativeQuote};
  if(id==='react')return React;
  if(/^\.\/[\w-]+\.css$/.test(id))return {};
  throw new Error('Unexpected quote component dependency: '+id);
},componentExports);
const Details=componentExports.default;
const html = value => renderToStaticMarkup(React.createElement(Details,{quote:value}));
// Compare user-visible values independently of the nested, smaller unit span.
// Keep the original HTML for privacy/invalid-markup assertions below.
const visibleText=markup=>markup.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();

test('真实公共文本报价无outputCount仍可确认，金额和积分预占各用服务端值',()=>{
  const value=quote({credits:15,pricing:{...pricing(),costRmb:0.00000004,totalRmb:0.00000004,reserveCostRmb:0.015,reservedRmb:0.015,credits:0.01,reservedCredits:15}});
  assert.equal(value.pricing.outputCount,undefined);assert.equal(validCreativeQuote(value),true);
  assert.equal(creativeQuoteNeedsConfirmation(value),true);assert.equal(creativeQuoteNeedsConfirmation(value,structuredClone(value)),false);
  const rendered=html(value);assert.match(rendered,/文本上游原价/);assert.match(rendered,/¥0\.00000004/);assert.match(rendered,/最高预占金额/);assert.match(rendered,/¥0\.015/);assert.match(visibleText(rendered),/15\.00 积分/);
  assert.match(rendered,/不加价|零加价/);assert.match(rendered,/1 元 = 1000 积分/);assert.match(rendered,/按实际.*tokens.*结算/);assert.match(rendered,/待核对/);
  assert.match(rendered,/0\.01 向上取整（保留两位）/);assert.match(rendered,/预占按高峰上界，不代表实际费用/);
  assert.doesNotMatch(rendered,/输出数量|图片|视频|\d+ 张|\d+ 段|NaN|已按实际.*结算/);
  assert.match(creativeQuoteLabel(value),/文本上游原价.*¥0\.00000004.*最高预占.*¥0\.015.*15\.00 积分/);
});

test('文本显示公开缓存命中、未命中、输出两档费率，不推算或捏造当前峰谷',()=>{
  const rendered=html(quote());
  assert.match(rendered,/缓存命中/);assert.match(rendered,/缓存未命中/);assert.match(rendered,/输出/);assert.match(rendered,/百万 tokens/);
  for(const amount of ['¥0.02','¥0.04','¥1.00','¥2.00','¥4.00','¥8.00'])assert(rendered.includes(amount),amount);
  assert.match(rendered,/高峰/);assert.match(rendered,/空闲/);assert.match(rendered,/峰谷.*待核对/);
  const minimal={kind:'text',currency:'CNY',totalRmb:0.002,reservedRmb:0.02,estimated:true,policyVersion:'text-public-minimal'};
  assert.equal(validCreativePricing(minimal),true);const withoutRates=html(quote({pricing:minimal}));assert.doesNotMatch(withoutRates,/¥0\.04|1 元 =|缓存命中/);assert.match(withoutRates,/待核对/);
});

test('只有完整实际usage和适用时段才展示已核实，reasoning不重复加计',()=>{
  const settled=settleTextPrice(snapshot,{requestedModel:'deepseek-flash',modelId:'deepseek-flash',requestHash:snapshot.requestHash,startedAtMs:now+1,finishedAtMs:now+1000,usage:{prompt_tokens:100,prompt_cache_hit_tokens:40,prompt_cache_miss_tokens:60,completion_tokens:10,total_tokens:110}});
  assert(settled);assert.equal(validCreativePricing(settled.pricing),true);
  const rendered=html(quote({pricing:settled.pricing}));assert.match(rendered,/已按实际.*tokens.*结算/);assert.match(rendered,/40/);assert.match(rendered,/60/);assert.match(rendered,/10/);assert.match(rendered,/高峰/);
  const unverified={...settled.pricing};delete unverified.actualUsage;delete unverified.actualRatePeriod;
  assert.equal(validCreativePricing(unverified),true);assert.match(html(quote({pricing:unverified})),/待核对/);assert.doesNotMatch(html(quote({pricing:unverified})),/已按实际.*结算/);
});

test('文本坏金额、非零加价、错比例、坏费率或不完整usage不能进入确认',()=>{
  for(const patch of [{totalRmb:NaN},{reservedRmb:-1},{markupRmb:0.1},{creditsPerCny:100},{ratesPerMillionTokens:{peak:{cacheHit:0.04}}},{precision:{moneyScale:1e9,creditDecimals:3,creditRounding:'ceil'}},{actualRatePeriod:'unknown'},{actualUsage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}},{actualUsage:{prompt_tokens:5,prompt_cache_hit_tokens:3,prompt_cache_miss_tokens:3,completion_tokens:1,total_tokens:6}}]){
    const value=quote({pricing:{...pricing(),...patch}});assert.equal(validCreativeQuote(value),false,JSON.stringify(patch));assert.equal(creativeQuoteLabel(value),'积分费用尚未确认');
  }
  const invalid=html(quote({pricing:{...pricing(),markupRmb:1}}));assert.match(invalid,/费用尚未确认/);assert.doesNotMatch(invalid,/已按实际|¥1\.00/);
});

test('文本确认比较实际费率、预算、精度和类型，字段顺序及展示来源不造成确认循环',()=>{
  const value=quote(),reordered=Object.fromEntries(Object.entries(value.pricing).reverse());
  reordered.ratesPerMillionTokens={peak:{output:8,cacheMiss:2,cacheHit:.04},offPeak:{output:4,cacheMiss:1,cacheHit:.02}};reordered.priceSource='https://docs.example.test/new-display-link';reordered.checkedAt='transport-clock';
  assert.equal(sameCreativePricing(value.pricing,reordered),true);assert.equal(creativeQuoteNeedsConfirmation(quote({pricing:reordered}),value),false);
  for(const patch of [{maxOutputTokens:value.pricing.maxOutputTokens+1},{ratesPerMillionTokens:{...value.pricing.ratesPerMillionTokens,peak:{cacheHit:.04,cacheMiss:2,output:9}}},{policyVersion:'new-policy'},{calendarVersion:'new-calendar'}])assert.equal(creativeQuoteNeedsConfirmation(quote({pricing:{...pricing(),...patch}}),value),true);
  assert.equal(sameCreativePricing(value.pricing,{currency:'CNY',totalRmb:value.pricing.totalRmb,reservedRmb:value.pricing.reservedRmb,estimated:true,outputCount:1,policyVersion:value.pricing.policyVersion}),false);
});

test('文本扣费关闭时保留原价预算和确认要求，不显示零积分或改变图视频展示',()=>{
  const disabled=quote({enabled:false,chargeable:false,credits:0});assert.equal(validCreativeQuote(disabled),true);assert.equal(creativeQuoteNeedsConfirmation(disabled),true);assert.doesNotMatch(html(disabled),/0\.00 积分|免费|输出数量/);assert.match(html(disabled),/原价/);
  const media=quote({pricing:{currency:'CNY',totalRmb:.2,reservedRmb:.5,estimated:true,outputCount:2,outputDurationSeconds:5,totalOutputSeconds:10,policyVersion:'ycapi-cost-plus-v1'}});
  assert.equal(validCreativeQuote(media),true);assert.match(html(media),/输出数量.*2 段.*共 10 秒/);assert.doesNotMatch(html(media),/文本|上游原价/);
});

test('真实素材分析公共报价展示输入图片预算，不能误称出图或在预算变化后沿用旧确认',()=>{
  const requestBody=JSON.stringify({model:'deepseek-flash',messages:[{role:'user',content:[{type:'text',text:'受控商品分析'},...Array.from({length:2},()=>({type:'image_url',image_url:{url:'data:image/png;base64,iVBORw0KGgo='}}))]}],max_tokens:64,stream:false});
  const media=createTextPriceSnapshot({modelId:'deepseek-flash',baseUrl:'https://api.deepseek.com',requestBody,nowMs:now,preparedMedia:{id:'00000000-0000-4000-8000-000000000001',requestHash:createHash('sha256').update(requestBody).digest('hex'),bindingFingerprint:'b'.repeat(64)}});
  const publicPricing=publicTextPricing(media),value=quote({pricing:publicPricing,credits:publicPricing.reservedCredits});
  assert.equal(value.pricing.inputMode,'prepared-media');assert.equal(value.pricing.imageCount,2);assert.equal(value.pricing.imageInputTokenUpperBound,2048);
  assert.equal(value.pricing.preparedMedia,undefined);assert.equal(value.pricing.outputCount,undefined);assert.equal(validCreativeQuote(value),true);
  const rendered=html(value);assert.match(rendered,/素材分析上游原价预算/);assert.match(rendered,/输入图片.*2 张/);assert.match(rendered,/图片输入 token 上界.*2048 tokens/);assert.match(rendered,/零加价|不加价/);assert.doesNotMatch(rendered,/输出数量|图片加价|00000000-0000-4000-8000-000000000001/);
  assert.match(creativeQuoteLabel(value),/素材分析上游原价预算/);
  assert.equal(creativeQuoteNeedsConfirmation(value,structuredClone(value)),false);
  const changed=quote({pricing:{...value.pricing,imageCount:1,imageInputTokenUpperBound:1024}});
  assert.equal(validCreativeQuote(changed),true);assert.equal(sameCreativePricing(value.pricing,changed.pricing),false);assert.equal(creativeQuoteNeedsConfirmation(changed,value),true);
  for(const patch of [{inputMode:'raw-media'},{inputMode:undefined},{imageCount:undefined},{imageInputTokenUpperBound:undefined},{imageCount:1.5},{imageCount:601,imageInputTokenUpperBound:615424},{imageCount:-1},{imageInputTokenUpperBound:2049}])assert.equal(validCreativeQuote(quote({pricing:{...value.pricing,...patch}})),false,JSON.stringify(patch));
  const noImages=quote({pricing:{...value.pricing,imageCount:0,imageInputTokenUpperBound:0}});assert.equal(validCreativeQuote(noImages),true);assert.match(html(noImages),/输入图片.*0 张/);
});

const retailTextModel='deepseek-v4.1-flash';
const retailTextRequest=JSON.stringify({model:retailTextModel,messages:[{role:'user',content:'写一个六秒杯子广告脚本'}],max_tokens:64,stream:false});
const retailTextSnapshot=createEcommerceTextPriceSnapshot({modelId:retailTextModel,baseUrl:'https://maas.qianwenaiapi.com/compatible-mode/v1',requestBody:retailTextRequest,nowMs:now,authoritativeRates:{schema:1,source:'ecommerce-api',priceType:'retail',currency:'CNY',group:'product',revision:'c'.repeat(64),modelId:retailTextModel,quotaUnitsPerCny:100000,ratesPerMillionTokens:{input:1,cacheHit:.02,output:4}}});
const retailTextPricing=()=>publicEcommerceTextPricing(retailTextSnapshot);
const retailTextQuote=(changes={})=>({enabled:true,chargeable:true,credits:retailTextPricing().credits,availableCredits:1000,sufficientBalance:true,components:[],tool:'director',modelId:retailTextModel,fingerprint:'e'.repeat(64),requiresConfirmation:true,pricing:retailTextPricing(),...changes});

test('actual ecommerce text retail DTO confirms CNY/token sale prices without inventing official costs or media output lines',()=>{
 const value=retailTextQuote(),p=value.pricing;
 assert.equal(validCreativePricing(p),true);assert.equal(validCreativeQuote(value),true);
 const rendered=html(value),visible=visibleText(rendered);
 for(const phrase of ['电商-api 统一文本售价','cccccccccccc','非缓存输入售价','缓存命中输入售价','输出售价','实际 Token 用量','¥1.00','¥0.02','¥4.00'])assert(visible.includes(phrase),phrase);
 assert.match(creativeQuoteLabel(value),/文本售价预算/);assert.doesNotMatch(rendered,/上游原价|零加价|峰谷|offPeak|输出数量|成本|采购|signature|requestHash|bindingFingerprint|https:/i);
 assert.equal(creativeQuoteNeedsConfirmation(value,structuredClone(value)),false);
 const changed={...value,pricing:{...p,revision:'d'.repeat(64)}};
 assert.equal(sameCreativePricing(p,changed.pricing),false);assert.equal(creativeQuoteNeedsConfirmation(changed,value),true);
 assert.equal(validCreativeQuote({...value,credits:value.credits+.01}),false,'debit credits must equal the displayed retail CNY budget');
});

test('ecommerce text retail validation rejects mixed provenance, invalid token budgets, unsafe amounts and malformed rate shapes',()=>{
 const p=retailTextPricing();
 for(const patch of [{source:'other-api'},{source:undefined},{priceType:'procurement'},{revision:'not-a-version'},{policyVersion:'future-retail'},{costRmb:0},{markupRmb:0},{priceSource:'unverified-source'},{calendarVersion:'unverified-calendar'},{credits:p.credits+.01},{credits:1e100,reservedCredits:1e100,totalRmb:1e97,reservedRmb:1e97},{maxInputTokens:1000001},{maxOutputTokens:32769},{maxOutputTokens:0},{precision:{...p.precision,creditRounding:'floor'}},{ratesPerMillionTokens:{peak:{cacheMiss:1,cacheHit:.02,output:4},offPeak:{cacheMiss:1,cacheHit:.02,output:4}}},{ratesPerMillionTokens:{cacheMiss:-1,cacheHit:.02,output:4}},{ratesPerMillionTokens:{cacheMiss:1,cacheHit:2,output:4}},{ratesPerMillionTokens:{cacheMiss:1,cacheHit:.02,output:Infinity}},{ratesPerMillionTokens:{cacheMiss:1,cacheHit:.02,output:4,peak:{}}},{lines:[]}]){
  const invalid={...p,...patch};assert.equal(validCreativePricing(invalid),false,JSON.stringify(patch));assert.match(html(retailTextQuote({pricing:invalid})),/费用尚未确认/);
 }
});

test('settled ecommerce retail text usage displays frozen CNY prices and explains standard-input settlement when cache usage was unreported',()=>{
 const evidence={requestedModel:retailTextModel,modelId:retailTextModel,requestHash:retailTextSnapshot.requestHash,startedAtMs:now+1,finishedAtMs:now+2,usage:{prompt_tokens:100,prompt_cache_hit_tokens:40,prompt_cache_miss_tokens:60,completion_tokens:32,total_tokens:132}};
 const settled=settleEcommerceTextPrice(retailTextSnapshot,evidence);assert(settled);
 assert.equal(settled.pricing.totalRmb,.00019);assert.equal(settled.pricing.credits,.19);assert.equal(validCreativePricing(settled.pricing),true);
 const value=retailTextQuote({credits:settled.pricing.credits,pricing:settled.pricing}),rendered=html(value);
 assert.match(creativeQuoteLabel(value),/文本实际售价/);assert.match(rendered,/本次实际售价/);assert.match(rendered,/非缓存输入用量/);assert.match(rendered,/缓存命中输入用量/);assert.doesNotMatch(rendered,/上游原价|峰谷|零加价/);
 const unknown=settleEcommerceTextPrice(retailTextSnapshot,{...evidence,usage:{prompt_tokens:100,completion_tokens:32,total_tokens:132}});assert(unknown);assert.equal(validCreativePricing(unknown.pricing),true);
 assert.match(html(retailTextQuote({credits:unknown.pricing.credits,pricing:unknown.pricing})),/未报告缓存明细.*非缓存输入售价/);
 for(const patch of [{actualUsage:undefined},{cacheSettlementBasis:undefined},{actualUsage:{...settled.pricing.actualUsage,prompt_cache_hit_tokens:41}},{actualUsage:{...settled.pricing.actualUsage,completion_tokens:65,total_tokens:165}},{cacheSettlementBasis:'standard_input_rate'}])assert.equal(validCreativePricing({...settled.pricing,...patch}),false);
});
