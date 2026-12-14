import { networkInterfaces } from 'node:os';
import { mkdir, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { localVoicePlan, readDevelopmentEnvironment, startDevelopment } from './dev-lifecycle.mjs';
import { productionProviderMode } from '../server/provider-mode.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const privateV4 = value => /^10\./.test(value) || /^192\.168\./.test(value) || /^172\.(1[6-9]|2\d|3[01])\./.test(value);

/** Keep app data isolated while explicitly binding the private worker's credential path. */
export function lanEnvironment(root, env, interfaces = networkInterfaces()) {
  const providerMode = productionProviderMode(env.PROVIDER_MODE);
  const addresses = Object.entries(interfaces).flatMap(([name, entries]) => (entries || []).filter(entry => !entry.internal && entry.family === 'IPv4' && privateV4(entry.address) && !/^(utun|tun|docker|veth|bridge)/i.test(name)).map(entry => ({ name, address: entry.address })));
  const host = env.LAN_HOST || addresses.find(entry => /^(en|eth|wlan|wi-fi)/i.test(entry.name))?.address || addresses[0]?.address;
  const port = Number(env.LAN_PORT || 4175);
  if (!host || !privateV4(host) || !addresses.some(entry => entry.address === host)) throw new Error('未找到本机局域网 IPv4 地址，请连接网络后重试，或用 LAN_HOST 指定本机私网地址。');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('LAN_PORT 须为 1024–65535。');
  const voice = localVoicePlan(root, env), dataDir = join(root, '.data/lan-test'), url = 'http://' + host + ':' + port;
  return { url, dataDir, env: { ...env, PROVIDER_MODE: providerMode, HOST: host, PORT: String(port), DATA_DIR: dataDir,
    // This path belongs to the private local worker, not the LAN workspace DB.
    ...(voice.eligible ? { SPEECH_TOKEN_FILE: voice.tokenFile, VOICE_DATA_DIR: voice.voiceDataDir } : {}),
    WORKSPACE_TOKENS: '[]', LAN_OPEN_ACCESS: '1', WORKSPACE_SECURE_COOKIE: '0', AUTH_REQUIRED: '0',
    // The anonymous QA store has no merchant callback or customer wallet.
    // Never share the unified account's checkout client with this separate DB.
    PAYMENT_BRIDGE_URL: '', PAYMENT_BRIDGE_KEY: '', PAYMENT_WEBHOOK_SECRET: '', PAYMENT_METHODS: '[]',
    // Inherit Web billing policy; an absent flag remains disabled in index.
    ALLOWED_ORIGINS: url } };
}

export async function startLan({ root, env, interfaces, accessImpl = access, mkdirImpl = mkdir, startImpl = startDevelopment, ...lifecycle } = {}) {
  const plan = lanEnvironment(root, env, interfaces);
  await accessImpl(join(root, 'dist/index.html')).catch(() => { throw new Error('请先运行 npm run build，再启动局域网测试。'); });
  await mkdirImpl(plan.dataDir, { recursive: true, mode: 0o700 });
  // The shared lifecycle authenticates/reuses an existing worker; it only stops
  // worker processes created by this invocation, after Node has closed its jobs.
  const session = await startImpl({ root, env: plan.env, ...lifecycle, web: false });
  return { ...session, url: plan.url };
}

export async function main() {
  const controller = new AbortController(), stop = () => controller.abort();
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop);
  try {
    const env = await readDevelopmentEnvironment(root);
    const session = await startLan({ root, env, signal: controller.signal });
    console.log('局域网测试地址：' + session.url);
    console.log('同一局域网直接访问，无需测试访问码。');
    console.log('此实例与现有本机项目隔离；真实模型配置继续由服务端 .env 读取。');
    process.exitCode = await session.finished;
  } finally { for (const signal of ['SIGINT', 'SIGTERM']) process.removeListener(signal, stop); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(() => { console.error('局域网启动失败，请检查网络、本地环境配置和依赖。'); process.exitCode = 1; });
