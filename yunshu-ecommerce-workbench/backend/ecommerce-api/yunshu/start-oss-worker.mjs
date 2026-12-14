import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const directory = dirname(fileURLToPath(import.meta.url));
async function privateFile(path) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || !info.size || (info.mode & 0o077) || info.size > 16384 || typeof process.getuid === 'function' && info.uid !== process.getuid()) throw new Error();
    const buffer = Buffer.alloc(16385); let length = 0;
    while (length < buffer.length) { const { bytesRead } = await file.read(buffer, length, buffer.length - length, length); if (!bytesRead) break; length += bytesRead; }
    if (length > 16384) throw new Error();
    return buffer.subarray(0, length).toString('utf8');
  } catch (error) {
    const safe = new Error('Invalid private archive launch file');
    if (error.code === 'ENOENT') safe.code = 'ENOENT';
    throw safe;
  } finally { await file?.close(); }
}

// Reuse only the service authenticated with this instance's private token.
export async function ensureOssWorker({ runtimeDirectory = directory, environment = process.env, fetchImpl = fetch, spawnImpl = spawn, delayImpl = (milliseconds, signal) => delay(milliseconds, undefined, { signal }), signal, attempts = 40, pollMs = 200, stopTimeoutMs = 10_000 } = {}) {
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 100 || !Number.isFinite(pollMs) || pollMs < 0 || !Number.isFinite(stopTimeoutMs) || stopTimeoutMs < 1) throw new Error('Invalid archive startup options');
  signal?.throwIfAborted();
  const launchPath = join(runtimeDirectory, '.data', 'oss', 'worker-config.json');
  let launch;
  try { launch = JSON.parse(await privateFile(launchPath)); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!Array.isArray(launch.sources) || !launch.sources.length || !isAbsolute(launch.stateDir) || !isAbsolute(launch.configFile)) throw new Error('Invalid archive launch configuration');
  const token = (await privateFile(join(launch.stateDir, 'service-token'))).trim();
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw new Error('Invalid archive service token');
  async function health() {
    signal?.throwIfAborted();
    const signals = [AbortSignal.timeout(1000), signal].filter(Boolean);
    const response = await fetchImpl('http://127.0.0.1:4182/health', { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.any(signals) });
    if (!response.ok) throw new Error('Archive port is occupied by another service');
    const status = await response.json();
    signal?.throwIfAborted();
    if (status.status !== 'ok' || !status.enabled || launch.sources.some(source => !status.sources?.some(item => item.id === source.id))) throw new Error('Archive service configuration differs');
    return true;
  }
  try { await health(); return { owned: false, close: async () => {} }; }
  catch (error) { if (error.cause?.code !== 'ECONNREFUSED') throw error; }
  signal?.throwIfAborted();
  const env = {};
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'SYSTEMROOT', 'COMSPEC']) if (environment[key] !== undefined) env[key] = environment[key];
  Object.assign(env, { YUNSHU_OSS_CONFIG: launch.configFile, YUNSHU_OSS_STATE: launch.stateDir, YUNSHU_OSS_SOURCES: JSON.stringify(launch.sources) });
  const child = spawnImpl(process.execPath, [join(runtimeDirectory, 'oss-worker.mjs')], { cwd: runtimeDirectory, env, stdio: 'inherit' });
  let ended = false, failed = false, closePromise;
  const exited = new Promise(resolve => {
    child.once('exit', (code, exitSignal) => { ended = true; resolve({ code, signal: exitSignal }); });
    // Failed spawns emit error and close, but do not have to emit exit.
    child.once('error', () => { failed = true; ended = true; resolve({ code: 1, signal: null }); });
  });
  async function waitForExit() {
    if (ended) return;
    let timeout;
    try { await Promise.race([exited, new Promise(resolve => { timeout = setTimeout(resolve, stopTimeoutMs); })]); }
    finally { clearTimeout(timeout); }
  }
  const close = () => {
    closePromise ||= (async () => {
      if (ended) return;
      child.kill('SIGTERM');
      await waitForExit();
      if (!ended) { child.kill('SIGKILL'); await waitForExit(); }
      if (!ended) throw new Error('Archive child did not exit');
    })();
    return closePromise;
  };
  try {
    for (let attempt = 0; attempt < attempts; attempt++) {
      signal?.throwIfAborted();
      if (failed || ended) throw new Error('Archive service failed to start');
      try {
        await health();
        if (failed || ended) throw new Error('Archive service failed to start');
        return { owned: true, close, exited };
      } catch (error) { if (error.cause?.code !== 'ECONNREFUSED') throw error; }
      await delayImpl(pollMs, signal);
    }
    throw new Error('Archive service startup timed out');
  } catch (error) { await close(); throw error; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController();
  let worker;
  const stop = () => { controller.abort(); void worker?.close().catch(() => { process.exitCode = 1; }); };
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, stop);
  const removeSignals = () => { for (const signal of ['SIGTERM', 'SIGINT']) process.removeListener(signal, stop); };
  try {
    worker = await ensureOssWorker({ signal: controller.signal });
    if (!worker) throw new Error('Archive storage is not configured');
    if (!worker.owned) { process.stdout.write('Archive service already running\n'); removeSignals(); }
    else void worker.exited.then(result => { process.exitCode = result.code ?? (controller.signal.aborted ? 0 : 1); removeSignals(); });
  } catch { removeSignals(); process.stderr.write('Archive service startup failed; check its private configuration\n'); process.exitCode = 1; }
}
