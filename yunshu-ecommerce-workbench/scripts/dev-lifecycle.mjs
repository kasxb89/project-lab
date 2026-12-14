import { access, open, readFile, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, join, isAbsolute } from 'node:path';
import { parseEnv } from 'node:util';
import { spawn } from 'node:child_process';
import { LocalSpeechClient } from '../server/providers/speech.mjs';
import { productionProviderMode } from '../server/provider-mode.mjs';

const localProviders = new Set(['local-http', 'local', 'qwen-local']);
const owned = Symbol('development-owned-child');
const installation = '本地声音运行时或模型未安装，工作台仍可使用；需要声音功能时请运行 sh scripts/setup-voice.sh。';
const plainObject = value => value && typeof value === 'object' && !Array.isArray(value);

/** Match Node's env-file precedence without printing or mutating caller secrets. */
export async function readDevelopmentEnvironment(root, inherited = process.env) {
  let file = {};
  try { file = parseEnv(await readFile(join(root, '.env'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('本地环境配置无法读取，请检查 .env 文件。'); }
  const environment = { ...file, ...inherited };
  return { ...environment, PROVIDER_MODE: productionProviderMode(environment.PROVIDER_MODE) };
}

/** Public plan contains paths and flags, never keys or the complete environment. */
export function localVoicePlan(root, env, platform = process.platform) {
  const provider = env.SPEECH_PROVIDER || 'local-http';
  if (!localProviders.has(provider)) return { eligible: false, reason: 'provider' };
  let target;
  try { target = new URL(env.SPEECH_API_BASE_URL || 'http://127.0.0.1:4191'); }
  catch { return { eligible: false, reason: 'target' }; }
  if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) || target.port !== '4191' ||
    target.pathname !== '/' || target.username || target.password || target.search || target.hash) return { eligible: false, reason: 'target' };
  const backend = env.VOICE_BACKEND || (platform === 'darwin' ? 'mlx' : 'cuda');
  const modelPath = value => value && !(isAbsolute(value) || value.startsWith('.')) ? undefined : resolve(root, value || '.');
  const dataDir = resolve(root, env.DATA_DIR || '.data');
  return { eligible: true, baseUrl: target.origin, host: target.hostname === '[::1]' ? '::1' : '127.0.0.1', backend,
    pythonPath: join(root, '.venv-voice', 'bin', 'python'),
    ttsPath: modelPath(env.VOICE_MODEL || (backend === 'mlx' ? join(root, '.models/qwen3-tts-0.6b') : join(root, '.models/qwen3-tts-cuda'))),
    asrPath: modelPath(env.VOICE_ASR_MODEL || join(root, '.models/whisper-small')),
    asrRequired: env.ASR_ENABLED === '1',
    voiceDataDir: resolve(root, env.VOICE_DATA_DIR || join(dataDir, 'voice')),
    tokenFile: resolve(root, env.SPEECH_TOKEN_FILE || join(dataDir, 'voice', 'service-token')),
  };
}

async function usableFile(path) {
  if (!path) return false;
  try { const value = await stat(path); return value.isFile() && value.size > 0; } catch { return false; }
}
async function installedWeights(directory) {
  if (!directory || !(await usableFile(join(directory, 'config.json')))) return false;
  if (await usableFile(join(directory, 'model.safetensors')) || await usableFile(join(directory, 'weights.npz'))) return true;
  try {
    const index = JSON.parse(await readFile(join(directory, 'model.safetensors.index.json'), 'utf8'));
    if (!plainObject(index.weight_map)) return false;
    const files = [...new Set(Object.values(index.weight_map))];
    if (!files.length || files.some(name => typeof name !== 'string' || !/^[\w.-]+\.safetensors$/.test(name))) return false;
    return (await Promise.all(files.map(name => usableFile(join(directory, name))))).every(Boolean);
  } catch { return false; }
}
export async function localVoiceInstalled(plan) {
  try { await access(plan.pythonPath, constants.X_OK); } catch { return false; }
  if (!['mlx', 'cuda'].includes(plan.backend) || plan.asrRequired && plan.backend !== 'mlx') return false;
  // Whisper runs independently; missing synthesis weights must not disable
  // installed local transcription when ASR is explicitly enabled.
  if (plan.asrRequired) return await installedWeights(plan.asrPath);
  if (!(await installedWeights(plan.ttsPath)) || !(await usableFile(join(plan.ttsPath, 'tokenizer_config.json'))) || !(await usableFile(join(plan.ttsPath, 'vocab.json')))) return false;
  if (!(await installedWeights(join(plan.ttsPath, 'speech_tokenizer')))) return false;
  return true;
}

async function checkVoiceHealth(client, plan, signal) {
  const health = await client.health({ signal });
  if (plan.asrRequired && (!health.asr.installed || health.asr.supported === false)) throw new Error('Local transcription model is unavailable');
  return health;
}

function connectionRefused(error, depth = 0) {
  if (!error || depth > 5) return false;
  if (error.code === 'ECONNREFUSED') return true;
  if (Array.isArray(error.errors) && error.errors.length) return error.errors.every(value => connectionRefused(value, depth + 1));
  return connectionRefused(error.cause, depth + 1);
}
async function probePort(plan, fetchImpl, signal) {
  try {
    const response = await fetchImpl(`${plan.baseUrl}/health`, { method: 'GET', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(1500)]) : AbortSignal.timeout(1500), redirect: 'error' });
    await response.body?.cancel().catch(() => {});
    return 'present'; // Includes 401 and unrelated HTTP services; never claim the port.
  } catch (error) {
    if (signal?.aborted) return 'cancelled';
    return connectionRefused(error) ? 'absent' : 'unknown';
  }
}
function ownChild(child, name, grouped) {
  const record = { [owned]: true, child, name, grouped, done: false, code: undefined };
  record.closed = new Promise(resolveClosed => {
    child.once('error', () => { record.spawnFailed = true; });
    child.once('close', code => { record.done = true; record.code = code; resolveClosed(code); });
  });
  child.stdout?.resume(); child.stderr?.resume();
  return record;
}
const defaultKill = (record, signal) => {
  if (record.done || record.child.exitCode !== undefined && record.child.exitCode !== null || record.child.signalCode) return;
  try { if (record.grouped && record.child.pid) process.kill(-record.child.pid, signal); else record.child.kill(signal); }
  catch { /* This launcher can only signal a child it created. */ }
};
async function waitClosed(record, milliseconds) {
  if (record.done) return true;
  let timer;
  try { return await Promise.race([record.closed.then(() => true), new Promise(resolveWait => { timer = setTimeout(() => resolveWait(false), milliseconds); })]); }
  finally { clearTimeout(timer); }
}

/** Wait for SQLite/HTTP shutdown before escalation; only receives owned records. */
export async function stopOwnedChild(record, { killImpl = defaultKill, graceMs = 20000, killGraceMs = 2000 } = {}) {
  if (!record?.[owned] || record.done) return;
  killImpl(record, 'SIGTERM');
  if (await waitClosed(record, graceMs)) return;
  killImpl(record, 'SIGKILL');
  await waitClosed(record, killGraceMs);
}

function workerEnvironment(env, plan) {
  const safe = {};
  for (const [key, value] of Object.entries(env)) if (/^(?:VOICE_|HF_|MLX_|TRANSFORMERS_|OMP_|OPENBLAS_|MKL_)/.test(key) || ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'SYSTEMROOT', 'USERPROFILE', 'DYLD_LIBRARY_PATH', 'LD_LIBRARY_PATH', 'FFMPEG_PATH'].includes(key)) safe[key] = value;
  return { ...safe, VOICE_HOST: plan.host, VOICE_PORT: '4191', VOICE_BACKEND: plan.backend, VOICE_MODEL: plan.ttsPath, VOICE_ASR_MODEL: plan.asrPath,
    VOICE_DATA_DIR: plan.voiceDataDir, VOICE_SERVICE_TOKEN_FILE: plan.tokenFile,
    ...(env.SPEECH_API_KEY?.trim() ? { VOICE_SERVICE_TOKEN: env.SPEECH_API_KEY.trim() } : {}),
    HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', PYTHONDONTWRITEBYTECODE: '1' };
}
function credentialConfigurationMatches(env, plan, root) {
  const speech = env.SPEECH_API_KEY?.trim(), voice = env.VOICE_SERVICE_TOKEN?.trim();
  if (voice && (!speech || speech !== voice)) return false;
  if (!speech && env.VOICE_SERVICE_TOKEN_FILE && resolve(root, env.VOICE_SERVICE_TOKEN_FILE) !== plan.tokenFile) return false;
  return true;
}
const sleep = (milliseconds, signal) => new Promise(resolveSleep => {
  if (signal?.aborted) { resolveSleep(); return; }
  const stop = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); resolveSleep(); };
  const timer = setTimeout(stop, milliseconds);
  signal?.addEventListener('abort', stop, { once: true });
});

/** Existing workers are probed/authenticated, never spawned, loaded or terminated. */
export async function startLocalVoice({ root, env, fetchImpl = fetch, spawnImpl = spawn, killImpl = defaultKill, signal, message = console.log,
  platform = process.platform, healthWaitMs = 15000, pollMs = 300, graceMs = 20000, killGraceMs = 2000 } = {}) {
  const plan = localVoicePlan(root, env, platform);
  if (!plan.eligible) return { status: 'skipped', reason: plan.reason };
  const port = await probePort(plan, fetchImpl, signal);
  if (port === 'cancelled') return { status: 'cancelled' };
  const client = new LocalSpeechClient({ baseUrl: plan.baseUrl, apiKey: env.SPEECH_API_KEY, tokenFile: plan.tokenFile, fetchImpl, timeoutMs: 1500 });
  if (port !== 'absent') {
    if (port === 'present') {
      try { await checkVoiceHealth(client, plan, signal); message('已有本地声音服务已通过健康与内部授权检查，将直接复用。'); return { status: 'reused' }; }
      catch { if (signal?.aborted) return { status: 'cancelled' }; }
    }
    message('本地声音端口已有服务或状态未确认，未启动重复进程；请检查内部凭据和声音服务配置，工作台继续启动。');
    return { status: 'unverified' };
  }
  if (!credentialConfigurationMatches(env, plan, root)) {
    message('声音服务与业务服务的内部凭据配置不一致；请统一 SPEECH_API_KEY 与声音凭据，工作台继续启动。');
    return { status: 'unverified' };
  }
  if (!(await localVoiceInstalled(plan))) { message(installation); return { status: 'not-installed' }; }
  if (signal?.aborted) return { status: 'cancelled' };
  let record;
  try {
    const grouped = platform !== 'win32';
    record = ownChild(spawnImpl('sh', ['scripts/start-voice.sh'], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'], detached: grouped, env: workerEnvironment(env, plan) }), 'voice', grouped);
    const deadline = Date.now() + healthWaitMs;
    while (!signal?.aborted && !record.done && Date.now() < deadline) {
      try {
        await checkVoiceHealth(client, plan, signal);
        if (!record.done && !signal?.aborted) { message('本地声音服务已自动启动，首次配音或转写时会加载已安装模型。'); return { status: 'started', record }; }
      } catch { /* Local startup health/auth only: no inference or download. */ }
      if (!record.done) await Promise.race([sleep(pollMs, signal), record.closed]);
    }
  } catch { /* Report a fixed message rather than paths, environment or secrets. */ }
  await stopOwnedChild(record, { killImpl, graceMs, killGraceMs });
  if (signal?.aborted) return { status: 'cancelled' };
  message('本地声音服务自动启动未成功，工作台继续打开；可运行 sh scripts/start-voice.sh 检查运行环境。');
  return { status: 'failed' };
}

/** Launch and own only this invocation's children; supports an existing app. */
export async function startDevelopment({ root, env, voiceOnly = false, web = true, fetchImpl = fetch, spawnImpl = spawn, killImpl = defaultKill,
  signal, message = console.log, platform = process.platform, graceMs = 20000, killGraceMs = 2000, healthWaitMs = 15000, pollMs = 300 } = {}) {
  env = { ...env, PROVIDER_MODE: productionProviderMode(env?.PROVIDER_MODE) };
  const managementMode = env.ECOMMERCE_MANAGEMENT_MODE || 'remote';
  if (!['local', 'remote'].includes(managementMode)) throw new Error('ECOMMERCE_MANAGEMENT_MODE 须为 local 或 remote');
  if (managementMode === 'local' && !env.ECOMMERCE_DATABASE_URL) throw new Error('本地电商-api 须配置独立的 PostgreSQL ECOMMERCE_DATABASE_URL');
  const apps = []; let voice, stopping = false, stopped, startup;
  let finish;
  const finished = new Promise(resolveFinished => { finish = resolveFinished; });
  const stop = code => {
    if (stopped) return stopped;
    stopping = true;
    stopped = (async () => {
      if (startup) await startup;
      // Node closes HTTP/jobs/SQLite before its close event. Keep voice alive
      // until business callbacks have stopped and the database lock is released.
      await Promise.all(apps.map(record => stopOwnedChild(record, { killImpl, graceMs, killGraceMs })));
      await stopOwnedChild(voice?.record, { killImpl, graceMs, killGraceMs });
      signal?.removeEventListener('abort', abort);
      finish(code ?? 0);
    })();
    return stopped;
  };
  const abort = () => { void stop(0); };
  signal?.addEventListener('abort', abort, { once: true });
  startup = startLocalVoice({ root, env, signal, fetchImpl, spawnImpl, killImpl, message, platform, graceMs, killGraceMs, healthWaitMs, pollMs });
  voice = await startup;
  if (signal?.aborted && !stopping) void stop(0);
  if (!stopping && !voiceOnly) {
    for (const [name, args] of [...(managementMode === 'local' ? [['management', ['scripts/start-management.mjs']]] : []), ['api', ['server/index.mjs']], ...(web ? [['web', ['node_modules/vite/bin/vite.js']]] : [])]) {
      try {
        const grouped = platform !== 'win32';
        const record = ownChild(spawnImpl(process.execPath, args, { cwd: root, env, stdio: 'inherit', detached: grouped }), name, grouped);
        apps.push(record);
        void record.closed.then(code => { if (!stopping) void stop(code || 0); });
      } catch { message('工作台子进程启动失败，请检查 Node 与依赖。'); void stop(1); break; }
    }
  }
  if (voice?.record) void voice.record.closed.then(() => {
    if (stopping) return;
    if (voiceOnly) void stop(voice.record.code || 0);
    else message('本次启动的声音服务已停止，工作台继续运行；声音功能可在重新启动后恢复。');
  });
  else if (voiceOnly && !stopping) { signal?.removeEventListener('abort', abort); finish(0); }
  return { stop, finished, voiceStatus: voice.status };
}
