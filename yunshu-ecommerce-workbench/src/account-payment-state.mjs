/** Browser payment recovery only. No client result grants balance or confirms payment. */
export function accountOrderMatchesIntent(order,intent) {
  if (!order || !intent || order.clientRequestId !== intent.idempotencyKey || order.paymentMethod !== intent.paymentMethod
    || intent.orderId && order.id !== intent.orderId) return false;
  if (typeof intent.offerId === 'string') return intent.amount === undefined && order.offer?.id === intent.offerId;
  if (typeof intent.amount !== 'string' || !/^\d+\.\d{2}$/.test(intent.amount) || intent.amount.length > 12) return false;
  const [whole, fraction] = intent.amount.split('.'), fen = Number(BigInt(whole) * 100n + BigInt(fraction));
  return Number.isSafeInteger(fen) && fen >= 1 && fen <= 10000000 && order.currency === 'CNY'
    && order.amount === fen && order.offer?.kind === 'recharge' && order.offer.currency === 'CNY'
    && order.offer.id === `recharge-custom-${fen}` && order.offer.amount === fen && order.offer.credits === fen * 10;
}
export function mergeAccountOrder(current,incoming) {
  if(!current)return incoming;
  if(current.id!==incoming.id||current.clientRequestId!==incoming.clientRequestId)return current;
  if(current.amount!==incoming.amount||current.currency!==incoming.currency||current.paymentMethod!==incoming.paymentMethod
    ||current.offer?.id!==incoming.offer?.id||current.offer?.kind!==incoming.offer?.kind||current.offer?.amount!==incoming.offer?.amount||current.offer?.credits!==incoming.offer?.credits||current.offer?.days!==incoming.offer?.days)return current;
  if(current.status==='paid'&&incoming.status!=='paid')return current;
  if(incoming.status==='paid'&&current.status!=='paid')return incoming;
  if(['cancelled','failed'].includes(current.status)&&!['paid','cancelled','failed'].includes(incoming.status))return current;
  const before=Date.parse(current.updatedAt),after=Date.parse(incoming.updatedAt);
  if(Number.isFinite(before)&&Number.isFinite(after)&&after<before)return current;
  const rank={creating:0,creation_unknown:1,pending:2,failed:3,cancelled:3,paid:4};
  if((!Number.isFinite(before)||!Number.isFinite(after)||before===after)&&(rank[incoming.status]??-1)<(rank[current.status]??-1))return current;
  return incoming;
}
export function mergeAccountOrders(cache,incoming) {
  for(const order of incoming)cache.set(order.id,mergeAccountOrder(cache.get(order.id),order));
  return [...cache.values()].sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
}
export function orderCreationRejected(error) {
  if(error?.data?.order)return false;
  // These are server validation/configuration failures before a channel order
  // exists. HTTP status alone cannot prove a gateway did not accept a request.
  return error?.status===400&&['UNKNOWN_OFFER','INVALID_COMMERCE_REQUEST','INVALID_RECHARGE_AMOUNT','INVALID_RECHARGE_REQUEST','OFFER_RETIRED','RECHARGE_AMOUNT_REQUIRED'].includes(error?.data?.code)
    ||error?.status===503&&error?.data?.code==='PAYMENT_NOT_CONFIGURED';
}
