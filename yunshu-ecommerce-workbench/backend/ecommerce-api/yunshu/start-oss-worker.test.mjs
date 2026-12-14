import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureOssWorker } from './start-oss-worker.mjs';
import { gatewayPlan, startGateway } from './start-gateway.mjs';

const token = 'fixture-service-token-'.repeat(3);
const refused = () => new TypeError('Fixture unavailable', { cause: { code: 'ECONNREFUSED' } });
const healthy = () => Response.json({ status: 'ok', enabled: true, sources: [{ id: 'local', status: 'ready' }] });

class Child extends EventEmitter {
  exitCode = null;
  signalCode = null;
  signals = [];
  kill(signal) {
    this.signals.push(signal);
    queueMicrotask(() => this.finish(null, signal));
    return true;
  }
  finish(code, signal = null) {
    this.exitCode = code; this.signalCode = signal;
    this.emit('exit', code, signal); this.emit('close', code, signal);
  }
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-archive-launch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateDir = join(directory, '.data', 'oss');
  await mkdir(stateDir, { recursive: true });
  const configFile = join(stateDir, 'fixture-config.json');
  const launchPath = join(stateDir, 'worker-config.json');
  const tokenPath = join(stateDir, 'service-token');
  const launch = { stateDir, configFile, sources: [{ id: 'local', dataDir: join(directory, 'source') }] };
  await writeFile(launchPath, JSON.stringify(launch), { mode: 0o600 });
  await writeFile(tokenPath, token, { mode: 0o600 });
  await mkdir(join(directory, '.data', 'bin'));
  await writeFile(join(directory, '.data', 'bin', 'ecommerce-api'), 'unused fixture executable', { mode: 0o700 });
  const processRef = new EventEmitter();
  processRef.stdout = { write() {} };
  processRef.stderr = { write() {} };
  processRef.exitCode = undefined;
  return { directory, stateDir, launchPath, tokenPath, launch, processRef };
}

test('reuses an authenticated existing worker without spawning or stopping it', async t => {
  const f = await fixture(t);
  let spawnCalls = 0;
  const handle = await ensureOssWorker({ runtimeDirectory: f.directory, fetchImpl: async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:4182/health');
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    assert.equal(options.redirect, 'error');
    return healthy();
  }, spawnImpl: () => { spawnCalls++; throw new Error('Must not spawn'); } });
  assert.equal(handle.owned, false);
  await handle.close(); await handle.close();
  assert.equal(spawnCalls, 0);
});

test('does nothing when the project archive launch configuration is absent', async t => {
  const f = await fixture(t); await unlink(f.launchPath);
  const result = await ensureOssWorker({ runtimeDirectory: f.directory, fetchImpl: () => { throw new Error('Must not probe'); }, spawnImpl: () => { throw new Error('Must not spawn'); } });
  assert.equal(result, null);
});

for (const [name, fetchImpl] of [
  ['unauthorized service', async () => Response.json({}, { status: 401 })],
  ['disabled service', async () => Response.json({ status: 'ok', enabled: false, sources: [{ id: 'local' }] })],
  ['different sources', async () => Response.json({ status: 'ok', enabled: true, sources: [{ id: 'other' }] })],
  ['non-worker response', async () => Response.json({ enabled: true, sources: [{ id: 'local' }] })],
  ['unreachable occupied port', async () => { throw new Error('Fixture health timeout'); }],
]) test(`does not spawn or stop anything when 4182 has ${name}`, async t => {
  const f = await fixture(t); let spawned = false;
  await assert.rejects(ensureOssWorker({ runtimeDirectory: f.directory, fetchImpl, spawnImpl: () => { spawned = true; return new Child(); } }));
  assert.equal(spawned, false);
});

test('stops only the child it started, awaits its exit, and cleans it up only once', async t => {
  const f = await fixture(t); const child = new Child(); let fetches = 0;
  const handle = await ensureOssWorker({ runtimeDirectory: f.directory,
    environment: { PATH: '/fixture/bin', SQL_DSN: 'do-not-inherit', OSS_ACCESS_KEY_SECRET: 'unused-fixture-value' },
    fetchImpl: async () => { if (!fetches++) throw refused(); return healthy(); },
    spawnImpl: (_binary, args, options) => {
      assert.deepEqual(args, [join(f.directory, 'oss-worker.mjs')]);
      assert.equal(options.env.SQL_DSN, undefined);
      assert.equal(options.env.OSS_ACCESS_KEY_SECRET, undefined);
      assert.equal(options.env.YUNSHU_OSS_CONFIG, f.launch.configFile);
      return child;
    },
  });
  assert.equal(handle.owned, true);
  await Promise.all([handle.close(), handle.close()]);
  assert.deepEqual(child.signals, ['SIGTERM']);
  assert.deepEqual(await handle.exited, { code: null, signal: 'SIGTERM' });
});

test('startup timeout waits for its own child to exit before rejecting', async t => {
  const f = await fixture(t); const child = new Child();
  await assert.rejects(ensureOssWorker({ runtimeDirectory: f.directory, fetchImpl: async () => { throw refused(); }, spawnImpl: () => child, delayImpl: async () => {}, attempts: 2 }), /startup timed out/);
  assert.deepEqual(child.signals, ['SIGTERM']);
  assert.equal(child.signalCode, 'SIGTERM');
});

test('a failed spawn that emits error without exit rejects without hanging', async t => {
  const f = await fixture(t); const child = new Child();
  await assert.rejects(ensureOssWorker({ runtimeDirectory: f.directory, fetchImpl: async () => { throw refused(); }, spawnImpl: () => { queueMicrotask(() => child.emit('error', new Error('Fixture spawn failure'))); return child; }, delayImpl: async () => {} }), /failed to start/);
  assert.deepEqual(child.signals, []);
});

test('recognizes a child terminated by a signal before startup completes', async t => {
  const f = await fixture(t); const child = new Child(); let fetches = 0;
  await assert.rejects(ensureOssWorker({ runtimeDirectory: f.directory, fetchImpl: async () => { if (!fetches++) throw refused(); return healthy(); }, spawnImpl: () => { queueMicrotask(() => child.finish(null, 'SIGKILL')); return child; } }), /failed to start/);
  assert.deepEqual(child.signals, []);
});

test('aborting startup terminates and reaps its own archive child', async t => {
  const f = await fixture(t); const child = new Child(); const controller = new AbortController();
  await assert.rejects(ensureOssWorker({ runtimeDirectory: f.directory, signal: controller.signal, fetchImpl: async () => { throw refused(); }, spawnImpl: () => child, delayImpl: async (_milliseconds, signal) => { controller.abort(); signal.throwIfAborted(); } }), { name: 'AbortError' });
  assert.deepEqual(child.signals, ['SIGTERM']);
});

for (const kind of ['symlink', 'public-permissions', 'oversized', 'empty']) test(`rejects ${kind} private launch files before any service operation`, async t => {
  const f = await fixture(t); await unlink(f.launchPath);
  if (kind === 'symlink') {
    const other = join(f.directory, 'other.json'); await writeFile(other, JSON.stringify(f.launch), { mode: 0o600 }); await symlink(other, f.launchPath);
  } else await writeFile(f.launchPath, kind === 'empty' ? '' : kind === 'oversized' ? 'x'.repeat(16385) : JSON.stringify(f.launch), { mode: kind === 'public-permissions' ? 0o644 : 0o600 });
  let operated = false;
  await assert.rejects(ensureOssWorker({ runtimeDirectory: f.directory, fetchImpl: () => { operated = true; return healthy(); }, spawnImpl: () => { operated = true; return new Child(); } }));
  assert.equal(operated, false);
});

test('gateway exit preserves a shared worker and removes its signal listeners', async t => {
  const f = await fixture(t); const child = new Child(); let closed = 0;
  await startGateway({ directory: f.directory, environment: {}, processRef: f.processRef, spawnImpl: () => child, ensureWorkerImpl: async () => ({ owned: false, close: async () => { closed++; } }) });
  child.finish(0); await Promise.resolve();
  assert.equal(closed, 0);
  assert.equal(f.processRef.exitCode, 0);
  assert.equal(f.processRef.listenerCount('SIGTERM'), 0);
  assert.equal(f.processRef.listenerCount('SIGINT'), 0);
});

test('gateway spawn errors clean up an owned worker once without unhandled cleanup rejection', async t => {
  const f = await fixture(t); const child = new Child(); let closed = 0, resolveClosed;
  const completion = new Promise(resolve => { resolveClosed = resolve; });
  await startGateway({ directory: f.directory, environment: {}, processRef: f.processRef, spawnImpl: () => child, ensureWorkerImpl: async () => ({ owned: true, close: async () => { closed++; resolveClosed(); } }) });
  child.emit('error', new Error('Fixture gateway failure')); child.finish(1);
  await completion;
  assert.equal(closed, 1); assert.equal(f.processRef.exitCode, 1);
  assert.equal(f.processRef.listenerCount('SIGTERM'), 0);
});

test('gateway synchronous spawn failure awaits owned worker cleanup before returning failure', async t => {
  const f = await fixture(t); let closed = false;
  await assert.rejects(startGateway({ directory: f.directory, environment: {}, processRef: f.processRef, spawnImpl: () => { throw new Error('Fixture synchronous spawn'); }, ensureWorkerImpl: async () => ({ owned: true, close: async () => { closed = true; } }) }), /synchronous spawn/);
  assert.equal(closed, true); assert.equal(f.processRef.listenerCount('SIGTERM'), 0);
});

test('gateway shutdown forwards its signal and reaps its owned archive worker after gateway exit', async t => {
  const f = await fixture(t); const child = new Child(); let resolveClosed;
  const closed = new Promise(resolve => { resolveClosed = resolve; });
  await startGateway({ directory: f.directory, environment: {}, processRef: f.processRef, spawnImpl: () => child, ensureWorkerImpl: async () => ({ owned: true, close: async () => { resolveClosed(); } }) });
  f.processRef.emit('SIGTERM'); await closed;
  assert.deepEqual(child.signals, ['SIGTERM']);
  assert.equal(f.processRef.listenerCount('SIGINT'), 0);
});

test('a shutdown during gateway startup closes a newly owned worker without launching the gateway', async t => {
  const f = await fixture(t); let spawned = false, closed = false;
  await assert.rejects(startGateway({ directory: f.directory, environment: {}, processRef: f.processRef, spawnImpl: () => { spawned = true; return new Child(); }, ensureWorkerImpl: async () => { f.processRef.emit('SIGTERM'); return { owned: true, close: async () => { closed = true; } }; } }), { name: 'AbortError' });
  assert.equal(spawned, false); assert.equal(closed, true); assert.equal(f.processRef.listenerCount('SIGTERM'), 0);
});

test('gateway port 4182 is reserved and invalid ports are rejected before starting any archive service', async () => {
  assert.throws(() => gatewayPlan({ environment: { YUNSHU_GATEWAY_PORT: '4182' } }), /Invalid independent gateway port/);
  let started = false;
  await assert.rejects(startGateway({ environment: { YUNSHU_GATEWAY_PORT: '4182' }, ensureWorkerImpl: async () => { started = true; } }), /Invalid independent gateway port/);
  assert.equal(started, false);
});
