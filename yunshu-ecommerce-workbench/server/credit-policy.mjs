// Local wallet points; this never converts a supplier's own credits or tokens.
export const CREDITS_PER_CNY = 1000;

export function creditsPerCnyFromEnv(environment = {}) {
  const raw = environment.CREDIT_BILLING_CREDITS_PER_CNY;
  if (raw === undefined || typeof raw === 'string' && raw.trim() === '') return CREDITS_PER_CNY;
  if (typeof raw !== 'string' || Number(raw) !== CREDITS_PER_CNY) {
    throw new Error('CREDIT_BILLING_CREDITS_PER_CNY 必须为 1000（1元=1000积分）');
  }
  return CREDITS_PER_CNY;
}
