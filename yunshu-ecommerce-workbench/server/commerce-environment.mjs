import { creditsPerCnyFromEnv } from './credit-policy.mjs';

function arrayFromEnv(environment, name) {
  const raw = environment[name];
  if (raw === undefined || raw === '') return [];
  try {
    const value = JSON.parse(raw);
    if (Array.isArray(value)) return value;
  } catch {}
  throw new Error(`${name} 必须是 JSON 数组`);
}

/** Server-only configuration; callers explicitly choose the environment. */
export function billingConfigFromEnv(environment = {}) {
  return {
    enabled: environment.CREDIT_BILLING_ENABLED === '1',
    prices: arrayFromEnv(environment, 'CREDIT_PRICES'),
    webhookSecret: environment.CREDIT_BILLING_WEBHOOK_SECRET,
    creditsPerCny: creditsPerCnyFromEnv(environment),
  };
}

/** Web retains its existing bridges; isolated clients can use billing only. */
export function commerceConfigFromEnv(environment = {}) {
  if (environment.WALLET_BACKEND && environment.WALLET_BACKEND !== 'ecommerce-api') throw new Error('WALLET_BACKEND 须为 ecommerce-api；禁止连接其他业务的钱包');
  return {
    billing: billingConfigFromEnv(environment),
    wallet: { enabled: environment.WALLET_BACKEND === 'ecommerce-api', baseUrl: environment.ECOMMERCE_WALLET_BASE_URL, key: environment.ECOMMERCE_WALLET_KEY },
    payment: { baseUrl: environment.PAYMENT_BRIDGE_URL, token: environment.PAYMENT_BRIDGE_KEY, webhookSecret: environment.PAYMENT_WEBHOOK_SECRET,
      ...(environment.PAYMENT_BRIDGE_ADAPTER ? { adapter: environment.PAYMENT_BRIDGE_ADAPTER } : {}),
      ...(environment.PAYMENT_METHODS ? { methods: arrayFromEnv(environment, 'PAYMENT_METHODS') } : {}) },
    invoice: { baseUrl: environment.INVOICE_BRIDGE_URL, token: environment.INVOICE_BRIDGE_KEY, webhookSecret: environment.INVOICE_WEBHOOK_SECRET },
    redeemCodes: arrayFromEnv(environment, 'REDEEM_CODES'),
  };
}
