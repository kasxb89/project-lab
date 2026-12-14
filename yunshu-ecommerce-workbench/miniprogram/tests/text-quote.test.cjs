const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use miniprogram/scripts/check.mjs');
const creation=require(path.join(build,'lib/creation.js')),director=require(path.join(build,'lib/director.js')),canvas=require(path.join(build,'lib/canvas.js')),agent=require(path.join(build,'lib/agent.js'));
const workbench=require(path.join(build,'lib/workbench.js'));
const pricing=()=>({kind:'text',currency:'CNY',modelId:'deepseek-flash',totalRmb:.00000004,reservedRmb:.015,estimated:true,policyVersion:'deepseek-cny-at-cost-v1',markupRmb:0,creditsPerCny:1000,precision:{moneyScale:1e9,creditDecimals:2,creditRounding:'ceil'},ratesPerMillionTokens:{peak:{cacheHit:.04,cacheMiss:2,output:8},offPeak:{cacheHit:.02,cacheMiss:1,output:4}}});
const quote=extra=>({enabled:true,chargeable:true,credits:15,availableCredits:2000,sufficientBalance:true,fingerprint:'a'.repeat(64),components:[],tool:'director',pricing:pricing(),...extra});
const pending=value=>({stepId:'step',title:'工具',tool:'image',modelName:'模型',settings:{},count:1,quoteFingerprint:value.fingerprint,quote:value});
const renderers=[creation.textQuotePrice,director.directorQuoteText,canvas.canvasPrice,value=>agent.pendingToolText(pending(value))];

test('公共文本报价不需要图片outputCount，四个共享展示入口按原价与独立预占积分展示',()=>{
 const value=quote();assert.equal(value.pricing.outputCount,undefined);assert.equal(creation.validQuote(value),true);
 for(const render of renderers){const text=render(value);assert.match(text,/文本上游原价预算.*¥0\.00000004/);assert.match(text,/最高预占 ¥0\.015/);assert.match(text,/15\.00 积分/);assert.match(text,/1元=1000积分/);assert.match(text,/零加价/);assert.match(text,/按实际 tokens 结算/);assert.match(text,/0\.01向上取整（保留两位）/);assert.match(text,/预占按高峰上界/);assert.match(text,/待核对/);assert.doesNotMatch(text,/图片|视频加价|NaN|已按实际/);}
});

test('缓存命中、未命中和输出费率只使用公开字段，缺省不补0也不猜时段',()=>{
 const text=creation.textQuotePrice(quote());for(const amount of ['¥0.04','¥2.00','¥8.00','¥0.02','¥1.00','¥4.00'])assert(text.includes(amount));assert.match(text,/缓存|命中/);assert.match(text,/百万 tokens/);
 const bare={kind:'text',currency:'CNY',totalRmb:.01,reservedRmb:.03,estimated:true,policyVersion:'text-policy'};assert.equal(creation.validQuote(quote({pricing:bare})),true);const noRates=creation.textQuotePrice(quote({pricing:bare}));assert.doesNotMatch(noRates,/1元=|费率|¥0\.00/);assert.match(noRates,/待核对/);
});

test('只有完整usage与适用时段才能声明实际结算，缺失证据仍待核对',()=>{
 const value=quote({pricing:{...pricing(),estimated:false}});assert.equal(creation.validQuote(value),true);for(const render of renderers){assert.match(render(value),/待核对/);assert.doesNotMatch(render(value),/已按实际/);}
 value.pricing.actualUsage={prompt_tokens:100,prompt_cache_hit_tokens:40,prompt_cache_miss_tokens:60,completion_tokens:10,total_tokens:110};value.pricing.actualRatePeriod='offPeak';
 assert.equal(creation.validQuote(value),true);for(const render of renderers){const text=render(value);assert.match(text,/已按实际 tokens 结算（空闲）/);assert.match(text,/命中 40、未命中 60、输出 10 tokens/);}
});

test('非零加价、损坏费率、错比例、不完整或不一致usage一律不能显示已核实',()=>{
 for(const patch of [{markupRmb:1},{creditsPerCny:100},{totalRmb:NaN},{ratesPerMillionTokens:{peak:{cacheHit:.04}}},{precision:{moneyScale:1e9,creditDecimals:3,creditRounding:'ceil'}},{actualRatePeriod:'unknown'},{actualUsage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}},{actualUsage:{prompt_tokens:2,prompt_cache_hit_tokens:2,prompt_cache_miss_tokens:1,completion_tokens:1,total_tokens:3}}]){
  const value=quote({pricing:{...pricing(),...patch}});assert.equal(creation.validQuote(value),false,JSON.stringify(patch));for(const render of renderers)assert.throws(()=>render(value),/报价|售价|确认/);
 }
});

test('钱包关闭不显示假0积分，图视频旧文案和不足余额拦截保留',()=>{
 const disabled=quote({enabled:false,chargeable:false,credits:0});for(const render of renderers){const text=render(disabled);assert.match(text,/上游原价/);assert.doesNotMatch(text,/0\.00 积分|免费/);}
 const media=quote({pricing:{currency:'CNY',totalRmb:.2,reservedRmb:.5,estimated:true}});assert.equal(creation.validQuote(media),true);assert.match(canvas.canvasPrice(media),/预计 ¥0\.2，最高预占 ¥0\.5/);assert.doesNotMatch(canvas.canvasPrice(media),/文本|零加价/);assert.equal(director.directorQuoteText(media),'本次预计 15 积分。');
 for(const render of [director.directorQuoteText,canvas.canvasPrice])assert.throws(()=>render(quote({sufficientBalance:false})),/不足/);
});

test('素材分析三个公共预算字段成组校验，只展示输入图片而不冒充生成数量',()=>{
 const media={...pricing(),inputMode:'prepared-media',imageCount:2,imageInputTokenUpperBound:2048,maxInputTokens:7000};
 const value=quote({pricing:media});assert.equal(creation.validQuote(value),true);
 for(const render of renderers){const text=render(value);assert.match(text,/素材分析上游原价预算/);assert.match(text,/输入图片2张/);assert.match(text,/图片输入token上界2048/);assert.match(text,/零加价/);assert.doesNotMatch(text,/输出数量|图片加价|生成2张/);}
 for(const patch of [{inputMode:'raw-media'},{inputMode:undefined},{imageCount:undefined},{imageInputTokenUpperBound:undefined},{imageCount:1.5},{imageCount:601,imageInputTokenUpperBound:615424},{imageCount:-1},{imageInputTokenUpperBound:2049}]){
  const invalid=quote({pricing:{...media,...patch}});assert.equal(creation.validQuote(invalid),false,JSON.stringify(patch));for(const render of renderers)assert.throws(()=>render(invalid),/报价|确认/);
 }
 assert.equal(creation.validQuote(quote({pricing:{...media,imageCount:0,imageInputTokenUpperBound:0}})),true);
});

test('工作台分析复合报价沿用原价素材预算、余额拦截与真实模拟模式',()=>{
 const value={...quote(),mode:'live',confirmationFingerprint:'b'.repeat(64),pricing:{...pricing(),inputMode:'prepared-media',imageCount:6,imageInputTokenUpperBound:6144}};
 const text=workbench.workQuoteText(value);assert.match(text,/素材分析上游原价预算/);assert.match(text,/输入图片6张/);assert.match(text,/零加价/);assert.match(text,/15\.00 积分/);
 assert.throws(()=>workbench.workQuoteText({...value,sufficientBalance:false}),/不足/);
 assert.throws(()=>workbench.workQuoteText({...value,pricing:{...value.pricing,imageCount:undefined}}),/报价|确认/);
 assert.match(workbench.workQuoteText({...value,mode:'mock'}),/模拟流程/);
 assert.doesNotMatch(workbench.workQuoteText({...value,enabled:false,chargeable:false,credits:0}),/0\.00 积分|免费/);
});
