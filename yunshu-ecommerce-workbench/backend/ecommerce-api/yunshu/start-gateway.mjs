import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, chmod, lstat, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureOssWorker } from './start-oss-worker.mjs';

const runtimeDirectory = dirname(fileURLToPath(import.meta.url));
export function gatewayPlan({ environment = process.env, directory = runtimeDirectory } = {}) {
  const port = Number(environment.YUNSHU_GATEWAY_PORT || 4181);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || [4174, 4175, 4180, 4182, 5173].includes(port)) throw new Error('Invalid independent gateway port');
  const dataDirectory = resolve(directory, '.data');
  const env = {};
  // Never inherit DB, Redis, proxy, provider, session or production feature configuration.
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'SYSTEMROOT', 'COMSPEC']) if (environment[key] !== undefined) env[key] = environment[key];
  Object.assign(env, {
    HOST: '127.0.0.1', PORT: String(port), SQLITE_PATH: join(dataDirectory, 'gateway.db'),
    SQL_DSN: '', LOG_SQL_DSN: '', REDIS_CONN_STRING: '', GENERATE_DEFAULT_TOKEN: 'false',
    ENABLE_PPROF: 'false', GIN_MODE: 'release', TASK_PLUGIN_ENABLED: 'true', UPDATE_TASK: 'true',
    CHANNEL_UPSTREAM_MODEL_UPDATE_TASK_ENABLED: 'false', CHANNEL_TEST_ENABLED: 'false',
    YUNSHU_VIDEO_MODE: '1', TASK_POLL_MAX_FAILURES: '0', TASK_TIMEOUT_MINUTES: '0', PYROSCOPE_URL: '',
    DEFAULT_LANGUAGE: 'zh-CN', MEMORY_CACHE_ENABLED: 'true', NODE_TYPE: 'master',
  });
  // Payment migration is an explicit, independent opt-in. The adapter checks
  // its private file and merchant readiness again; the isolated database,
  // identity, proxy and model configuration above must never be inherited.
  if (environment.YUNSHU_PAYMENT_CONFIG) {
    const configPath = environment.YUNSHU_PAYMENT_CONFIG;
    if (typeof configPath !== 'string' || !isAbsolute(configPath) || /[\u0000-\u001f\u007f]/.test(configPath)) throw new Error('Payment configuration requires an absolute private path');
    env.YUNSHU_PAYMENT_CONFIG = configPath;
    for (const key of ['WECHAT_PAY_ENABLED', 'WECHAT_APP_ID', 'WECHAT_MCH_ID', 'WECHAT_API_V3_KEY', 'WECHAT_MERCHANT_SERIAL', 'WECHAT_MERCHANT_PRIVATE_KEY_PATH', 'WECHAT_PLATFORM_PUBLIC_KEY_ID', 'WECHAT_PLATFORM_PUBLIC_KEY_PATH', 'WECHAT_NOTIFY_URL', 'WECHAT_API_BASE']) {
      if (typeof environment[key] === 'string') env[key] = environment[key];
    }
  }
  return { dataDirectory, binary: join(dataDirectory, 'bin', 'ecommerce-api'), args: ['--log-dir', join(dataDirectory, 'logs')], env };
}

export async function startGateway({ environment = process.env, directory = runtimeDirectory, spawnImpl = spawn, ensureWorkerImpl = ensureOssWorker, processRef = process } = {}) {
  const plan = gatewayPlan({ environment, directory });
  await access(plan.binary, constants.X_OK);
  await mkdir(plan.dataDirectory, { recursive: true, mode: 0o700 });
  if ((await lstat(plan.dataDirectory)).isSymbolicLink()) throw new Error('The isolated runtime directory must not be a symlink');
  await chmod(plan.dataDirectory, 0o700);
  try { await stat(join(plan.dataDirectory, '.env')); throw new Error('The isolated runtime directory must not contain .env'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const secretsFile = join(plan.dataDirectory, 'runtime-secrets.json');
  for (const file of [secretsFile, plan.env.SQLITE_PATH]) {
    try { if (!(await lstat(file)).isFile()) throw new Error('Isolated state must be regular files'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  try {
    await writeFile(secretsFile, JSON.stringify({ session: randomBytes(32).toString('hex'), crypto: randomBytes(32).toString('hex') }), { mode: 0o600, flag: 'wx' });
  } catch (error) { if (error.code !== 'EEXIST') throw error; }
  await chmod(secretsFile, 0o600);
  const secrets = JSON.parse(await readFile(secretsFile, 'utf8'));
  if (![secrets.session, secrets.crypto].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) throw new Error('Invalid isolated runtime secrets');
  plan.env.SESSION_SECRET = secrets.session;
  plan.env.CRYPTO_SECRET = secrets.crypto;
  let archiveWorker, child, finished = false, cleanupPromise;
  const controller = new AbortController();
  const signalHandlers = new Map();
  const removeSignals = () => { for (const [signal, handler] of signalHandlers) processRef.removeListener(signal, handler); };
  const cleanup = () => {
    cleanupPromise ||= (async () => { removeSignals(); if (archiveWorker?.owned) await archiveWorker.close(); })();
    return cleanupPromise;
  };
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const handler = () => { controller.abort(); if (child && !finished) child.kill(signal); };
    signalHandlers.set(signal, handler); processRef.once(signal, handler);
  }
  try {
    archiveWorker = await ensureWorkerImpl({ runtimeDirectory: directory, environment, signal: controller.signal });
    controller.signal.throwIfAborted();
    if (archiveWorker) plan.env.YUNSHU_OSS_BRIDGE_CONFIG = join(plan.dataDirectory, 'oss', 'bridge.json');
    processRef.stdout.write(`云枢视频本地网关 http://127.0.0.1:${plan.env.PORT}；独立本地库；不执行账号、渠道或凭据导入\n`);
    child = spawnImpl(plan.binary, plan.args, { cwd: plan.dataDirectory, env: plan.env, stdio: 'inherit' });
    const settle = (code, errored = false) => {
      if (finished) return;
      finished = true;
      processRef.exitCode = code ?? 1;
      if (errored) processRef.stderr.write('Local gateway failed to start\n');
      void cleanup().catch(() => { processRef.stderr.write('Local archive child cleanup failed\n'); processRef.exitCode = 1; });
    };
    child.once('error', () => settle(1, true));
    child.once('exit', code => settle(code));
    return child;
  } catch (error) { await cleanup(); throw error; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--dry-run')) {
    const plan = gatewayPlan();
    process.stdout.write(JSON.stringify({ binary: plan.binary, cwd: plan.dataDirectory, host: plan.env.HOST, port: plan.env.PORT, database: plan.env.SQLITE_PATH, inheritedDatabaseConnections: false, importedCredentials: ['WECHAT_API_V3_KEY', 'WECHAT_MERCHANT_PRIVATE_KEY_PATH'].some(key => Boolean(plan.env[key])), paymentAdapterOptIn: Boolean(plan.env.YUNSHU_PAYMENT_CONFIG) }, null, 2) + '\n');
  } else await startGateway();
}
