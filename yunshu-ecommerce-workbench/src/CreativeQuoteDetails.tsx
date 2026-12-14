import type { ReactNode } from 'react';
import { formatCreativeRmb, validCreativePricing, type CreativeQuote } from './account-api';
import type { QuoteDisplayContext } from './quote-display-context.mjs';
import './creative-quote-details.css';

function QuoteMetric({label,children,unit,primary=false}:{label:string;children:ReactNode;unit?:string;primary?:boolean}){
  return <div className={'cqd-metric'+(primary?' cqd-metric-primary':'')}><p className="cqd-metric-label">{label}</p><p className="cqd-metric-value"><span className="cqd-amount">{children}{unit&&<span className="cqd-unit">{unit}</span>}</span></p></div>;
}
function QuoteRows({children}:{children:ReactNode}){
  return <dl className="cqd-list">{children}</dl>;
}

export default function CreativeQuoteDetails({quote,context,expired=false}:{quote:CreativeQuote;context?:QuoteDisplayContext;expired?:boolean}){
  if(context?.mock)return <section className="creative-quote-details"><p className="cqd-error" role="alert">正式环境禁止模拟报价，请重新读取真实费用。</p></section>;
  const pricing=quote.pricing;
  if(pricing&&!validCreativePricing(pricing))return <section className="creative-quote-details"><p className="cqd-error" role="alert">{pricing.kind==='text'?'文本':'任务'}费用尚未确认，请重新读取报价。</p></section>;
  const receipt=context&&<div className="cqd-quote-context" aria-label="本次报价对应的模型与参数">{context.modelName&&<strong>{context.modelName}</strong>}<p>{context.sourceLabel}</p><p>{context.timeLabel}（北京时间）</p>{context.referenceCount!==undefined&&<p>参考素材：{context.referenceCount} 项</p>}{context.parameters.length>0&&<details className="cqd-disclosure cqd-parameter-details"><summary>查看本次参数（{context.parameters.length} 项）</summary><dl className="cqd-list">{context.parameters.map(item=><div key={item.key}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl></details>}</div>;
  if(expired)return <section className="creative-quote-details" aria-label="任务费用明细">{receipt}<p className="cqd-error" role="status">这份报价已过期，请刷新后核对当前金额。</p></section>;
  const creditSummary=<div className="cqd-summary"><QuoteMetric label="本次最多预占" unit="积分" primary>{quote.credits.toFixed(2)}</QuoteMetric><QuoteMetric label="当前余额" unit="积分">{quote.availableCredits.toFixed(2)}</QuoteMetric></div>;
  if(pricing?.kind==='text'){
    if(pricing.policyVersion==='ecommerce-text-retail-v1'){
      const rates=pricing.ratesPerMillionTokens&&'cacheMiss' in pricing.ratesPerMillionTokens?pricing.ratesPerMillionTokens:undefined,usage=pricing.actualUsage;
      return <section className="creative-quote-details" aria-label="任务费用明细">
        {receipt}
        <div className="cqd-summary"><QuoteMetric label={pricing.estimated?'本次最高预占':'本次实际售价'} primary>{formatCreativeRmb(pricing.estimated?pricing.reservedRmb:pricing.totalRmb,5)}</QuoteMetric>{quote.enabled&&<QuoteMetric label="当前余额">{formatCreativeRmb(quote.availableCredits/1000,5)}</QuoteMetric>}</div>
        <p className="cqd-note">电商-api 统一文本售价 · 版本 {pricing.revision?.slice(0,12)}。{pricing.estimated?'提交时按确认费率预占预算，完成后按实际 Token 用量结算，多余预占退回。':'按任务确认的费率和实际 Token 用量结算。'}{!quote.enabled&&' 当前未启用本站积分扣费。'}</p>
        <QuoteRows>
          {rates&&<><div><dt>非缓存输入售价</dt><dd>{formatCreativeRmb(rates.cacheMiss,9)} / 百万 Token</dd></div><div><dt>缓存命中输入售价</dt><dd>{formatCreativeRmb(rates.cacheHit,9)} / 百万 Token</dd></div><div><dt>输出售价</dt><dd>{formatCreativeRmb(rates.output,9)} / 百万 Token</dd></div></>}
          <div><dt>输入预算上限</dt><dd>{pricing.maxInputTokens} Token</dd></div><div><dt>输出预算上限</dt><dd>{pricing.maxOutputTokens} Token</dd></div>
          {pricing.inputMode==='prepared-media'&&<div><dt>分析图片</dt><dd>{pricing.imageCount} 张</dd></div>}
          {usage&&<><div><dt>非缓存输入用量</dt><dd>{usage.prompt_cache_miss_tokens} Token</dd></div><div><dt>缓存命中输入用量</dt><dd>{usage.prompt_cache_hit_tokens} Token</dd></div><div><dt>输出用量</dt><dd>{usage.completion_tokens} Token</dd></div></>}
        </QuoteRows>
        {pricing.cacheSettlementBasis==='standard_input_rate'&&<p className="cqd-note">上游未报告缓存明细，本次输入按非缓存输入售价结算。</p>}
    <p className="cqd-rules">1 元 = 1000 积分。{quote.enabled&&`本次${pricing.estimated?'最多预占':'结算'} ${pricing.credits!.toFixed(2)} 积分。`}已确认任务使用原价格版本；未提交的失败会退回，结果未知时保留待核对。</p>
      </section>;
    }
    if(pricing.retailRatesPerMillionTokens)return <section className="creative-quote-details" aria-label="任务费用明细">{receipt}{quote.enabled?creditSummary:<div className="cqd-summary"><QuoteMetric label={pricing.estimated?'用量预算':'实际费用'} primary>{formatCreativeRmb(pricing.totalRmb,9)}</QuoteMetric></div>}<p className="cqd-note">先预占预算，完成后按可信用量或回执结算，多余部分退回。</p><QuoteRows><div><dt>{pricing.outputModality==='audio'?'文本输入单价':'非缓存输入单价'}</dt><dd>{formatCreativeRmb(pricing.retailRatesPerMillionTokens.input,6)} / 百万 Token</dd></div><div><dt>{pricing.outputModality==='audio'?'音频输出单价':'输出单价'}</dt><dd>{formatCreativeRmb(pricing.retailRatesPerMillionTokens.output,6)} / 百万 Token</dd></div>{pricing.maxOutputTokens!==undefined&&pricing.outputModality!=='audio'&&<div><dt>最多输出</dt><dd>{pricing.maxOutputTokens} Token</dd></div>}{pricing.actualUsage&&<>{pricing.actualUsage.prompt_cache_miss_tokens!==undefined&&<div><dt>{pricing.outputModality==='audio'?'文本输入用量':'非缓存输入用量'}</dt><dd>{pricing.actualUsage.prompt_cache_miss_tokens} Token</dd></div>}<div><dt>输出用量</dt><dd>{pricing.actualUsage.completion_tokens} Token</dd></div></>}</QuoteRows>{pricing.unpricedInputTokens!==undefined&&<p className="cqd-note">输入缓存拆分未核实，本次 {pricing.unpricedInputTokens} 个输入 Token 未收费。</p>}</section>;
    const usage=pricing.actualUsage,verified=!pricing.estimated&&!!usage&&!!pricing.actualRatePeriod,subject=pricing.inputMode==='prepared-media'?'素材分析':'文本';
    const periodRates=pricing.ratesPerMillionTokens&&'peak' in pricing.ratesPerMillionTokens?pricing.ratesPerMillionTokens:undefined;
    const period=pricing.actualRatePeriod==='peak'?'高峰':pricing.actualRatePeriod==='offPeak'?'空闲':'待核对';
    const priceLabel=subject+(pricing.estimated?'上游原价预算':verified?'上游原价':'费用待核对');
    return <section className="creative-quote-details" aria-label="任务费用明细">
      {receipt}
      {quote.enabled?creditSummary:<div className="cqd-summary"><QuoteMetric label={priceLabel} primary>{formatCreativeRmb(pricing.totalRmb,9)}</QuoteMetric><QuoteMetric label="最高预占金额">{formatCreativeRmb(pricing.reservedRmb,9)}</QuoteMetric></div>}
      <p className="cqd-note">{quote.enabled?pricing.estimated?'先预占，按实际用量结算。未提交的失败会退回，未知结果保留待核对。':verified?'已按实际用量结算。':'费用待核对：实际用量或计价时段尚未确认。':'本站积分扣费未启用，以下显示上游原价'+(pricing.estimated?'预算':'')+'。'}</p>
      <QuoteRows>
        {quote.enabled&&<><div><dt>{priceLabel}</dt><dd><span className="cqd-amount">{formatCreativeRmb(pricing.totalRmb,9)}</span></dd></div><div><dt>最高预占金额</dt><dd><span className="cqd-amount">{formatCreativeRmb(pricing.reservedRmb,9)}</span></dd></div></>}
        {pricing.inputMode==='prepared-media'&&<div><dt>输入图片</dt><dd>{pricing.imageCount} 张</dd></div>}
        <div><dt>计价规则</dt><dd>上游原价，零加价</dd></div>
        {pricing.creditsPerCny!==undefined&&<div><dt>积分换算</dt><dd>1 元 = {pricing.creditsPerCny} 积分</dd></div>}
      </QuoteRows>
      <details className="cqd-disclosure"><summary>查看用量、费率与结算规则</summary><div className="cqd-disclosure-content">
        <QuoteRows>
          {pricing.inputMode==='prepared-media'&&<div><dt>图片输入 token 上界</dt><dd>{pricing.imageInputTokenUpperBound} tokens</dd></div>}
          {pricing.maxInputTokens!==undefined&&<div><dt>输入 token 预算上界</dt><dd>{pricing.maxInputTokens} tokens</dd></div>}
          {pricing.maxOutputTokens!==undefined&&<div><dt>最大输出用量</dt><dd>{pricing.maxOutputTokens} tokens</dd></div>}
          <div><dt>适用峰谷时段</dt><dd>{period}</dd></div>
          {usage&&<><div><dt>输入缓存命中</dt><dd>{usage.prompt_cache_hit_tokens} tokens</dd></div><div><dt>输入缓存未命中</dt><dd>{usage.prompt_cache_miss_tokens} tokens</dd></div><div><dt>实际输出用量</dt><dd>{usage.completion_tokens} tokens</dd></div></>}
        </QuoteRows>
        {periodRates&&<><h4 className="cqd-detail-heading">文本上游费率（元 / 百万 tokens）</h4><QuoteRows>{(['peak','offPeak'] as const).flatMap(ratePeriod=>([['cacheHit','缓存命中'],['cacheMiss','缓存未命中'],['output','输出']] as const).map(([key,label])=><div key={ratePeriod+key}><dt>{ratePeriod==='peak'?'高峰':'空闲'} · {label}</dt><dd><span className="cqd-amount">{formatCreativeRmb(periodRates[ratePeriod][key],9)}</span> / 百万 tokens</dd></div>))}</QuoteRows></>}
        <p className="cqd-rules">{verified?'已按实际 tokens 结算，输出用量包含思考用量，不重复加计。':'按实际 tokens 与适用峰谷时段核对后结算；用量或峰谷未核实则保留待核对。'}{subject}按上游原价计费，不加价，积分按 0.01 向上取整（保留两位）；预占按高峰上界，不代表实际费用。{quote.enabled?' 已知未提交的失败会退回积分；结果未知时不会自动重新收费。':' 当前未启用本站积分扣费，以上仅为上游原价预算。'}</p>
      </div></details>
    </section>;
  }
  if(pricing?.source==='ecommerce-api'&&pricing.lines)return <section className="creative-quote-details" aria-label="任务费用明细">
    {receipt}
    <div className="cqd-summary"><QuoteMetric label="本次最多预占" primary>{formatCreativeRmb(pricing.reservedRmb,5)}</QuoteMetric><QuoteMetric label="当前余额">{formatCreativeRmb(quote.availableCredits/1000,5)}</QuoteMetric></div>
    <p className="cqd-note">电商-api 统一售价 · 版本 {pricing.revision?.slice(0,12)}。新报价读取后台当前价格，提交后按确认的版本与实际用量结算，多余预占退回。</p>
    <QuoteRows>{pricing.lines.map(line=><div key={line.id}><dt>{line.videoMode==='character-replacement'?'人物替换':line.kind==='image'?'图片':line.kind==='audio'?'语音':'视频'} · {line.modelId}</dt><dd>{line.videoMode==='character-replacement'&&<><span>原视频输入 {line.inputSeconds} 秒 × {line.inputVideoFactor} ＋ 输出{pricing.estimated?'预占':'实际'} {line.outputSeconds} 秒</span><br/></>}{line.quantity} {line.videoMode==='character-replacement'?'等效计费秒':line.unit==='character'?'计费字符':line.unit==='second'?'秒':line.unit==='image'?'张':'条'} × {formatCreativeRmb(line.unitPriceCny,5)} = {formatCreativeRmb(line.totalCny,5)}</dd></div>)}</QuoteRows>
    {pricing.lines.some(line=>line.videoMode==='character-replacement')&&<p className="cqd-note">人物替换按原视频输入与成片输出分别计费。输出先按原片时长预占，完成后按实际输入、输出时长结算，多余预占退回。输入系数随模型确定，价格读取电商-api 后台。</p>}
    {pricing.kind==='audio'&&<p className="cqd-note">按文案每个 Unicode 字符最多 2 个计费字符预占；最终按渠道返回的真实计费字符结算。汉字通常计 2 个、标点和英文通常计 1 个。系统音色合成不包含声音克隆。</p>}
    <p className="cqd-rules">1 元 = 1000 积分，本次最多预占 {quote.credits.toFixed(2)} 积分。已确认任务不随后台改价重新计价；未提交的失败会退回，结果未知或部分完成时保留待核对。</p>
  </section>;
  return <section className="creative-quote-details" aria-label="任务费用明细">
    {receipt}
    {(!pricing||quote.enabled)?creditSummary:<div className="cqd-summary"><QuoteMetric label={pricing.estimated?'预估售价':'本次售价'} primary>{formatCreativeRmb(pricing.totalRmb)}</QuoteMetric>{pricing.reservedRmb!==pricing.totalRmb&&<QuoteMetric label="最高预占金额">{formatCreativeRmb(pricing.reservedRmb)}</QuoteMetric>}</div>}
    <p className="cqd-note">{pricing&&!quote.enabled?'本站积分扣费未启用，以下显示该模型的人民币售价。':pricing?.estimated?'先预占，按实际费用及成功输出结算。未提交的失败会退回，未知或部分完成保留待核对。':pricing?'按已确认的模型、参数和输出数量计价。未提交的失败会退回，未知或部分完成保留待核对。':'提交时由服务端预占积分；未提交的失败会退回，未知结果保留待核对。'}</p>
    {pricing&&<QuoteRows>
      {quote.enabled&&<><div><dt>{pricing.estimated?'预估售价':'本次售价'}</dt><dd><span className="cqd-amount">{formatCreativeRmb(pricing.totalRmb)}</span></dd></div>{pricing.reservedRmb!==pricing.totalRmb&&<div><dt>最高预占金额</dt><dd><span className="cqd-amount">{formatCreativeRmb(pricing.reservedRmb)}</span></dd></div>}</>}
      <div><dt>输出数量</dt><dd>{pricing.outputCount} {pricing.kind==='video'||pricing.outputDurationSeconds!==undefined?'段':'张'}{pricing.totalOutputSeconds!==undefined?' · 共 '+pricing.totalOutputSeconds+' 秒':''}</dd></div>
    </QuoteRows>}
    <details className="cqd-disclosure"><summary>{!pricing&&quote.components.length>0?'费用明细与结算规则':'查看结算规则'}</summary><div className="cqd-disclosure-content">
      {!pricing&&quote.components.length>0&&<QuoteRows>{quote.components.map((component,index)=><div key={index}><dt>计费项 {index+1}</dt><dd>{component.quantity} {component.unit==='second'?'秒':component.unit==='image'?'张':'次'} × {component.unitPrice.toFixed(2)} = {component.credits.toFixed(2)} 积分</dd></div>)}</QuoteRows>}
      <p className="cqd-rules">{pricing?.estimated?'按实际费用及成功输出结算，最高不超过本次确认的预占金额。':pricing?'按已确认的模型、参数和输出数量计价。':'提交时由服务端预占积分。'}{pricing&&!quote.enabled?' 当前未启用本站积分扣费，以上为该模型的人民币售价。':' 已知未提交的失败会退回；结果未知或部分完成时保留待核对。'}</p>
    </div></details>
  </section>;
}
