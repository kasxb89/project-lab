import {useRef,useState} from 'react';
import {LoaderCircle,Wrench} from 'lucide-react';
import {agentToolCost,agentToolDecisionBody,agentToolSummary,type AgentPendingToolApproval,type AgentToolDecisionBody} from './agent-tool-view.mjs';
import './agent-tool-approval.css';

export default function AgentToolApproval({runId,pending,disabled=false,onDecision,onRefresh}:{runId:string;pending:AgentPendingToolApproval;disabled?:boolean;onDecision:(decision:'approve'|'reject',body:AgentToolDecisionBody)=>Promise<void>;onRefresh:()=>Promise<void>}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[unknown,setUnknown]=useState(false),locked=useRef(false);
  const valid=/^[a-f0-9]{64}$/i.test(pending.quoteFingerprint)&&!!pending.stepId&&!!pending.modelName&&Number.isInteger(pending.count)&&pending.count>0&&typeof pending.quote.enabled==='boolean'&&typeof pending.quote.chargeable==='boolean'&&Number.isFinite(pending.quote.credits)&&pending.quote.credits>=0&&Number.isFinite(pending.quote.availableCredits)&&pending.quote.availableCredits>=0&&typeof pending.quote.sufficientBalance==='boolean'&&(!pending.quote.pricing||pending.quote.pricing.currency==='CNY'&&[pending.quote.pricing.totalRmb,pending.quote.pricing.reservedRmb].every(value=>typeof value==='number'&&Number.isFinite(value)&&value>=0)&&pending.quote.pricing.reservedRmb>=pending.quote.pricing.totalRmb);
  const insufficient=pending.quote.enabled&&pending.quote.chargeable&&(!pending.quote.sufficientBalance||pending.quote.availableCredits<pending.quote.credits);
  const decide=async(decision:'approve'|'reject')=>{
    if(locked.current||disabled||unknown||!valid||decision==='approve'&&insufficient)return;
    locked.current=true;setBusy(true);setError('');
    try{await onDecision(decision,agentToolDecisionBody(runId,pending,decision));}
    catch(reason){const value=reason as {status?:number;message?:string};const uncertain=!Number.isInteger(value.status)||Number(value.status)>=500;setUnknown(uncertain);setError(uncertain?'操作结果未确认，请核对原请求；不会自动重复提交。':value.message||'操作未完成，请核对原请求。');}
    finally{locked.current=false;setBusy(false);}
  };
  const refresh=async()=>{if(locked.current||disabled)return;locked.current=true;setBusy(true);try{await onRefresh();setUnknown(false);setError('');}catch{setError('原请求核对失败，请稍后再次核对。');}finally{locked.current=false;setBusy(false);}};
  return <section className="agc-tool-approval" aria-label="任务确认"><div className="agc-tool-label"><Wrench size={15}/><span>{{video:'视频生成',image:'图片生成',quality:'画质增强',erase:pending.settings.category==='subtitle'?'字幕擦除':'水印擦除'}[pending.tool]}</span></div><h3>{agentToolCost(pending)}<span>（{agentToolSummary(pending)}）</span></h3><p className="agc-tool-cost-note">{pending.costNote}{Number.isInteger(pending.referenceCount)?` · ${pending.referenceCount} 项参考素材`:''}</p>{insufficient&&<p className="agc-error" role="status">可用积分 {pending.quote.availableCredits.toLocaleString('zh-CN')}，余额不足。</p>}{(!valid||error)&&<p className="agc-error" role="alert">{error||'工具请求信息不完整，请核对原请求。'}</p>}<footer>{(unknown||!valid)&&<button type="button" disabled={busy||disabled} onClick={()=>void refresh()}>核对原请求</button>}{busy&&<LoaderCircle size={14} className="agc-spin"/>}<button type="button" disabled={busy||disabled||unknown||!valid} onClick={()=>void decide('reject')}>拒绝</button><button type="button" className="agc-tool-allow" disabled={busy||disabled||unknown||!valid||insufficient} onClick={()=>void decide('approve')}>允许</button></footer></section>;
}
