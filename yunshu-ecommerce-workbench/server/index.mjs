import { resolve } from 'node:path';
import { createApp } from './app.mjs';
import { createSmokeBudgetFetch } from './smoke-budget.mjs';
import { createAcceptanceBudgetFetch } from './acceptance-budget.mjs';
import { modelProviderConfigFromEnv } from './provider-environment.mjs';
import { anonymousLanOwner } from './lan-access.mjs';
import { commerceConfigFromEnv } from './commerce-environment.mjs';
import { loadUnifiedLocalRuntime } from './unified-local-runtime.mjs';
import { creationContentConfigFromEnv } from './creation-content-proxy.mjs';
import { productionProviderMode } from './provider-mode.mjs';

// Node's built-in loader keeps local provider configuration out of the browser bundle.
try { process.loadEnvFile('.env'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const providerMode = productionProviderMode(process.env.PROVIDER_MODE);
const port = Number(process.env.PORT || 4174);
const host = process.env.HOST || '127.0.0.1';
const taskConcurrency = Number(process.env.TASK_CONCURRENCY || 16);
const dataDir = resolve(process.env.DATA_DIR || '.data');
const unified = await loadUnifiedLocalRuntime({ root: process.cwd(), host, port, dataDir, environment: process.env });
let tokens;
try { tokens=unified ? [] : JSON.parse(process.env.WORKSPACE_TOKENS || '[]'); } catch { throw new Error('WORKSPACE_TOKENS 必须是 JSON 数组'); }
const identityRequired=unified ? true : process.env.AUTH_REQUIRED==='1';
const allowedOrigins=(process.env.ALLOWED_ORIGINS||'').split(',').map(value=>value.trim()).filter(Boolean);
const anonymousOwnerId=anonymousLanOwner({enabled:process.env.LAN_OPEN_ACCESS==='1',host,port,tokens,identityRequired,allowedOrigins});
if(anonymousOwnerId && resolve(process.env.DATA_DIR || '.data') !== resolve('.data/lan-test')) throw new Error('免访问码局域网测试须使用独立的 .data/lan-test 目录');
if(!['127.0.0.1','localhost','::1'].includes(host)&&(!Array.isArray(tokens)||!tokens.length)&&!identityRequired&&!anonymousOwnerId) throw new Error('非本地地址部署须配置 WORKSPACE_TOKENS 或启用 AUTH_REQUIRED，防止公开无认证模型调用');
const identityConfig={secret:process.env.AUTH_SECRET,otpBridge:{url:process.env.AUTH_OTP_BRIDGE_URL,apiKey:process.env.AUTH_OTP_BRIDGE_KEY},wechat:{appId:process.env.WECHAT_MINIPROGRAM_APP_ID,appSecret:process.env.WECHAT_MINIPROGRAM_APP_SECRET},trustedProxyIps:(process.env.AUTH_TRUSTED_PROXY_IPS||'').split(',').map(value=>value.trim()).filter(Boolean),secureCookie:process.env.WORKSPACE_SECURE_COOKIE==='1'};
identityConfig.passwordLogin = process.env.AUTH_PASSWORD_LOGIN !== '0';
if (unified) Object.assign(identityConfig, unified.identityConfig);
const sessionConfig={tokens,anonymousOwnerId,secret:process.env.WORKSPACE_SESSION_SECRET,secureCookie:process.env.WORKSPACE_SECURE_COOKIE==='1',allowedOrigins};
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须为 1–65535 的整数');
function optionalNumber(name, minimum, maximum, integer = false) {
  const raw = process.env[name]; if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < minimum || value > maximum || (integer && !Number.isInteger(value))) throw new Error(`${name} 必须为 ${minimum}–${maximum} 之间的${integer ? '整数' : '数值'}`);
  return value;
}
const providerConfig = {
  ...modelProviderConfigFromEnv(process.env),
  workbenchControlEnabled: process.env.ECOMMERCE_WORKBENCH_CONTROL_ENABLED === '1',
  roleRegistration: {mode:process.env.ROLE_REGISTRATION_MODE,serviceKey:process.env.ROLE_REFERENCE_SERVICE_KEY,baseUrl:process.env.ROLE_REGISTRATION_BRIDGE_URL,apiKey:process.env.ROLE_REGISTRATION_BRIDGE_KEY,provider:process.env.ROLE_REGISTRATION_PROVIDER,model:process.env.ROLE_REGISTRATION_MODEL,pollMs:optionalNumber('ROLE_REGISTRATION_POLL_MS',1,60000,true),timeoutMs:optionalNumber('ROLE_REGISTRATION_TIMEOUT_MS',100,600000,true),maxWaitMs:optionalNumber('ROLE_REGISTRATION_MAX_WAIT_MS',100,3600000,true)},
  commerce: commerceConfigFromEnv(process.env),
  creationContent: creationContentConfigFromEnv(process.env),
  speechProvider: process.env.SPEECH_PROVIDER || 'local-http',
  speechBaseUrl: process.env.SPEECH_API_BASE_URL || (process.env.SPEECH_PROVIDER==='minimax'?'https://api.minimax.cn':'http://127.0.0.1:4191'),
  speechModel: process.env.SPEECH_MODEL || undefined,
  speechKey: process.env.SPEECH_API_KEY,
  speechTokenFile: process.env.SPEECH_TOKEN_FILE ? resolve(process.env.SPEECH_TOKEN_FILE) : undefined,
  speechTimeoutMs: optionalNumber('SPEECH_TIMEOUT_MS', 1000, process.env.SPEECH_PROVIDER === 'minimax' ? 600000 : 1800000, true),
  asrEnabled: process.env.ASR_ENABLED === '1',
  asrBaseUrl: process.env.ASR_API_BASE_URL || 'http://127.0.0.1:4391',
  asrKey: process.env.ASR_API_KEY,
  asrTokenFile: process.env.ASR_TOKEN_FILE ? resolve(process.env.ASR_TOKEN_FILE) : undefined,
  asrTimeoutMs: optionalNumber('ASR_TIMEOUT_MS', 1000, 1800000, true),
  mediaAi: { pythonPath: process.env.MEDIA_AI_PYTHON, modelDir: process.env.MEDIA_AI_MODEL_DIR },
  visionMedia:{pythonPath:process.env.VISION_MEDIA_PYTHON,modelDir:process.env.VISION_MEDIA_MODEL_DIR},
  interpolation:{binaryPath:process.env.INTERPOLATION_BINARY,modelDir:process.env.INTERPOLATION_MODEL_DIR,manifestPath:process.env.INTERPOLATION_MANIFEST,gpu:process.env.INTERPOLATION_GPU},
  shareReviewerOwner:process.env.SHARE_REVIEWER_OWNER||'local',
};
if (process.env.SMOKE_BUDGET_PLAN && providerConfig.imageProvider === 'poryf') throw new Error('现有试跑预算护栏仅适用于 ToAPIs；Poryf 需单独核对图片编辑报价与预算。');
if(process.env.SMOKE_BUDGET_PLAN && process.env.APP_TEST_BUDGET_PLAN) throw new Error('请只启用一种试跑预算护栏');
const fetchImpl = process.env.APP_TEST_BUDGET_PLAN ? await createAcceptanceBudgetFetch({planPath:resolve(process.env.APP_TEST_BUDGET_PLAN)}) : process.env.SMOKE_BUDGET_PLAN ? await createSmokeBudgetFetch({ planPath: resolve(process.env.SMOKE_BUDGET_PLAN) }) : undefined;
process.umask(0o077);
const app = await createApp({ dataDir, providerMode, providerConfig, fetchImpl,sessionConfig,identityConfig,identityRequired,taskConcurrency });
await app.listen(port,host);
console.log(`云枢视频服务：http://${host}:${port}（${providerMode} 模式，任务并发 ${taskConcurrency}）`);
let closing = false;
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => { if (closing) return; closing = true; await app.close(); process.exit(0); });
