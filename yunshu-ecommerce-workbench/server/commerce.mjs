import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError, object } from './validation.mjs';
import { currentOwner, currentClientSource, normalizeClientSource as clientSource, captureContext, withContext } from './tenant-context.mjs';
import { H3_MAX_TARGET_DURATION } from '../shared/video-duration-limits.mjs';
import { createYcapiPriceSnapshot, publicYcapiPricing, settleYcapiPrice } from './ycapi-pricing.mjs';
import { CREDITS_PER_CNY } from './credit-policy.mjs';
import { createTextPriceSnapshot, publicTextPricing, settleTextPrice, validateTextPriceSnapshot } from './text-pricing.mjs';
import {createRetailAudioPriceSnapshot} from './retail-token-pricing.mjs';
import { validatePaymentPresentation, normalizeVerifiedPaymentQuery } from './ecommerce-payment-contract.mjs';
import { RECHARGE_POLICY, rechargeAmountFen, rechargeOffer } from './recharge-policy.mjs';
import { createEcommerceWallet } from './ecommerce-wallet.mjs';
import { needsSaleQuote, isRetailSpeech, isRetailCharacterReplacement, saleQuoteRequest, validateSaleQuote, stableSaleFingerprint, settleSaleQuote, publicSalePricing, speechActualCharacters } from './workbench-retail-pricing.mjs';

export { CREDITS_PER_CNY };

const TYPES = new Set(['commerce-order', 'commerce-ledger', 'commerce-event', 'commerce-redemption', 'commerce-invoice', 'commerce-credit']);
const now = () => new Date().toISOString();
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = (status, message, code = 'INVALID_COMMERCE_REQUEST') => { throw new HttpError(status, message, code); };
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const publicPricing = snapshot => snapshot?.kind === 'text' ? publicTextPricing(snapshot) : publicYcapiPricing(snapshot);
const settlePricing = (snapshot, task, success) => snapshot?.kind === 'text' ? settleTextPrice(snapshot, task.metadata?.textUsage, { success }) : settleYcapiPrice(snapshot, task.metadata?.ycapi, { success });
const string = (value, name, max = 200) => { if (typeof value !== 'string' || !value.trim() || value.length > max) fail(400, `${name}格式无效`); return value.trim(); };
const integer = (value, name, minimum = 1) => { if (!Number.isSafeInteger(value) || value < minimum) fail(400, `${name}须为有效整数`); return value; };
const validCredits = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isSafeInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const creditUnits = value => { if (!validCredits(value)) fail(400, '积分须为非负且最多两位小数的数值'); return Math.round(value * 100); };
const fields = (value, allowed) => { object(value, '请求内容'); if (Object.keys(value).some(key => !allowed.includes(key))) fail(400, '请求含不支持的字段'); };
const clientKey = value => { const key = string(value, '请求标识', 160); if (key.length < 8) fail(400, '请求标识至少需要8个字符'); return key; };
const paymentStates = new Set(['paid', 'cancelled', 'failed']);
const invoiceStates = new Set(['issued', 'failed']);
// A missing historical source remains unknown. Request bodies and payment
// methods never determine which application originated a financial record.
const recordSource = record => clientSource(record?.data?.clientSource);

function bridgeReady(value) { return Boolean(value?.baseUrl && typeof value?.token === 'string' && value.token.trim() && typeof value?.webhookSecret === 'string' && value.webhookSecret.length >= 32); }
function endpoint(value) {
  if (!value) return undefined;
  let url; try { url = new URL(value); } catch { throw new Error('Commerce桥接地址无效'); }
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) || url.username || url.password || url.search || url.hash) throw new Error('Commerce桥接地址须使用HTTPS');
  return url.href.replace(/\/+$/, '');
}
function publicUrl(value, secrets = []) {
  if (value === undefined || value === null || value === '') return undefined;
  let url; try { url = new URL(value); } catch { fail(502, '渠道返回的链接无效', 'INVALID_CHANNEL_RESPONSE'); }
  if (url.protocol !== 'https:' || url.username || url.password || secrets.some(secret => secret && value.includes(secret))) fail(502, '渠道返回的链接无效', 'INVALID_CHANNEL_RESPONSE');
  return url.href;
}
async function rawBody(request, limit = 1024 * 1024) {
  if (Number(request.headers['content-length']) > limit) { request.resume(); fail(413, '请求内容过大'); }
  const chunks = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size > limit) fail(413, '请求内容过大'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
const sendJson = (response, value, status = 200) => { const bytes = JSON.stringify(value); response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': Buffer.byteLength(bytes) }); response.end(bytes); };

/** Provider-neutral bridge contract, not a native WeChat/Alipay or invoice integration. */
export function createCommerce({ store, config = {}, fetchImpl = fetch, costResolver } = {}) {
  if (!store?.maps?.records || !store.records?.set || typeof store.persist !== 'function') throw new Error('Commerce需要受工作区隔离的持久Store');
  const payment = { ...config.payment, token: typeof config.payment?.token === 'string' ? config.payment.token.trim() : undefined, baseUrl: endpoint(config.payment?.baseUrl) }, invoiceChannel = { ...config.invoice, token: typeof config.invoice?.token === 'string' ? config.invoice.token.trim() : undefined, baseUrl: endpoint(config.invoice?.baseUrl) };
  if (payment.adapter !== undefined && !['generic', 'ecommerce-api'].includes(payment.adapter)) throw new Error('不支持的支付适配器');
  const ecommercePayment = payment.adapter === 'ecommerce-api';
  const supportedMethods = ['wechat', 'alipay', 'wechat_native', 'wxpay'];
  const methods = Array.isArray(payment.methods) ? [...new Set(payment.methods.filter(method => supportedMethods.includes(method)))] : ecommercePayment ? ['wechat_native', 'wxpay', 'alipay'] : ['wechat', 'alipay'];
  let paymentCapabilities = { configured: false, paymentMethods: [], expiresAt: 0 }, capabilityRequest;
  const orderQueries = new Map();
  const paymentReady = () => bridgeReady(payment) && (!ecommercePayment || paymentCapabilities.configured);
  async function paymentAvailability() {
    if (!ecommercePayment) return { configured: bridgeReady(payment), paymentMethods: methods };
    if (!bridgeReady(payment)) return { configured: false, paymentMethods: [] };
    if (paymentCapabilities.expiresAt > Date.now()) return paymentCapabilities;
    if (!capabilityRequest) capabilityRequest = (async () => {
      try {
        const result = await bridge(payment, '/capabilities', undefined, 'GET');
        if (!isObject(result) || result.schema !== 1 || typeof result.configured !== 'boolean' || !Array.isArray(result.paymentMethods) || result.paymentMethods.some(method => !['wechat_native', 'wxpay', 'alipay'].includes(method))) throw new Error('Unverified payment capability');
        const available = [...new Set(result.paymentMethods.filter(method => methods.includes(method)))];
        paymentCapabilities = { configured: result.configured && available.length > 0, paymentMethods: result.configured ? available : [], expiresAt: Date.now() + 15000 };
      } catch { paymentCapabilities = { configured: false, paymentMethods: [], expiresAt: Date.now() + 3000 }; }
      return paymentCapabilities;
    })().finally(() => { capabilityRequest = undefined; });
    return capabilityRequest;
  }
  const codes = structuredClone(config.redeemCodes || []);
  if (!Array.isArray(codes) || codes.some(code => !isObject(code) || typeof code.id !== 'string' || !/^[a-f0-9]{64}$/.test(code.codeHash || '') || !Number.isSafeInteger(code.credits * 100) || code.credits <= 0 || !Number.isInteger(code.days) || code.days < 1 || code.days > 7300 || code.bucket !== undefined && !['subscription', 'recharge'].includes(code.bucket) || code.expiresAt !== undefined && !Number.isFinite(Date.parse(code.expiresAt)) || code.purpose !== undefined && code.purpose !== 'local-test-credit')) throw new Error('Commerce兑换码配置无效；只接受服务端SHA-256摘要与固定积分');
  if (new Set(codes.map(code => code.id)).size !== codes.length || new Set(codes.map(code => code.codeHash)).size !== codes.length) throw new Error('Commerce兑换码配置不能重复');
  // New quotes use the product conversion. Frozen historical snapshots carry
  // their own conversion and are verified/settled independently below.
  const billing = { enabled: config.billing?.enabled === true, webhookSecret: config.billing?.webhookSecret, creditsPerCny: CREDITS_PER_CNY };
  if (costResolver !== undefined && typeof costResolver !== 'function') throw new Error('动态成本查询须为服务端回调');
  const prices = structuredClone(config.billing?.prices || []);
  if (!Array.isArray(prices) || prices.some(price => !isObject(price) || Object.keys(price).some(key => !['tool', 'modelId', 'resolution', 'unit', 'credits'].includes(key)) || typeof price.tool !== 'string' || !/^[a-z][a-z0-9-]{0,79}$/.test(price.tool) || price.modelId !== undefined && (typeof price.modelId !== 'string' || !price.modelId.trim() || price.modelId.length > 300) || price.resolution !== undefined && (typeof price.resolution !== 'string' || !/^[a-zA-Z0-9]{1,20}$/.test(price.resolution)) || !['task', 'image', 'second'].includes(price.unit) || !validCredits(price.credits))) throw new Error('CREDIT_PRICES须为明确的tool/modelId/resolution/unit/credits价目表，积分最多两位小数');
  if (new Set(prices.map(price => `${price.tool}\n${price.modelId || '*'}\n${price.resolution || '*'}\n${price.unit}`)).size !== prices.length) throw new Error('CREDIT_PRICES包含重复定价项');
  const wallet = createEcommerceWallet(config.wallet, fetchImpl), walletBalances = new Map(), walletLedgers = new Map();
  if(wallet && !billing.enabled)throw new Error('统一钱包启用时须开启任务计费，不能将真实调用设为免扣费');
  const refreshWallet = async () => { const value = await wallet.request('summary'); if (!Number.isSafeInteger(value.balanceUnits) || value.balanceUnits < 0 || value.authority !== 'ecommerce-api') fail(503,'统一钱包余额无效','WALLET_UNAVAILABLE'); walletBalances.set(currentOwner(),value); return value; };
  const remoteLedger = async () => {
    const rows=await wallet.request('ledger');if(!Array.isArray(rows))fail(503,'统一钱包流水无效','WALLET_UNAVAILABLE');
    const ledger=rows.map(row=>{const data=JSON.parse(row.Data||'{}');if(!Number.isSafeInteger(row.DeltaUnits))fail(503,'统一钱包流水金额无效','WALLET_UNAVAILABLE');return{id:row.ExternalID,clientSource:clientSource(row.Source),type:row.Type,delta:row.DeltaUnits/100,createdAt:new Date(row.CreatedAt).toISOString(),...Object.fromEntries(['bucket','description','expiresAt','orderId','taskId','reservationId','status'].filter(key=>data[key]!==undefined).map(key=>[key,data[key]]))};});
    walletLedgers.set(currentOwner(),ledger);return ledger;
  };
  let pending = Promise.resolve();
  const raw = () => store.maps.records;
  const all = type => [...raw().values()].filter(record => record.type === type);
  const own = type => [...store.records.values()].filter(record => record.type === type);
  const get = (id, type) => { const record = store.records.get(id); if (!record || record.type !== type) fail(404, '资源不存在', 'NOT_FOUND'); return record; };
  const add = (type, data, source = currentClientSource()) => { const record = { id: crypto.randomUUID(), type, title: type, data: { ...data, clientSource: clientSource(source) }, archived: false, createdAt: now(), updatedAt: now() }; store.records.set(record.id, record); return record; };
  function serial(work) { const context = captureContext(); const run = pending.catch(() => {}).then(() => withContext(context, work)); pending = run.catch(() => {}); return run; }
  async function commit(work) {
    const previous = [...raw().entries()].filter(([, record]) => TYPES.has(record.type)).map(([id, record]) => [id, structuredClone(record)]);
    const taskBilling = new Map(['jobs', 'creativeJobs'].flatMap(kind => [...(store.maps[kind]?.values() || [])].map(task => [`${kind}:${task.id}`, Object.hasOwn(task, 'billing') ? structuredClone(task.billing) : undefined])));
    try { const value = await work(); await store.persist(); return value; }
    catch (error) { for (const [id, record] of raw()) if (TYPES.has(record.type)) raw().delete(id); for (const [id, record] of previous) raw().set(id, record); for (const kind of ['jobs','creativeJobs']) for (const task of store.maps[kind]?.values() || []) { const previousBilling = taskBilling.get(`${kind}:${task.id}`); if (previousBilling === undefined) delete task.billing; else task.billing = previousBilling; } await store.persist().catch(() => {}); throw error; }
  }
  const units = bucket => wallet ? bucket === 'subscription' ? 0 : walletBalances.get(currentOwner())?.balanceUnits ?? 0 : own('commerce-ledger').filter(record => !bucket || record.data.bucket === bucket).reduce((sum, record) => sum + record.data.units, 0);
  const grants = () => own('commerce-ledger').filter(record => record.data.units > 0 && ['subscription', 'recharge', 'redeem'].includes(record.data.entryType) && !record.data.grantId);
  const grantRemaining = grant => grant.data.units + own('commerce-ledger').filter(record => record.id !== grant.id && (record.data.grantId === grant.id || record.data.expiryOf === grant.id)).reduce((sum, record) => sum + record.data.units, 0);
  function expire() {
    let changed = false;
    for (const grant of grants().filter(record => record.data.expiresAt && Date.parse(record.data.expiresAt) <= Date.now())) {
      const remaining = grantRemaining(grant); if (remaining <= 0) continue;
      add('commerce-ledger', { entryType: 'expire', bucket: grant.data.bucket, units: -remaining, expiryOf: grant.id, grantId: grant.id, sourceId: grant.data.sourceId, description: '未消费积分已到有效期' }, recordSource(grant)); changed = true;
    }
    return changed;
  }
  function grant({ credits, days, bucket, sourceId, entryType, providerPaymentId, paidAmountMinor, description, source = currentClientSource() }) {
    if (wallet) return wallet.request('credit', { eventId: sourceId, units: creditUnits(credits), clientSource: source, description, providerPaymentId,paidAmountMinor,expiresAtMs:Date.now()+days*86400000 }).then(refreshWallet);
    if (own('commerce-ledger').some(record => record.data.units > 0 && record.data.sourceId === sourceId)) return;
    const amount = integer(credits * 100, '入账积分');
    add('commerce-ledger', { entryType, bucket, units: amount, sourceId, ...(providerPaymentId ? { providerPaymentId } : {}), description, expiresAt: new Date(Date.now() + days * 86400000).toISOString() }, source);
  }
  function reserved(orderId) { return own('commerce-invoice').filter(record => record.data.status !== 'failed').reduce((sum, record) => sum + (record.data.allocations.find(item => item.orderId === orderId)?.amount || 0), 0); }
  function orderView(record) {
    const data = record.data, remaining = data.status === 'paid' ? Math.max(0, data.amount - reserved(record.id)) : 0;
    return { id: record.id, clientSource: recordSource(record), clientRequestId: data.clientRequestId, status: data.status, offer: structuredClone(data.offer), amount: data.amount, currency: data.currency, paymentMethod: data.paymentMethod, payment: structuredClone(data.payment || {}), createdAt: record.createdAt, updatedAt: record.updatedAt, ...(data.paidAt ? { paidAt: data.paidAt } : {}), ...(data.error ? { error: data.error } : {}), invoiceEligible: remaining > 0, invoiceRemainingAmount: remaining };
  }
  const invoiceView = record => ({ id: record.id, clientSource: recordSource(record), clientRequestId: record.data.clientRequestId, status: record.data.status, amount: record.data.amount, currency: record.data.currency, orderIds: record.data.allocations.map(item => item.orderId), title: structuredClone(record.data.title), createdAt: record.createdAt, updatedAt: record.updatedAt, ...Object.fromEntries(['invoiceNumber', 'downloadUrl', 'error'].filter(key => record.data[key]).map(key => [key, record.data[key]])) });
  function sourceTotals() {
    const totals = Object.fromEntries(['web', 'miniapp', 'unknown'].map(source => [source, { rechargedCredits: 0, redeemedCredits: 0, consumedCredits: 0, refundedCredits: 0, netConsumedCredits: 0 }]));
    const records=wallet?(walletLedgers.get(currentOwner())||[]).map(row=>({data:{entryType:row.type,units:Math.round(row.delta*100),clientSource:row.clientSource}})):own('commerce-ledger');
    for (const record of records) {
      const total = totals[recordSource(record)], data = record.data;
      if (['subscription', 'recharge'].includes(data.entryType)) total.rechargedCredits += data.units;
      else if (data.entryType === 'redeem') total.redeemedCredits += data.units;
      else if (data.entryType === 'consume') total.consumedCredits -= data.units;
      else if (data.entryType === 'refund') total.refundedCredits += data.units;
    }
    for (const total of Object.values(totals)) {
      // Consume is the reservation debit, including held/review amounts. This
      // is a credit-flow projection, not a claim that every task has settled.
      total.netConsumedCredits = total.consumedCredits - total.refundedCredits;
      for (const key of Object.keys(total)) total[key] /= 100;
    }
    return totals;
  }
  function summaryValue() {
    const eligibleAmount = own('commerce-order').reduce((sum, record) => sum + orderView(record).invoiceRemainingAmount, 0);
    const amountFor = statuses => own('commerce-invoice').filter(record => statuses.includes(record.data.status)).reduce((sum, record) => sum + record.data.amount, 0);
    return { ownerId: currentOwner(), balance: units() / 100, subscriptionCredits: units('subscription') / 100, rechargeCredits: units('recharge') / 100, sourceTotals: sourceTotals(), currency: 'CNY', creditsPerCny: CREDITS_PER_CNY, paymentConfigured: paymentReady(), invoiceConfigured: bridgeReady(invoiceChannel), redeemConfigured: codes.length > 0, billingEnabled: billing.enabled,
      ...(wallet?{walletAuthority:'ecommerce-api',gatewayUserId:walletBalances.get(currentOwner())?.gatewayUserId}:{}),
      reservedCredits: wallet?walletBalances.get(currentOwner())?.reservedUnits/100:own('commerce-credit').filter(record => ['reserved', 'review'].includes(record.data.status)).reduce((sum, record) => sum + record.data.reservedUnits, 0) / 100,
      reviewCredits: wallet?walletBalances.get(currentOwner())?.reviewUnits/100:own('commerce-credit').filter(record => record.data.status === 'review').reduce((sum, record) => sum + record.data.reservedUnits, 0) / 100,
      invoice: { eligibleAmount, processingAmount: amountFor(['creating', 'pending', 'creation_unknown']), issuedAmount: amountFor(['issued']) } };
  }
  async function syncExpiry() {
    if (wallet) {
      await refreshWallet();
      for (const record of own('commerce-credit').filter(row => row.data.walletAuthority === 'ecommerce-api')) {
        const task = store.creativeJobs?.get(record.data.taskId) || store.jobs?.get(record.data.taskId);
        if (!task) continue;
        if (['reserving','reserve_unknown'].includes(record.data.status)) {
          try { const receipt = await wallet.request('reservation', { reservationId: record.id }); record.data.status = receipt.status; }
          catch (error) { if (error.status !== 404) throw error; record.data.status = 'refunded'; record.data.actualUnits = 0; delete record.data.walletSyncPending; task.billing = reservationView(record); await store.persist(); continue; }
        }
        if (record.data.walletSyncPending || record.data.status==='reserved' && ['succeeded','failed','cancelled'].includes(task.status)) await finishRemoteTask(task, { outcome: task.status });
      }
      await refreshWallet(); return;
    }
    const interrupted = own('commerce-credit').filter(record => ['reserved','review'].includes(record.data.status)).map(record => ({ record, task: store.creativeJobs?.get(record.data.taskId) || store.jobs?.get(record.data.taskId) })).filter(({record,task}) => task && (task.status === 'succeeded' && !['native_duration_unverified', 'ycapi_cost_unverified', 'text_cost_unverified'].includes(record.data.reason) || record.data.status === 'reserved' && ['failed','cancelled'].includes(task.status))).map(({task}) => task);
    if (interrupted.length || grants().some(record => record.data.expiresAt && Date.parse(record.data.expiresAt) <= Date.now() && grantRemaining(record) > 0)) await commit(() => { expire(); for (const task of interrupted) finishValue(task,task.status); });
  }
  const reservationsFor = taskId => own('commerce-credit').filter(record => record.data.taskId === taskId && !record.data.notAdmitted).sort((a, b) => a.data.sequence - b.data.sequence);
  const reservationView = record => record ? ({ id: record.id, reservationId: record.id, clientSource: recordSource(record), taskId: record.data.taskId, status: record.data.status, tool: record.data.quote.tool, modelId: record.data.quote.modelId, quotedCredits: record.data.quote.credits, reservedCredits: record.data.reservedUnits / 100, ...(record.data.walletAuthority ? { authority:record.data.walletAuthority } : {}), ...(record.data.actualUnits === undefined ? {} : { actualCredits: record.data.actualUnits / 100 }), ...(record.data.saleSnapshot ? { pricing: publicSalePricing(record.data.saleSnapshot, { actualUnits: record.data.saleActualTotalUnits, actualLines: record.data.saleActualLines }) } : record.data.pricingSnapshot ? { pricing: structuredClone(record.data.actualPricing || publicPricing(record.data.pricingSnapshot)) } : {}), createdAt: record.createdAt, updatedAt: record.updatedAt, ...(record.data.reason ? { reason: record.data.reason } : {}) }) : undefined;
  function taskSource(task) {
    const reservation = task.id && reservationsFor(task.id).at(-1);
    if (reservation) return recordSource(reservation);
    const saved = task.id && (store.creativeJobs?.get(task.id) || store.jobs?.get(task.id));
    return saved ? clientSource(saved.billing?.clientSource ?? saved.clientSource) : currentClientSource();
  }
  const ycapiTask = task => task?.model?.protocol === 'ycapi' && ['image', 'image-set', 'video', 'clone'].includes(task.tool);
  const textTask = task => ['chat', 'prompt', 'director', 'image-plan', 'workbench-analysis','audio'].includes(task?.tool);
  const matchingPrices = (task, modelId = task.settings?.modelId || task.model?.id) => {
    const resolution = ['image', 'image-set'].includes(task.tool) ? task.settings?.imageResolution ?? task.settings?.resolution : task.settings?.resolution;
    return prices.filter(price => price.tool === task.tool && (!price.modelId || price.modelId === '*' || price.modelId === modelId) && (!price.resolution || price.resolution === resolution));
  };
  const hasPrice = task => wallet && needsSaleQuote(task) || (ycapiTask(task) || textTask(task)) && typeof costResolver === 'function' || matchingPrices(task).length > 0;
  function frozenTaskCost(task, snapshot = task.providerCost) {
    const invalid = () => fail(409, '原任务的人民币报价与执行计划不一致，不能重新报价或覆盖已提交步骤', 'YCAPI_PRICE_SNAPSHOT_INVALID');
    const plan = task.ycapiPlan, modelId = task.settings?.modelId || task.model?.id;
    const stored = task.id && (store.creativeJobs?.get(task.id) || store.jobs?.get(task.id));
    const kind = ['image', 'image-set'].includes(task.tool) ? 'image' : 'video';
    if (!isObject(snapshot) || !isObject(plan) || !stored || typeof modelId !== 'string' || !modelId || snapshot.version !== 1 || plan.version !== 1
      || !/^[a-f0-9]{64}$/.test(snapshot.fingerprint || '') || snapshot.modelId !== modelId || task.model?.id !== modelId || snapshot.kind !== kind
      || plan.kind !== kind || plan.upstreamModelId !== modelId.replace(/^ycapi-/, '')
      || plan.parameterFingerprint !== snapshot.parameterFingerprint || plan.laneId !== snapshot.laneId
      || plan.outputCount !== snapshot.outputCount || kind === 'video' && plan.outputDurationSeconds !== snapshot.outputDurationSeconds
      || stored.providerCost?.fingerprint !== snapshot.fingerprint || stored.ycapiPlan?.parameterFingerprint !== plan.parameterFingerprint || stored.ycapiPlan?.laneId !== plan.laneId
      || !Array.isArray(plan.entries) || !plan.entries.length || plan.entries.some(entry => !isObject(entry) || entry.laneId !== snapshot.laneId)) invalid();
    const { fingerprint, ...value } = snapshot;
    if (digest(JSON.stringify(value)) !== fingerprint) invalid();
    let verified;
    try {
      verified = createYcapiPriceSnapshot({ currency: snapshot.currency, costRmb: snapshot.costRmb, reserveCostRmb: snapshot.reserveCostRmb, billingMode: snapshot.billingMode, outputCount: snapshot.outputCount, ...(kind === 'video' ? { outputDurationSeconds: snapshot.outputDurationSeconds } : {}), laneId: snapshot.laneId, parameterFingerprint: snapshot.parameterFingerprint, ...(snapshot.adjustments ? { adjustments: snapshot.adjustments } : {}), ...(snapshot.procurementRuleVersion ? { ruleVersion: snapshot.procurementRuleVersion } : {}), ...(snapshot.retailOfferId?{retailOfferId:snapshot.retailOfferId}:{}) }, { kind, modelId, creditsPerCny: snapshot.creditsPerCny, requireCredits: snapshot.reservedCreditUnits !== undefined });
    } catch { invalid(); }
    if (verified.fingerprint !== fingerprint) invalid();
    return structuredClone(snapshot);
  }
  function frozenTextCost(task, snapshot = task.providerCost) {
    const stored = task.id && (store.creativeJobs?.get(task.id) || store.jobs?.get(task.id));
    if (!stored || !textTask(task) || snapshot?.modelId !== (task.textModel?.id || task.model?.id) || stored.providerCost?.fingerprint !== snapshot?.fingerprint)
      fail(409, '原文字任务的价格快照与执行任务不一致，不能重新报价', 'TEXT_PRICE_SNAPSHOT_INVALID');
    if (snapshot.preparedMedia && JSON.stringify(snapshot.preparedMedia) !== JSON.stringify(task.textPreparation))
      fail(409, '原文字任务的素材输入与冻结价格不一致', 'TEXT_PRICE_SNAPSHOT_INVALID');
    if (snapshot.outputModality === 'audio' && (task.ycapiPlan?.audioRequestHash !== snapshot.requestHash || task.ycapiPlan?.laneId !== snapshot.laneId || stored.ycapiPlan?.audioRequestHash !== snapshot.requestHash || task.ycapiPlan?.entries?.length !== 1 || task.ycapiPlan.entries[0].laneId !== snapshot.laneId))
      fail(409, '原音频任务的渠道或请求与冻结价格不一致', 'TEXT_PRICE_SNAPSHOT_INVALID');
    try { return validateTextPriceSnapshot(snapshot); }
    catch { fail(409, '原文字任务的费率或预算快照无效，不能重新报价', 'TEXT_PRICE_SNAPSHOT_INVALID'); }
  }
  async function prepareProviderCost(task, { billable, remaining = false, queryOnly = false, savedOnly = false } = {}) {
    if (!isObject(task) || typeof task.tool !== 'string') fail(400, '报价需要服务端已校验的任务', 'INVALID_BILLING_TASK');
    if (task.mode === 'mock' || !(billable ?? task.mode !== 'local')) return;
    // Speech retail is a signed administrator tariff. Supplier procurement
    // cost is unknown and must not be invented by the generic cost resolver.
    if (isRetailSpeech(task)) { delete task.providerCost; return; }
    const previous = remaining && task.id ? reservationsFor(task.id).at(-1)?.data.pricingSnapshot : undefined;
    if (previous) { task.providerCost = !queryOnly && previous.kind === 'text' ? frozenTextCost(task, previous) : ycapiTask(task) && !queryOnly ? frozenTaskCost(task, previous) : structuredClone(previous); return; }
    // A disabled wallet intentionally has no commerce-credit reservation. Its
    // persisted task still owns the confirmed procurement plan; do not estimate
    // again or replace that plan after any of its entries have been submitted.
    if (!billing.enabled && remaining && !queryOnly && ycapiTask(task)) { task.providerCost = frozenTaskCost(task); return; }
    if (!billing.enabled && remaining && !queryOnly && textTask(task) && task.providerCost?.kind === 'text') { task.providerCost = frozenTextCost(task); return; }
    if (queryOnly || savedOnly) {
      if (savedOnly && (ycapiTask(task) || textTask(task)) && !task.providerCost) fail(409, '任务缺少已确认的人民币价格快照，请重新报价', 'CREDIT_RESERVATION_REQUIRED');
      return;
    }
    let resolved;
    try { resolved = await costResolver?.(task); }
    catch (error) {
      if (error instanceof HttpError) throw error;
      // A failed or unverified cost lookup is never a free quote. Upstream
      // errors may include private URLs or response details; expose neither.
      fail(503, textTask(task) ? '此文字或素材分析任务暂时无法核实人民币原价，不能提交模型' : '暂时无法获取已核实的人民币报价，不能提交模型，请稍后重新报价', textTask(task) ? 'TEXT_PRICE_UNAVAILABLE' : 'YCAPI_PRICE_UNAVAILABLE');
    }
    if (resolved === undefined) {
      if (textTask(task)) fail(503, '此文字模型暂时无法取得已核实的人民币原价，不能开始生成', 'TEXT_PRICE_UNAVAILABLE');
      if (ycapiTask(task)) fail(503, '此模型暂时无法取得同参数采购成本，不能开始生成', 'YCAPI_PRICE_UNAVAILABLE');
      delete task.providerCost;
      return;
    }
    if (textTask(task)) {
      if (resolved.kind !== 'text' || resolved.modelId !== (task.textModel?.id || task.model?.id)) fail(503, '文字报价与已校验模型不一致', 'TEXT_PRICE_UNAVAILABLE');
      task.providerCost = resolved.audioPricing?createRetailAudioPriceSnapshot({...resolved,creditsPerCny:billing.creditsPerCny}):createTextPriceSnapshot({ ...resolved, creditsPerCny: billing.creditsPerCny }); return;
    }
    if (!['image', 'image-set', 'video', 'clone'].includes(task.tool)) fail(503, '当前工具不支持人民币动态报价', 'YCAPI_PRICE_UNAVAILABLE');
    task.providerCost = createYcapiPriceSnapshot(resolved, { kind: ['image', 'image-set'].includes(task.tool) ? 'image' : 'video', modelId: task.settings?.modelId || task.model?.id, creditsPerCny: billing.creditsPerCny, requireCredits: billing.enabled });
  }
  async function prepareCost(task, options = {}) {
    await prepareProviderCost(task, options);
    if (!wallet || !billing.enabled || !needsSaleQuote(task) || !(options.billable ?? task.mode !== 'local')) return;
    const previous = options.remaining && task.id ? reservationsFor(task.id).at(-1) : undefined;
    if (previous) {
      // Only an already persisted reservation may retain a historical policy.
      if (previous.data.saleSnapshot) task.saleSnapshot = structuredClone(previous.data.saleSnapshot);
      else delete task.saleSnapshot;
      return;
    }
    const request = saleQuoteRequest(task);
    task.saleSnapshot = validateSaleQuote(await wallet.request('sale-quote', request), request);
  }
  function quoteValue(task, { billable, remaining = false, queryOnly = false } = {}) {
    if (!isObject(task) || typeof task.tool !== 'string') fail(400, '报价需要服务端已校验的任务', 'INVALID_BILLING_TASK');
    const modelId = textTask(task) ? task.providerCost?.modelId || task.textModel?.id || task.model?.id || '*' : task.settings?.modelId || task.model?.id || '*';
    let components = [], reason;
    const chargeable = !queryOnly && billing.enabled && task.mode !== 'mock' && (billable ?? task.mode !== 'local');
    if (queryOnly) reason = 'query_only'; else if (!billing.enabled) reason = 'billing_disabled'; else if (task.mode === 'mock') reason = 'mock'; else if (!chargeable) reason = 'local';
    const records = remaining && task.id ? reservationsFor(task.id) : [], latest = records.at(-1);
    const pricingSnapshot = latest?.data.pricingSnapshot || task.providerCost;
    const saleSnapshot = latest?.data.saleSnapshot || task.saleSnapshot;
    if (chargeable && !latest && saleSnapshot) components = saleSnapshot.lines.map(line => ({ id: line.id, modelId: line.modelId, unit: line.unit, quantity: line.quantity, unitPrice: line.unitQuota / 100, credits: line.units / 100 }));
    else if (chargeable && !latest && pricingSnapshot) components = [{ unit: 'task', quantity: 1, unitPrice: pricingSnapshot.reservedCreditUnits / 100, credits: pricingSnapshot.reservedCreditUnits / 100 }];
    else if (chargeable && !latest) {
      const matches = matchingPrices(task, modelId);
      for (const unit of ['task', 'image', 'second']) {
        const candidates = matches.filter(price => price.unit === unit);
        // Explicit model prices override shared defaults. Within the same
        // model scope, the exact output resolution overrides a flat fallback.
        const price = candidates.find(item => item.modelId === modelId && item.resolution)
          || candidates.find(item => item.modelId === modelId)
          || candidates.find(item => item.resolution) || candidates[0];
        if (!price) continue;
        let quantity;
        if (unit === 'task') quantity = 1;
        else if (unit === 'image') {
          if (task.tool === 'image') quantity = 1;
          else if (task.tool === 'image-set') quantity = task.moduleIndex === undefined ? task.modules?.reduce((sum, item) => sum + item.count, 0) : 1;
          else if (task.tool.startsWith('workbench-')) quantity = task.imageCount;
        } else if (['video', 'clone'].includes(task.tool) || task.tool.startsWith('workbench-') || task.tool === 'speech' && task.metadata?.operation === 'project') quantity = task.settings?.duration;
        // The protocol is attached by the validated model adapter, never inferred
        // from a client-supplied model name. H3 may represent a composed target.
        const secondLimit = ['video', 'clone', 'workbench-generation'].includes(task.tool) && task.model?.protocol === 'metaso-h3' ? H3_MAX_TARGET_DURATION : 120;
        if (!Number.isFinite(quantity) || quantity < 0 || quantity > (unit === 'image' ? 100 : unit === 'second' ? secondLimit : 1) || unit === 'image' && !Number.isInteger(quantity)) fail(503, '当前任务不支持配置的计价单位，请核对服务端价目表', 'CREDIT_PRICE_NOT_CONFIGURED');
        const amount = Math.ceil(creditUnits(price.credits) * quantity - 1e-9);
        if (!Number.isSafeInteger(amount) || amount < 0) fail(503, '任务报价超出有效范围', 'CREDIT_PRICE_NOT_CONFIGURED');
        components.push({ unit, quantity, unitPrice: price.credits, credits: amount / 100 });
      }
      if (!components.length) fail(503, '此工具与模型尚未配置积分价格，不能开始收费任务', 'CREDIT_PRICE_NOT_CONFIGURED');
      // A flat task price can cover the complete orchestration. Otherwise each
      // new image/video stage needs its own positive price; an image-only table
      // cannot silently make the video's missing price free (or vice versa).
      if (task.tool === 'workbench-generation' && !components.some(item => item.unit === 'task' && item.credits > 0)) {
        if (task.imageCount > 0 && !components.some(item => item.unit === 'image' && item.credits > 0)
          || task.settings?.duration > 0 && !components.some(item => item.unit === 'second' && item.credits > 0)) fail(503, '新增生图或视频步骤缺少明确的正积分价格，不能提交模型', 'CREDIT_PRICE_NOT_CONFIGURED');
      }
    }
    let totalUnits = components.reduce((sum, item) => sum + creditUnits(item.credits), 0);
    if (!Number.isSafeInteger(totalUnits)) fail(503, '任务报价超出有效范围', 'CREDIT_PRICE_NOT_CONFIGURED');
    if (chargeable && !latest && totalUnits <= 0) fail(503, '真实模型调用缺少明确的正积分价格，不能免费提交', 'CREDIT_PRICE_NOT_CONFIGURED');
    if (latest && chargeable) {
      // A reservation keeps its original price snapshot across process restarts.
      components = structuredClone(latest.data.quote.components);
      const paid = records.reduce((sum, record) => sum + (record.data.actualUnits || 0), 0);
      totalUnits = ['reserved', 'review'].includes(latest.data.status) ? 0 : Math.max(0, creditUnits(latest.data.quote.credits) - paid);
      if (!totalUnits) reason = ['reserved', 'review'].includes(latest.data.status) ? 'already_reserved' : 'already_paid';
    }
    const quote = { clientSource: taskSource(task), enabled: billing.enabled, chargeable: chargeable && totalUnits > 0, credits: totalUnits / 100, availableCredits: units() / 100, sufficientBalance: units() >= totalUnits, components, tool: task.tool, modelId, ...(reason ? { reason } : {}), ...(saleSnapshot ? { pricing: publicSalePricing(saleSnapshot), requiresConfirmation: !queryOnly } : pricingSnapshot ? { pricing: publicPricing(pricingSnapshot), requiresConfirmation: !queryOnly } : {}) };
    quote.fingerprint = digest(JSON.stringify({ version: 1, clientSource: quote.clientSource, enabled: quote.enabled, chargeable: quote.chargeable, tool: quote.tool, modelId: quote.modelId, components: quote.components, credits: quote.credits, reason: reason || '', ...(saleSnapshot ? { saleFingerprint: stableSaleFingerprint(saleSnapshot) } : {}), ...(pricingSnapshot ? { pricingFingerprint: pricingSnapshot.fingerprint } : {}), ...(task.regionEdit ? { regionEdit: task.regionEdit } : {}) }));
    // Receipt metadata is deliberately outside the stable monetary fingerprint.
    // A fresh verification time must not make an unchanged price need approval.
    quote.quotedAt = now();
    return quote;
  }
  const quoteTask = (task, options) => serial(async () => { await syncExpiry(); await prepareCost(task, options); return quoteValue(task, options); });
  const assertReservedTask = (task, options) => serial(async () => {
    await syncExpiry(); await prepareCost(task, { ...options, remaining: true, savedOnly: true }); const quote = quoteValue(task, { ...options, remaining: true }), latest = reservationsFor(task.id).at(-1);
    if (!billing.enabled || task.mode === 'mock' || !(options?.billable ?? task.mode !== 'local') || !quote.credits && !quote.chargeable && !latest) return;
    if (!latest || !['reserved', 'review'].includes(latest.data.status) && reservationsFor(task.id).reduce((sum, record) => sum + (record.data.actualUnits || 0), 0) < creditUnits(latest.data.quote.credits)) fail(409, '原排队任务缺少有效积分预占，请重新报价并确认后创建任务', 'CREDIT_RESERVATION_REQUIRED');
    if (wallet && latest?.data.walletAuthority === 'ecommerce-api') { const receipt = await wallet.request('reservation',{reservationId:latest.id}); if (receipt.taskId !== task.id || receipt.fingerprint !== latest.data.quote.fingerprint || !['reserved','review','settled'].includes(receipt.status)) fail(409,'原任务的统一钱包预占不可用','CREDIT_RESERVATION_REQUIRED'); }
    return reservationView(latest);
  });
  function debitAllocations(amount, reservationId, taskId, source) {
    const available = grants().filter(record => !record.data.expiresAt || Date.parse(record.data.expiresAt) > Date.now()).sort((a, b) => (Date.parse(a.data.expiresAt) || Infinity) - (Date.parse(b.data.expiresAt) || Infinity) || a.createdAt.localeCompare(b.createdAt));
    const allocations = []; let remaining = amount;
    for (const grant of available) {
      const take = Math.min(Math.max(0, grantRemaining(grant)), remaining); if (!take) continue;
      allocations.push({ grantId: grant.id, bucket: grant.data.bucket, units: take, clientSource: source }); remaining -= take;
      if (!remaining) break;
    }
    if (remaining) fail(402, '可用积分不足，请充值后再开始任务', 'INSUFFICIENT_CREDITS');
    for (const item of allocations) add('commerce-ledger', { entryType: 'consume', bucket: item.bucket, units: -item.units, grantId: item.grantId, reservationId, taskId, description: '任务积分预占' }, source);
    return allocations;
  }
  async function reserveTask(task, { collection, persistTask, rollbackTask, onCreated, billable, allowReopen = false, expectedQuoteFingerprint } = {}) {
    return serial(async () => {
      if (wallet) return reserveRemoteTask(task,{collection,persistTask,rollbackTask,onCreated,billable,allowReopen,expectedQuoteFingerprint});
      await syncExpiry();
      const previousTask = collection && store[collection]?.get(task.id) ? structuredClone(store[collection].get(task.id)) : undefined;
      if (collection && !['creativeJobs', 'jobs'].includes(collection)) fail(400, '任务持久化集合无效');
      const records = reservationsFor(task.id), latest = records.at(-1);
      const savedTask = task.id && (store.creativeJobs?.get(task.id) || store.jobs?.get(task.id));
      await prepareCost(task, { billable, remaining: Boolean(latest) || allowReopen });
      const quoted = quoteValue(task, { billable, remaining: Boolean(latest) });
      if (expectedQuoteFingerprint !== undefined && (typeof expectedQuoteFingerprint !== 'string' || expectedQuoteFingerprint !== quoted.fingerprint)) fail(409, '任务积分报价已改变，请重新报价并确认', 'CREDIT_QUOTE_CHANGED');
      let created;
      const hadSource = Object.hasOwn(task, 'clientSource'), previousSource = task.clientSource;
      try {
        return await commit(() => {
          // New tasks get a server-owned source even when billing is disabled.
          // Do not enrich a historical task whose original source was absent.
          if (!savedTask || Object.hasOwn(savedTask, 'clientSource')) task.clientSource = quoted.clientSource;
          else delete task.clientSource;
          let record = latest;
          const active = record && ['reserved', 'review'].includes(record.data.status);
          if (billing.enabled && task.mode !== 'mock' && (billable ?? task.mode !== 'local') && (!record || !active && allowReopen && quoted.credits > 0)) {
            const originalQuote = record ? structuredClone(record.data.quote) : quoted, reservedUnits = creditUnits(quoted.credits);
            record = add('commerce-credit', { taskId: task.id, sequence: records.length + 1, quote: originalQuote, ...(task.providerCost ? { pricingSnapshot: structuredClone(task.providerCost) } : {}), reservedUnits, status: reservedUnits ? 'reserved' : 'settled', ...(reservedUnits ? {} : { actualUnits: 0 }), allocations: [] }, quoted.clientSource);
            record.data.allocations = debitAllocations(reservedUnits, record.id, task.id, quoted.clientSource); created = record;
          }
          if (record) task.billing = reservationView(record);
          else if (task.providerCost) task.billing = { taskId: task.id, clientSource: quoted.clientSource, status: 'exempt', quotedCredits: 0, reservedCredits: 0, actualCredits: 0, reason: 'billing_disabled', pricing: publicPricing(task.providerCost) };
          if (collection) store[collection].set(task.id, task);
          if (persistTask) { const result = persistTask(task); if (result?.then) fail(500, '计费保存回调必须同步完成'); }
          onCreated?.(task);
          return reservationView(record) || { taskId: task.id, clientSource: quoted.clientSource, status: 'exempt', quotedCredits: 0, reservedCredits: 0, actualCredits: 0, ...(task.providerCost ? { pricing: publicPricing(task.providerCost) } : {}) };
        });
      } catch (error) {
        if (collection) { if (previousTask) store[collection].set(task.id, previousTask); else store[collection].delete(task.id); }
        if (created) delete task.billing;
        if (hadSource) task.clientSource = previousSource; else delete task.clientSource;
        rollbackTask?.(); await store.persist().catch(() => {}); throw error;
      }
    });
  }
  async function reserveRemoteTask(task, { collection, persistTask, onCreated, billable, allowReopen, expectedQuoteFingerprint }) {
    await syncExpiry();
    if (collection && !['creativeJobs','jobs'].includes(collection)) fail(400,'任务持久化集合无效');
    const records=reservationsFor(task.id),latest=records.at(-1);
    await prepareCost(task,{billable,remaining:Boolean(latest)||allowReopen});
    const quoted=quoteValue(task,{billable,remaining:Boolean(latest)});
    if (expectedQuoteFingerprint!==undefined&&expectedQuoteFingerprint!==quoted.fingerprint) fail(409,'任务积分报价已改变，请重新报价并确认','CREDIT_QUOTE_CHANGED');
    let record=latest;
    if (quoted.chargeable && (!latest || allowReopen && !['reserved','review'].includes(latest.data.status))) {
      record=add('commerce-credit',{taskId:task.id,sequence:records.length+1,quote:latest?structuredClone(latest.data.quote):quoted,...(task.providerCost?{pricingSnapshot:structuredClone(task.providerCost)}:{}),...(task.saleSnapshot?{saleSnapshot:structuredClone(task.saleSnapshot)}:{}),reservedUnits:creditUnits(quoted.credits),status:'reserving',allocations:[],walletAuthority:'ecommerce-api'},quoted.clientSource);
      task.clientSource=quoted.clientSource;task.billing=reservationView(record);
      if(collection)store[collection].set(task.id,task);
      if(persistTask){const value=persistTask(task);if(value?.then)fail(500,'计费保存回调必须同步完成');}
      // Persist the exact reservation ID before the remote transaction. A lost
      // response remains discoverable and never becomes another supplier POST.
      await store.persist();
      try {
        const receipt=await wallet.request('reserve',{reservationId:record.id,taskId:task.id,modelId:quoted.modelId,clientSource:quoted.clientSource,fingerprint:record.data.quote.fingerprint,units:record.data.reservedUnits,quote:JSON.stringify(record.data.quote),pricing:JSON.stringify(record.data.pricingSnapshot||{}),...(record.data.saleSnapshot?{saleQuote:record.data.saleSnapshot,requestHash:record.data.saleSnapshot.requestHash}:{})});
        if(receipt.taskId!==task.id||receipt.fingerprint!==record.data.quote.fingerprint||receipt.reservedUnits!==record.data.reservedUnits)fail(503,'统一钱包预占回执无效','WALLET_UNAVAILABLE');
        record.data.status=receipt.status;
      }catch(error){
        const rejectedPrice = ['SALE_PRICE_CHANGED','SALE_QUOTE_EXPIRED','SALE_QUOTE_INVALID','SALE_PRICE_UNAVAILABLE'].includes(error.code);
        record.data.status=error.status===402||rejectedPrice?'refunded':'reserve_unknown';if(error.status===402||rejectedPrice)record.data.actualUnits=0;
        if(rejectedPrice)record.data.notAdmitted=true;
        task.status='failed';task.stage=rejectedPrice?'后台售价需要重新确认':'钱包预占未完成';task.error=rejectedPrice?'后台售价已更新或报价无效，请重新报价并确认；本次未预占':'钱包预占结果待核实，请查询此原任务，不要重复提交';task.billing=reservationView(record);await store.persist();throw error;
      }
    }
    task.clientSource=quoted.clientSource;
    if(record)task.billing=reservationView(record);
    else if(task.providerCost)task.billing={taskId:task.id,status:'exempt',reason:'local',reservedCredits:0,actualCredits:0,pricing:publicPricing(task.providerCost)};
    if(collection)store[collection].set(task.id,task);
    if(persistTask){const value=persistTask(task);if(value?.then)fail(500,'计费保存回调必须同步完成');}
    await store.persist();onCreated?.(task);return task.billing;
  }
  function refundUnused(record, actualUnits, description) {
    if (record.data.saleSnapshot && actualUnits === 0 && !record.data.saleActualLines) {
      record.data.saleActualLines = record.data.saleSnapshot.lines.map(line => ({id:line.id,count:0,seconds:0,...(line.kind==='audio'?{characters:0}:{})}));
      record.data.saleActualTotalUnits = 0;
    }
    if (wallet) { record.data.actualUnits=actualUnits;record.data.status=actualUnits?'settled':'refunded';record.updatedAt=now();return; }
    let refundable = record.data.reservedUnits - actualUnits;
    for (const allocation of [...record.data.allocations].reverse()) {
      const amount = Math.min(allocation.units, refundable); if (!amount) continue;
      add('commerce-ledger', { entryType: 'refund', bucket: allocation.bucket, units: amount, grantId: allocation.grantId, reservationId: record.id, taskId: record.data.taskId, description }, recordSource(record)); refundable -= amount;
    }
    if (refundable) fail(409, '预占分配记录不一致，需要人工核对', 'CREDIT_ALLOCATION_MISMATCH');
    // Refunds retain the original grant expiry; an expired grant never revives.
    expire(); record.data.actualUnits = actualUnits; record.data.status = actualUnits ? 'settled' : 'refunded'; record.updatedAt = now();
  }
  function observedSubmission(task) {
    const checkpoint = task.checkpoint || {}, staged = checkpoint.staged || {};
    if (task.taskId || Object.keys(checkpoint.taskIds || {}).length || checkpoint.videoTaskId || Object.keys(checkpoint.imageTasks || {}).length || Object.keys(staged.imageTasks || {}).length || Object.keys(staged.videoTasks || {}).length) return 'submitted';
    // New workbench jobs persist this server-only marker at the actual billed
    // HTTP boundary. Local pending flags and reused scene outputs do not prove
    // a new submission; legacy creative checkpoints retain their own ordering.
    if (task.billingSubmissionTracked === true && task.tool?.startsWith('workbench-') && task.billingSubmission === 'none') return 'none';
    if (task.outputs?.length || Object.keys(checkpoint.results || {}).length || Object.values(checkpoint.completed || {}).some(Boolean) || Object.keys(checkpoint.imageOutputs || {}).length || Object.keys(staged.imageOutputs || {}).length || Object.keys(staged.videoOutputs || {}).length || Object.keys(task.sceneOutputs || {}).length) return 'submitted';
    if (task.billingSubmission === 'submitted') return 'submitted';
    if (Object.values(checkpoint.pending || {}).some(Boolean) || checkpoint.videoPending || checkpoint.imagePending?.length || staged.imagePending?.length || staged.videoPending?.length || task.billingSubmission === 'unknown') return 'unknown';
    if (task.billingSubmission === 'none') return 'none';
    if (task.executionStartedAt && !checkpoint.startedAt && !['image', 'image-set', 'video', 'clone'].includes(task.tool)) return 'unknown';
    return 'none';
  }
  function nativeActualUnits(task, record) {
    const measured = task.metadata?.nativeBilling;
    if (task.nativeBillingRequired !== true && measured === undefined) return { units: record.data.reservedUnits };
    // Only server-created native jobs can use the measured-duration rule.
    // Metadata from the HTTP input is discarded by the creative validator.
    const cap = task.settings?.duration, happywan = task.model?.protocol === 'happywan-videos', editing = isRetailCharacterReplacement(task);
    if (task.mode !== 'live' || !['video', 'clone'].includes(task.tool) || !['ark-videos', 'dashscope-videos', 'happywan-videos'].includes(task.model?.protocol)
      || !isObject(measured) || measured.rule !== (happywan ? 'actual_output' : 'ceil_actual')
      || !Number.isFinite(cap) || cap <= 0 || cap > (happywan ? 45 : 120)
      || !Number.isFinite(measured.reservedDuration) || Math.abs(measured.reservedDuration - cap) > 1e-9
      || !Number.isFinite(measured.actualDuration) || measured.actualDuration <= 0 || measured.actualDuration > cap + (happywan ? 1e-9 : 1 / 30)
      || happywan && ((editing ? !Number.isFinite(measured.inputVideoDuration) || measured.inputVideoDuration <= 0 || measured.inputVideoDuration > cap + 1e-9 || Math.abs(measured.inputVideoDuration - cap) > 0.25 : measured.inputVideoDuration !== 0) || measured.resolution !== undefined && measured.resolution !== task.settings?.resolution)) return undefined;
    if (editing) {
      const snapshot = record.data.saleSnapshot, nativeTaskId = task.checkpoint?.taskIds?.video || task.checkpoint?.videoTaskId;
      if (!snapshot || snapshot.lines.length !== 1 || snapshot.lines[0].videoMode !== 'character-replacement' || typeof nativeTaskId !== 'string' || !nativeTaskId || measured.taskId !== nativeTaskId) return undefined;
      try {
        if (snapshot.requestHash !== saleQuoteRequest(task).requestHash) return undefined;
        const total = settleSaleQuote(snapshot, [{id:snapshot.lines[0].id,count:1,seconds:measured.actualDuration,inputSeconds:measured.inputVideoDuration}]);
        const paid = reservationsFor(task.id).filter(item => item.id !== record.id).reduce((sum,item) => sum + (item.data.actualUnits || 0),0), amount = Math.max(0,total-paid);
        if (amount > record.data.reservedUnits) return undefined;
        return {units:amount};
      } catch { return undefined; }
    }
    const components = record.data.quote.components;
    if (!Array.isArray(components) || !components.length) return undefined;
    const seconds = Math.min(cap, happywan ? measured.actualDuration : Math.ceil(measured.actualDuration));
    let total = 0;
    for (const component of components) {
      if (!isObject(component) || !['task', 'image', 'second'].includes(component.unit) || !validCredits(component.unitPrice) || !validCredits(component.credits) || !Number.isFinite(component.quantity) || component.quantity < 0) return undefined;
      if (component.unit === 'second') {
        if (Math.abs(component.quantity - cap) > 1e-9) return undefined;
        total += Math.ceil(creditUnits(component.unitPrice) * seconds - 1e-9);
      } else total += creditUnits(component.credits);
    }
    const previous = reservationsFor(task.id).filter(item => item.id !== record.id).reduce((sum, item) => sum + (item.data.actualUnits || 0), 0);
    const amount = Math.max(0, total - previous);
    if (!Number.isSafeInteger(amount) || amount > record.data.reservedUnits || total > creditUnits(record.data.quote.credits)) return undefined;
    return { units: amount };
  }
  function saleActualLines(task, record, dynamicActual) {
    const snapshot = record.data.saleSnapshot;
    if (!snapshot) return undefined;
    if (task.tool === 'workbench-generation') {
      const evidence = task.metadata?.saleUsage;
      if (evidence?.requestHash !== snapshot.requestHash || !Array.isArray(evidence.lines)) return undefined;
      return structuredClone(evidence.lines);
    }
    if (snapshot.lines.length !== 1) return undefined;
    const line = snapshot.lines[0];
    if (isRetailSpeech(task) && line.kind === 'audio') {
      const characters = speechActualCharacters(task, line.characters);
      return characters === undefined ? undefined : [{id:line.id,count:1,seconds:0,characters}];
    }
    if (dynamicActual) {
      const pricing = dynamicActual.pricing;
      return [{id:line.id,count:pricing.outputCount,seconds:line.kind==='video'?(pricing.totalOutputSeconds||0):0}];
    }
    if (line.kind === 'video' && (task.nativeBillingRequired || task.metadata?.nativeBilling)) {
      if (!nativeActualUnits(task, record)) return undefined;
      const actual = task.metadata.nativeBilling.actualDuration;
      const seconds = task.model?.protocol === 'happywan-videos' ? actual : Math.min(task.settings.duration, Math.ceil(actual));
      return [{id:line.id,count:1,seconds,...(isRetailCharacterReplacement(task)?{inputSeconds:task.metadata.nativeBilling.inputVideoDuration}:{})}];
    }
    const outputs = (task.outputs || []).filter(asset => asset.outputRole !== 'segment' && typeof asset.mime === 'string' && asset.mime.startsWith(line.kind + '/'));
    if (!outputs.length) return undefined;
    if (line.kind === 'image') return [{id:line.id,count:outputs.length,seconds:0}];
    const seconds = outputs.reduce((sum, asset) => sum + asset.duration, 0);
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > line.seconds + 1 / 24 + 1e-6) return undefined;
    return [{id:line.id,count:outputs.length,seconds:Math.min(seconds,line.seconds)}];
  }
  function settleSale(record, actualLines, procurement) {
    if (!actualLines) return false;
    let total;
    try { total = settleSaleQuote(record.data.saleSnapshot, actualLines); }
    catch { return false; }
    const paid = reservationsFor(record.data.taskId).filter(item => item.id !== record.id).reduce((sum, item) => sum + (item.data.actualUnits || 0), 0);
    const amount = Math.max(0, total - paid);
    if (amount > record.data.reservedUnits) return false;
    record.data.saleActualLines = structuredClone(actualLines);
    record.data.saleActualTotalUnits = total;
    refundUnused(record, amount, '按后台冻结售价与核验后的实际产出结算，未消费预占退回');
    if (procurement) {
      // Procurement is evidence for cost/margin, never the customer price.
      record.data.actualPricing = procurement.pricing;
      record.data.settlementSnapshot = {actualCostRmb:procurement.actualCostRmb,retailRmb:total/100000,markupRmb:total/100000-procurement.actualCostRmb,currency:'CNY',policyVersion:'ecommerce-sale-v1:'+record.data.saleSnapshot.revision};
    }
    delete record.data.reason;
    return true;
  }
  function finishValue(task, outcome, submission) {
      const record = reservationsFor(task.id).at(-1);
      if (!record) {
        if (task.providerCost && task.billing?.status === 'exempt') {
          const actual = settlePricing(task.providerCost, task, outcome === 'succeeded');
          if (actual) task.billing.pricing = actual.pricing;
        }
        return task.billing;
      }
      if (!['reserved', 'review'].includes(record.data.status)) return reservationView(record);
      const dynamic = record.data.pricingSnapshot;
      const settleDynamic = success => {
        const actual = settlePricing(dynamic, task, success);
        if (!actual || actual.units === undefined) return false;
        if (record.data.saleSnapshot) return settleSale(record, saleActualLines(task, record, actual), actual);
        const paid = reservationsFor(task.id).filter(item => item.id !== record.id).reduce((sum, item) => sum + (item.data.actualUnits || 0), 0);
        const amount = Math.max(0, actual.units - paid);
        if (amount > record.data.reservedUnits) return false;
        refundUnused(record, amount, '按已确认人民币价格和真实输出结算，未消费预占积分退回');
        record.data.actualPricing = actual.pricing;
        record.data.settlementSnapshot = { currency: 'CNY', policyVersion: dynamic.policyVersion,
          ...(actual.actualCostRmb === undefined ? { retailRmb: actual.pricing.totalRmb } : { actualCostRmb: actual.actualCostRmb, markupRmb: actual.markupRmb }) };
        delete record.data.reason;
        return true;
      };
      if (outcome === 'succeeded') {
        if (dynamic) {
          if (!settleDynamic(true)) { record.data.status = 'review'; record.data.reason = dynamic.kind === 'text' ? 'text_cost_unverified' : 'ycapi_cost_unverified'; }
          record.updatedAt = now(); task.billing = reservationView(record); return task.billing;
        }
        if (record.data.saleSnapshot) {
          if (!settleSale(record, saleActualLines(task, record))) { record.data.status = 'review'; record.data.reason = 'sale_usage_unverified'; }
          record.updatedAt = now(); task.billing = reservationView(record); return task.billing;
        }
        const actual = nativeActualUnits(task, record);
        if (!actual) { record.data.status = 'review'; record.data.reason = 'native_duration_unverified'; }
        else {
          if (actual.units < record.data.reservedUnits) refundUnused(record, actual.units, '按真实成片时长结算，未消费预占积分退回');
          else { record.data.actualUnits = actual.units; record.data.status = 'settled'; }
          delete record.data.reason;
        }
      }
      else if (['failed', 'cancelled'].includes(outcome)) {
        const observed = observedSubmission(task), state = observed === 'submitted' || observed === 'unknown' ? observed : submission || observed;
        // A verified, request-bound usage receipt is stronger than an earlier
        // local submission marker (including a crash before that marker saved).
        if (isRetailSpeech(task) && record.data.saleSnapshot && settleSale(record, saleActualLines(task, record))) { /* A verified speech receipt is billable even if downloading its audio failed. */ }
        else if (dynamic?.kind === 'text' && settleDynamic(false)) { /* Settled from the provider receipt. */ }
        else if (state === 'none') { refundUnused(record, 0, '未提交上游的失败任务积分退回'); record.data.reason = 'not_submitted'; }
        // HappyWan explicitly does not charge a confirmed FAILED task. The
        // marker is supplied by the server adapter's final query response and
        // must bind to this persisted task ID; timeouts/unknown submissions
        // never qualify, nor does a failure after an output already exists.
        else if (task.mode === 'live' && ['video', 'clone'].includes(task.tool) && task.nativeBillingRequired === true && task.model?.protocol === 'happywan-videos'
          && task.metadata?.nativeBilling?.rule === 'actual_output' && task.metadata.nativeBilling.status === 'FAILED'
          && typeof task.metadata.nativeBilling.taskId === 'string' && task.metadata.nativeBilling.taskId
          && task.metadata.nativeBilling.taskId === (task.checkpoint?.taskIds?.video || task.checkpoint?.videoTaskId) && !task.outputs?.length) {
          refundUnused(record, 0, '渠道确认视频生成失败且不计费，预占积分退回'); record.data.reason = 'provider_failed_unbilled';
        }
        else if (task.mode === 'live' && task.tool === 'image' && task.model?.id === 'toapis-image' && task.model?.protocol === 'toapis-images'
          && task.metadata?.imageBilling?.status === 'FAILED' && task.metadata.imageBilling.noCharge === true
          && typeof task.metadata.imageBilling.taskId === 'string' && task.metadata.imageBilling.taskId
          && task.metadata.imageBilling.taskId === task.checkpoint?.taskIds?.['image:0:0'] && !task.outputs?.length) {
          refundUnused(record, 0, '渠道确认图片任务已退款，预占积分退回'); record.data.reason = 'provider_failed_unbilled';
        }
        else if (!(dynamic && settleDynamic(false))) { record.data.status = 'review'; record.data.reason = state === 'unknown' ? 'submission_unknown' : 'submitted_or_partial'; }
      }
      record.updatedAt = now(); task.billing = reservationView(record); return task.billing;
  }
  async function finishTask(task, { outcome = task.status, submission } = {}) {
    if (wallet) return serial(() => finishRemoteTask(task,{outcome,submission}));
    return serial(() => commit(() => finishValue(task, outcome, submission)));
  }
  async function finishRemoteTask(task,{outcome=task.status,submission}={}) {
    const record=reservationsFor(task.id).at(-1);
    if (!record || record.data.walletAuthority!=='ecommerce-api') return finishValue(task,outcome,submission);
    if(!submission&&record.data.status==='review'&&outcome!=='succeeded')submission=record.data.reason==='submission_unknown'?'unknown':'submitted';
    const value=finishValue(task,outcome,submission);
    record.data.walletSyncPending=true;task.billing=reservationView(record);await store.persist();
    const receipt=await wallet.request('finish',{reservationId:record.id,taskId:task.id,fingerprint:record.data.quote.fingerprint,status:record.data.status,actualUnits:record.data.actualUnits||0,reason:record.data.reason||'',pricing:JSON.stringify(record.data.actualPricing||{}),...(record.data.saleSnapshot&&record.data.status==='settled'?{actualLines:record.data.saleActualLines}:{})});
    if(receipt.status!==record.data.status||receipt.actualUnits!==(record.data.actualUnits||0))fail(503,'统一钱包结算回执无效','WALLET_UNAVAILABLE');
    delete record.data.walletSyncPending;task.billing=reservationView(record);await store.persist();return value;
  }
  function settleValue({ reservationId, taskId, actualCredits, idempotencyKey }) {
    const record = reservationId ? get(reservationId, 'commerce-credit') : reservationsFor(taskId).at(-1); if (!record) fail(404, '任务预占不存在', 'NOT_FOUND');
    if (taskId !== undefined && record.data.taskId !== taskId) fail(409, '结算任务与预占不一致', 'CREDIT_TASK_MISMATCH');
    const amount = creditUnits(actualCredits), key = clientKey(idempotencyKey), requestHash = digest(JSON.stringify({ reservationId: record.id, amount }));
    const replay = own('commerce-event').find(item => item.data.kind === 'credit-settlement' && item.data.idempotencyKey === key);
    if (replay) { if (replay.data.requestHash !== requestHash) fail(409, '结算标识不能用于其他费用', 'IDEMPOTENCY_CONFLICT'); return reservationView(record); }
    if (amount > record.data.reservedUnits) fail(409, '最终费用超过已确认预占，需要另行确认', 'CREDIT_SETTLEMENT_EXCEEDED');
    if (!['reserved', 'review'].includes(record.data.status)) { if (record.data.actualUnits !== amount) fail(409, '预占已经最终结算，不能重新修改费用', 'CREDIT_ALREADY_SETTLED'); }
    else refundUnused(record, amount, '渠道确认未消费的任务预占积分退回');
    add('commerce-event', { kind: 'credit-settlement', idempotencyKey: key, requestHash, resourceId: record.id }, recordSource(record));
    const task = store.creativeJobs?.get(record.data.taskId) || store.jobs?.get(record.data.taskId); if (task) task.billing = reservationView(record);
    return reservationView(record);
  }
  const settleTask = body => serial(() => commit(async () => { const value=settleValue(body);if(wallet){const task=store.creativeJobs?.get(value.taskId)||store.jobs?.get(value.taskId);if(task)await finishRemoteTask(task);}return value; }));
  async function billingWebhook(request) {
    if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) fail(415, '回调须使用application/json');
    if (typeof billing.webhookSecret !== 'string' || billing.webhookSecret.length < 32) fail(503, '任务结算签名渠道尚未配置', 'WEBHOOK_NOT_CONFIGURED');
    const bytes = await rawBody(request), timestamp = request.headers['x-commerce-timestamp'], signature = request.headers['x-commerce-signature'];
    if (typeof timestamp !== 'string' || !/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 || typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) fail(403, '回调签名无效', 'INVALID_WEBHOOK_SIGNATURE');
    const expected = createHmac('sha256', billing.webhookSecret).update(timestamp + '.').update(bytes).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) fail(403, '回调签名无效', 'INVALID_WEBHOOK_SIGNATURE');
    let event; try { event = JSON.parse(bytes.toString('utf8')); } catch { fail(400, '结算回调JSON格式错误'); }
    object(event, '结算回调'); string(event.eventId, '回调事件标识'); string(event.reservationId, '预占标识');
    const target = raw().get(event.reservationId); if (!target || target.type !== 'commerce-credit') fail(404, '任务预占不存在', 'NOT_FOUND');
    return withContext({ ownerId: target.ownerId, clientSource: recordSource(target) }, () => serial(() => commit(async () => {
      const bodyHash = digest(bytes), replay = all('commerce-event').find(item => item.data.eventId === event.eventId);
      if (replay) { if (replay.data.bodyHash !== bodyHash) fail(409, '回调事件标识已用于其他内容', 'WEBHOOK_REPLAY_CONFLICT'); return { received: true, duplicate: true, reservation: reservationView(get(event.reservationId, 'commerce-credit')) }; }
      const reservation = settleValue(event);if(wallet){const task=store.creativeJobs?.get(reservation.taskId)||store.jobs?.get(reservation.taskId);if(task)await finishRemoteTask(task);} add('commerce-event', { eventId: event.eventId, bodyHash, resourceId: event.reservationId, kind: 'credit-webhook' });
      return { received: true, duplicate: false, reservation };
    })));
  }
  async function bridge(channel, path, payload, method = 'POST') {
    const timeout = Number.isFinite(channel.timeoutMs) ? channel.timeoutMs : 15000;
    const response = await fetchImpl(channel.baseUrl + path, { method, headers: { Authorization: `Bearer ${channel.token.trim()}`, ...(payload ? { 'Content-Type': 'application/json', 'Idempotency-Key': payload.requestId } : {}) }, ...(payload ? { body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(timeout), redirect: 'error' });
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > 256 * 1024) { await response.body?.cancel().catch(() => {}); throw new Error('Channel outcome unknown'); }
    const chunks = []; let length = 0;
    for await (const chunk of response.body) { length += chunk.length; if (length > 256 * 1024) throw new Error('Channel response too large'); chunks.push(chunk); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  async function createOrder(body) {
    fields(body, ['amount', 'offerId', 'paymentMethod', 'idempotencyKey']);
    const custom = Object.hasOwn(body, 'amount'), legacy = Object.hasOwn(body, 'offerId');
    if (custom === legacy) fail(400, '请仅提交本次充值金额', 'INVALID_RECHARGE_REQUEST');
    const amount = custom ? rechargeAmountFen(body.amount) : undefined;
    if (legacy) string(body.offerId, '原订单套餐标识', 200);
    if (!supportedMethods.includes(body.paymentMethod)) fail(400, '支付方式不支持');
    const requestId = clientKey(body.idempotencyKey), requestHash = digest(JSON.stringify(custom ? { amount, paymentMethod: body.paymentMethod } : { offerId: body.offerId, paymentMethod: body.paymentMethod }));
    const existingOrder = () => {
      const existing = own('commerce-order').find(record => record.data.clientRequestId === requestId);
      if (existing && existing.data.requestHash !== requestHash) fail(409, '同一请求标识不能用于不同订单', 'IDEMPOTENCY_CONFLICT');
      return existing;
    };
    // Historical requests are replay-only. Never recalculate their frozen offer,
    // expiry or credits, and never resubmit them to the payment bridge.
    const replay = await serial(() => { const existing = existingOrder(); return existing ? orderView(existing) : undefined; });
    if (replay) return replay;
    if (legacy) fail(400, '旧充值套餐已停售，请输入实际充值金额', 'OFFER_RETIRED');
    if (!methods.includes(body.paymentMethod)) fail(400, '支付方式不支持');
    const offer = rechargeOffer(amount);
    const availability = await paymentAvailability();
    if (!availability.configured || !availability.paymentMethods.includes(body.paymentMethod)) fail(503, '支付渠道尚未配置，不能创建支付订单', 'PAYMENT_NOT_CONFIGURED');
    const prepared = await serial(async () => {
      const existing = existingOrder();
      if (existing) return { id: existing.id, fresh: false };
      return commit(() => ({ id: add('commerce-order', { clientRequestId: requestId, requestHash, channelRequestId: crypto.randomUUID(), status: 'creating', offer: structuredClone(offer), amount: offer.amount, currency: offer.currency, paymentMethod: body.paymentMethod, payment: {} }).id, fresh: true }));
    });
    if (!prepared.fresh) return serial(() => orderView(get(prepared.id, 'commerce-order')));
    try {
      const intent = get(prepared.id, 'commerce-order');
      const result = await bridge(payment, '/orders', { requestId: intent.data.channelRequestId, orderId: intent.id, amount: intent.data.amount, currency: intent.data.currency, description: intent.data.offer.name, paymentMethod: intent.data.paymentMethod, ...(ecommercePayment ? { expiresAt: new Date(Date.parse(intent.createdAt) + 30 * 60 * 1000).toISOString() } : {}) });
      const presentation = validatePaymentPresentation(result, { orderId: intent.id, amount: intent.data.amount, currency: intent.data.currency, paymentMethod: intent.data.paymentMethod, secrets: [payment.token, payment.webhookSecret].filter(Boolean) });
      const { providerOrderId } = presentation;
      return serial(() => commit(() => { const order = get(intent.id, 'commerce-order'); if (order.data.providerOrderId && order.data.providerOrderId !== providerOrderId || all('commerce-order').some(item => item.id !== order.id && item.data.providerOrderId === providerOrderId)) throw new Error('Order identity changed'); order.data.providerOrderId = providerOrderId; order.data.payment = structuredClone(presentation.payment); if (order.data.status === 'creating') order.data.status = 'pending'; order.updatedAt = now(); return orderView(order); }));
    } catch {
      const order = await serial(() => commit(() => { const record = get(prepared.id, 'commerce-order'); if (record.data.status === 'creating') { record.data.status = 'creation_unknown'; record.data.error = '渠道创建结果尚未确认，请查询原订单；系统不会自动重新下单'; record.updatedAt = now(); } return orderView(record); }));
      if (order.status === 'paid') return order;
      const error = new HttpError(503, '订单创建结果尚未确认，请查询原订单，勿另建订单重复支付', 'ORDER_CREATION_UNKNOWN'); error.orderId = order.id; error.order = order; throw error;
    }
  }
  async function redeem(body) {
    if(wallet){fields(body,['code']);const result=await wallet.request('redeem',{code:string(body.code,'充值卡卡密',128)});await refreshWallet();return result;}
    fields(body, ['code']); if (!codes.length) fail(503, '充值卡兑换服务尚未配置', 'REDEEM_NOT_CONFIGURED');
    const hash = digest(string(body.code, '充值卡卡密', 128).toUpperCase()), code = codes.find(item => timingSafeEqual(Buffer.from(item.codeHash, 'hex'), Buffer.from(hash, 'hex')));
    if (!code || code.expiresAt && Date.parse(code.expiresAt) <= Date.now() || code.ownerId && code.ownerId !== currentOwner()) fail(400, '充值卡无效或已过期', 'INVALID_REDEMPTION_CODE');
    return serial(() => commit(async () => {
      expire(); const used = all('commerce-redemption').find(record => record.data.codeHash === hash);
      if (used) { if (used.ownerId !== currentOwner()) fail(409, '充值卡已经使用', 'REDEMPTION_ALREADY_USED'); return { redemptionId: used.id, credits: used.data.credits, balance: units() / 100, duplicate: true }; }
      const record = add('commerce-redemption', { codeId: code.id, codeHash: hash, credits: code.credits, ...(code.purpose ? { purpose: code.purpose } : {}) });
      await grant({ credits: code.credits, days: code.days, bucket: code.bucket || 'recharge', sourceId: record.id, entryType: 'redeem', description: code.purpose === 'local-test-credit' ? '本地测试积分（非付款）' : '充值卡兑换入账' });
      return { redemptionId: record.id, credits: code.credits, balance: units() / 100, duplicate: false };
    }));
  }
  function titleSnapshot(record) {
    const value = record.data;
    if (record.archived || !['company', 'personal'].includes(value.customerType) || !['normal', 'special'].includes(value.invoiceType) || value.customerType === 'personal' && value.invoiceType === 'special') fail(400, '发票抬头不可用');
    const title = { customerType: value.customerType, invoiceType: value.invoiceType, name: string(value.name, '抬头名称'), email: string(value.email, '收票邮箱'), taxId: value.customerType === 'company' ? string(value.taxId, '税号', 18) : '' };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(title.email) || title.customerType === 'company' && !/^[A-Z0-9]{18}$/.test(title.taxId)) fail(400, '发票税号或邮箱无效');
    for (const key of ['bank', 'bankAccount', 'address', 'phone']) if (typeof value[key] === 'string') title[key] = value[key].slice(0, key === 'address' ? 300 : 120);
    return title;
  }
  async function createInvoice(body) {
    fields(body, ['orderIds', 'invoiceTitleId', 'idempotencyKey', 'amount']);
    if (!bridgeReady(invoiceChannel)) fail(503, '开票渠道尚未配置，不能提交开票申请', 'INVOICE_NOT_CONFIGURED');
    const requestId = clientKey(body.idempotencyKey);
    if (!Array.isArray(body.orderIds) || !body.orderIds.length || body.orderIds.length > 50 || new Set(body.orderIds).size !== body.orderIds.length || body.orderIds.some(id => typeof id !== 'string')) fail(400, '请选择有效且不重复的已付款订单');
    const requestHash = digest(JSON.stringify({ orderIds: [...body.orderIds].sort(), invoiceTitleId: body.invoiceTitleId, amount: body.amount ?? null }));
    const prepared = await serial(async () => {
      const existing = own('commerce-invoice').find(record => record.data.clientRequestId === requestId);
      if (existing) { if (existing.data.requestHash !== requestHash) fail(409, '同一请求标识不能用于不同发票', 'IDEMPOTENCY_CONFLICT'); return { id: existing.id, fresh: false }; }
      const title = titleSnapshot(get(body.invoiceTitleId, 'invoice-title'));
      const available = body.orderIds.map(id => { const order = get(id, 'commerce-order'); if (order.data.status !== 'paid' || !own('commerce-ledger').some(entry => entry.data.sourceId === order.id && entry.data.providerPaymentId)) fail(409, '只有渠道确认付款的订单才能开票', 'ORDER_NOT_PAID'); return { orderId: id, amount: orderView(order).invoiceRemainingAmount }; });
      const total = available.reduce((sum, item) => sum + item.amount, 0), requested = body.amount === undefined ? total : integer(body.amount, '开票金额');
      if (!requested || requested > total) fail(409, '开票金额超过已付款且尚未开票的金额', 'INVOICE_AMOUNT_EXCEEDED');
      let remaining = requested; const allocations = available.map(item => { const amount = Math.min(item.amount, remaining); remaining -= amount; return { orderId: item.orderId, amount }; }).filter(item => item.amount > 0);
      return commit(() => ({ id: add('commerce-invoice', { clientRequestId: requestId, requestHash, channelRequestId: crypto.randomUUID(), status: 'creating', allocations, amount: requested, currency: 'CNY', title }).id, fresh: true }));
    });
    if (!prepared.fresh) return serial(() => invoiceView(get(prepared.id, 'commerce-invoice')));
    try {
      const intent = get(prepared.id, 'commerce-invoice');
      const result = await bridge(invoiceChannel, '/invoices', { requestId: intent.data.channelRequestId, invoiceId: intent.id, amount: intent.data.amount, currency: intent.data.currency, allocations: intent.data.allocations, title: intent.data.title });
      if (!isObject(result) || result.invoiceId !== intent.id || result.amount !== intent.data.amount || result.currency !== intent.data.currency || result.status !== 'pending') throw new Error('Unconfirmed invoice');
      const providerInvoiceId = string(result.providerInvoiceId, '渠道发票申请号');
      return serial(() => commit(() => { const record = get(intent.id, 'commerce-invoice'); if (record.data.providerInvoiceId && record.data.providerInvoiceId !== providerInvoiceId || all('commerce-invoice').some(item => item.id !== record.id && item.data.providerInvoiceId === providerInvoiceId)) throw new Error('Invoice identity changed'); record.data.providerInvoiceId = providerInvoiceId; if (record.data.status === 'creating') record.data.status = 'pending'; record.updatedAt = now(); return invoiceView(record); }));
    } catch {
      const invoice = await serial(() => commit(() => { const record = get(prepared.id, 'commerce-invoice'); if (record.data.status === 'creating') { record.data.status = 'creation_unknown'; record.data.error = '开票创建结果尚未确认，请查询原申请；不会自动重复开票'; record.updatedAt = now(); } return invoiceView(record); }));
      if (invoice.status === 'issued') return invoice;
      const error = new HttpError(503, '开票申请结果尚未确认，请查询原申请', 'INVOICE_CREATION_UNKNOWN'); error.invoiceId = invoice.id; error.invoice = invoice; throw error;
    }
  }
  async function webhook(request) {
    if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) fail(415, '回调须使用application/json');
    const bytes = await rawBody(request); let event; try { event = JSON.parse(bytes.toString('utf8')); } catch { fail(400, '回调JSON格式错误'); }
    if (!isObject(event) || !['payment', 'invoice'].includes(event.kind)) fail(400, '回调类型无效');
    const channel = event.kind === 'payment' ? payment : invoiceChannel;
    if (typeof channel.webhookSecret !== 'string' || channel.webhookSecret.length < 32) fail(503, '回调验证渠道尚未配置', 'WEBHOOK_NOT_CONFIGURED');
    const timestamp = request.headers['x-commerce-timestamp'], signature = request.headers['x-commerce-signature'];
    if (typeof timestamp !== 'string' || !/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 || typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) fail(403, '回调签名无效', 'INVALID_WEBHOOK_SIGNATURE');
    const expected = createHmac('sha256', channel.webhookSecret).update(timestamp + '.').update(bytes).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) fail(403, '回调签名无效', 'INVALID_WEBHOOK_SIGNATURE');
    return applyVerifiedChannelEvent(event, bytes);
  }
  // Only a verified HMAC callback or an authenticated ecommerce payment-query receipt
  // reaches this common ledger path. Browser redirects and order flags do not.
  function applyVerifiedChannelEvent(event, bytes) {
    string(event.eventId, '回调事件标识'); integer(event.amount, '回调金额');
    const id = event.kind === 'payment' ? event.orderId : event.invoiceId, type = event.kind === 'payment' ? 'commerce-order' : 'commerce-invoice';
    const target = raw().get(id); if (!target || target.type !== type) fail(404, '原始单据不存在', 'NOT_FOUND');
    return withContext({ ownerId: target.ownerId, clientSource: recordSource(target) }, () => serial(() => commit(async () => {
      const record = get(id, type), bodyHash = digest(bytes);
      const replay = all('commerce-event').find(item => item.data.eventId === event.eventId);
      if (replay) { if (replay.data.bodyHash !== bodyHash) fail(409, '回调事件标识已用于其他内容', 'WEBHOOK_REPLAY_CONFLICT'); return { received: true, duplicate: true }; }
      if (event.amount !== record.data.amount || event.currency !== record.data.currency) fail(409, '回调金额或币种与原始单据不一致', 'WEBHOOK_AMOUNT_MISMATCH');
      if (event.kind === 'payment') {
        if (!paymentStates.has(event.status)) fail(400, '支付回调状态无效');
        const providerOrderId = string(event.providerOrderId, '渠道订单号');
        if (record.data.providerOrderId && record.data.providerOrderId !== providerOrderId || all('commerce-order').some(item => item.id !== record.id && item.data.providerOrderId === providerOrderId)) fail(409, '回调渠道订单与原订单不一致', 'WEBHOOK_ORDER_MISMATCH');
        record.data.providerOrderId ||= providerOrderId;
        if (event.status === 'paid') {
          const paymentId = string(event.providerPaymentId, '渠道付款流水号');
          if (record.data.providerPaymentId && record.data.providerPaymentId !== paymentId || all('commerce-ledger').some(item => item.data.providerPaymentId === paymentId && item.data.sourceId !== record.id)) fail(409, '付款流水已关联其他订单', 'PAYMENT_ALREADY_APPLIED');
          if(!wallet)expire(); record.data.status = 'paid'; record.data.providerOrderId = providerOrderId; record.data.providerPaymentId = paymentId; record.data.paidAt ||= now(); delete record.data.error;
          await grant({ credits: record.data.offer.credits, days: record.data.offer.days, bucket: record.data.offer.kind === 'subscription' ? 'subscription' : 'recharge', sourceId: record.id, entryType: record.data.offer.kind, providerPaymentId: paymentId,paidAmountMinor:record.data.amount, description: record.data.offer.name, source: recordSource(record) });
        } else if (record.data.status !== 'paid') record.data.status = event.status;
      } else {
        if (!invoiceStates.has(event.status)) fail(400, '发票回调状态无效');
        const providerInvoiceId = string(event.providerInvoiceId, '渠道发票申请号');
        if (record.data.providerInvoiceId && record.data.providerInvoiceId !== providerInvoiceId || all('commerce-invoice').some(item => item.id !== record.id && item.data.providerInvoiceId === providerInvoiceId)) fail(409, '发票回调与原申请不一致', 'WEBHOOK_INVOICE_MISMATCH');
        record.data.providerInvoiceId ||= providerInvoiceId;
        if (event.status === 'issued') {
          const invoiceNumber = string(event.invoiceNumber, '发票号码');
          if (record.data.invoiceNumber && record.data.invoiceNumber !== invoiceNumber) fail(409, '已开票号码不能由另一事件替换', 'WEBHOOK_INVOICE_MISMATCH');
          for (const allocation of record.data.allocations) {
            const order = get(allocation.orderId, 'commerce-order');
            const other = own('commerce-invoice').filter(item => item.id !== record.id && item.data.status !== 'failed').reduce((sum, item) => sum + (item.data.allocations.find(entry => entry.orderId === order.id)?.amount || 0), 0);
            if (order.data.status !== 'paid' || other + allocation.amount > order.data.amount) fail(409, '发票回调超过原订单可开票金额，请核对渠道记录', 'INVOICE_AMOUNT_EXCEEDED');
          }
          record.data.invoiceNumber = invoiceNumber; record.data.downloadUrl = publicUrl(event.downloadUrl, [invoiceChannel.token, invoiceChannel.webhookSecret]); record.data.status = 'issued'; record.data.providerInvoiceId = providerInvoiceId; delete record.data.error;
        } else if (record.data.status !== 'issued') { record.data.status = 'failed'; record.data.error = '开票渠道确认本次申请未成功，可重新申请'; }
      }
      record.updatedAt = now(); add('commerce-event', { eventId: event.eventId, bodyHash, resourceId: id, kind: event.kind });
      return { received: true, duplicate: false };
    })));
  }
  async function refreshOrder(id) {
    const order = await serial(() => structuredClone(get(id, 'commerce-order')));
    if (!ecommercePayment || !bridgeReady(payment) || paymentStates.has(order.data.status)) return orderView(order);
    // The read remains bound to this authenticated owner's persisted intent.
    const owner = currentOwner(), key = `${owner}:${id}`;
    if (!orderQueries.has(key)) {
      const context = captureContext();
      const operation = withContext(context, async () => {
        const result = await bridge(payment, '/orders/' + encodeURIComponent(id) + '?paymentMethod=' + encodeURIComponent(order.data.paymentMethod), undefined, 'GET');
        const expected = { orderId: id, providerOrderId: order.data.providerOrderId || id.replaceAll('-', ''), amount: order.data.amount, currency: order.data.currency, paymentMethod: order.data.paymentMethod, secrets: [payment.token, payment.webhookSecret].filter(Boolean) };
        const event = normalizeVerifiedPaymentQuery(result, expected);
        if (event) {
          get(id, 'commerce-order');
          await applyVerifiedChannelEvent(event, Buffer.from(JSON.stringify(event)));
        } else if (result.presentationVerified === true) {
          // The authenticated Go journal can recover the original checkout,
          // independently of a verified payment fact. A pending presentation
          // never grants funds, submits another order or extends its lifetime.
          const presentation = validatePaymentPresentation(result, { ...expected, allowExpired: true });
          if (!['checkoutUrl', 'qrCodeUrl', 'qrCodeText', 'checkoutForm'].some(field => presentation.payment[field])) throw new Error('Original checkout presentation is missing');
          if (['wechat', 'wechat_native'].includes(order.data.paymentMethod)) {
            const originalExpiry = Math.floor((Date.parse(order.createdAt) + 30 * 60 * 1000) / 1000) * 1000;
            if (Date.parse(presentation.payment.expiresAt) !== originalExpiry) throw new Error('Original checkout expiry changed');
          }
          await serial(() => commit(() => {
            const record = get(id, 'commerce-order');
            if (paymentStates.has(record.data.status)) return;
            if (record.data.providerOrderId && record.data.providerOrderId !== presentation.providerOrderId || all('commerce-order').some(item => item.id !== record.id && item.data.providerOrderId === presentation.providerOrderId)) throw new Error('Order identity changed');
            record.data.providerOrderId = presentation.providerOrderId;
            record.data.payment = structuredClone(presentation.payment);
            record.data.status = 'pending'; delete record.data.error;
            record.updatedAt = now();
          }));
        }
      }).finally(() => orderQueries.delete(key));
      orderQueries.set(key, operation);
    }
    try { await orderQueries.get(key); }
    catch {
      const latest = await serial(() => orderView(get(id, 'commerce-order')));
      if (paymentStates.has(latest.status)) return latest;
      const error = new HttpError(503, '支付渠道状态暂未核实，请等待渠道通知后查询原订单，不要重复付款', 'PAYMENT_STATUS_UNCONFIRMED');
      error.orderId = id; error.order = latest; throw error;
    }
    return serial(() => orderView(get(id, 'commerce-order')));
  }
  const offerView = availability => ({ subscriptions: [], recharges: [], rechargePolicy: { ...RECHARGE_POLICY }, currency: 'CNY', creditsPerCny: CREDITS_PER_CNY, paymentMethods: [...availability.paymentMethods], paymentConfigured: availability.configured });
  return {
    offers: () => ecommercePayment ? paymentAvailability().then(offerView) : offerView({ paymentMethods: methods, configured: bridgeReady(payment) }),
    summary: async () => { await paymentAvailability(); return serial(async () => { await syncExpiry();if(wallet)await remoteLedger(); return {...summaryValue(),...(wallet?{redeemConfigured:true}:{})}; }); },
    ledger: () => serial(async () => { await syncExpiry();if(wallet)return remoteLedger(); return own('commerce-ledger').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(record => ({ id: record.id, clientSource: recordSource(record), type: record.data.entryType, bucket: record.data.bucket, delta: record.data.units / 100, description: record.data.description, createdAt: record.createdAt, ...(record.data.expiresAt ? { expiresAt: record.data.expiresAt } : {}), ...(record.data.entryType === 'subscription' || record.data.entryType === 'recharge' ? { orderId: record.data.sourceId } : {}), ...(record.data.taskId ? { taskId: record.data.taskId, reservationId: record.data.reservationId, status: store.records.get(record.data.reservationId)?.data.status } : {}) })); }),
    quoteTask, reserveTask, finishTask, settleTask, assertReservedTask, hasPrice,
    reservations: () => serial(async () => { await syncExpiry(); return own('commerce-credit').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(reservationView); }),
    reservation: id => serial(async () => { await syncExpiry(); const record = store.records.get(id); if (record?.type === 'commerce-credit') return reservationView(record); const latest = reservationsFor(id).at(-1); if (!latest) fail(404, '任务预占不存在', 'NOT_FOUND'); return reservationView(latest); }),
    orders: () => serial(() => own('commerce-order').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(orderView)),
    order: refreshOrder, createOrder, redeem,
    invoices: () => serial(() => own('commerce-invoice').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(invoiceView)),
    invoice: id => serial(() => invoiceView(get(id, 'commerce-invoice'))), createInvoice, webhook, billingWebhook,
    async handle(request, response, path, method, { readJson, json = sendJson } = {}) {
      if (!['/api/commerce/webhook', '/api/commerce/billing-webhook'].includes(path) && !path.startsWith('/api/account/')) return false;
      const body = async () => { if (readJson) return readJson(request); if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) fail(415, '请求须使用application/json'); try { return JSON.parse((await rawBody(request)).toString('utf8')); } catch (error) { if (error instanceof HttpError) throw error; fail(400, 'JSON格式错误'); } };
      try {
        if (path === '/api/commerce/webhook') { if (method !== 'POST') fail(405, '不支持的请求方式'); json(response, await webhook(request)); return true; }
        if (path === '/api/commerce/billing-webhook') { if (method !== 'POST') fail(405, '不支持的请求方式'); json(response, await billingWebhook(request)); return true; }
        if (method === 'GET' && path === '/api/account/summary') json(response, await this.summary());
        else if (method === 'GET' && path === '/api/account/offers') json(response, await this.offers());
        else if (method === 'GET' && path === '/api/account/ledger') json(response, await this.ledger());
        else if (method === 'GET' && path === '/api/account/credit-reservations') json(response, await this.reservations());
        else if (method === 'GET' && path === '/api/account/orders') json(response, await this.orders());
        else if (method === 'POST' && path === '/api/account/orders') json(response, await createOrder(await body()), 202);
        else if (method === 'POST' && path === '/api/account/redeem') json(response, await redeem(await body()));
        else if (method === 'GET' && path === '/api/account/invoices') json(response, await this.invoices());
        else if (method === 'POST' && path === '/api/account/invoices') json(response, await createInvoice(await body()), 202);
        else { const order = /^\/api\/account\/orders\/([a-f0-9-]{36})$/.exec(path), invoice = /^\/api\/account\/invoices\/([a-f0-9-]{36})$/.exec(path), reservation = /^\/api\/account\/credit-reservations\/([a-f0-9-]{36})$/.exec(path); if (method === 'GET' && order) json(response, await this.order(order[1])); else if (method === 'GET' && invoice) json(response, await this.invoice(invoice[1])); else if (method === 'GET' && reservation) json(response, await this.reservation(reservation[1])); else return false; }
        return true;
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        json(response, { error: error.message, code: error.code, ...Object.fromEntries(['orderId', 'order', 'invoiceId', 'invoice'].filter(key => error[key]).map(key => [key, error[key]])) }, error.status); return true;
      }
    },
  };
}
