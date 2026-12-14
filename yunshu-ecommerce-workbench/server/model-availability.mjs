import { HttpError } from './validation.mjs';

// This bridge reads only enabled model IDs. It never sends supplier secrets to
// the browser or turns catalog metadata into proof of an implemented adapter.
export function createModelAvailability({ wallet, fetchImpl = fetch, now = Date.now } = {}) {
  if (!wallet?.enabled) return undefined;
  const address = new URL(`${wallet.baseUrl.replace(/\/+$/, '')}/models`);
  if (address.protocol !== 'https:' && !(address.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname))) throw new Error('模型可用性服务须使用 HTTPS');
  let models = new Set(), expires = 0, pending;
  const unavailable = () => new HttpError(503, '电商-api 渠道状态读取失败，请稍后重试', 'MODEL_AVAILABILITY_UNAVAILABLE');
  return {
    async refresh({ force = false } = {}) {
      if (!force && expires > now()) return;
      if (pending) return pending;
      pending = (async () => {
        try {
          const response = await fetchImpl(address, { headers: { Authorization: `Bearer ${wallet.key}` }, signal: AbortSignal.timeout(5000), redirect: 'error' });
          if (!response.ok) throw unavailable();
          const data = await response.json();
          if (data?.schema !== 1 || data.source !== 'ecommerce-api' || !Array.isArray(data.models) || data.models.length > 10000 || data.models.some(id => typeof id !== 'string' || !id || id.length > 255)) throw unavailable();
          models = new Set(data.models); expires = now() + 5000;
        } catch { models = new Set(); expires = 0; throw unavailable(); }
      })();
      try { await pending; } finally { pending = undefined; }
    },
    allows(id) { return models.has(id); },
    assertFresh() { if (expires <= now()) throw unavailable(); },
  };
}
