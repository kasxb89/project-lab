import { useEffect, useRef, useState, type FormEvent } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import type { AccountOrder } from './account-api';
import { paymentPresentation } from './payment-checkout.mjs';

/** Presentation of server-owned payment instructions; settlement remains a GET of the original order. */
export function PaymentCheckout({ order }: { order: AccountOrder }) {
  const [now, setNow] = useState(Date.now);
  const current = useRef(order); current.current = order;
  const payment = paymentPresentation(order, now);
  useEffect(() => {
    setNow(Date.now());
    if (order.status !== 'pending' || payment.expiresAtMs === undefined || payment.expiresAtMs <= Date.now()) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [order.id, order.status, order.payment?.qrCodeText, order.payment?.expiresAt]);
  if (order.status !== 'pending') return null;
  if (payment.error) return <p className="ac-error" role="alert">{payment.error}</p>;
  if (payment.expired) return <p className="ac-payment-expired" role="status">付款码已过期。请刷新原订单核对状态；不会自动重建订单，也不会据此判断已付款。</p>;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    const latest = paymentPresentation(current.current, Date.now());
    if (current.current.id !== order.id || latest.expired || latest.error || !latest.form || JSON.stringify(latest.form) !== JSON.stringify(payment.form)) event.preventDefault();
  };
  const usable = payment.qrText || payment.qrImage || payment.form || payment.checkoutUrl;
  return <div className="ac-payment-instructions">
    {payment.qrText ? <>
      <div className="ac-native-payment-qr"><QRCodeSVG value={payment.qrText} size={220} marginSize={4} role="img" aria-label="微信支付二维码" /></div>
      <p className="ac-note">请使用微信扫描二维码付款。</p>
      {payment.secondsRemaining !== undefined && <p className="ac-payment-countdown" role="status">付款码剩余 {payment.secondsRemaining} 秒</p>}
    </> : payment.qrImage ? <img className="ac-payment-qr" src={payment.qrImage} alt="支付渠道返回的付款二维码" /> : null}
    {payment.form ? <form action={payment.form.action} method="POST" target="_blank" rel="noopener noreferrer" acceptCharset="UTF-8" onSubmit={submit} aria-label="易支付付款表单">
      {Object.entries(payment.form.fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <button className="ac-button cyan" type="submit">前往收银台付款</button>
    </form> : payment.checkoutUrl ? <a className="ac-button cyan" href={payment.checkoutUrl} target="_blank" rel="noopener noreferrer">前往支付页面</a> : null}
    {!usable && <p className="ac-note" role="status">付款信息暂未返回，请刷新原订单继续核对。</p>}
    <p className="ac-note">支付完成后自动查询到账状态；关闭付款页面不代表已支付，积分以服务端验真结果为准。</p>
  </div>;
}
