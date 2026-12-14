import { CREDITS_PER_CNY } from './credit-policy.mjs';
import { HttpError } from './validation.mjs';

// Bounds mirror the dedicated harnes Web payment bridge's integer-fen contract.
// They are request bounds, not a promise that a merchant accepts every amount.
export const RECHARGE_POLICY = Object.freeze({
  kind: 'custom', amountUnit: 'fen', minAmount: 1, maxAmount: 10_000_000,
  stepAmount: 1, creditsPerCny: CREDITS_PER_CNY, days: 730,
});
const invalid = () => { throw new HttpError(400, '充值金额须为0.01–100000元且最多两位小数', 'INVALID_RECHARGE_AMOUNT'); };

export function rechargeAmountFen(value) {
  if (typeof value !== 'string' && typeof value !== 'number') invalid();
  if (typeof value === 'number' && !Number.isFinite(value)) invalid();
  const text = String(value);
  if (!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(text)) invalid();
  const [whole, fraction = ''] = text.split('.');
  const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (amount < BigInt(RECHARGE_POLICY.minAmount) || amount > BigInt(RECHARGE_POLICY.maxAmount)) invalid();
  return Number(amount);
}

export function rechargeOffer(amount) {
  if (!Number.isSafeInteger(amount) || amount < RECHARGE_POLICY.minAmount || amount > RECHARGE_POLICY.maxAmount) invalid();
  const display = Math.floor(amount / 100) + '.' + String(amount % 100).padStart(2, '0');
  return {
    id: 'recharge-custom-' + amount, kind: 'recharge', name: '余额充值 ¥' + display,
    price: amount / 100, amount, currency: 'CNY',
    credits: amount * (CREDITS_PER_CNY / 100), days: RECHARGE_POLICY.days,
    pricingPolicy: 'pay-as-you-go-v1',
  };
}
