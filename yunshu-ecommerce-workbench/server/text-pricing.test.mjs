import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createTextPriceSnapshot, publicTextPricing, settleTextPrice, validateTextPriceSnapshot } from './text-pricing.mjs';
import { ECOMMERCE_TEXT_POLICY } from './ecommerce-text-pricing.mjs';
import { readChatCompletionResponse } from './providers/chat-completion-response.mjs';

const instant = value => Date.parse(`${value}+08:00`);
const base = 'https://api.deepseek.com';
const body = (extra = {}) => JSON.stringify({ model: 'deepseek-flash', stream: false, max_tokens: 1000, messages: [{ role: 'user', content: '你好，测试文本计价。' }], ...extra });
const make = (options = {}) => createTextPriceSnapshot({ modelId: 'deepseek-flash', baseUrl: base, requestBody: body(), nowMs: instant('2026-10-27T08:00:00'), ...options });
function evidence(snapshot, start = '2026-10-27T10:00:00', finish = '2026-10-27T10:00:01', usage = {}) {
  return { requestedModel: 'deepseek-flash', modelId: 'deepseek-flash', requestHash: snapshot.requestHash,
    startedAtMs: instant(start), finishedAtMs: instant(finish),
    usage: { prompt_tokens: 1000, prompt_cache_hit_tokens: 400, prompt_cache_miss_tokens: 600, completion_tokens: 100, total_tokens: 1100, ...usage } };
}
const quoteError = fn => assert.throws(fn, error => error.status === 503 && error.code === 'TEXT_PRICE_UNAVAILABLE');

test('official DeepSeek uses frozen administrator CNY tariffs when supplied and rejects cross-host tariff reuse', () => {
  const rates = { schema:1,source:'ecommerce-api',currency:'CNY',priceType:'retail',modelId:'deepseek-flash',group:'product',revision:'a'.repeat(64),quotaUnitsPerCny:100000,ratesPerMillionTokens:{input:1,cacheHit:0.02,output:4} };
  const first = make({ authoritativeRates: rates });
  assert.equal(first.policyVersion, ECOMMERCE_TEXT_POLICY);
  assert.equal(first.baseUrl, 'https://api.deepseek.com');
  const v1 = make({baseUrl: base + '/v1/', authoritativeRates: rates});
  assert.equal(v1.endpoint, base + '/v1/chat/completions');
  assert.deepEqual(validateTextPriceSnapshot(v1), v1);
  assert.notEqual(v1.fingerprint, first.fingerprint);
  assert.equal(first.ratesPerMillionTokens.output, 4);
  assert.deepEqual(validateTextPriceSnapshot(first), first);
  const changed = make({ authoritativeRates:{...rates,revision:'b'.repeat(64),ratesPerMillionTokens:{...rates.ratesPerMillionTokens,output:8}} });
  assert.equal(changed.ratesPerMillionTokens.output, 8);
  assert.notEqual(first.fingerprint, changed.fingerprint);
  const settled = settleTextPrice(first, evidence(first));
  assert.equal(settled.units, 101);
  assert.equal(settled.pricing.totalRmb, 0.00101);
  for(const baseUrl of ['https://maas.qianwenaiapi.com/compatible-mode/v1','https://api.deepseek.com.attacker.invalid','http://api.deepseek.com']) quoteError(()=>make({baseUrl,authoritativeRates:rates}));
  assert.equal(settleTextPrice(first,{...evidence(first),modelId:'deepseek-v4.1-flash'}),undefined);
});

test('reserve uses the exact serialized UTF8 bytes plus framing at peak rates, never an actual-use claim', () => {
  const requestBody = body();
  const snapshot = make({ requestBody });
  assert.equal(snapshot.requestHash, createHash('sha256').update(requestBody).digest('hex'));
  assert.equal(snapshot.maxInputTokens, Buffer.byteLength(requestBody, 'utf8') + 4096);
  assert.equal(snapshot.reservedRmb, (snapshot.maxInputTokens * 2000 + 1000 * 8000) / 1e9);
  assert.equal(snapshot.markupRmb, 0);
  assert.equal(snapshot.estimated, true);
  assert.equal(snapshot.endpoint, 'https://api.deepseek.com/chat/completions');
  assert.equal(snapshot.reservedCreditUnits, Math.ceil(snapshot.reservedRmb * 1000 * 100));
  assert.equal(snapshot.estimatedCreditUnits, snapshot.reservedCreditUnits);
});

test('quote/submit fingerprint ignores time and peak/off-peak changes but binds request/rates/endpoint/limits', () => {
  const off = make();
  const peak = make({ nowMs: instant('2026-10-27T10:00:00') });
  assert.equal(off.fingerprint, peak.fingerprint);
  assert.equal(off.reservedRmb, peak.reservedRmb);
  assert.notEqual(off.createdAtMs, peak.createdAtMs);
  assert.notEqual(off.fingerprint, make({ requestBody: body({ max_tokens: 999 }) }).fingerprint);
  assert.notEqual(off.fingerprint, make({ requestBody: `${body()} ` }).fingerprint);
  assert.notEqual(off.fingerprint, make({ baseUrl: `${base}/v1/` }).fingerprint);
});

test('public quote exposes CNY, zero markup, conservative budget and wallet precision without request text', () => {
  const snapshot = make();
  const pricing = publicTextPricing(snapshot);
  assert.equal(pricing.kind, 'text');
  assert.equal(pricing.billingMode, 'token_metered');
  assert.equal(pricing.currency, 'CNY');
  assert.equal(pricing.creditsPerCny, 1000);
  assert.equal(pricing.credits * 100, snapshot.estimatedCreditUnits);
  assert.equal(pricing.reservedCredits, snapshot.reservedCreditUnits / 100);
  assert.deepEqual(pricing.precision, { moneyScale: 1e9, creditDecimals: 2, creditRounding: 'ceil' });
  assert.equal(pricing.calendarExpiresAt, '2027-01-01T00:00:00+08:00');
  assert.match(pricing.calendarSource, /^https:\/\/www\.gov\.cn\//);
  assert.match(pricing.reservationBasis, /utf8.*framing.*peak/);
  assert.equal('requestBody' in pricing, false);
  assert.equal('requestHash' in pricing, false);
  assert.equal('outputCount' in pricing, false);
});

test('only official HTTPS root or /v1 is accepted; private/custom/credential URLs cannot receive a quote', () => {
  assert.equal(make({ baseUrl: 'https://API.DEEPSEEK.COM:443/v1/' }).baseUrl, `${base}/v1`);
  for (const baseUrl of ['http://api.deepseek.com', 'https://api.deepseek.com.attacker.test', 'https://127.0.0.1', 'https://user:secret@api.deepseek.com', `${base}:444`, `${base}/v1?key=secret`, `${base}/v1#fragment`, `${base}/v2`]) quoteError(() => make({ baseUrl }));
  quoteError(() => make({ modelId: 'deepseek-v4-flash' }));
});

test('strict text body accepts director text blocks/JSON output and forbids media/tools/unknown extensions', () => {
  assert.ok(make({ requestBody: body({ messages: [{ role: 'user', content: [{ type: 'text', text: '导演方向' }] }], thinking: { type: 'disabled' }, response_format: { type: 'json_object' } }) }));
  for (const extra of [{ tools: [] }, { tool_choice: 'none' }, { functions: [] }, { search: true }, { stream: true },
    { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] }] },
    { messages: [{ role: 'user', content: [{ type: 'text', text: 'a', image_url: 'hidden' }] }] },
    { messages: [{ role: 'assistant', content: 'text', tool_calls: [] }] },
    { messages: [{ role: 'tool', content: 'text' }] }, { messages: [] }, { model: 'another-model' }]) quoteError(() => make({ requestBody: body(extra) }));
  quoteError(() => make({ requestBody: {} }));
  quoteError(() => make({ requestBody: '{' }));
});

test('explicit output bound and input ceiling fail closed; no missing-limit/default-budget fallback', () => {
  for (const max_tokens of [0, -1, 32769, 1.5, null, undefined]) quoteError(() => make({ requestBody: body({ max_tokens }) }));
  assert.ok(make({ requestBody: body({ max_tokens: undefined, max_completion_tokens: 32768 }) }));
  quoteError(() => make({ requestBody: body({ max_tokens: 10, max_completion_tokens: 11 }) }));
  quoteError(() => make({ requestBody: body({ messages: [{ role: 'user', content: 'x'.repeat(1_000_000) }] }) }));
  for (const creditsPerCny of [0, -1, 0.5, NaN, Infinity, '1000']) quoteError(() => make({ creditsPerCny }));
});

test('unverified calendar years reject quotes; persisted 2026 quotes validate without reading current time', () => {
  for (const nowMs of [instant('2025-12-31T23:59:59'), instant('2027-01-01T00:00:00'), NaN]) quoteError(() => make({ nowMs }));
  const saved = JSON.parse(JSON.stringify(make()));
  assert.deepEqual(validateTextPriceSnapshot(saved), saved);
  const clone = validateTextPriceSnapshot(saved);
  clone.ratesPerMillionTokens.peak.output = 0;
  assert.equal(saved.ratesPerMillionTokens.peak.output, 8);
});

test('snapshot tampering cannot alter frozen tariff, conversion, totals, identity, or reservation', () => {
  const snapshot = make();
  for (const patch of [{ fingerprint: 'a'.repeat(64) }, { requestHash: 'b'.repeat(64) }, { maxInputTokens: 1 }, { maxOutputTokens: 2 },
    { baseUrl: `${base}/v1` }, { endpoint: `${base}/evil` }, { creditsPerCny: 1 }, { reservedRmb: 0 }, { markupRmb: 1 },
    { reservedCreditUnits: 0 }, { policyVersion: 'future' }, { calendarVersion: 'unverified' }, { ratesPerMillionTokens: { peak: { cacheHit: 0, cacheMiss: 0, output: 0 } } }]) quoteError(() => validateTextPriceSnapshot({ ...snapshot, ...patch }));
});

test('actual peak cost counts cache hit/miss once and output once, with no reasoning surcharge', () => {
  const snapshot = make();
  const fact = evidence(snapshot);
  fact.usage.completion_tokens_details = { reasoning_tokens: 100 };
  const result = settleTextPrice(snapshot, fact, { success: true });
  assert.equal(result.actualCostRmb, (400 * 40 + 600 * 2000 + 100 * 8000) / 1e9);
  assert.equal(result.units, 202);
  assert.equal(result.markupRmb, 0);
  assert.equal(result.pricing.actualRatePeriod, 'peak');
  assert.equal(result.pricing.estimated, false);
  assert.deepEqual(result.pricing.actualUsage, { prompt_tokens: 1000, prompt_cache_hit_tokens: 400, prompt_cache_miss_tokens: 600, completion_tokens: 100, total_tokens: 1100 });
});

test('valid failure usage is still charged at actual upstream rate, never silently refunded', () => {
  const snapshot = make();
  const fact = evidence(snapshot, '2026-10-27T12:00:00', '2026-10-27T12:00:01');
  const result = settleTextPrice(snapshot, fact, { success: false });
  assert.equal(result.actualCostRmb, 0.001008);
  assert.equal(result.units, 101);
  assert.equal(result.pricing.actualRatePeriod, 'offPeak');
  assert.equal(settleTextPrice(snapshot, {}, { success: false }), undefined);
});

test('0.01-credit ceil is declared wallet precision, while actual CNY remains exact', () => {
  const snapshot = make();
  const fact = evidence(snapshot, '2026-10-27T12:00:00', '2026-10-27T12:00:01', { prompt_tokens: 1, prompt_cache_hit_tokens: 1, prompt_cache_miss_tokens: 0, completion_tokens: 0, total_tokens: 1 });
  const result = settleTextPrice(snapshot, fact);
  assert.equal(result.actualCostRmb, 0.00000002);
  assert.equal(result.units, 1);
  assert.equal(result.pricing.credits, 0.01);
});

test('explicit valid all-zero provider usage can settle zero; missing counts never imply zero', () => {
  const snapshot = make();
  const fact = evidence(snapshot, undefined, undefined, { prompt_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 0, completion_tokens: 0, total_tokens: 0 });
  assert.equal(settleTextPrice(snapshot, fact).units, 0);
  delete fact.usage.prompt_cache_hit_tokens;
  assert.equal(settleTextPrice(snapshot, fact), undefined);
});

test('mismatched identity/request/response model never settles a different request', () => {
  const snapshot = make();
  for (const patch of [{ requestedModel: 'other' }, { requestedModel: undefined }, { modelId: 'deepseek-v4-flash' }, { modelId: 'DeepSeek-V4.1-Flash-1017' }, { requestHash: '0'.repeat(64) }, { requestHash: undefined }]) assert.equal(settleTextPrice(snapshot, { ...evidence(snapshot), ...patch }), undefined);
  const missingResponseModel = evidence(snapshot);
  delete missingResponseModel.modelId;
  assert.equal(settleTextPrice(snapshot, missingResponseModel), undefined);
});

test('missing, negative, fractional, inconsistent and over-budget usage retain review funds', () => {
  const snapshot = make();
  assert.equal(settleTextPrice(snapshot, { ...evidence(snapshot), usage: {} }), undefined);
  for (const usage of [undefined, { prompt_tokens: -1 }, { prompt_cache_hit_tokens: 0.1 }, { prompt_cache_miss_tokens: 599 }, { total_tokens: 1101 }, { completion_tokens: 1001, total_tokens: 2001 },
    { prompt_tokens: snapshot.maxInputTokens + 1, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: snapshot.maxInputTokens + 1, total_tokens: snapshot.maxInputTokens + 101 }]) {
    const fact = evidence(snapshot);
    fact.usage = usage === undefined ? undefined : { ...fact.usage, ...usage };
    assert.equal(settleTextPrice(snapshot, fact), undefined);
  }
});

test('every official 2026 public break is off-peak, including weekday holiday edges', () => {
  for (const date of ['01-01', '01-02', '02-16', '02-20', '02-23', '04-06', '05-01', '05-04', '05-05', '06-19', '09-25', '10-01', '10-02', '10-05', '10-06', '10-07']) {
    const snapshot = make({ nowMs: instant(`2026-${date}T08:00:00`) });
    const result = settleTextPrice(snapshot, evidence(snapshot, `2026-${date}T10:00:00`, `2026-${date}T10:00:01`));
    assert.equal(result?.pricing.actualRatePeriod, 'offPeak', date);
  }
});

test('make-up working Saturdays/Sundays remain off-peak under the vendor weekend rule', () => {
  for (const date of ['01-04', '02-14', '02-28', '05-09', '09-20', '10-10']) {
    const snapshot = make({ nowMs: instant(`2026-${date}T08:00:00`) });
    assert.equal(settleTextPrice(snapshot, evidence(snapshot, `2026-${date}T10:00:00`, `2026-${date}T10:00:01`))?.pricing.actualRatePeriod, 'offPeak');
  }
});

test('Beijing tariff boundaries and unknown/missing/inverted time evidence retain review', () => {
  const snapshot = make();
  for (const [start, finish] of [['08:59:59', '09:00:00'], ['11:59:59', '12:00:00'], ['13:59:59', '14:00:00'], ['17:59:59', '18:00:00'], ['08:00:01', '18:00:01']]) assert.equal(settleTextPrice(snapshot, evidence(snapshot, `2026-10-27T${start}`, `2026-10-27T${finish}`)), undefined);
  for (const patch of [{ startedAtMs: undefined }, { finishedAtMs: undefined }, { finishedAtMs: instant('2026-10-27T09:00:00') }, { startedAtMs: instant('2027-01-01T10:00:00'), finishedAtMs: instant('2027-01-01T10:00:01') }]) assert.equal(settleTextPrice(snapshot, { ...evidence(snapshot), ...patch }), undefined);
});

test('full call window detects hidden intermediate peak periods and allows a wholly off-peak weekend', () => {
  const snapshot = make({ nowMs: instant('2026-10-23T18:00:00') });
  assert.equal(settleTextPrice(snapshot, evidence(snapshot, '2026-10-23T18:00:00', '2026-10-26T08:00:00'))?.pricing.actualRatePeriod, 'offPeak');
  assert.equal(settleTextPrice(snapshot, evidence(snapshot, '2026-10-23T18:00:00', '2026-10-26T18:00:00')), undefined);
});

const proxyBase = 'https://maas.qianwenaiapi.com/compatible-mode/v1';
const proxyModel = 'deepseek-v4.1-flash';
const configuredRates = (patch = {}) => ({ schema: 1, source: 'ecommerce-api', currency: 'CNY', priceType: 'retail',
  modelId: proxyModel, group: 'product', revision: 'c'.repeat(64), quotaUnitsPerCny: 100000,
  ratesPerMillionTokens: { input: 1, cacheHit: 0.02, output: 4 }, ...patch });
const proxySnapshot = (patch = {}) => createTextPriceSnapshot({ modelId: proxyModel, baseUrl: proxyBase,
  requestBody: body({ model: proxyModel }), authoritativeRates: configuredRates(), nowMs: instant('2026-12-10T01:00:00'), ...patch });
const proxyEvidence = (snapshot, usage = {}) => ({ requestedModel: proxyModel, modelId: proxyModel,
  requestHash: snapshot.requestHash, startedAtMs: snapshot.createdAtMs, finishedAtMs: snapshot.createdAtMs + 1,
  usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100, ...usage } });

test('configured ecommerce text retail quote is distinct from official supplier cost and freezes current admin rates', () => {
  const snapshot = proxySnapshot(), pricing = publicTextPricing(snapshot);
  assert.equal(snapshot.policyVersion, ECOMMERCE_TEXT_POLICY);
  assert.equal(pricing.source, 'ecommerce-api');
  assert.equal(pricing.priceType, 'retail');
  assert.equal(pricing.revision, 'c'.repeat(64));
  assert.deepEqual(pricing.ratesPerMillionTokens, { cacheMiss: 1, cacheHit: .02, output: 4 });
  assert.equal(pricing.totalRmb, pricing.credits / 1000);
  assert.equal(snapshot.reservedCreditUnits, Math.ceil((snapshot.maxInputTokens + 4000) / 10));
  for (const key of ['costRmb', 'reserveCostRmb', 'markupRmb', 'priceSource', 'calendarVersion', 'requestHash', 'baseUrl', 'authoritativeRates']) assert.equal(key in pricing, false, key);
  assert.equal(snapshot.fingerprint, proxySnapshot({ nowMs: instant('2030-01-01T00:00:00') }).fingerprint);
  assert.notEqual(snapshot.fingerprint, proxySnapshot({ authoritativeRates: configuredRates({ revision: 'd'.repeat(64) }) }).fingerprint);
  const updated = proxySnapshot({ authoritativeRates: configuredRates({ revision: 'd'.repeat(64), ratesPerMillionTokens: { input: 2, cacheHit: .04, output: 8 } }) });
  assert.ok(updated.reservedCreditUnits > snapshot.reservedCreditUnits);
  assert.equal(settleTextPrice(snapshot, proxyEvidence(snapshot)).units, 140);
  assert.equal(settleTextPrice(updated, proxyEvidence(updated)).units, 280);
  assert.deepEqual(validateTextPriceSnapshot(JSON.parse(JSON.stringify(snapshot))), snapshot);
});

test('proxy retail requires exact verified endpoint/model and real authority; unknown/missing/free/oversized rates fail closed', () => {
  for (const authoritativeRates of [undefined, configuredRates({ source: 'browser' }), configuredRates({ group: 'default' }),
    configuredRates({ revision: '' }), configuredRates({ currency: 'USD' }), configuredRates({ quotaUnitsPerCny: 500000 }),
    configuredRates({ ratesPerMillionTokens: { input: 0, cacheHit: 0, output: 0 } }),
    configuredRates({ ratesPerMillionTokens: { input: 1, cacheHit: 2, output: 4 } }),
    configuredRates({ ratesPerMillionTokens: { input: 1.0000001, cacheHit: .02, output: 4 } })]) quoteError(() => proxySnapshot({ authoritativeRates }));
  for (const baseUrl of ['https://maas.qianwenaiapi.com.attacker.test/compatible-mode/v1', proxyBase + '?key=x', 'http://maas.qianwenaiapi.com/compatible-mode/v1', 'https://user:secret@maas.qianwenaiapi.com/compatible-mode/v1']) quoteError(() => proxySnapshot({ baseUrl }));
  quoteError(() => proxySnapshot({ requestBody: body({ model: proxyModel, max_tokens: 32768 }), authoritativeRates: configuredRates({ ratesPerMillionTokens: { input: 1000000, cacheHit: 0, output: 1000000 } }) }));
});

test('retail proxy settles exact cache facts or published standard input, never negative/unknown/over-budget usage', () => {
  const snapshot = proxySnapshot();
  const cached = settleTextPrice(snapshot, proxyEvidence(snapshot, { prompt_tokens_details: { cached_tokens: 400 } }));
  assert.equal(cached.units, 101);
  assert.equal(cached.pricing.credits, 1.01);
  assert.equal(cached.pricing.totalRmb, .00101);
  assert.equal(cached.pricing.estimated, false);
  assert.equal(cached.pricing.actualUsage.prompt_cache_hit_tokens, 400);
  assert.equal(cached.pricing.actualUsage.prompt_cache_miss_tokens, 600);
  assert.equal(cached.pricing.cacheSettlementBasis, 'reported_cache_usage');
  assert.equal('actualCostRmb' in cached, false);
  assert.equal('markupRmb' in cached, false);
  const standard = settleTextPrice(snapshot, proxyEvidence(snapshot));
  assert.equal(standard.units, 140);
  assert.equal(standard.pricing.actualUsage.prompt_cache_hit_tokens, 0);
  assert.equal(standard.pricing.cacheSettlementBasis, 'standard_input_rate');
  for (const usage of [{ prompt_tokens: -1 }, { completion_tokens: 1001, total_tokens: 2001 },
    { prompt_tokens: snapshot.maxInputTokens + 1, total_tokens: snapshot.maxInputTokens + 101 },
    { total_tokens: 2 }, { prompt_cache_hit_tokens: 1001 }, { prompt_cache_miss_tokens: -1 },
    { prompt_cache_hit_tokens: 1, prompt_tokens_details: { cached_tokens: 2 } }]) assert.equal(settleTextPrice(snapshot, proxyEvidence(snapshot, usage)), undefined);
  for (const patch of [{ modelId: 'another' }, { requestedModel: 'another' }, { requestHash: 'f'.repeat(64) }, { startedAtMs: snapshot.createdAtMs - 1 }, { finishedAtMs: snapshot.createdAtMs - 1 }]) assert.equal(settleTextPrice(snapshot, { ...proxyEvidence(snapshot), ...patch }), undefined);
  for (const patch of [{ totalRmb: 0 }, { fingerprint: 'f'.repeat(64) }, { revision: 'f'.repeat(64) }, { baseUrl: 'https://attacker.test' }]) quoteError(() => validateTextPriceSnapshot({ ...snapshot, ...patch }));
});

test('inline-image proxy budget binds the frozen owned input and rejects images without that receipt', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  const requestBody = body({ model: proxyModel, messages: [{ role: 'user', content: [
    { type: 'text', text: '请描述此图' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,' + png } },
  ] }] });
  quoteError(() => proxySnapshot({ requestBody }));
  const preparedMedia = { id: '00000000-0000-4000-8000-000000000001', requestHash: createHash('sha256').update(requestBody).digest('hex'), bindingFingerprint: 'a'.repeat(64) };
  const snapshot = proxySnapshot({ requestBody, preparedMedia });
  assert.equal(snapshot.imageCount, 1);
  assert.equal(snapshot.maxInputTokens, snapshot.textBytes + 4096 + 1024);
  assert.equal(publicTextPricing(snapshot).imageInputTokenUpperBound, 1024);
  assert.deepEqual(validateTextPriceSnapshot(snapshot), snapshot);
  quoteError(() => proxySnapshot({ requestBody, preparedMedia: { ...preparedMedia, requestHash: 'b'.repeat(64) } }));
});

test('conflicting proxy cache evidence survives response parsing as ambiguous and never becomes standard-rate settlement', async () => {
  const snapshot = proxySnapshot();
  for (const usage of [
    { prompt_tokens: 1000, completion_tokens: 5, total_tokens: 1005, prompt_cache_hit_tokens: 0, prompt_tokens_details: { cached_tokens: 1000 } },
    { prompt_tokens: 1000, completion_tokens: 5, total_tokens: 1005, prompt_tokens_details: { cached_tokens: -1 } },
  ]) {
    let receipt;
    await assert.rejects(readChatCompletionResponse(Response.json({ model: proxyModel,
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '保持主体清晰。' } }], usage })), error => {
      assert.equal(error.code, 'INVALID_RESPONSE');
      receipt = error.usagePayload;
      return true;
    });
    assert.equal(receipt.usageConflicted, true);
    assert.equal(receipt.usage.prompt_tokens, 1000);
    assert.equal(settleTextPrice(snapshot, { ...proxyEvidence(snapshot), usage: receipt.usage, usageConflicted: receipt.usageConflicted }), undefined);
  }
});
