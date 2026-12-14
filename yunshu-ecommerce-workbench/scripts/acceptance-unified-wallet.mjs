// Isolated evidence only: no live data/config is loaded and no supplier request
// leaves fetchImpl. Real HTTP connects only temporary loopback application/proxy.
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../server/app.mjs';
import { Store } from '../server/store.mjs';
import { createCommerce } from '../server/commerce.mjs';
import { withOwner } from '../server/tenant-context.mjs';
import { createLoopbackApiProxy } from '../server/loopback-api-proxy.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const money = value => Math.round(value * 100) / 100;
const gate = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
const usage = { prompt_tokens: 100, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80, completion_tokens: 50, total_tokens: 150 };
const input = { tool: 'chat', prompt: '受控跨端共享余额验收，只输出一句简短建议。', assetIds: [], settings: {} };
const reportPath = fileURLToPath(new URL('../docs/backend/cross-client-live-check-2026-10-27/controlled-wallet.json', import.meta.url));
const cleanups = [];

async function fixture({ initialCredits }) {
  const directory = await mkdtemp(resolve(tmpdir(), 'yunshu-controlled-unified-wallet-'));
  const secret = 'controlled-only-' + randomUUID() + randomUUID(), appId = 'wx0123456789abcdef', openid = 'controlled-shared-wechat-identity';
  const capability = { id: randomUUID(), code: randomBytes(32).toString('base64url'), expiresAtMs: Date.now() + 86400000 };
  const state = { providerPosts: 0, identityCalls: 0, mode: 'success', pause: undefined, entered: undefined };
  let app, appPort, proxy, base, miniBase;
  const seed = async (store, credits, label) => {
    if (!credits) return;
    const code = ('CONTROLLED-' + randomUUID()).toUpperCase();
    const commerce = createCommerce({ store, config: { redeemCodes: [{ id: label, codeHash: hash(code), credits, days: 30, purpose: 'local-test-credit' }] } });
    await withOwner('local', () => commerce.redeem({ code }));
  };
  const store = new Store(directory); await store.init();
  try {
    await seed(store, initialCredits / 2, 'historical-web-test-grant'); await seed(store, initialCredits / 2, 'historical-mini-test-grant');
    await withOwner('local', async () => {
      const id = randomUUID(); store.records.set(id, { id, type: 'identity-account', data: { channel: 'wechat', identityDigest: createHmac('sha256', secret).update('identity\0wechat\0' + appId + '\0' + openid).digest('hex'), masked: '已绑定微信' }, createdAt: new Date().toISOString() }); await store.persist();
    });
  } catch (error) { await store.close(); await rm(directory, { recursive: true, force: true }); throw error; }
  await store.close();
  const fetchImpl = async (address, init = {}) => {
    const url = new URL(String(address));
    if (url.origin === 'https://api.weixin.qq.com' && url.pathname === '/sns/jscode2session') {
      state.identityCalls++; return Response.json({ openid: url.searchParams.get('js_code').startsWith('other') ? 'controlled-unrelated-wechat-identity' : openid, session_key: 'controlled-only-not-real' });
    }
    assert.equal(url.origin, 'https://api.deepseek.com', 'No external URL is allowed to escape controlled fetchImpl');
    assert.equal(url.pathname, '/chat/completions'); assert.equal(init.method, 'POST');
    const body = JSON.parse(init.body); assert.equal(body.model, 'deepseek-flash'); assert.equal(body.stream, false); state.providerPosts++;
    state.entered?.release(); if (state.pause) await state.pause.promise; init.signal?.throwIfAborted();
    if (state.mode === 'failed-with-usage') return Response.json({ model: 'deepseek-flash', error: { message: 'controlled failure, no real provider' }, usage }, { status: 429 });
    return Response.json({ model: 'deepseek-flash', usage, choices: [{ finish_reason: 'stop', message: { content: '这是受控的跨端余额验收结果。' } }] });
  };
  const options = { dataDir: directory, providerMode: 'live', identityRequired: true, ossArtifactBridge: null, taskConcurrency: 2, fetchImpl,
    identityConfig: { secret, secureCookie: false, wechat: { appId, appSecret: '0123456789abcdef0123456789abcdef' }, localTestAccess: { id: capability.id, ownerId: 'local', codeHash: hash(capability.code), expiresAtMs: capability.expiresAtMs } },
    providerConfig: { textBaseUrl: 'https://api.deepseek.com', textKey: 'controlled-only-not-real', textModel: 'deepseek-flash', analysisMaxOutputTokens: 256, textTimeoutMs: 10000, commerce: { billing: { enabled: true, creditsPerCny: 1000, prices: [] } } } };
  const start = async () => { app = await createApp(options); appPort = (await app.listen(0)).port; base = 'http://127.0.0.1:' + appPort; };
  try {
    await start();
    proxy = createLoopbackApiProxy({ requestImpl: (target, callback) => { assert.equal(target.hostname, '127.0.0.1'); assert.equal(target.port, 4174); return http.request({ ...target, port: appPort }, callback); } });
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve)); miniBase = 'http://127.0.0.1:' + proxy.address().port;
  } catch (error) { await app?.close(); await rm(directory, { recursive: true, force: true }); throw error; }
  const close = async () => { state.pause?.release(); try { if (proxy) await new Promise(resolve => { proxy.close(resolve); proxy.closeAllConnections(); }); await app?.close(); } finally { await rm(directory, { recursive: true, force: true }); } };
  cleanups.push(close);
  const call = async (path, { body, cookie, token, viaMini = false, status = 200, headers = {} } = {}) => {
    const response = await fetch((viaMini ? miniBase : base) + '/api' + path, { method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(15000), headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}), 'x-client-source': 'forged', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await response.json(); assert.ok((Array.isArray(status) ? status : [status]).includes(response.status), path + ': ' + JSON.stringify(value)); return { response, value };
  };
  const login = await call('/auth/local-test/login', { body: { code: capability.code }, headers: { host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173' } });
  const cookie = login.response.headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie);
  await call('/auth/local-test/login', { body: { code: capability.code }, status: 401, headers: { host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173' } });
  const mini = (await call('/auth/wechat/login', { viaMini: true, body: { code: 'controlled-fresh-code', agreementAccepted: true } })).value;
  assert.equal(login.value.ownerId, 'local'); assert.equal(mini.ownerId, 'local');
  const web = { cookie }, mobile = { token: mini.token, viaMini: true };
  const summary = async auth => (await call('/account/summary', auth)).value;
  const quote = async auth => (await call('/creative/quote', { ...auth, body: input })).value;
  const submit = (auth, price, status = 202) => call('/creative/jobs', { ...auth, status, body: { ...input, quoteFingerprint: price.fingerprint } });
  const wait = async (id, auth = web) => { const end = Date.now() + 15000; while (Date.now() < end) { const value = (await call('/creative/jobs/' + id, auth)).value; if (!['queued', 'running'].includes(value.status)) return value; await delay(5); } throw new Error('CONTROLLED_JOB_TIMEOUT'); };
  return { state, app: () => app, call, web, mobile, summary, quote, submit, wait,
    async fund(credits) { await seed(app.store, credits, 'isolated-race-budget'); },
    async restart() { await app.close(); await start(); },
    close };
}

function actual(job, price) {
  assert.equal(job.billing.status, 'settled'); assert.ok([0.29, 0.57].includes(job.billing.actualCredits)); assert.ok(job.billing.actualCredits < price.credits);
  assert.equal(job.billing.pricing.currency, 'CNY'); assert.equal(job.billing.pricing.markupRmb, 0); assert.equal(job.billing.pricing.creditsPerCny, 1000); assert.deepEqual(job.billing.pricing.actualUsage, usage);
  assert.ok([0.0002804, 0.0005608].includes(job.billing.pricing.costRmb));
  return job.billing.actualCredits;
}

let primary, stress, report;
try {
  primary = await fixture({ initialCredits: 4000 });
  await primary.call('/account/summary', { status: 401 }); await primary.call('/account/summary', { viaMini: true, status: 401 });
  const initial = await primary.summary(primary.web); assert.equal(initial.balance, 4000); assert.deepEqual(await primary.summary(primary.mobile), initial); assert.equal(initial.sourceTotals.unknown.redeemedCredits, 4000); assert.equal(initial.paymentConfigured, false);
  const beforeQuote = initial.balance, webPrice = await primary.quote(primary.web); assert.equal(webPrice.clientSource, 'web'); assert.equal((await primary.summary(primary.web)).balance, beforeQuote); assert.equal(primary.state.providerPosts, 0);
  assert.equal((await primary.submit(primary.mobile, webPrice, 409)).value.code, 'CREDIT_QUOTE_CHANGED'); assert.equal(primary.state.providerPosts, 0);
  const webJob = await primary.wait((await primary.submit(primary.web, webPrice)).value.id), webCost = actual(webJob, webPrice);
  const afterWeb = await primary.summary(primary.mobile); assert.equal(afterWeb.balance, money(4000 - webCost));
  const miniPrice = await primary.quote(primary.mobile); assert.equal(miniPrice.clientSource, 'miniapp'); assert.equal((await primary.summary(primary.web)).balance, afterWeb.balance);
  const miniJob = await primary.wait((await primary.submit(primary.mobile, miniPrice)).value.id), miniCost = actual(miniJob, miniPrice);
  assert.equal((await primary.summary(primary.web)).balance, money(4000 - webCost - miniCost));
  primary.state.mode = 'failed-with-usage'; const failurePrice = await primary.quote(primary.mobile), failure = await primary.wait((await primary.submit(primary.mobile, failurePrice)).value.id);
  assert.equal(failure.status, 'failed'); const failureCost = actual(failure, failurePrice);
  const completed = await primary.summary(primary.web); assert.deepEqual(await primary.summary(primary.mobile), completed);
  assert.equal(completed.sourceTotals.web.netConsumedCredits, webCost); assert.equal(completed.sourceTotals.miniapp.netConsumedCredits, money(miniCost + failureCost));
  assert.equal(completed.sourceTotals.web.refundedCredits, money(webPrice.credits - webCost)); assert.equal(completed.sourceTotals.miniapp.refundedCredits, money(miniPrice.credits + failurePrice.credits - miniCost - failureCost)); assert.equal(completed.sourceTotals.unknown.redeemedCredits, 4000);
  const ledger = (await primary.call('/account/ledger', primary.web)).value;
  for (const [job, source] of [[webJob, 'web'], [miniJob, 'miniapp'], [failure, 'miniapp']]) { const refund = ledger.filter(row => row.taskId === job.id && row.type === 'refund'); assert.ok(refund.length); assert.ok(refund.every(row => row.clientSource === source)); }
  const postsBeforeRead = primary.state.providerPosts; await primary.summary(primary.web); await primary.summary(primary.mobile); await primary.restart(); assert.deepEqual(await primary.summary(primary.web), completed); assert.deepEqual(await primary.summary(primary.mobile), completed); assert.equal(primary.state.providerPosts, postsBeforeRead);
  const other = (await primary.call('/auth/wechat/login', { viaMini: true, body: { code: 'other-controlled-code', agreementAccepted: true } })).value;
  assert.notEqual(other.ownerId, 'local'); assert.equal((await primary.summary({ token: other.token, viaMini: true })).balance, 0); await primary.call('/creative/jobs/' + webJob.id, { token: other.token, viaMini: true, status: 404 });

  stress = await fixture({ initialCredits: 0 }); const emptyQuote = await stress.quote(stress.web); assert.ok(emptyQuote.credits > 0); assert.equal(emptyQuote.sufficientBalance, false);
  assert.equal((await stress.submit(stress.web, emptyQuote, 402)).value.code, 'INSUFFICIENT_CREDITS'); assert.equal(stress.state.providerPosts, 0);
  await stress.fund(emptyQuote.credits);
  const raceQuotes = await Promise.all([stress.quote(stress.web), stress.quote(stress.mobile)]); assert.equal(raceQuotes[0].credits, emptyQuote.credits); assert.equal(raceQuotes[1].credits, emptyQuote.credits);
  stress.state.pause = gate(); stress.state.entered = gate();
  const race = await Promise.all([stress.submit(stress.web, raceQuotes[0], [202, 402]), stress.submit(stress.mobile, raceQuotes[1], [202, 402])]);
  assert.deepEqual(race.map(item => item.response.status).sort(), [202, 402]);
  const acceptedIndex = race.findIndex(item => item.response.status === 202); await stress.state.entered.promise; assert.equal(stress.state.providerPosts, 1);
  assert.equal((await stress.summary(stress.web)).balance, 0, 'the one available reservation is held before supplier release'); stress.state.pause.release();
  const accepted = await stress.wait(race[acceptedIndex].value.id), raceCost = actual(accepted, raceQuotes[acceptedIndex]);
  const remaining = await stress.summary(stress.web); assert.ok(remaining.balance >= 0); assert.equal(remaining.balance, money(emptyQuote.credits - raceCost)); assert.deepEqual(await stress.summary(stress.mobile), remaining);
  const raceSource = acceptedIndex === 0 ? 'web' : 'miniapp'; assert.equal(remaining.sourceTotals[raceSource].netConsumedCredits, raceCost); assert.equal(remaining.sourceTotals[acceptedIndex === 0 ? 'miniapp' : 'web'].netConsumedCredits, 0);
  const insufficientAgain = await stress.quote(stress.mobile), countBeforeBlocked = stress.state.providerPosts; assert.equal(insufficientAgain.sufficientBalance, false); await stress.submit(stress.mobile, insufficientAgain, 402); assert.equal(stress.state.providerPosts, countBeforeBlocked);
  assert.equal([...primary.app().store.maps.records.values(), ...stress.app().store.maps.records.values()].filter(row => row.type === 'commerce-order').length, 0);
  report = { checkedAt: new Date().toISOString(), status: 'passed', scope: 'isolated controlled application HTTP and production fixed-loopback proxy; not live accounts or DevTools UI',
    realExternalNetworkRequests: 0, realSupplierGenerations: 0, realPayments: 0, liveDataDirectoriesTouched: false, clientTransport: { web: 'one-time capability cookie', miniapp: 'simulated official WeChat exchange bearer through fixed proxy', miniTsOrDevToolsUsed: false },
    sharedWallet4000: { initialCredits: 4000, creditsPerCny: 1000, walletCreditPrecision: 0.01, authenticatedSameOwner: true, oneTimeWebCodeReplayRejected: true, quoteDoesNotDebit: true, crossSourceFingerprintRejected: true, webActualCredits: webCost, webActualCostCny: webJob.billing.pricing.costRmb, miniActualCredits: miniCost, miniActualCostCny: miniJob.billing.pricing.costRmb, failedMiniActualCredits: failureCost, failedMiniActualCostCny: failure.billing.pricing.costRmb, balance: completed.balance, sourceTotals: completed.sourceTotals, surplusRefundReturnsToOriginalSource: true, historicalSourceNotBackfilled: true, restartDoesNotResubmitOrRecharge: true, otherOwnerIsolated: true },
    separateInsufficiencyFixture: { initialCredits: 0, positiveQuoteCredits: emptyQuote.credits, emptyBalanceStatus: 402, providerPostsWhileEmpty: 0, raceBudgetCredits: emptyQuote.credits, concurrentStatuses: race.map(item => item.response.status).sort(), acceptedProviderPosts: 1, acceptedSource: raceSource, actualCredits: raceCost, finalCredits: remaining.balance, noOverdraft: true, insufficientPositiveRemainderStatus: 402, blockedRequestsDoNotSubmit: true },
    controlledProviderPosts: primary.state.providerPosts + stress.state.providerPosts, controlledIdentityExchanges: primary.state.identityCalls + stress.state.identityCalls, temporaryStoresRemoved: false };
} finally { for (const close of cleanups.reverse()) await close(); }
report.temporaryStoresRemoved = true;
await mkdir(fileURLToPath(new URL('../docs/backend/cross-client-live-check-2026-10-27/', import.meta.url)), { recursive: true });
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
