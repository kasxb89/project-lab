import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createRuntime, loopbackOrigin } from './runtime.mjs';
import { gatewayPlan } from './start-gateway.mjs';
import { checkBackend } from './check.mjs';

async function listen(server, t) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}`;
}

async function send(origin, path, { method = 'GET', headers, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(origin, { path, method, headers }, response => {
      const parts = [];
      response.on('data', chunk => parts.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(parts).toString() }));
      response.on('error', reject);
    });
    request.on('error', reject);
    request.end(body);
  });
}

test('routes preserve Web credentials, bodies and cookies without sending them to gateway', async t => {
  const seen = { web: [], gateway: [] };
  const handler = target => async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    seen[target].push({ url: request.url, headers: request.headers, body: Buffer.concat(parts).toString() });
    response.writeHead(202, { 'Set-Cookie': ['workspace_session=abc; HttpOnly; SameSite=Lax', 'second=def'], 'Content-Type': 'application/json', Connection: 'x-private, keep-alive', 'X-Private': 'blocked', Authorization: 'never-return' });
    response.end(JSON.stringify({ target }));
  };
  const webOrigin = await listen(http.createServer(handler('web')), t);
  const gatewayOrigin = await listen(http.createServer(handler('gateway')), t);
  const runtimeOrigin = await listen(createRuntime({ webOrigin, gatewayOrigin, allowGatewayWrites: true }), t);
  const headers = { Cookie: 'workspace_session=owner-token; new_api_refresh=gateway-admin-token; new_api_has_session=1', Authorization: 'Bearer caller-token', 'Content-Type': 'application/json', Forwarded: 'for=forged', 'X-Forwarded-For': 'forged', 'X-Real-IP': 'forged', Connection: 'x-drop, close', 'X-Drop': 'drop' };
  const body = '{"n":1,"prompt":"exact body"}';
  const web = await send(runtimeOrigin, '/api/creative/jobs?test=1', { method: 'POST', headers: { ...headers, Origin: runtimeOrigin }, body });
  assert.equal(web.status, 202);
  assert.equal(web.body, '{"target":"web"}');
  assert.deepEqual(web.headers['set-cookie'], ['workspace_session=abc; HttpOnly; SameSite=Lax', 'second=def']);
  assert.equal(web.headers['x-private'], undefined);
  assert.equal(web.headers.authorization, undefined);
  assert.equal(seen.web.length, 1);
  assert.equal(seen.web[0].headers.cookie, 'workspace_session=owner-token');
  assert.equal(seen.web[0].headers.authorization, headers.Authorization);
  assert.equal(seen.web[0].headers.host, new URL(runtimeOrigin).host);
  assert.equal(seen.web[0].headers.origin, runtimeOrigin);
  assert.equal(seen.web[0].headers.forwarded, undefined);
  assert.equal(seen.web[0].headers['x-forwarded-for'], undefined);
  assert.equal(seen.web[0].headers['x-real-ip'], undefined);
  assert.equal(seen.web[0].headers['x-drop'], undefined);
  assert.equal(seen.web[0].body, body);
  const gateway = await send(runtimeOrigin, '/toapis/v1/images/generations', { method: 'POST', headers, body });
  assert.equal(gateway.status, 202);
  assert.equal(gateway.headers['set-cookie'], undefined);
  assert.equal(seen.gateway.length, 1);
  assert.equal(seen.gateway[0].headers.cookie, undefined);
  assert.equal(seen.gateway[0].headers.authorization, headers.Authorization);
  assert.equal(seen.gateway[0].body, body);
  await send(runtimeOrigin, '/api/user/login', { headers });
  assert.equal(seen.web.length, 2);
  assert.equal(seen.gateway.length, 1); // Management /api stays on the Web side.
});

test('gateway writes are opt-in and ambiguous paths never reach an upstream', async t => {
  let hits = 0;
  const upstream = await listen(http.createServer((request, response) => { hits++; response.end('ok'); }), t);
  const runtime = await listen(createRuntime({ webOrigin: upstream, gatewayOrigin: upstream }), t);
  for (const path of ['/v1/images/generations', '/toapis/v1/images/generations']) {
    const response = await send(runtime, path, { method: 'POST', body: 'x' });
    assert.equal(response.status, 503);
    assert.equal(JSON.parse(response.body).error.code, 'GATEWAY_WRITES_DISABLED');
  }
  for (const path of ['//v1/jobs', '/api/../v1/jobs', '/api/%2e%2e/v1/jobs', '/api%2fv1/jobs', '/api/%252e%252e/v1/jobs', '/v%31/models', '/api\\v1/jobs', '/api/%00', '/api/%ZZ']) {
    const response = await send(runtime, path);
    assert.equal(response.status, 400, path);
  }
  assert.equal((await send(runtime, '/api/health', { headers: { Host: 'evil.example' } })).status, 400);
  assert.equal((await send(runtime, '/api/health', { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal(hits, 0);
  assert.equal((await send(runtime, '/v1/models')).status, 200);
  assert.equal(hits, 1);
});

test('SSE is streamed before completion and keeps its status and event bytes', async t => {
  let finish;
  const completed = new Promise(resolve => { finish = resolve; });
  const upstream = await listen(http.createServer(async (request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    response.write('event: progress\ndata: {"progress":10}\n\n');
    await completed;
    response.end('event: done\ndata: {}\n\n');
  }), t);
  const runtime = await listen(createRuntime({ webOrigin: upstream, gatewayOrigin: upstream }), t);
  await new Promise((resolve, reject) => {
    const request = http.get(runtime + '/api/creative/jobs/id/events', response => {
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['content-type'], 'text/event-stream');
      let body = '';
      response.once('data', chunk => {
        assert.equal(chunk.toString(), 'event: progress\ndata: {"progress":10}\n\n');
        finish();
      });
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => { assert.equal(body, 'event: progress\ndata: {"progress":10}\n\nevent: done\ndata: {}\n\n'); resolve(); });
      response.on('error', reject);
    });
    request.on('error', reject);
  });
});

test('an ambiguous paid POST is never retried and network errors never echo credentials', async t => {
  let posts = 0;
  const upstream = await listen(http.createServer(async (request, response) => {
    for await (const part of request) { /* Accept the full body then lose the response. */ }
    posts++;
    response.destroy(new Error('Bearer do-not-return-this-key'));
  }), t);
  const runtime = await listen(createRuntime({ webOrigin: upstream, gatewayOrigin: upstream, allowGatewayWrites: true }), t);
  const response = await send(runtime, '/v1/tasks/image', { method: 'POST', headers: { Authorization: 'Bearer do-not-return-this-key' }, body: 'request' });
  assert.equal(response.status, 502);
  assert.equal(response.body, '{"error":{"code":"BACKEND_UNAVAILABLE"}}');
  assert.equal(posts, 1);
});

test('launcher ignores production configuration and fixes independent local state and recovery controls', () => {
  const plan = gatewayPlan({ directory: '/tmp/yunshu-test', environment: { PATH: '/bin', HOME: '/safe/home', PORT: '4174', HOST: '0.0.0.0', SQL_DSN: 'production', LOG_SQL_DSN: 'production-log', SQLITE_PATH: '/production.db', REDIS_CONN_STRING: 'redis://production', SESSION_SECRET: 'production-secret', CRYPTO_SECRET: 'production-secret', HTTP_PROXY: 'http://production', ENABLE_PPROF: 'true', YUNSHU_VIDEO_MODE: '0', TASK_POLL_MAX_FAILURES: '20', TASK_TIMEOUT_MINUTES: '20' } });
  assert.equal(plan.env.HOST, '127.0.0.1');
  assert.equal(plan.env.PORT, '4181');
  assert.equal(plan.env.SQLITE_PATH, '/tmp/yunshu-test/.data/gateway.db');
  assert.equal(plan.env.SQL_DSN, '');
  assert.equal(plan.env.LOG_SQL_DSN, '');
  assert.equal(plan.env.REDIS_CONN_STRING, '');
  assert.equal(plan.env.HTTP_PROXY, undefined);
  assert.equal(plan.env.SESSION_SECRET, undefined);
  assert.equal(plan.env.CRYPTO_SECRET, undefined);
  assert.equal(plan.env.ENABLE_PPROF, 'false');
  assert.equal(plan.env.YUNSHU_VIDEO_MODE, '1');
  assert.equal(plan.env.TASK_POLL_MAX_FAILURES, '0');
  assert.equal(plan.env.TASK_TIMEOUT_MINUTES, '0');
  assert.equal(plan.env.GENERATE_DEFAULT_TOKEN, 'false');
  assert.equal(plan.env.CHANNEL_UPSTREAM_MODEL_UPDATE_TASK_ENABLED, 'false');
  assert.equal(plan.env.CHANNEL_TEST_ENABLED, 'false');
  assert.deepEqual(plan.args, ['--log-dir', '/tmp/yunshu-test/.data/logs']);
  assert.throws(() => gatewayPlan({ environment: { YUNSHU_GATEWAY_PORT: '4174' } }));
  for (const origin of ['https://example.com', 'http://localhost:4181', 'http://127.0.0.1:4181/api', 'http://user:password@127.0.0.1']) assert.throws(() => loopbackOrigin(origin));
});

test('payment launch is explicitly scoped to its private path and original merchant fields without inheriting another backend', () => {
  const merchant = { WECHAT_PAY_ENABLED:'false', WECHAT_APP_ID:'synthetic-app', WECHAT_MCH_ID:'1234', WECHAT_API_V3_KEY:'synthetic-key-not-a-real-merchant', WECHAT_MERCHANT_SERIAL:'synthetic-serial', WECHAT_MERCHANT_PRIVATE_KEY_PATH:'/private/key.pem', WECHAT_PLATFORM_PUBLIC_KEY_ID:'synthetic-platform', WECHAT_PLATFORM_PUBLIC_KEY_PATH:'/private/platform.pem', WECHAT_NOTIFY_URL:'https://payments.invalid/notify', WECHAT_API_BASE:'https://api.mch.weixin.qq.com' };
  const environment = { ...merchant, YUNSHU_PAYMENT_CONFIG:'/private/payment/bridge.json', PAYMENT_BRIDGE_KEY:'do-not-inherit', SQL_DSN:'production', AUTH_SECRET:'do-not-inherit', HTTPS_PROXY:'https://production.invalid', MODEL_API_KEY:'do-not-inherit', WECHAT_MINIPROGRAM_APP_SECRET:'do-not-inherit' };
  const plan = gatewayPlan({ directory:'/tmp/yunshu-payment-launch-test', environment });
  assert.equal(plan.env.YUNSHU_PAYMENT_CONFIG,environment.YUNSHU_PAYMENT_CONFIG);
  for (const [key,value] of Object.entries(merchant)) assert.equal(plan.env[key],value);
  for (const key of ['PAYMENT_BRIDGE_KEY','AUTH_SECRET','HTTPS_PROXY','MODEL_API_KEY','WECHAT_MINIPROGRAM_APP_SECRET']) assert.equal(plan.env[key],undefined);
  assert.equal(plan.env.SQL_DSN,'');assert.equal(plan.env.YUNSHU_VIDEO_MODE,'1');assert.equal(plan.env.HOST,'127.0.0.1');
  const disabled = gatewayPlan({ environment:merchant });
  for (const key of Object.keys(merchant)) assert.equal(disabled.env[key],undefined);
  assert.equal(disabled.env.YUNSHU_PAYMENT_CONFIG,undefined);
  for (const configPath of ['relative/bridge.json','/private/bridge.json\n','/private/\u0000bridge.json']) assert.throws(()=>gatewayPlan({environment:{YUNSHU_PAYMENT_CONFIG:configPath}}),/absolute private path/);
});

test('read-only check reports reachable gateway separately from configured models and account setup', async t => {
  const webOrigin = await listen(http.createServer((request, response) => response.end('{"status":"ok"}')), t);
  const gatewayOrigin = await listen(http.createServer((request, response) => response.end(request.url === '/api/setup' ? '{"success":true,"data":{"status":false}}' : '{"success":true}')), t);
  const result = await checkBackend({ webOrigin, gatewayOrigin });
  assert.equal(result.web, 'ready');
  assert.equal(result.gateway, 'ready');
  assert.equal(result.gatewayInitialized, false);
  assert.equal(result.modelConnectivity, 'not_verified');
  assert.equal(result.paidGeneration, 'not_tested');
});
