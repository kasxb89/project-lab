import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, createHmac } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createCommerce } from './commerce.mjs';
import { createApp } from './app.mjs';
import { Store, readStoreSnapshot } from './store.mjs';
import { withOwner } from './tenant-context.mjs';

const card = 'BILLING-FIXTURE-10-CREDITS', paymentSecret = 'fixture-payment-webhook-secret-at-least-32', billingSecret = 'fixture-billing-webhook-secret-at-least-32';
const modelId = 'lc-image-2.5-pro', png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const configuration = () => ({ billing: { enabled: true, prices: [{ tool: 'image', modelId: '*', unit: 'image', credits: 7 }], webhookSecret: billingSecret }, payment: { baseUrl: 'https://payment.invalid/bridge', token: 'fixture-channel-token', webhookSecret: paymentSecret }, redeemCodes: [{ id: 'billing-fixture', codeHash: createHash('sha256').update(card).digest('hex'), credits: 10, days: 30 }] });
const task = (extra = {}) => ({ id: crypto.randomUUID(), tool: 'image', prompt: '受控图片任务', assetIds: [], settings: { modelId }, mode: 'live', status: 'queued', progress: 0, outputs: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...extra });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

async function fixture(t, { config = configuration() } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-credit-billing-'));
  let store = new Store(dataDir); await store.init();
  const fetchImpl = async (address, request) => { assert.equal(new URL(address).hostname, 'payment.invalid'); assert.equal(new Headers(request.headers).get('Authorization'), 'Bearer fixture-channel-token'); const body = JSON.parse(request.body); return json({ orderId: body.orderId, providerOrderId: 'provider-' + body.orderId, amount: body.amount, currency: body.currency, status: 'pending' }); };
  let commerce = createCommerce({ store, config, fetchImpl });
  const server = http.createServer(async (request, response) => {
    const path = new URL(request.url, 'http://127.0.0.1').pathname, owner = request.headers.authorization === 'Bearer bob' ? 'bob' : 'alice';
    try { const handled = await withOwner(owner, () => commerce.handle(request, response, path, request.method)); if (!handled) response.writeHead(404, { 'Content-Type': 'application/json' }).end('{}'); }
    catch (error) { response.writeHead(error.status || 500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: error.code, error: error.message })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); await store.close(); await rm(dataDir, { recursive: true, force: true }); });
  const own = (work, owner = 'alice') => withOwner(owner, work);
  const call = async (path, { method = 'GET', body, owner = 'alice', status = 200, headers = {} } = {}) => { const result = await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + owner, 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); const value = await result.json(); assert.equal(result.status, status, JSON.stringify(value)); return value; };
  const callback = async (event, { status = 200, bad = false } = {}) => { const billing = event.kind === 'credit-settlement', payload = { ...event }; if (billing) delete payload.kind; const raw = JSON.stringify(payload), timestamp = String(Math.floor(Date.now() / 1000)), secret = billing ? billingSecret : paymentSecret; const signature = bad ? '0'.repeat(64) : createHmac('sha256', secret).update(timestamp + '.' + raw).digest('hex'); const result = await fetch(base + (billing ? '/api/commerce/billing-webhook' : '/api/commerce/webhook'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-commerce-timestamp': timestamp, 'x-commerce-signature': signature }, body: raw }); const value = await result.json(); assert.equal(result.status, status, JSON.stringify(value)); return value; };
  return { own, call, callback, config, dataDir, get store() { return store; }, get commerce() { return commerce; }, async fund() { return own(() => commerce.redeem({ code: card })); }, async restart() { await store.close(); store = new Store(dataDir); await store.init(); commerce = createCommerce({ store, config, fetchImpl }); } };
}

test('积分计费：服务端报价忽略伪credits，mock/local及disabled免费，enabled缺价拒绝', async t => {
  const env = await fixture(t); const draft = task({ credits: 0, billing: { credits: 0 } });
  assert.equal((await env.own(() => env.commerce.quoteTask(draft))).credits, 7);
  for (const mode of ['mock', 'local']) assert.equal((await env.own(() => env.commerce.quoteTask(task({ mode })))).credits, 0);
  assert.equal((await env.own(() => env.commerce.quoteTask(task({ mode: 'local' }), { billable: true }))).credits, 7);
  await assert.rejects(env.own(() => env.commerce.quoteTask(task({ tool: 'video' }))), error => error.status === 503);
  const zeroConfig = configuration(); zeroConfig.billing.prices = [{ tool: 'image', unit: 'task', credits: 0 }];
  const zero = await fixture(t, { config: zeroConfig }), freeLive = task();
  await assert.rejects(zero.own(() => zero.commerce.quoteTask(freeLive)), { status: 503, code: 'CREDIT_PRICE_NOT_CONFIGURED' });
  await assert.rejects(zero.own(() => zero.commerce.reserveTask(freeLive, { collection: 'creativeJobs' })), { status: 503, code: 'CREDIT_PRICE_NOT_CONFIGURED' });
  assert.equal(zero.store.maps.creativeJobs.size, 0); assert.deepEqual(await zero.own(() => zero.commerce.reservations()), []);
  const disabled = await fixture(t, { config: {} }); assert.equal((await disabled.own(() => disabled.commerce.quoteTask(draft))).credits, 0);
});

test('积分计费：并发预占不透支，owner隔离且原任务重复预占不重扣', async t => {
  const env = await fixture(t); await env.fund(); const first = task(), second = task();
  const results = await Promise.allSettled([env.own(() => env.commerce.reserveTask(first, { collection: 'creativeJobs' })), env.own(() => env.commerce.reserveTask(second, { collection: 'creativeJobs' }))]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1); assert.equal((await env.own(() => env.commerce.summary())).balance, 3);
  const accepted = results[0].status === 'fulfilled' ? first : second;
  await env.own(() => env.commerce.reserveTask(accepted, { collection: 'creativeJobs' })); assert.equal((await env.own(() => env.commerce.summary())).balance, 3);
  assert.equal((await env.own(() => env.commerce.summary(), 'bob')).balance, 0); assert.deepEqual(await env.call('/api/account/credit-reservations', { owner: 'bob' }), []);
  await assert.rejects(env.own(() => env.commerce.settleTask({ taskId: accepted.id, actualCredits: 1, idempotencyKey: crypto.randomUUID() }), 'bob'), error => error.status === 404);
  assert.equal((await env.own(() => env.commerce.summary())).balance, 3);
});

test('积分计费：已知未提交失败退款，新的retry独立预占，成功不重复收取', async t => {
  const env = await fixture(t); await env.fund(); const original = task(); await env.own(() => env.commerce.reserveTask(original, { collection: 'creativeJobs' }));
  await env.own(() => env.commerce.finishTask(original, { outcome: 'failed', submission: 'none' })); assert.equal((await env.own(() => env.commerce.summary())).balance, 10);
  const retry = task({ retryOf: original.id }); await env.own(() => env.commerce.reserveTask(retry, { collection: 'creativeJobs' })); assert.equal((await env.own(() => env.commerce.summary())).balance, 3);
  await env.own(() => env.commerce.finishTask(retry, { outcome: 'succeeded', submission: 'submitted' }));
  await env.own(() => env.commerce.finishTask(retry, { outcome: 'succeeded', submission: 'submitted' })); assert.equal((await env.own(() => env.commerce.summary())).balance, 3);
});

test('积分计费：unknown/已有taskID不全退，重启恢复不重扣，签名结算返差额且重放幂等', async t => {
  const env = await fixture(t); await env.fund(); const draft = task(); const reservation = await env.own(() => env.commerce.reserveTask(draft, { collection: 'creativeJobs' }));
  draft.checkpoint = { pending: { 'image:0:0': true }, taskIds: {} };
  await env.own(() => env.commerce.finishTask(draft, { outcome: 'failed', submission: 'unknown' })); assert.equal((await env.own(() => env.commerce.summary())).balance, 3);
  await env.restart(); await env.own(() => env.commerce.reserveTask(draft, { collection: 'creativeJobs' })); assert.equal((await env.own(() => env.commerce.summary())).balance, 3);
  const event = { eventId: crypto.randomUUID(), kind: 'credit-settlement', reservationId: reservation.reservationId || reservation.id, taskId: draft.id, actualCredits: 2, idempotencyKey: crypto.randomUUID(), ownerId: 'bob', credits: 999999 };
  await env.callback(event, { bad: true, status: 403 }); assert.equal((await env.own(() => env.commerce.summary())).balance, 3);
  assert.equal((await env.callback({ ...event, actualCredits: 8 }, { status: 409 })).code, 'CREDIT_SETTLEMENT_EXCEEDED');
  await env.callback({ ...event, taskId: crypto.randomUUID() }, { status: 409 });
  await env.callback(event); await env.callback(event); await env.callback({ ...event, eventId: crypto.randomUUID() }); assert.equal((await env.own(() => env.commerce.summary())).balance, 8);
  assert.equal((await env.own(() => env.commerce.summary(), 'bob')).balance, 0);
  await env.callback({ ...event, eventId: crypto.randomUUID(), actualCredits: 0 }, { status: 409 }); assert.equal((await env.own(() => env.commerce.summary())).balance, 8);
  await env.call('/api/account/credit-reservations', { method: 'POST', body: { taskId: draft.id, actualCredits: 0 }, status: 404 });
});

test('积分计费：已有上游ID或部分产物时不能用submission=none谎称未提交并全退', async t => {
  for (const footprint of [{ checkpoint: { taskIds: { 'image:0:0': 'controlled-upstream-id' } } }, { outputs: [{ id: crypto.randomUUID(), source: 'generated' }] }]) {
    const env = await fixture(t); await env.fund(); const draft = task(); await env.own(() => env.commerce.reserveTask(draft, { collection: 'creativeJobs' })); Object.assign(draft, footprint);
    const finished = await env.own(() => env.commerce.finishTask(draft, { outcome: 'cancelled', submission: 'none' })); assert.equal(finished.status, 'review');
    assert.equal((await env.own(() => env.commerce.summary())).balance, 3);
  }
});

test('积分计费：已消耗grant过期只失效剩余，过期后退差额不复活积分或形成负余额', async t => {
  const env = await fixture(t); await env.fund(); const draft = task(); await env.own(() => env.commerce.reserveTask(draft, { collection: 'creativeJobs' }));
  await env.own(async () => { const grant = [...env.store.records.values()].find(record => record.type === 'commerce-ledger' && record.data.units > 0); grant.data.expiresAt = new Date(Date.now() - 1000).toISOString(); await env.store.persist(); });
  assert.equal((await env.own(() => env.commerce.summary())).balance, 0); assert.equal((await env.own(() => env.commerce.summary())).balance, 0);
  await env.own(() => env.commerce.settleTask({ taskId: draft.id, actualCredits: 2, idempotencyKey: crypto.randomUUID() }));
  assert.equal((await env.own(() => env.commerce.summary())).balance, 0); await env.restart(); assert.equal((await env.own(() => env.commerce.summary())).balance, 0);
});

test('积分计费：预占持久化失败与付款回调串行，不能丢失付款入账或遗留失败扣款', async t => {
  const env = await fixture(t); await env.fund(); const order = await env.call('/api/account/orders', { method: 'POST', body: { amount: '50.00', paymentMethod: 'wechat', idempotencyKey: crypto.randomUUID() }, status: 202 });
  const persist = env.store.persist.bind(env.store), entered = deferred(), release = deferred(); let failed = false;
  env.store.persist = async () => { if (!failed) { failed = true; entered.resolve(); await release.promise; throw new Error('controlled one-time persistence failure'); } return persist(); };
  const draft = task(), reservation = env.own(() => env.commerce.reserveTask(draft, { collection: 'creativeJobs' })); await entered.promise;
  const payment = env.callback({ eventId: crypto.randomUUID(), kind: 'payment', orderId: order.id, providerOrderId: 'provider-' + order.id, providerPaymentId: 'receipt-' + order.id, status: 'paid', amount: order.amount, currency: order.currency });
  release.resolve(); await assert.rejects(reservation); await payment;
  assert.equal((await env.own(() => env.commerce.summary())).balance, 50010); assert.equal((await env.call('/api/account/orders/' + order.id)).status, 'paid');
  assert.deepEqual(await env.call('/api/account/credit-reservations'), []); assert.equal(env.store.maps.creativeJobs.has(draft.id), false);
  await env.restart(); assert.equal((await env.own(() => env.commerce.summary())).balance, 50010);
});

test('积分计费 HTTP：共享校验报价、伪credits不生效、持久预占与owner隔离', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-credit-billing-http-')), config = configuration();
  let app; const media = { async ready() { await mkdir(join(dataDir, 'outputs'), { recursive: true }); }, async saveImageBytes(bytes) { const name = `${crypto.randomUUID()}.png`; await writeFile(join(dataDir, 'outputs', name), bytes); return { name, bytes, mime: 'image/png', url: '/api/outputs/' + name }; }, async readImageOutput(url) { const name = url.split('/').at(-1); return { name, bytes: await readFile(join(dataDir, 'outputs', name)), mime: 'image/png', url }; } };
  let posts = 0; app = await createApp({ dataDir, providerMode: 'live', providerConfig: { commerce: config, modelRoutes: { [modelId]: { protocol: 'openai-images', baseUrl: 'https://image.invalid/v1', apiKey: 'fixture-image-key', model: 'fixture-image-model' } } }, mediaFiles: media, fetchImpl: async (address, options) => { assert.equal(new URL(address).hostname, 'image.invalid'); assert.equal(options.method, 'POST'); posts++; return json({ data: [{ b64_json: png.toString('base64') }] }); }, sessionConfig: { tokens: [{ ownerId: 'alice', token: 'fixture-alice-token-at-least-24' }, { ownerId: 'bob', token: 'fixture-bob-token-at-least-24' }], secret: 'fixture-session-secret-at-least-32-characters' } });
  const { port } = await app.listen(0), base = `http://127.0.0.1:${port}`;
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { method = 'GET', body, owner = 'alice', status = 200 } = {}) => { const result = await fetch(base + path, { method, headers: { Authorization: `Bearer fixture-${owner}-token-at-least-24`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); const value = await result.json(); assert.equal(result.status, status, JSON.stringify(value)); return value; };
  await call('/api/account/redeem', { method: 'POST', body: { code: card } });
  const body = { tool: 'image', prompt: '受控商品', settings: { modelId }, ownerId: 'bob', credits: 0, billing: { credits: 0 } };
  assert.equal((await call('/api/creative/quote', { method: 'POST', body })).credits, 7); assert.equal(posts, 0);
  await call('/api/creative/quote', { method: 'POST', body: { ...body, prompt: '' }, status: 400 });
  const created = await call('/api/creative/jobs', { method: 'POST', body, status: 202 });
  let finished; for (let attempt = 0; attempt < 100; attempt++) { finished = await call('/api/creative/jobs/' + created.id); if (!['queued', 'running'].includes(finished.status)) break; await delay(5); }
  assert.equal(finished.status, 'succeeded', finished.error); assert.equal(posts, 1); assert.equal((await call('/api/account/summary')).balance, 3);
  assert.equal((await call('/api/account/summary', { owner: 'bob' })).balance, 0); await call('/api/creative/jobs/' + created.id, { owner: 'bob', status: 404 }); assert.deepEqual(await call('/api/account/credit-reservations', { owner: 'bob' }), []);
  assert.doesNotMatch(JSON.stringify(readStoreSnapshot(dataDir)), /fixture-image-key|fixture-session-secret|fixture-billing-webhook-secret/);
});

async function videoHttpFixture(t, knobs = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-credit-video-http-'));
  const config = configuration(); config.billing.enabled = knobs.enabled !== false; config.billing.prices = [{ tool: 'video', modelId: '*', unit: 'second', credits: 1 }];
  const state = { posts: 0, polls: 0, rejectNext: Boolean(knobs.rejectNext), unknownNext: Boolean(knobs.unknownNext), failPollNext: Boolean(knobs.failPollNext), hold: undefined };
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12)]);
  const fetchImpl = async (address, options = {}) => {
    const url = new URL(String(address)); assert.equal(url.hostname, 'video-billing.invalid', '测试禁止访问真实服务');
    assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer fixture-video-key');
    if (url.pathname === '/v2/video_generation' && options.method === 'POST') {
      state.posts++;
      if (state.rejectNext) { state.rejectNext = false; return json({ error: { code: 'InvalidParameter', message: 'controlled invalid generation parameters' } }, 422); }
      if (state.unknownNext) { state.unknownNext = false; throw new Error('controlled ambiguous creation connection failure'); }
      const id = `controlled-video-${state.posts}`; if (state.hold) await state.hold.promise;
      return json({ task_id: id });
    }
    const match = /^\/v2\/query\/video_generation\/(controlled-video-\d+)$/.exec(url.pathname);
    if (match && (!options.method || options.method === 'GET')) {
      state.polls++; if (state.failPollNext) { state.failPollNext = false; throw new Error('controlled polling connection failure'); }
      return json({ task: { status: 'success', content: { url: `https://results.invalid/${match[1]}.mp4` } } });
    }
    assert.fail(`未定义的假上游请求 ${options.method || 'GET'} ${url.pathname}`);
  };
  const mediaFiles = {
    async ready(signal) { signal?.throwIfAborted(); await mkdir(join(dataDir, 'outputs'), { recursive: true }); },
    async download(address, type, signal) { signal?.throwIfAborted(); assert.equal(new URL(address).hostname, 'results.invalid'); assert.equal(type, 'video'); return { bytes: mp4, mime: 'video/mp4' }; },
    async normalizeClip(output, settings) { return { ...output, duration: settings.duration }; },
  };
  const options = { dataDir, providerMode: 'live', providerConfig: { videoKey: 'fixture-video-key', videoBaseUrl: 'https://video-billing.invalid', pollMs: 1, timeoutMs: 1500, commerce: config }, fetchImpl, mediaFiles, sessionConfig: { tokens: [{ ownerId: 'alice', token: 'fixture-alice-token-at-least-24' }], secret: 'fixture-video-session-secret-at-least-32' } };
  let app = await createApp(options), base = `http://127.0.0.1:${(await app.listen(0)).port}`;
  t.after(async () => { state.hold?.resolve(); await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { method = 'GET', body, status = 200 } = {}) => {
    const result = await fetch(base + path, { method, headers: { Authorization: 'Bearer fixture-alice-token-at-least-24', 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await result.json(); assert.equal(result.status, status, `${method} ${path}: ${JSON.stringify(value)}`); return value;
  };
  const wait = async id => { for (let attempt = 0; attempt < 300; attempt++) { const result = await call('/api/creative/jobs/' + id); if (!['queued', 'running'].includes(result.status)) { await app.store.pending; return result; } await delay(5); } assert.fail('受控视频任务超时'); };
  return { state, call, wait, get app() { return app; }, input: { tool: 'video', prompt: '八秒受控视频', settings: { ratio: '16:9', resolution: '768P', duration: 8, audio: false } }, async balance() { return (await call('/api/account/summary')).balance; }, async fund() { return call('/api/account/redeem', { method: 'POST', body: { code: card } }); }, async restart({ enabled = config.billing.enabled } = {}) { await app.close(); config.billing.enabled = enabled; app = await createApp(options); base = `http://127.0.0.1:${(await app.listen(0)).port}`; } };
}

test('积分计费 HTTP：unknown提交保留预占且禁止重试，已有ID重启仅查询恢复不重扣', async t => {
  const unknown = await videoHttpFixture(t, { unknownNext: true }); await unknown.fund();
  const first = await unknown.call('/api/creative/jobs', { method: 'POST', body: unknown.input, status: 202 });
  const ambiguous = await unknown.wait(first.id); assert.equal(ambiguous.status, 'failed'); assert.equal(ambiguous.recovery.code, 'AMBIGUOUS_UPSTREAM_SUBMISSION');
  assert.equal(await unknown.balance(), 2); await unknown.restart();
  for (const action of ['resume', 'retry']) assert.equal((await unknown.call(`/api/creative/jobs/${first.id}/${action}`, { method: 'POST', body: {}, status: 409 })).code, 'AMBIGUOUS_UPSTREAM_SUBMISSION');
  assert.equal(unknown.state.posts, 1); assert.equal(await unknown.balance(), 2); assert.equal((await unknown.call('/api/account/credit-reservations')).length, 1);

  const known = await videoHttpFixture(t, { failPollNext: true }); await known.fund();
  const accepted = await known.call('/api/creative/jobs', { method: 'POST', body: known.input, status: 202 });
  const interrupted = await known.wait(accepted.id); assert.equal(interrupted.status, 'failed'); assert.equal(interrupted.checkpoint.taskIds.video, 'controlled-video-1'); assert.equal(interrupted.recovery.requiresNewSubmissions, false);
  assert.equal(await known.balance(), 2); await known.restart();
  const quote = await known.call(`/api/creative/jobs/${accepted.id}/quote`, { method: 'POST', body: { action: 'resume' } }); assert.equal(quote.credits, 0); assert.equal(quote.reason, 'query_only');
  await known.call(`/api/creative/jobs/${accepted.id}/resume`, { method: 'POST', body: { quoteFingerprint: quote.fingerprint }, status: 202 });
  assert.equal((await known.wait(accepted.id)).status, 'succeeded'); assert.equal(known.state.posts, 1); assert.equal(known.state.polls, 2); assert.equal(await known.balance(), 2); assert.equal((await known.call('/api/account/credit-reservations')).length, 1);
});

test('积分计费 HTTP：明确未提交退款后resume重新预占，未确认新请求不运行', async t => {
  const env = await videoHttpFixture(t, { rejectNext: true }); await env.fund();
  const original = await env.call('/api/creative/jobs', { method: 'POST', body: env.input, status: 202 });
  const failed = await env.wait(original.id); assert.equal(failed.status, 'failed'); assert.equal(failed.recovery.requiresNewSubmissions, true); assert.equal(await env.balance(), 10);
  const quote = await env.call(`/api/creative/jobs/${original.id}/quote`, { method: 'POST', body: { action: 'resume' } }); assert.equal(quote.credits, 8);
  assert.equal((await env.call(`/api/creative/jobs/${original.id}/resume`, { method: 'POST', body: {}, status: 409 })).code, 'NEW_SUBMISSIONS_REQUIRED'); assert.equal(env.state.posts, 1); assert.equal(await env.balance(), 10);
  await env.call(`/api/creative/jobs/${original.id}/resume`, { method: 'POST', body: { allowNewSubmissions: true, quoteFingerprint: quote.fingerprint }, status: 202 });
  assert.equal((await env.wait(original.id)).status, 'succeeded'); assert.equal(env.state.posts, 2); assert.equal(await env.balance(), 2);
  const reservations = await env.call('/api/account/credit-reservations'); assert.equal(reservations.length, 2); assert.deepEqual(new Set(reservations.map(item => item.status)), new Set(['refunded', 'settled']));
});

test('积分计费 HTTP：启用计费后的旧queued无预占不得提交模型', async t => {
  const env = await videoHttpFixture(t, { enabled: false }); await env.fund(); env.app.queue.pump = () => {};
  const queued = await env.call('/api/creative/jobs', { method: 'POST', body: env.input, status: 202 }); assert.equal(queued.status, 'queued'); assert.equal(env.state.posts, 0);
  await env.restart({ enabled: true }); const failed = await env.wait(queued.id); assert.equal(failed.status, 'failed'); assert.match(failed.error, /预占|计费/); assert.equal(env.state.posts, 0); assert.equal(await env.balance(), 10); assert.deepEqual(await env.call('/api/account/credit-reservations'), []);
});

test('积分计费 HTTP：并发retry仅创建并预占一次，不因异步报价产生双重扣款', async t => {
  const env = await videoHttpFixture(t, { rejectNext: true }); await env.fund();
  const original = await env.call('/api/creative/jobs', { method: 'POST', body: env.input, status: 202 }); assert.equal((await env.wait(original.id)).status, 'failed'); assert.equal(await env.balance(), 10);
  env.state.hold = deferred();
  const quote = await env.call(`/api/creative/jobs/${original.id}/quote`, { method: 'POST', body: { action: 'retry' } });
  const requests = await Promise.all([202, 409].map(async () => { const response = await fetch(`http://127.0.0.1:${env.app.server.address().port}/api/creative/jobs/${original.id}/retry`, { method: 'POST', headers: { Authorization: 'Bearer fixture-alice-token-at-least-24', 'Content-Type': 'application/json' }, body: JSON.stringify({ quoteFingerprint: quote.fingerprint }) }); return { status: response.status, body: await response.json() }; }));
  assert.deepEqual(requests.map(item => item.status).sort(), [202, 409]); assert.equal(requests.find(item => item.status === 409).body.code, 'RETRY_BUSY'); assert.equal(await env.balance(), 2);
  env.state.hold.resolve(); const accepted = requests.find(item => item.status === 202).body; assert.equal((await env.wait(accepted.id)).status, 'succeeded'); assert.equal(env.state.posts, 2); assert.equal(await env.balance(), 2); assert.equal((await env.call('/api/account/credit-reservations')).length, 2);
});
