import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createRuntime } from './runtime.mjs';
import { gatewayPlan } from './start-gateway.mjs';

test('fresh isolated Go gateway boots twice and composes with existing read-only Web API', { timeout: 60000 }, async t => {
  const binary = join(dirname(fileURLToPath(import.meta.url)), '.data/bin/ecommerce-api');
  await access(binary);
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-video-backend-'));
  const reserve = http.createServer();
  await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve));
  const port = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const plan = gatewayPlan({ environment: { PATH: process.env.PATH, YUNSHU_GATEWAY_PORT: String(port) }, directory });
  const environment = { ...plan.env, SQLITE_PATH: join(directory, 'gateway.db'), SESSION_SECRET: randomBytes(32).toString('hex'), CRYPTO_SECRET: randomBytes(32).toString('hex') };
  let child;
  let exitPromise;
  let exited;
  let output = '';
  async function stop() {
    if (!child || exited) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    try { await exitPromise; } finally { clearTimeout(timer); }
  }
  t.after(async () => { await stop(); await rm(directory, { recursive: true, force: true }); });
  for (let boot = 0; boot < 2; boot++) {
    child = spawn(binary, ['--log-dir', join(directory, 'logs')], { cwd: directory, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    exited = false;
    exitPromise = once(child, 'exit').then(value => { exited = true; return value; });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output = (output + data).slice(-8192); });
    let ready = false;
    for (let attempt = 0; attempt < 100 && !exited; attempt++) {
      try {
        const response = await fetch(origin + '/api/status', { signal: AbortSignal.timeout(500) });
        ready = response.ok && (await response.json()).success === true;
      } catch { /* Wait only for this isolated child. */ }
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, 'isolated gateway must start without external credentials');
    const capabilities = await (await fetch(origin + '/api/yunshu-video/capabilities')).json();
    assert.equal(capabilities.product, '云枢视频');
    assert.equal(capabilities.features.payments, false);
    assert.equal(capabilities.video.execution, 'node-direct');
    assert.equal((await (await fetch(origin + '/api/setup')).json()).data.status, false, 'no administrator was silently created');
    assert.equal((await fetch(origin + '/v1/models')).status, 401);
    assert.equal((await fetch(origin + '/toapis/v1/uploads/images', { method: 'POST' })).status, 401);
    const payment = await fetch(origin + '/api/user/pay', { method: 'POST' });
    assert.equal(payment.status, 404);
    assert.equal((await payment.json()).error.code, 'FEATURE_DISABLED');
    if (boot === 1) {
      const facade = createRuntime({ gatewayOrigin: origin });
      await new Promise(resolve => facade.listen(0, '127.0.0.1', resolve));
      try {
        const facadeOrigin = `http://127.0.0.1:${facade.address().port}`;
        const health = await (await fetch(facadeOrigin + '/api/health')).json();
        assert.equal(health.status, 'ok');
        assert.ok(health.runtime.generation);
        const models = await (await fetch(facadeOrigin + '/api/models')).json();
        assert.ok(Array.isArray(models.images));
        assert.ok(Array.isArray(models.videos));
        assert.equal(models.videos.find(model => model.id === 'minimax-h3').protocol, 'metaso-h3');
        assert.equal((await fetch(facadeOrigin + '/v1/models')).status, 401);
        assert.equal((await fetch(facadeOrigin + '/toapis/v1/images/generations', { method: 'POST' })).status, 503);
      } finally { await new Promise(resolve => facade.close(resolve)); }
    }
    await stop();
    assert.equal((await exitPromise)[0], 0, 'isolated gateway must stop gracefully');
  }
  assert.equal(output.includes(environment.SESSION_SECRET), false);
  assert.equal(output.includes(environment.CRYPTO_SECRET), false);
});
