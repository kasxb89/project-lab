import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createCommerce } from './commerce.mjs';
import { Store, readStoreSnapshot } from './store.mjs';
import { withOwner, withContext } from './tenant-context.mjs';
import { createApp } from './app.mjs';

const paymentSecret = 'payment-webhook-test-secret-000000000001', invoiceSecret = 'invoice-webhook-test-secret-000000000001';
const billingSecret = 'billing-webhook-test-secret-000000000001';
const channelToken = 'test-commerce-channel-token', card = 'GC-TEST-ONLY-ONE-TIME-CARD';
const configuration = () => ({ payment: { baseUrl: 'https://payment.invalid/bridge', token: channelToken, webhookSecret: paymentSecret, methods: ['wechat', 'alipay'] }, invoice: { baseUrl: 'https://invoice.invalid/bridge', token: channelToken, webhookSecret: invoiceSecret }, redeemCodes: [{ id: 'card-1', codeHash: createHash('sha256').update(card).digest('hex'), credits: 25, days: 30 }] });
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

async function setup(t, { config = configuration() } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-commerce-'));
  let store = new Store(dataDir); await store.init();
  const state = { payments: [], invoices: [], failOrder: false, failInvoice: false, orderGate: undefined };
  const fetchImpl = async (address, options) => {
    assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${channelToken}`);
    const body = JSON.parse(options.body); assert.equal(new Headers(options.headers).get('Idempotency-Key'), body.requestId);
    if (address.endsWith('/orders')) {
      state.payments.push(body); if (state.orderGate) await state.orderGate;
      if (state.failOrder) throw new Error(`Accepted upstream then connection lost ${channelToken}`);
      return json({ orderId: body.orderId, providerOrderId: 'pay-' + body.orderId, amount: body.amount, currency: body.currency, status: 'pending', checkoutUrl: 'https://checkout.example/pay/' + body.orderId, qrCodeUrl: 'https://checkout.example/qr/' + body.orderId + '.png' });
    }
    state.invoices.push(body); if (state.failInvoice) throw new Error('Invoice submission response lost');
    return json({ invoiceId: body.invoiceId, providerInvoiceId: 'invoice-' + body.invoiceId, amount: body.amount, currency: body.currency, status: 'pending' });
  };
  let commerce = createCommerce({ store, config, fetchImpl });
  const server = http.createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const identity = { 'Bearer alice': { ownerId: 'alice', clientSource: 'unknown' }, 'Bearer bob': { ownerId: 'bob', clientSource: 'unknown' }, 'Bearer alice-web': { ownerId: 'alice', clientSource: 'web' }, 'Bearer alice-miniapp': { ownerId: 'alice', clientSource: 'miniapp' } }[request.headers.authorization];
    if (!['/api/commerce/webhook', '/api/commerce/billing-webhook'].includes(path) && !identity) { response.writeHead(401).end(); return; }
    try { const handled = await withContext(identity || { ownerId: 'local', clientSource: 'unknown' }, () => commerce.handle(request, response, path, request.method)); if (!handled) { response.writeHead(404, { 'Content-Type': 'application/json' }).end('{}'); } }
    catch (error) { response.writeHead(error.status || 500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: error.message, code: error.code })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); await store.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { owner = 'alice', method = 'GET', body, status = 200, headers = {} } = {}) => {
    const result = await fetch(base + path, { method, headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const value = await result.json(); assert.equal(result.status, status, JSON.stringify(value)); return value;
  };
  const callback = async (event, { status = 200, badSignature = false, timestamp = String(Math.floor(Date.now() / 1000)) } = {}) => {
    const settlement = event.kind === 'credit-settlement', payload = { ...event }; if (settlement) delete payload.kind;
    const raw = JSON.stringify(payload), secret = settlement ? billingSecret : event.kind === 'invoice' ? invoiceSecret : paymentSecret;
    const signature = badSignature ? '0'.repeat(64) : createHmac('sha256', secret).update(timestamp + '.' + raw).digest('hex');
    const result = await fetch(base + (settlement ? '/api/commerce/billing-webhook' : '/api/commerce/webhook'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-commerce-timestamp': timestamp, 'x-commerce-signature': signature }, body: raw });
    const value = await result.json(); assert.equal(result.status, status, JSON.stringify(value)); return value;
  };
  const order = (amount = '99.00', owner = 'alice', idempotencyKey = crypto.randomUUID()) => call('/api/account/orders', { owner, method: 'POST', body: { amount, paymentMethod: 'wechat', idempotencyKey }, status: 202 });
  const paymentEvent = (item, extra = {}) => ({ eventId: crypto.randomUUID(), kind: 'payment', orderId: item.id, providerOrderId: 'pay-' + item.id, providerPaymentId: 'receipt-' + item.id, status: 'paid', amount: item.amount, currency: item.currency, ...extra });
  const title = async (owner = 'alice') => withOwner(owner, async () => { const record = { id: crypto.randomUUID(), type: 'invoice-title', data: { customerType: 'company', invoiceType: 'normal', name: '测试公司', taxId: '123456789012345678', email: 'billing@example.test' }, archived: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }; store.records.set(record.id, record); await store.persist(); return record; });
  return { dataDir, state, call, callback, order, paymentEvent, title, get store() { return store; }, get commerce() { return commerce; }, async restart() { await store.close(); store = new Store(dataDir); await store.init(); commerce = createCommerce({ store, config, fetchImpl }); } };
}

test('未配置渠道仅展示报价与真实零余额，不创建假支付、充值或开票成功', async t => {
  const env = await setup(t, { config: {} }); const summary = await env.call('/api/account/summary');
  assert.equal(summary.balance, 0); assert.equal(summary.paymentConfigured, false); assert.equal(summary.invoiceConfigured, false); assert.equal(summary.redeemConfigured, false);
  const offers = await env.call('/api/account/offers'); assert.deepEqual(offers.subscriptions, []); assert.deepEqual(offers.recharges, []); assert.equal(offers.rechargePolicy.kind, 'custom'); assert.equal(offers.rechargePolicy.minAmount, 1); assert.equal(offers.rechargePolicy.maxAmount, 10000000);
  assert.equal(summary.creditsPerCny, 1000); assert.equal(offers.creditsPerCny, 1000);
  for (const offer of [...offers.subscriptions, ...offers.recharges]) {
    assert.equal(offer.credits, offer.amount * 10, offer.id); assert.equal(offer.price * 1000, offer.credits, offer.id);
    assert.equal(Object.hasOwn(offer, 'discount'), false); assert.equal(Object.hasOwn(offer, 'original'), false);
  }
  await env.call('/api/account/orders', { method: 'POST', body: { amount: '50.00', paymentMethod: 'wechat', idempotencyKey: crypto.randomUUID() }, status: 503 });
  await env.call('/api/account/redeem', { method: 'POST', body: { code: card }, status: 503 });
  await env.call('/api/account/invoices', { method: 'POST', body: {}, status: 503 });
  assert.deepEqual(await env.call('/api/account/ledger'), []); assert.equal(env.state.payments.length, 0);
});

test('报价由服务端锁定；未签名、金额币种或原订单不匹配均不能入账，回调重放只入一次', async t => {
  const env = await setup(t);
  await env.call('/api/account/orders', { method: 'POST', body: { offerId: 'subscription-basic-month', paymentMethod: 'wechat', idempotencyKey: crypto.randomUUID(), amount: 1, credits: 999999 }, status: 400 });
  const order = await env.order(); assert.equal(order.amount, 9900); assert.equal(order.status, 'pending'); assert.equal((await env.call('/api/account/summary')).balance, 0);
  const event = env.paymentEvent(order);
  await env.callback(event, { badSignature: true, status: 403 });
  await env.callback({ ...event, amount: 1 }, { status: 409 });
  await env.callback({ ...event, currency: 'USD' }, { status: 409 });
  await env.callback({ ...event, providerOrderId: 'unrelated-provider-order' }, { status: 409 });
  assert.equal((await env.call('/api/account/summary')).balance, 0);
  await env.callback(event); assert.equal((await env.callback(event)).duplicate, true);
  await env.callback({ ...event, eventId: crypto.randomUUID() });
  assert.equal((await env.call('/api/account/summary')).balance, 99000); assert.equal((await env.call('/api/account/ledger')).length, 1);
  await env.callback({ ...event, status: 'failed' }, { status: 409 });
  await env.callback({ ...event, eventId: crypto.randomUUID(), status: 'failed' });
  assert.equal((await env.call('/api/account/orders/' + order.id)).status, 'paid');
  const saved = JSON.stringify(readStoreSnapshot(env.dataDir)); assert.ok(!saved.includes(channelToken)); assert.ok(!saved.includes(paymentSecret));
});

test('取消与失败状态不入账，旧时间戳和复用另一订单付款流水均拒绝', async t => {
  const env = await setup(t);
  const cancelled = await env.order('50.00'), failed = await env.order('75.00');
  await env.callback(env.paymentEvent(cancelled, { status: 'cancelled' })); await env.callback(env.paymentEvent(failed, { status: 'failed' }));
  assert.equal((await env.call('/api/account/summary')).balance, 0);
  const first = await env.order('50.00'), second = await env.order('50.00'); const paid = env.paymentEvent(first);
  await env.callback(paid, { status: 403, timestamp: String(Math.floor(Date.now() / 1000) - 600) }); await env.callback(paid);
  await env.callback(env.paymentEvent(second, { providerPaymentId: paid.providerPaymentId }), { status: 409 });
  assert.equal((await env.call('/api/account/summary')).balance, 50000);
});

test('持久订单intent防止未知提交重发，跨重启同key仍返回原单且渠道回调可确认到账', async t => {
  const env = await setup(t); env.state.failOrder = true; const idempotencyKey = crypto.randomUUID();
  const request = { amount: '50.00', paymentMethod: 'wechat', idempotencyKey };
  const unknown = await env.call('/api/account/orders', { method: 'POST', body: request, status: 503 });
  assert.equal(unknown.code, 'ORDER_CREATION_UNKNOWN'); assert.equal(unknown.order.clientRequestId, idempotencyKey); assert.equal(unknown.order.status, 'creation_unknown');
  await env.restart();
  const duplicate = await env.call('/api/account/orders', { method: 'POST', body: request, status: 202 }); assert.equal(duplicate.id, unknown.orderId); assert.equal(env.state.payments.length, 1);
  const listed = await env.call('/api/account/orders'); assert.equal(listed[0].clientRequestId, idempotencyKey);
  await env.call('/api/account/orders', { method: 'POST', body: { ...request, amount: '75.00' }, status: 409 });
  await env.callback(env.paymentEvent(duplicate)); assert.equal((await env.call('/api/account/summary')).balance, 50000);
});

test('并发重复创建只派发一次渠道请求，其他工作区不能读取订单或余额', async t => {
  const env = await setup(t); let release; env.state.orderGate = new Promise(resolve => { release = resolve; });
  const key = crypto.randomUUID(), first = env.order('50.00', 'alice', key);
  for (let i = 0; i < 100 && !env.state.payments.length; i++) await delay(2);
  const second = await env.order('50.00', 'alice', key); assert.equal(second.status, 'creating'); assert.equal(env.state.payments.length, 1);
  release(); const created = await first; assert.equal(created.id, second.id);
  await env.call('/api/account/orders/' + created.id, { owner: 'bob', status: 404 });
  assert.deepEqual(await env.call('/api/account/orders', { owner: 'bob' }), []);
  await env.callback(env.paymentEvent(created, { ownerId: 'bob', workspaceId: 'bob', credits: 99999 })); assert.equal((await env.call('/api/account/summary', { owner: 'bob' })).balance, 0);
  assert.equal((await env.call('/api/account/summary', { owner: 'bob' })).ownerId, 'bob'); assert.equal((await env.call('/api/account/summary')).ownerId, 'alice');
  assert.equal((await env.call('/api/account/summary')).balance, 50000);
});

test('兑换卡仅以服务端摘要固定额度入账、全工作区一次性，失效积分只冲销一次', async t => {
  const env = await setup(t);
  await env.call('/api/account/redeem', { method: 'POST', body: { code: card, credits: 9999 }, status: 400 });
  const first = await env.call('/api/account/redeem', { method: 'POST', body: { code: card.toLowerCase() } }); assert.equal(first.credits, 25); assert.equal(first.balance, 25);
  assert.equal((await env.call('/api/account/redeem', { method: 'POST', body: { code: card } })).duplicate, true);
  await env.call('/api/account/redeem', { owner: 'bob', method: 'POST', body: { code: card }, status: 409 });
  assert.ok(!JSON.stringify(readStoreSnapshot(env.dataDir)).includes(card));
  await withOwner('alice', async () => { const ledger = [...env.store.records.values()].find(record => record.type === 'commerce-ledger'); ledger.data.expiresAt = new Date(Date.now() - 1000).toISOString(); await env.store.persist(); });
  assert.equal((await env.call('/api/account/summary')).balance, 0); assert.equal((await env.call('/api/account/summary')).balance, 0);
  const entries = await env.call('/api/account/ledger'); assert.deepEqual(entries.map(entry => entry.delta).sort((a, b) => a - b), [-25, 25]);
  await env.call('/api/account/summary', { method: 'POST', body: { balance: 99999 }, status: 404 });
});

test('受信测试积分用途原子入账且只能指定owner兑换，不形成付款订单或现金收入', async t => {
  const config = configuration(); config.redeemCodes = [{ ...config.redeemCodes[0], id: 'local-test-credit-fixture', ownerId: 'alice', credits: 2000, purpose: 'local-test-credit' }];
  const env = await setup(t, { config });
  for (const purpose of ['paid-order', null, '']) assert.throws(() => createCommerce({ store: env.store, config: { redeemCodes: [{ ...config.redeemCodes[0], purpose }] } }), /Commerce兑换码配置无效/);
  await env.call('/api/account/redeem', { owner: 'bob', method: 'POST', body: { code: card }, status: 400 });
  for (const extra of [{ purpose: 'local-test-credit' }, { ownerId: 'alice' }, { credits: 2000 }]) await env.call('/api/account/redeem', { method: 'POST', body: { code: card, ...extra }, status: 400 });
  const persist = env.store.persist.bind(env.store); let failed = false;
  env.store.persist = async () => { if (!failed) { failed = true; throw new Error('controlled test-credit persistence failure'); } return persist(); };
  await env.call('/api/account/redeem', { method: 'POST', body: { code: card }, status: 500 });
  assert.equal((await env.call('/api/account/summary')).balance, 0); assert.deepEqual(await env.call('/api/account/ledger'), []);
  await withOwner('alice', () => assert.equal([...env.store.records.values()].filter(record => record.type === 'commerce-redemption').length, 0));
  const first = await env.call('/api/account/redeem', { method: 'POST', body: { code: card } }); assert.equal(first.credits, 2000); assert.equal(first.balance, 2000); assert.equal(first.duplicate, false);
  await withOwner('alice', () => {
    const redemption = env.store.records.get(first.redemptionId), grant = [...env.store.records.values()].find(record => record.type === 'commerce-ledger');
    assert.equal(redemption.data.purpose, 'local-test-credit'); assert.equal(redemption.data.codeId, 'local-test-credit-fixture');
    assert.equal(grant.data.units, 200000); assert.equal(grant.data.sourceId, redemption.id); assert.equal(grant.data.entryType, 'redeem'); assert.equal(grant.data.description, '本地测试积分（非付款）'); assert.equal(grant.data.providerPaymentId, undefined);
  });
  const ledger = await env.call('/api/account/ledger'); assert.equal(ledger[0].description, '本地测试积分（非付款）'); assert.equal(ledger[0].delta, 2000); assert.equal(ledger[0].orderId, undefined);
  const summary = await env.call('/api/account/summary'); assert.deepEqual(summary.invoice, { eligibleAmount: 0, processingAmount: 0, issuedAmount: 0 }); assert.equal(summary.sourceTotals.unknown.redeemedCredits, 2000); assert.equal(summary.sourceTotals.unknown.rechargedCredits, 0);
  assert.deepEqual(await env.call('/api/account/orders'), []); assert.deepEqual(env.state.payments, []); assert.deepEqual(env.state.invoices, []);
  await env.restart(); const replay = await env.call('/api/account/redeem', { owner: 'alice-miniapp', method: 'POST', body: { code: card } }); assert.equal(replay.redemptionId, first.redemptionId); assert.equal(replay.duplicate, true); assert.equal(replay.balance, 2000);
  assert.equal((await env.call('/api/account/ledger')).length, 1); await env.call('/api/account/redeem', { owner: 'bob', method: 'POST', body: { code: card }, status: 400 });
});

test('只有真实paid订单可开票，申请预约限额、同key幂等，签名渠道回调才标记已开票', async t => {
  const env = await setup(t), title = await env.title(), order = await env.order();
  const payload = { orderIds: [order.id], invoiceTitleId: title.id, idempotencyKey: crypto.randomUUID(), amount: 5000 };
  await env.call('/api/account/invoices', { method: 'POST', body: payload, status: 409 });
  await env.callback(env.paymentEvent(order));
  const invoice = await env.call('/api/account/invoices', { method: 'POST', body: payload, status: 202 }); assert.equal(invoice.status, 'pending'); assert.equal(invoice.amount, 5000);
  const duplicate = await env.call('/api/account/invoices', { method: 'POST', body: payload, status: 202 }); assert.equal(duplicate.id, invoice.id); assert.equal(env.state.invoices.length, 1);
  await env.call('/api/account/invoices', { method: 'POST', body: { ...payload, idempotencyKey: crypto.randomUUID() }, status: 409 });
  const pending = await env.call('/api/account/summary'); assert.equal(pending.invoice.processingAmount, 5000); assert.equal(pending.invoice.eligibleAmount, 4900);
  const event = { kind: 'invoice', eventId: crypto.randomUUID(), invoiceId: invoice.id, providerInvoiceId: 'invoice-' + invoice.id, status: 'issued', amount: 5000, currency: 'CNY', invoiceNumber: 'INV-00001', downloadUrl: 'https://invoices.example/document.pdf' };
  await env.callback(event, { badSignature: true, status: 403 }); await env.callback({ ...event, amount: 9900 }, { status: 409 }); await env.callback(event);
  assert.equal((await env.callback(event)).duplicate, true);
  const issued = await env.call('/api/account/invoices/' + invoice.id); assert.equal(issued.status, 'issued'); assert.equal(issued.downloadUrl, event.downloadUrl);
  const summary = await env.call('/api/account/summary'); assert.equal(summary.invoice.issuedAmount, 5000); assert.equal(summary.invoice.processingAmount, 0); assert.equal(summary.invoice.eligibleAmount, 4900);
  await env.call('/api/account/invoices/' + invoice.id, { owner: 'bob', status: 404 });
  const bobTitle = await env.title('bob'); await env.call('/api/account/invoices', { method: 'POST', body: { ...payload, invoiceTitleId: bobTitle.id, idempotencyKey: crypto.randomUUID(), amount: 1 }, status: 404 });
});

test('开票未知提交跨重启仍占用额度且不重发，失败回调释放后迟到成功不能造成超额开票', async t => {
  const env = await setup(t), title = await env.title(), order = await env.order('50.00'); await env.callback(env.paymentEvent(order)); env.state.failInvoice = true;
  const body = { orderIds: [order.id], invoiceTitleId: title.id, idempotencyKey: crypto.randomUUID() };
  const unknown = await env.call('/api/account/invoices', { method: 'POST', body, status: 503 }); assert.equal(unknown.invoice.status, 'creation_unknown');
  await env.restart(); const old = await env.call('/api/account/invoices', { method: 'POST', body, status: 202 }); assert.equal(old.id, unknown.invoiceId); assert.equal(env.state.invoices.length, 1);
  await env.call('/api/account/invoices', { method: 'POST', body: { ...body, idempotencyKey: crypto.randomUUID() }, status: 409 });
  const failed = { kind: 'invoice', eventId: crypto.randomUUID(), invoiceId: old.id, providerInvoiceId: 'invoice-' + old.id, status: 'failed', amount: 5000, currency: 'CNY' };
  await env.callback(failed); assert.equal((await env.call('/api/account/summary')).invoice.eligibleAmount, 5000);
  env.state.failInvoice = false; await env.call('/api/account/invoices', { method: 'POST', body: { ...body, idempotencyKey: crypto.randomUUID() }, status: 202 });
  await env.callback({ ...failed, eventId: crypto.randomUUID(), status: 'issued', invoiceNumber: 'LATE-INVOICE' }, { status: 409 });
  assert.equal((await env.call('/api/account/summary')).invoice.processingAmount, 5000); assert.equal((await env.call('/api/account/summary')).invoice.issuedAmount, 0);
});

test('回调持久化失败不发布到账或标记事件已处理，重放成功后只入一次', async t => {
  const env = await setup(t), order = await env.order('50.00'), event = env.paymentEvent(order);
  const persist = env.store.persist.bind(env.store); let failOnce = true;
  env.store.persist = () => { if (failOnce) { failOnce = false; return Promise.reject(new Error('Injected persistence failure')); } return persist(); };
  await env.callback(event, { status: 500 }); assert.equal((await env.call('/api/account/summary')).balance, 0); assert.equal((await env.call('/api/account/orders/' + order.id)).status, 'pending');
  await env.callback(event); assert.equal((await env.call('/api/account/summary')).balance, 50000); assert.equal((await env.call('/api/account/ledger')).length, 1);
});

test('应用挂载：账户须认证，签名回调可公开投递但忽略自报owner，通用records不能伪造账本', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-commerce-app-'));
  const alice = 'a'.repeat(32), bob = 'b'.repeat(32);
  const app = await createApp({ dataDir, providerConfig: { commerce: configuration() }, sessionConfig: { tokens: [{ ownerId: 'alice', token: alice }, { ownerId: 'bob', token: bob }], secret: 's'.repeat(40) }, fetchImpl: async (_url, request) => { const body = JSON.parse(request.body); return json({ orderId: body.orderId, providerOrderId: 'pay-' + body.orderId, amount: body.amount, currency: body.currency, status: 'pending' }); } });
  const { port } = await app.listen(0), base = `http://127.0.0.1:${port}`;
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  assert.equal((await fetch(base + '/api/account/summary')).status, 401);
  const headers = { Authorization: `Bearer ${alice}`, 'Content-Type': 'application/json' };
  const response = await fetch(base + '/api/account/orders', { method: 'POST', headers, body: JSON.stringify({ amount: '50.00', paymentMethod: 'wechat', idempotencyKey: crypto.randomUUID() }) }); assert.equal(response.status, 202); const order = await response.json();
  const event = JSON.stringify({ kind: 'payment', eventId: crypto.randomUUID(), orderId: order.id, ownerId: 'bob', credits: 99999, providerOrderId: 'pay-' + order.id, providerPaymentId: 'receipt-' + order.id, amount: 5000, currency: 'CNY', status: 'paid' }), timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', paymentSecret).update(timestamp + '.' + event).digest('hex');
  assert.equal((await fetch(base + '/api/commerce/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-commerce-timestamp': timestamp, 'x-commerce-signature': signature }, body: event })).status, 200);
  const balance = async token => (await (await fetch(base + '/api/account/summary', { headers: { Authorization: 'Bearer ' + token } })).json()).balance;
  assert.equal(await balance(alice), 50000); assert.equal(await balance(bob), 0);
  assert.equal((await fetch(base + '/api/records/commerce-ledger', { method: 'POST', headers, body: JSON.stringify({ data: { units: 9999999 } }) })).status, 400);
  assert.equal((await fetch(base + '/api/account/ledger', { method: 'POST', headers, body: JSON.stringify({ delta: 99999 }) })).status, 404);
  assert.equal(await balance(alice), 50000);
});

test('认证端共享余额和价格，跨端报价不可替用，扣款和退款始终归原任务端', async t => {
  const config = { ...configuration(), billing: { enabled: true, prices: [{ tool: 'image', unit: 'task', credits: 3 }], webhookSecret: billingSecret } }, env = await setup(t, { config });
  const as = (clientSource, work) => withContext({ ownerId: 'alice', clientSource }, work);
  const draft = clientSource => ({ id: crypto.randomUUID(), clientSource, tool: 'image', mode: 'live', settings: {}, status: 'queued', outputs: [], billingSubmission: 'none', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  await as('web', () => env.commerce.redeem({ code: card }));
  const web = draft('miniapp'), miniapp = draft('web');
  const webQuote = await as('web', () => env.commerce.quoteTask(web)), miniappQuote = await as('miniapp', () => env.commerce.quoteTask(miniapp));
  assert.equal(webQuote.clientSource, 'web'); assert.equal(miniappQuote.clientSource, 'miniapp');
  assert.equal(webQuote.credits, 3); assert.equal(miniappQuote.credits, 3); assert.equal(miniappQuote.availableCredits, 25); assert.notEqual(webQuote.fingerprint, miniappQuote.fingerprint);
  await assert.rejects(as('miniapp', () => env.commerce.reserveTask(miniapp, { collection: 'creativeJobs', expectedQuoteFingerprint: webQuote.fingerprint })), { code: 'CREDIT_QUOTE_CHANGED' });
  const [webReservation, miniappReservation] = await Promise.all([
    as('web', () => env.commerce.reserveTask(web, { collection: 'creativeJobs', expectedQuoteFingerprint: webQuote.fingerprint })),
    as('miniapp', () => env.commerce.reserveTask(miniapp, { collection: 'creativeJobs', expectedQuoteFingerprint: miniappQuote.fingerprint })),
  ]);
  assert.equal(web.clientSource, 'web'); assert.equal(miniapp.clientSource, 'miniapp');
  assert.equal(webReservation.clientSource, 'web'); assert.equal(miniappReservation.clientSource, 'miniapp');
  assert.equal((await env.call('/api/account/summary', { owner: 'alice-web' })).balance, 19);
  assert.equal((await env.call('/api/account/summary', { owner: 'alice-miniapp' })).balance, 19);
  assert.equal((await as('web', () => env.commerce.quoteTask(miniapp, { remaining: true }))).clientSource, 'miniapp');
  miniapp.status = 'failed'; await as('web', () => env.commerce.finishTask(miniapp));
  web.status = 'failed'; web.billingSubmission = 'unknown'; await as('miniapp', () => env.commerce.finishTask(web));
  const settlement = { kind: 'credit-settlement', eventId: crypto.randomUUID(), reservationId: webReservation.id, actualCredits: 1, idempotencyKey: crypto.randomUUID(), clientSource: 'miniapp' };
  await env.callback(settlement); assert.equal((await env.callback(settlement)).duplicate, true);
  const ledger = await env.call('/api/account/ledger', { owner: 'alice-miniapp' });
  assert.deepEqual(ledger.filter(row => row.type === 'consume').map(row => [row.clientSource, row.delta]).sort(), [['miniapp', -3], ['web', -3]]);
  assert.deepEqual(ledger.filter(row => row.type === 'refund').map(row => [row.clientSource, row.delta]).sort(), [['miniapp', 3], ['web', 2]]);
  const summary = await env.call('/api/account/summary', { owner: 'alice-web' }); assert.equal(summary.balance, 24);
  assert.deepEqual(summary.sourceTotals.web, { rechargedCredits: 0, redeemedCredits: 25, consumedCredits: 3, refundedCredits: 2, netConsumedCredits: 1 });
  assert.deepEqual(summary.sourceTotals.miniapp, { rechargedCredits: 0, redeemedCredits: 0, consumedCredits: 3, refundedCredits: 3, netConsumedCredits: 0 });
  await as('web', () => { for (const record of env.store.records.values()) if (record.type === 'commerce-event') assert.equal(record.data.clientSource, 'web'); });
  assert.deepEqual((await env.call('/api/account/summary', { owner: 'bob' })).sourceTotals.web, { rechargedCredits: 0, redeemedCredits: 0, consumedCredits: 0, refundedCredits: 0, netConsumedCredits: 0 });
  await env.restart(); assert.equal((await env.call('/api/account/summary', { owner: 'alice-miniapp' })).balance, 24);
  assert.deepEqual((await env.call('/api/account/summary', { owner: 'alice-web' })).sourceTotals, summary.sourceTotals);
});

test('充值来源只取认证上下文，跨端重放返回原单，伪造字段和支付回调不能改来源', async t => {
  const env = await setup(t), idempotencyKey = crypto.randomUUID(), body = { amount: '50.00', paymentMethod: 'wechat', idempotencyKey };
  await env.call('/api/account/orders', { owner: 'alice-web', method: 'POST', body: { ...body, clientSource: 'miniapp' }, status: 400 });
  const order = await env.call('/api/account/orders', { owner: 'alice-web', method: 'POST', body, headers: { 'x-client-source': 'miniapp', 'x-platform': 'miniapp' }, status: 202 });
  assert.equal(order.clientSource, 'web');
  const replay = await env.call('/api/account/orders', { owner: 'alice-miniapp', method: 'POST', body, status: 202 });
  assert.equal(replay.id, order.id); assert.equal(replay.clientSource, 'web'); assert.equal(env.state.payments.length, 1);
  const event = env.paymentEvent(order, { clientSource: 'miniapp', ownerId: 'bob' });
  await env.callback(event); assert.equal((await env.callback(event)).duplicate, true); await env.callback({ ...event, eventId: crypto.randomUUID() });
  const miniapp = await env.order('75.00', 'alice-miniapp'); await env.callback(env.paymentEvent(miniapp, { clientSource: 'web' }));
  const ledger = await env.call('/api/account/ledger', { owner: 'alice-web' });
  assert.deepEqual(ledger.map(row => [row.clientSource, row.delta]).sort(), [['miniapp', 75000], ['web', 50000]]);
  const summary = await env.call('/api/account/summary', { owner: 'alice-miniapp' }); assert.equal(summary.balance, 125000);
  assert.equal(summary.sourceTotals.web.rechargedCredits, 50000); assert.equal(summary.sourceTotals.miniapp.rechargedCredits, 75000);
  assert.equal((await env.call('/api/account/summary', { owner: 'bob' })).balance, 0);
  await env.restart(); assert.equal((await env.call('/api/account/orders/' + order.id, { owner: 'alice-miniapp' })).clientSource, 'web');
  await env.callback(event); assert.equal((await env.call('/api/account/ledger')).length, 2);
});

test('历史缺失来源只投影unknown，回调和过期不按当前访问端回填历史', async t => {
  const env = await setup(t), order = await env.order('50.00', 'alice-web');
  await withOwner('alice', async () => { delete env.store.records.get(order.id).data.clientSource; await env.store.persist(); });
  const historical = await env.call('/api/account/orders/' + order.id, { owner: 'alice-miniapp' }); assert.equal(historical.clientSource, 'unknown');
  await withOwner('alice', () => assert.equal(Object.hasOwn(env.store.records.get(order.id).data, 'clientSource'), false));
  await env.callback(env.paymentEvent(order, { clientSource: 'web' }));
  assert.equal((await env.call('/api/account/ledger', { owner: 'alice-miniapp' }))[0].clientSource, 'unknown');
  await withOwner('alice', async () => { const grant = [...env.store.records.values()].find(record => record.type === 'commerce-ledger'); delete grant.data.clientSource; grant.data.expiresAt = new Date(Date.now() - 1000).toISOString(); await env.store.persist(); });
  const summary = await env.call('/api/account/summary', { owner: 'alice-web' }); assert.equal(summary.balance, 0); assert.equal(summary.sourceTotals.unknown.rechargedCredits, 50000);
  const ledger = await env.call('/api/account/ledger', { owner: 'alice-web' }); assert.deepEqual(ledger.map(row => [row.clientSource, row.delta]).sort(), [['unknown', -50000], ['unknown', 50000]]);
  await withOwner('alice', () => { const grant = [...env.store.records.values()].find(record => record.type === 'commerce-ledger' && record.data.entryType === 'recharge'); assert.equal(Object.hasOwn(grant.data, 'clientSource'), false); assert.equal(Object.hasOwn(env.store.records.get(order.id).data, 'clientSource'), false); });
});

test('免费任务也保存认证来源，历史任务恢复保持unknown，预占失败不遗留来源写入', async t => {
  const env = await setup(t, { config: {} }), as = (clientSource, work) => withContext({ ownerId: 'alice', clientSource }, work);
  const draft = mode => ({ id: crypto.randomUUID(), tool: 'image', clientSource: 'web', mode, settings: {}, status: 'queued', outputs: [], billingSubmission: 'none', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  for (const mode of ['live', 'local', 'mock']) {
    const task = draft(mode), result = await as('miniapp', () => env.commerce.reserveTask(task, { collection: 'creativeJobs' }));
    assert.equal(result.clientSource, 'miniapp'); assert.equal(task.clientSource, 'miniapp');
    await as('web', () => assert.equal(env.store.creativeJobs.get(task.id).clientSource, 'miniapp'));
  }
  const historical = draft('local'); delete historical.clientSource;
  await as('miniapp', async () => { env.store.creativeJobs.set(historical.id, historical); await env.store.persist(); });
  assert.equal((await as('web', () => env.commerce.quoteTask(historical, { remaining: true }))).clientSource, 'unknown');
  assert.equal((await as('web', () => env.commerce.reserveTask(historical, { collection: 'creativeJobs', allowReopen: true }))).clientSource, 'unknown');
  assert.equal(Object.hasOwn(historical, 'clientSource'), false);
  const failing = draft('live'), persist = env.store.persist.bind(env.store); let failed = false;
  env.store.persist = async () => { if (!failed) { failed = true; throw new Error('controlled source persistence failure'); } return persist(); };
  await assert.rejects(as('miniapp', () => env.commerce.reserveTask(failing, { collection: 'creativeJobs' })), /controlled source persistence failure/);
  assert.equal(failing.clientSource, 'web'); await as('web', () => assert.equal(env.store.creativeJobs.has(failing.id), false));
  await env.restart();
  await as('web', () => { assert.equal(Object.hasOwn(env.store.creativeJobs.get(historical.id), 'clientSource'), false); for (const task of env.store.creativeJobs.values()) if (task.id !== historical.id) assert.equal(task.clientSource, 'miniapp'); });
});

test('自选充值不改历史套餐冻结额度，重启幂等重放与迟到付款仍按原单入账', async t => {
  const env = await setup(t), idempotencyKey = crypto.randomUUID(), original = await env.order('99.00', 'alice-web', idempotencyKey);
  // Model an already persisted old-release intent, including its original bonus/expiry/hash.
  await withOwner('alice', async () => {
    const record = env.store.records.get(original.id);
    Object.assign(record.data.offer, { id: 'subscription-basic-month', kind: 'subscription', name: '历史月卡', credits: 103, days: 30, original: 103, discount: '9.6 折' });
    record.data.requestHash = createHash('sha256').update(JSON.stringify({ offerId: 'subscription-basic-month', paymentMethod: 'wechat' })).digest('hex');
    await env.store.persist();
  });
  const oldOffer = await withOwner('alice', () => structuredClone(env.store.records.get(original.id).data.offer));
  await env.restart();
  const replay = await env.call('/api/account/orders', { owner: 'alice-miniapp', method: 'POST', body: { offerId: 'subscription-basic-month', paymentMethod: 'wechat', idempotencyKey }, status: 202 });
  assert.equal(replay.id, original.id); assert.deepEqual(replay.offer, oldOffer); assert.equal(replay.clientSource, 'web'); assert.equal(env.state.payments.length, 1);
  const catalog = await env.call('/api/account/offers'); assert.equal(catalog.creditsPerCny, 1000); assert.deepEqual(catalog.subscriptions, []); assert.deepEqual(catalog.recharges, []);
  await env.call('/api/account/orders', { method: 'POST', body: { offerId: 'subscription-basic-month', paymentMethod: 'wechat', idempotencyKey: crypto.randomUUID() }, status: 400 });
  const event = env.paymentEvent(replay, { credits: 99000, creditsPerCny: 1000 }); await env.callback(event); await env.callback(event);
  assert.equal((await env.call('/api/account/summary')).balance, 103);
  assert.deepEqual((await env.call('/api/account/orders/' + original.id)).offer, oldOffer);
  const next = await env.order('99.00', 'alice-miniapp'); assert.equal(next.amount, 9900); assert.equal(next.offer.credits, 99000); assert.equal(next.offer.kind, 'recharge'); assert.equal(next.offer.discount, undefined);
  await env.callback(env.paymentEvent(next)); assert.equal((await env.call('/api/account/summary')).balance, 99103);
  await env.restart(); await env.callback(event);
  assert.equal((await env.call('/api/account/summary')).balance, 99103); assert.deepEqual((await env.call('/api/account/orders/' + original.id)).offer, oldOffer);
});

test('任意实付金额精确冻结，900元不再按旧882元套餐收费，积分只在验证付款后到账', async t => {
  const env=await setup(t);
  for (const [value,fen] of [['0.01',1],['12.34',1234],['900.00',90000],['100000.00',10000000]]) {
    const before=(await env.call('/api/account/summary')).balance, order=await env.order(value);
    assert.equal(order.amount,fen);assert.equal(order.offer.amount,fen);assert.equal(order.offer.credits,fen*10);
    assert.equal(order.offer.id,'recharge-custom-'+fen);assert.equal(order.offer.kind,'recharge');assert.equal(order.offer.pricingPolicy,'pay-as-you-go-v1');
    assert.equal(order.offer.discount,undefined);assert.equal(order.offer.original,undefined);
    assert.equal(env.state.payments.at(-1).amount,fen);assert.equal((await env.call('/api/account/summary')).balance,before);
    const event=env.paymentEvent(order);await env.callback(event);await env.callback(event);
    assert.equal((await env.call('/api/account/summary')).balance,before+fen*10);
  }
});
test('同一金额不同合法小数写法可幂等重放，改金额、支付方式或请求形状不能复用key', async t => {
  const env=await setup(t), key=crypto.randomUUID(), order=await env.order('12.3','alice',key);
  const replay=await env.order('12.30','alice',key);assert.equal(replay.id,order.id);assert.equal(env.state.payments.length,1);
  await env.call('/api/account/orders',{method:'POST',body:{amount:'12.31',paymentMethod:'wechat',idempotencyKey:key},status:409});
  await env.call('/api/account/orders',{method:'POST',body:{amount:'12.30',paymentMethod:'alipay',idempotencyKey:key},status:409});
  await env.call('/api/account/orders',{method:'POST',body:{offerId:order.offer.id,paymentMethod:'wechat',idempotencyKey:key},status:409});
  assert.equal(env.state.payments.length,1);
});
test('所有旧套餐停止新购，超精度与客户端篡改额度在创建intent前拒绝', async t => {
  const env=await setup(t), key=()=>crypto.randomUUID();
  for(const offerId of ['subscription-basic-month','subscription-standard-month','subscription-premium-month','recharge-50','recharge-900','recharge-10000']) {
    const result=await env.call('/api/account/orders',{method:'POST',body:{offerId,paymentMethod:'wechat',idempotencyKey:key()},status:400});assert.equal(result.code,'OFFER_RETIRED');
  }
  for(const body of [{amount:'12.345'},{amount:'100000.01'},{amount:'0'},{amount:'12.34',credits:999999},{amount:'12.34',discount:0.1},{amount:'12.34',offerId:'recharge-50'}]) {
    await env.call('/api/account/orders',{method:'POST',body:{...body,paymentMethod:'wechat',idempotencyKey:key()},status:400});
  }
  assert.equal(env.state.payments.length,0);assert.deepEqual(await env.call('/api/account/orders'),[]);assert.equal((await env.call('/api/account/summary')).balance,0);
});
test('真实渠道暂不可用也可重放既有意图，不因政策切换重复下单',async t=>{
  const config=configuration(),env=await setup(t,{config}),key=crypto.randomUUID(),order=await env.order('50.00','alice',key);
  config.payment.baseUrl=undefined;config.payment.methods=['alipay'];await env.restart();
  const replay=await env.order('50.0','alice',key);assert.equal(replay.id,order.id);assert.equal(env.state.payments.length,1);
  await env.call('/api/account/orders',{method:'POST',body:{amount:'50.00',paymentMethod:'alipay',idempotencyKey:crypto.randomUUID()},status:503});
  assert.equal(env.state.payments.length,1);assert.equal((await env.call('/api/account/summary')).balance,0);
});
