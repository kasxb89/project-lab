/** Customer-entered RMB is converted to integer fen; never round excess decimals. */
export function validRechargePolicy(policy) {
  return !!policy && policy.kind === 'custom' && policy.amountUnit === 'fen'
    && policy.creditsPerCny === 1000 && policy.stepAmount === 1
    && Number.isSafeInteger(policy.minAmount) && policy.minAmount >= 1
    && Number.isSafeInteger(policy.maxAmount) && policy.maxAmount >= policy.minAmount
    && policy.maxAmount <= 10000000
    && (policy.days === null || Number.isSafeInteger(policy.days) && policy.days > 0);
}

export function rechargeAmount(value, policy) {
  if (!validRechargePolicy(policy) || typeof value !== 'string') return undefined;
  const input = value.trim();
  if (input.length > 20 || !/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(input)) return undefined;
  const [whole = '', fraction = ''] = input.split('.');
  const fen = BigInt(whole || '0') * 100n + BigInt(fraction.padEnd(2, '0') || '0');
  if (fen < BigInt(policy.minAmount) || fen > BigInt(policy.maxAmount)) return undefined;
  const amount = Number(fen);
  return { amount, yuan: (amount / 100).toFixed(2), credits: amount * 10 };
}

export function rechargeOffer(value, policy) {
  const parsed = rechargeAmount(value, policy);
  if (!parsed) return undefined;
  return { id: `recharge-custom-${parsed.amount}`, kind: 'recharge', name: `余额充值 ¥${parsed.yuan}`,
    price: parsed.amount / 100, amount: parsed.amount, currency: 'CNY', credits: parsed.credits, days: policy.days };
}
