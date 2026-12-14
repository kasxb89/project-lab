import { resolve } from 'node:path';
import { modelProviderConfigFromEnv } from './provider-environment.mjs';
import { billingConfigFromEnv } from './commerce-environment.mjs';
import { productionProviderMode } from './provider-mode.mjs';

function localAsrConfig(environment, root) {
  if (environment.ASR_ENABLED !== '1') return {};
  const provider = environment.SPEECH_PROVIDER || 'local-http';
  if (!['local-http', 'local', 'qwen-local'].includes(provider)) return {};
  let target;
  try { target = new URL(environment.SPEECH_API_BASE_URL || 'http://127.0.0.1:4191'); }
  catch { return {}; }
  if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) || target.port !== '4191' || target.pathname !== '/' || target.username || target.password || target.search || target.hash) return {};
  const rawTimeout = environment.SPEECH_TIMEOUT_MS;
  const timeoutMs = rawTimeout === undefined || typeof rawTimeout === 'string' && !rawTimeout.trim() ? undefined : Number(rawTimeout);
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 1800000)) throw new Error('SPEECH_TIMEOUT_MS 必须为 1000–1800000 之间的整数');
  return {
    speechProvider: provider, speechBaseUrl: target.origin, speechKey: environment.SPEECH_API_KEY,
    speechTokenFile: environment.SPEECH_TOKEN_FILE?.trim() ? resolve(root, environment.SPEECH_TOKEN_FILE) : undefined,
    speechTimeoutMs: timeoutMs, asrEnabled: true, ffmpegPath: environment.FFMPEG_PATH,
  };
}

/** Local identity/data stay isolated; live mode shares model, billing and local ASR policy. */
export function wechatLocalOptions(local, modelEnvironment = {}, { root = process.cwd(), billingEnvironment = modelEnvironment, speechEnvironment = modelEnvironment } = {}) {
  const secret = local.AUTH_SECRET || '';
  const appId = local.WECHAT_MINIPROGRAM_APP_ID || '';
  const appSecret = local.WECHAT_MINIPROGRAM_APP_SECRET || '';
  if (secret.length < 32 || !/^wx[0-9a-f]{16}$/i.test(appId) || !/^[a-z0-9]{32}$/i.test(appSecret)) {
    throw new Error('本机微信身份配置未完整，请填写有效AppID、AppSecret及至少32字符AUTH_SECRET。');
  }
  const providerMode = productionProviderMode(local.PROVIDER_MODE);
  return {
    dataDir: resolve(root, '.data/wechat-local'), providerMode, stepMs: 0,
    providerConfig: { ...modelProviderConfigFromEnv(modelEnvironment, { root }), ...localAsrConfig(speechEnvironment, root), commerce: { billing: billingConfigFromEnv(billingEnvironment) } },
    identityRequired: true,
    identityConfig: { secret, wechat: { appId, appSecret }, secureCookie: false },
    sessionConfig: { tokens: [], allowedOrigins: [] },
  };
}
