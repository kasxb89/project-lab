import { HttpError } from './validation.mjs';
import { currentOwner } from './tenant-context.mjs';

export function createEcommerceWallet(config, fetchImpl = fetch) {
  if (!config?.enabled) return null;
  const url = new URL(config.baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash || typeof config.key !== 'string' || config.key.length < 32) throw new Error('ecommerce-api 钱包连接配置无效');
  const base = url.href.replace(/\/+$/, '');
  return {
    async request(action, body = {}) {
      let response, value;
      try {
        response = await fetchImpl(base + '/' + action, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Authorization: 'Bearer ' + config.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, ownerId: currentOwner() }) });
        value = await response.json();
      } catch { throw new HttpError(503, '统一钱包暂时不可用；原任务已保留，请查询原任务，勿重复提交', 'WALLET_UNAVAILABLE'); }
      if (!response.ok) {
        let message = '统一钱包暂时不可用，请稍后重试';
        if (typeof value?.code === 'string' && value.code.startsWith('SALE_')) {
          message = response.status === 409 ? '后台售价已更新或报价已过期，请重新报价并确认' : '后台售价尚未核实，请刷新报价后重试';
        } else if (response.status === 402) message = '可用积分不足，请充值后再开始任务';
        else if (response.status === 409) message = '钱包记录与本次操作不一致，请查询原任务';
        else if (response.status === 404) message = '钱包预占记录不存在';
        throw new HttpError(response.status, message, value?.code || 'WALLET_UNAVAILABLE');
      }
      return value;
    },
  };
}
