import { HttpError } from './validation.mjs';

const ENDPOINT = 'https://api.weixin.qq.com/sns/jscode2session';
const MAX_RESPONSE_BYTES = 16 * 1024;

// Credentials and the exchange endpoint belong to the server. Never accept
// openid, session_key, an endpoint or an AppSecret from the client.
export function createWechatLogin({ config = {}, fetchImpl = fetch } = {}) {
  const configured = /^wx[0-9a-f]{16}$/i.test(config.appId || '') && /^[a-z0-9]{32}$/i.test(config.appSecret || '');
  return {
    configured,
    async exchange(code) {
      if (!configured) throw new HttpError(503, '微信登录尚未配置，请联系管理员', 'WECHAT_NOT_CONFIGURED');
      const url = new URL(ENDPOINT);
      url.search = new URLSearchParams({ appid: config.appId, secret: config.appSecret, js_code: code, grant_type: 'authorization_code' }).toString();
      const signal = AbortSignal.timeout(10_000);
      let payload;
      try {
        // A code is single use. An uncertain exchange must not be retried.
        const result = await fetchImpl(url.href, { method: 'GET', redirect: 'error', signal });
        if (!result.ok || Number(result.headers?.get('content-length')) > MAX_RESPONSE_BYTES || !result.body?.getReader) throw new Error('Invalid exchange response');
        const reader = result.body.getReader(), chunks = []; let size = 0;
        try {
          while (true) {
            const item = await reader.read(); if (item.done) break;
            size += item.value.byteLength;
            if (size > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new Error('Exchange response too large'); }
            chunks.push(item.value);
          }
        } finally { reader.releaseLock(); }
        signal.throwIfAborted();
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        // Fetch errors can contain the credential-bearing URL. Do not expose
        // or log their message, cause, upstream body or request URL.
        throw new HttpError(502, '微信登录校验未完成，请重新发起登录', 'WECHAT_LOGIN_FAILED');
      }
      if ([40029, 40163].includes(payload?.errcode)) throw new HttpError(400, '微信登录凭证已失效，请重新登录', 'WECHAT_CODE_INVALID');
      if (payload?.errcode === 45011) throw new HttpError(429, '微信登录过于频繁，请稍后重试', 'WECHAT_RATE_LIMIT');
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.errcode !== undefined && payload.errcode !== 0 || typeof payload.openid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(payload.openid) || typeof payload.session_key !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(payload.session_key)) throw new HttpError(502, '微信登录校验未完成，请重新发起登录', 'WECHAT_LOGIN_FAILED');
      // The application uses its own revocable session. We do not need to
      // retain WeChat session_key or use UnionID to merge existing accounts.
      return { openid: payload.openid };
    },
  };
}
