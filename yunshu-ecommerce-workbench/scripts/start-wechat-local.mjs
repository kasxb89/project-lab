import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, lstat } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { createApp } from '../server/app.mjs';
import { wechatLocalOptions } from '../server/wechat-local-config.mjs';
import { localVoicePlan } from './dev-lifecycle.mjs';
import { loadUnifiedLocalRuntime } from '../server/unified-local-runtime.mjs';
import { createLoopbackApiProxy } from '../server/loopback-api-proxy.mjs';
import { productionProviderMode } from '../server/provider-mode.mjs';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const billingNames = ['CREDIT_BILLING_ENABLED', 'CREDIT_PRICES', 'CREDIT_BILLING_WEBHOOK_SECRET', 'CREDIT_BILLING_CREDITS_PER_CNY'];
const speechNames = ['ASR_ENABLED', 'SPEECH_PROVIDER', 'SPEECH_API_BASE_URL', 'SPEECH_API_KEY', 'SPEECH_TOKEN_FILE', 'SPEECH_TIMEOUT_MS', 'FFMPEG_PATH'];

// Identity always comes from the private WeChat file. Live mode shares model
// configuration, billing and local ASR, without Web auth, payment, or redemption.
export async function readWechatLocalStartupOptions({ root = projectRoot, environment = process.env, readFileImpl = readFile } = {}) {
  let localConfig;
  try { localConfig = parseEnv(await readFileImpl(resolve(root, '.env.wechat.local'), 'utf8')); }
  catch { throw new Error('未找到有效的本机微信配置，请先准备 .env.wechat.local。'); }
  try {
    productionProviderMode(localConfig.PROVIDER_MODE);
    const modelEnvironment = parseEnv(await readFileImpl(resolve(root, '.env'), 'utf8'));
    // Match index's process-over-file precedence for billing and local ASR. Models keep
    // their existing explicit file source; identity and data are never inherited.
    const billingEnvironment = Object.fromEntries(billingNames.map(name => [name, environment[name] ?? modelEnvironment[name]]));
    let speechEnvironment = Object.fromEntries(speechNames.map(name => [name, environment[name] ?? modelEnvironment[name]]));
    if (speechEnvironment.ASR_ENABLED === '1') {
      // Discover the existing Web worker's credential path; this pure plan never
      // reads its token, probes health, creates files or starts a worker.
      const plan = localVoicePlan(root, { ...modelEnvironment, ...speechEnvironment });
      if (plan.eligible) speechEnvironment = { ...speechEnvironment, SPEECH_API_BASE_URL: plan.baseUrl, SPEECH_TOKEN_FILE: plan.tokenFile };
    }
    return wechatLocalOptions(localConfig, modelEnvironment, { root, billingEnvironment, speechEnvironment });
  } catch {
    throw new Error('微信本机配置无效，请核对本机身份与模式、Web模型及积分计费配置和私有凭据文件。');
  }
}

export async function createWechatLocalRuntime({ root = projectRoot, environment = process.env, loadUnifiedImpl = loadUnifiedLocalRuntime, readLegacyOptionsImpl = readWechatLocalStartupOptions, createAppImpl = createApp, createProxyImpl = createLoopbackApiProxy, lstatImpl = lstat } = {}) {
  // This is the 4183 compatibility launcher, never an independent LAN app.
  const unified = await loadUnifiedImpl({ root, host: '127.0.0.1', port: 4174, dataDir: resolve(root, '.data'), environment: { NODE_ENV: environment.NODE_ENV, LAN_OPEN_ACCESS: '0' } });
  if (!unified) {
    let retired = false;
    try { await lstatImpl(resolve(root, '.data/wechat-local/unified-retired.json')); retired = true; }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('旧小程序测试库状态无法核验，不能启动独立钱包'); }
    if (retired) throw new Error('旧小程序测试库已归入统一后台，请恢复统一运行配置，不能重新启动独立钱包');
    const options = await readLegacyOptionsImpl({ root, environment }); return { ...await createAppImpl(options), options, mode: 'legacy-isolated' };
  }
  const server = createProxyImpl();
  return { mode: 'unified-proxy', server,
    listen: (port = 4183, host = '127.0.0.1') => new Promise((done, reject) => {
      if (port !== 4183 || host !== '127.0.0.1') { reject(new Error('统一测试代理仅可监听本机4183')); return; }
      server.once('error', reject); server.listen(port, host, () => { server.removeListener('error', reject); done(server.address()); });
    }),
    close: () => new Promise((done, reject) => { server.close(error => error && error.code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : done()); server.closeAllConnections?.(); }),
  };
}

export async function main() {
  process.umask(0o077);
  const app = await createWechatLocalRuntime();
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await app.close();
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, close);
  try {
    await app.listen(4183, '127.0.0.1');
    if (app.mode === 'unified-proxy') console.log('云枢视频微信兼容入口：http://127.0.0.1:4183（统一转发4174，无独立数据库）');
    else console.log(`云枢视频微信本机联调：http://127.0.0.1:4183（独立数据，媒体${app.options.providerMode}，积分扣费${app.options.providerConfig.commerce?.billing.enabled ? '开启' : '关闭'}，微信身份真实校验）`);
  } catch (error) {
    for (const signal of ['SIGINT', 'SIGTERM']) process.removeListener(signal, close);
    await app.close();
    console.error(error?.code === 'EADDRINUSE' ? '4183端口已被占用，请核对已有本机联调服务。' : '微信本机服务未能启动，请检查私有配置和数据目录。');
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => {
  console.error(error?.message?.startsWith('微信本机配置无效') || error?.message?.startsWith('未找到有效的本机微信配置') ? error.message : '微信本机服务未能启动，请检查私有配置和数据目录。');
  process.exitCode = 1;
});
