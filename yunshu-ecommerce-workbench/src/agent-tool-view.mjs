import { collectAgentPreviewFiles, linkedAgentEditTasks } from './agent-preview-state.mjs';
import {quoteParameterRows,quoteTimeLabel} from './quote-display-context.mjs';

export function rejectedAgentTool(run) {return !!run?.toolRejected||run?.errorCode==='AGENT_TOOL_REJECTED';}
export function completedAgentMedia(session,assets=[],editTasks=[]) {
  if(!session?.id||!Array.isArray(session.runs))return [];
  const outputs=collectAgentPreviewFiles({...session,runs:session.runs.map(run=>({...run,assetIds:[]}))},assets);
  const media=outputs.filter(file=>file.kind==='asset'&&/^(image|video|audio)\//.test(file.mime)).map(file=>file.asset),seen=new Set(media.map(asset=>asset.id));
  for(const task of linkedAgentEditTasks(session,assets,editTasks))for(const asset of task.outputs)if(!seen.has(asset.id)){seen.add(asset.id);media.push(asset);}
  return media;
}
export function agentToolDecisionBody(runId,pending,decision) {
  if(!runId||!pending||!pending.stepId||!['approve','reject'].includes(decision)||!/^[a-f0-9]{64}$/i.test(pending.quoteFingerprint))throw new Error('工具请求信息不完整，请先核对原请求。');
  return {runId,...(decision==='approve'?{stage:'tool'}:{}),stepId:pending.stepId,quoteFingerprint:pending.quoteFingerprint};
}
export function agentToolSummary(pending) {
  const settings=pending?.settings||{},rows=quoteParameterRows(settings,pending?.tool),parameter=key=>rows.find(row=>row.key===key)?.value;
  const resolution=parameter('resolution'),ratio=parameter('aspect_ratio');
  const duration=Number.isFinite(settings.targetDuration)?settings.targetDuration:settings.duration;
  const local=['quality','erase'].includes(pending?.tool),label={video:'视频生成',image:'图片生成',quality:'画质增强',erase:settings.category==='subtitle'?'字幕擦除':'水印擦除'}[pending?.tool];
  const extra=rows.filter(row=>!['resolution','aspect_ratio','targetDuration'].includes(row.key)&&(row.key!=='count'||!Number.isInteger(pending?.count)||pending.count<1)&&(row.key!=='duration'||Number(settings.providerParams?.duration??settings.duration)!==Number(duration))).map(row=>row.label+'：'+row.value);
  const checked=quoteTimeLabel(pending?.quote?.quotedAt);
  return [label,pending?.modelName?(local?'引擎：':'模型：')+pending.modelName:null,resolution?'分辨率：'+(resolution==='ORIGINAL'?'原始':resolution):null,ratio?'比例：'+(ratio==='original'?'原始':ratio):null,pending?.tool==='video'&&Number.isFinite(duration)?'目标时长：'+duration+'秒':null,Number.isInteger(pending?.count)&&pending.count>0?(local?'处理数量：':'生成数量：')+pending.count+(pending?.tool==='image'||local&&pending.sourceKind==='image'?'张':'段'):null,...extra,pending?.tool==='erase'&&Array.isArray(settings.regions)?'已确认 '+settings.regions.length+' 个区域':null,checked?'服务端核价时间：'+checked:null,pending?.quote?.pricing?.policyVersion==='ycapi-cost-plus-v1'?'当前账号接口报价；允许前会重新核价':null].filter(Boolean).join(' · ');
}
export function agentToolCost(pending) {
  const quote=pending?.quote;
  if(quote?.pricing){
    const pricing=quote.pricing;
    if(pricing.currency!=='CNY'||![pricing.totalRmb,pricing.reservedRmb].every(value=>typeof value==='number'&&Number.isFinite(value)&&value>=0)||pricing.reservedRmb<pricing.totalRmb)return '人民币售价不可用，请先核对原请求。';
    const amount=value=>'¥'+value.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:6,useGrouping:false});
    const charged=quote.enabled===true&&quote.chargeable===true;
    if(charged&&(!Number.isFinite(quote.credits)||quote.credits<=0||!Number.isFinite(quote.availableCredits)||quote.availableCredits<0))return '本站积分报价不可用，请先核对原请求。';
    const points=charged?'，预占 '+quote.credits.toLocaleString('zh-CN',{maximumFractionDigits:2})+' 积分，当前可用 '+quote.availableCredits.toLocaleString('zh-CN',{maximumFractionDigits:2})+' 积分':'';
    return (pricing.estimated?'预估售价 ':'本次售价 ')+amount(pricing.totalRmb)+(pricing.reservedRmb!==pricing.totalRmb?'，最高预占 '+amount(pricing.reservedRmb):'')+points+'，是否允许执行？';
  }
  if(['quality','erase'].includes(pending?.tool)&&quote?.enabled===false&&quote?.chargeable===false&&quote?.credits===0)return '将在本机处理'+(pending.sourceKind==='image'?'图片':'视频')+'，是否允许执行？';
  if(!quote||quote.enabled!==true)return '上游按实际用量计费，费用待确认，是否允许执行？';
  if(!Number.isFinite(quote.credits)||quote.credits<0)return '本站积分报价不可用，请先核对原请求。';
  return '预计扣除 '+quote.credits.toLocaleString('zh-CN',{maximumFractionDigits:4})+' 积分，是否允许执行？';
}
