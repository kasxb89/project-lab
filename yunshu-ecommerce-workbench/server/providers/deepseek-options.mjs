// Official protocol verified 2026-10-21:
// https://api-docs.deepseek.com/api/create-chat-completion/
// https://api-docs.deepseek.com/guides/thinking_mode/
// https://api-docs.deepseek.com/guides/vision/
import { isEcommerceProxyTextRoute } from '../ecommerce-text-pricing.mjs';
export const DEEPSEEK_REQUEST_LIMIT_BYTES = 48 * 1024 * 1024;

function officialFlash(baseUrl, model) {
  if (model !== 'deepseek-flash') return false;
  try {
    const url = new URL(baseUrl);
    return url.origin === 'https://api.deepseek.com' && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

/** Do not infer DeepSeek extensions from a similar model name or gateway. */
export function deepseekChatOptions({ baseUrl, model, json = false } = {}) {
  if (!officialFlash(baseUrl, model) && !isEcommerceProxyTextRoute({ baseUrl, model })) return {};
  return { thinking: { type: 'disabled' }, ...(json ? { response_format: { type: 'json_object' } } : {}) };
}

/** Check encoded bytes: 40 MiB of local image bytes exceeds 48 MiB in base64. */
export function serializeCompatibleChatRequest(body, { baseUrl } = {}) {
  const serialized = JSON.stringify(body);
  if ((officialFlash(baseUrl, body?.model) || isEcommerceProxyTextRoute({ baseUrl, model: body?.model })) && Buffer.byteLength(serialized, 'utf8') > DEEPSEEK_REQUEST_LIMIT_BYTES) {
    const error = new Error('DeepSeek 请求体编码后超过 48 MiB，请减少参考图片或文字；尚未提交模型');
    error.code = 'DEEPSEEK_REQUEST_TOO_LARGE'; error.status = 400; throw error;
  }
  return serialized;
}
