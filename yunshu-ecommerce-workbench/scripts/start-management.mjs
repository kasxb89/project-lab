import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readDevelopmentEnvironment } from './dev-lifecycle.mjs';
import { gatewayPlan } from '../backend/ecommerce-api/yunshu/start-gateway.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const environment = await readDevelopmentEnvironment(root);
if (environment.ECOMMERCE_MANAGEMENT_MODE !== 'local') throw new Error('远程模式不启动本机后台；请在电商-api 所在服务器独立运行');
const connection = environment.ECOMMERCE_DATABASE_URL;
if (!connection || !['postgres:', 'postgresql:'].includes(new URL(connection).protocol)) throw new Error('管理后台须配置 PostgreSQL ECOMMERCE_DATABASE_URL');
const launchEnvironment = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'SYSTEMROOT', 'COMSPEC', 'YUNSHU_GATEWAY_PORT','YUNSHU_PAYMENT_CONFIG','WECHAT_PAY_ENABLED','WECHAT_APP_ID','WECHAT_MCH_ID','WECHAT_API_V3_KEY','WECHAT_MERCHANT_SERIAL','WECHAT_MERCHANT_PRIVATE_KEY_PATH','WECHAT_PLATFORM_PUBLIC_KEY_ID','WECHAT_PLATFORM_PUBLIC_KEY_PATH','WECHAT_NOTIFY_URL','WECHAT_API_BASE'].filter(key => environment[key] !== undefined).map(key => [key, environment[key]]));
const plan = gatewayPlan({ environment: launchEnvironment });
const secrets = JSON.parse(await readFile(join(plan.dataDirectory, 'runtime-secrets.json'), 'utf8'));
if (![secrets.session, secrets.crypto].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) throw new Error('管理后台私有配置无效');
Object.assign(plan.env, {
  SQL_DSN: connection, SQLITE_PATH: '', SESSION_SECRET: secrets.session, CRYPTO_SECRET: secrets.crypto,
  CREATION_CONTENT_DIR: join(root, '.data', 'creation-content'),
  SQL_MAX_IDLE_CONNS: '2', SQL_MAX_OPEN_CONNS: '10',
  ...(environment.ECOMMERCE_WALLET_KEY ? { ECOMMERCE_WALLET_KEY: environment.ECOMMERCE_WALLET_KEY } : {}),
});
// The product service owns generation and local media. Starting its CMS must not
// replay historical archive workers, migrations, paid jobs or import controls.
plan.env.UPDATE_TASK = 'false';
const child = spawn(plan.binary, plan.args, { cwd: plan.dataDirectory, env: plan.env, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
child.once('error', () => { console.error('管理后台启动失败，请检查本地程序和 PostgreSQL 配置'); process.exitCode = 1; });
child.once('exit', code => { process.exitCode = code ?? 1; });
