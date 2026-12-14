import { CreditCard, RefreshCw } from 'lucide-react';
import type { AccountOffer, AccountOrder, OrderIntent, RechargePolicy } from './account-api';
import { rechargeOffer, validRechargePolicy } from './recharge-amount.mjs';

const yuan=(fen:number)=>(fen/100).toFixed(2);
const points=(value:number)=>value.toFixed(2);
export function RechargeAmountForm({value,policy,disabled=false,paymentReady,pending,loading,onChange,onReview,onResume}:{
  value:string;policy?:RechargePolicy;disabled?:boolean;paymentReady:boolean;pending:OrderIntent|null;loading:boolean;
  onChange:(value:string)=>void;onReview:(offer:AccountOffer)=>void;onResume:()=>void;
}) {
  const confirmed=validRechargePolicy(policy)?policy:undefined,offer=rechargeOffer(value,confirmed);
  return <>
    <p className="ac-modal-subtitle">输入充值金额，按实付金额等额到账，用多少扣多少。</p>
    {pending&&<div className="ac-unconfigured"><RefreshCw size={18}/><div><strong>有一笔支付请求待核对</strong><p>{pending.amount?'原请求金额 ¥'+pending.amount+'。 ':''}请先核对原订单，避免重复充值。</p><button className="ac-text-button" disabled={disabled} onClick={onResume}>继续核对原订单</button></div></div>}
    <form onSubmit={event=>{event.preventDefault();if(offer&&paymentReady&&!pending&&!disabled)onReview(offer);}}>
      <label className="ac-recharge-amount-label" htmlFor="account-recharge-amount">充值金额<span>人民币</span></label>
      <div className="ac-recharge-amount"><span>¥</span><input id="account-recharge-amount" aria-label="充值金额（元）" aria-describedby="account-recharge-amount-hint" inputMode="decimal" autoComplete="off" placeholder="请输入金额" maxLength={20} value={value} disabled={disabled||!!pending||!confirmed} onChange={event=>onChange(event.target.value)}/></div>
      {confirmed?<>
        <p className="ac-recharge-limit" id="account-recharge-amount-hint">支持 ¥{yuan(confirmed.minAmount)}–¥{yuan(confirmed.maxAmount)}，最多两位小数。</p>
        <div className="ac-recharge-quick" aria-label="快捷充值金额">{[10,50,100,200,500].filter(amount=>amount*100>=confirmed.minAmount&&amount*100<=confirmed.maxAmount).map(amount=><button key={amount} type="button" disabled={disabled||!!pending} className={offer?.amount===amount*100?'selected':''} aria-pressed={offer?.amount===amount*100} onClick={()=>onChange(amount.toFixed(2))}>¥{amount}</button>)}</div>
        <div className="ac-recharge-preview"><span>预计到账积分</span><strong>{offer?points(offer.credits):'—'}</strong><small>1 元 = {confirmed.creditsPerCny} 积分，充值与消费均按此比例换算。</small></div>
        {value.trim()&&!offer&&<p className="ac-error" role="alert">请输入范围内的充值金额，最多保留两位小数。</p>}
        <p className="ac-recharge-note">{confirmed.days===null?'充值余额长期有效。':'充值积分自支付到账起 '+confirmed.days+' 天有效。'}</p>
      </>:<p className="ac-note" role="status">{loading?'正在读取充值规则…':'充值规则暂不可用，请刷新后重试。'}</p>}
      <button className="ac-button cyan ac-recharge-submit" disabled={disabled||!offer||!paymentReady||!!pending}>{paymentReady?'下一步':'支付渠道尚未配置'}</button>
    </form>
    <p className="ac-payment-note">{paymentReady?'只在支付渠道确认实付金额后到账，以账户流水为准。':'支付渠道尚未配置，暂不能付款或增加积分余额。'}</p>
  </>;
}

export function RechargeOrderDetails({offer,order,sourceLabel}:{offer:AccountOffer;order:AccountOrder|null;sourceLabel:string}) {
  const amount=order?.amount??offer.amount;
  return <>
    <div className="ac-review-offer"><CreditCard size={22}/><div><h3>{offer.name}</h3><p>{points(offer.credits)} 积分 · {offer.days===null?'长期有效':offer.days+' 天有效'}{order&&<> · 来源：{sourceLabel}</>}</p></div><strong>¥{yuan(amount)}</strong></div>
    <dl className="ac-order-summary"><div><dt>{order?'订单金额':'充值金额'}</dt><dd>¥{yuan(amount)}</dd></div><div><dt>{order?.status==='paid'?'到账积分':'预计到账积分'}</dt><dd>{points(offer.credits)}</dd></div><div><dt>{order?.status==='paid'?'实付金额':'应付金额'}</dt><dd>¥{yuan(amount)}</dd></div></dl>
  </>;
}
