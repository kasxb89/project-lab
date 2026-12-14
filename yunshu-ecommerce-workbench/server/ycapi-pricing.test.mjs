import test from 'node:test';
import assert from 'node:assert/strict';
import { createYcapiPriceSnapshot, publicYcapiPricing, settleYcapiPrice, validPublicYcapiPricing, ycapiCreditUnits } from './ycapi-pricing.mjs';

const procurement = changes => ({ currency: 'CNY', priceType: 'cost', costRmb: 0.23, billingMode: 'fixed_amount', outputCount: 1, laneId: 'image-standard@default:main', parameterFingerprint: 'a'.repeat(64), ...changes });
const snapshot = (changes = {}, options = {}) => createYcapiPriceSnapshot(procurement(changes), { kind: 'image', modelId: 'verified-image', creditsPerCny: 1, ...options });

test('每张加价0.1元，以六位人民币精度存储，钱包向上取至百分之一积分', () => {
  for (const [cost, expectedRmb, units] of [[0, 0.1, 10], [0.000001, 0.100001, 11], [0.099999, 0.199999, 20], [0.1, 0.2, 20], [0.100001, 0.200001, 21]]) {
    const value = snapshot({ costRmb: cost });
    assert.equal(value.totalRmb, expectedRmb); assert.equal(value.reservedCreditUnits, units);
  }
  assert.equal(snapshot({ costRmb: 0.123456, outputCount: 4 }).totalRmb, 0.523456);
  assert.equal(snapshot({ costRmb: 0.123456, outputCount: 4 }).markupRmb, 0.4);
  assert.equal(ycapiCreditUnits(0.100001, 10), 101);
});

test('必须明确人民币积分汇率，供应商CREDIT/USD和已加价零售报价不能当采购成本', () => {
  assert.throws(() => snapshot({}, { creditsPerCny: undefined, requireCredits: true }), { code: 'YCAPI_CREDIT_CONVERSION_REQUIRED' });
  for (const value of [{ currency: 'USD' }, { currency: 'CREDIT' }, { priceType: 'retail' }, { retailRmb: 0.3 }, { userPriceRmb: 0.3 }, { markupRmb: 0.1 }]) assert.throws(() => snapshot(value), { code: 'YCAPI_COST_CURRENCY_INVALID' });
  assert.throws(() => snapshot({ reserveCostRmb: 0.1 }), { code: 'YCAPI_PRICE_UNAVAILABLE' });
});

test('real account Unicode channel groups are accepted without weakening channel binding or exposing cost', () => {
  const value = snapshot({laneId:'pixverse-c1@GEE:国产模型',costRmb:1.86641,outputDurationSeconds:5},{kind:'video',modelId:'ycapi-pixverse-c1'});
  assert.equal(value.totalRmb,2.36641);
  assert.equal(value.markupRmb,.5);
  assert.equal(value.laneId,'pixverse-c1@GEE:国产模型');
  assert.notEqual(value.fingerprint,snapshot({laneId:'pixverse-c1@GEE:高端模型',costRmb:1.86641,outputDurationSeconds:5},{kind:'video',modelId:'ycapi-pixverse-c1'}).fingerprint);
  assert.equal(publicYcapiPricing(value).laneId,undefined);
  assert.equal(publicYcapiPricing(value).costRmb,undefined);
  for (const laneId of ['missing-channel','model@@vendor:group','model@vendor:has space','model@vendor:\u0000group','model@vendor:\u007fgroup','model@vendor:','model@vendor:'+ 'a'.repeat(501)]) {
    assert.throws(()=>snapshot({laneId}),{code:'YCAPI_PRICE_UNAVAILABLE'});
  }
});

test('视频只按生成输出秒数加价，参考视频与输入秒数不参与加价', () => {
  const value = snapshot({ costRmb: 2.876543, outputCount: 2, outputDurationSeconds: 5, referenceDurationSeconds: 80, inputDurationSeconds: 100 }, { kind: 'video' });
  assert.equal(value.totalRmb, 3.876543); assert.equal(value.totalOutputSeconds, 10); assert.equal(value.markupRmb, 1);
  const h3 = snapshot({ costRmb: 16 * 0.345678, outputDurationSeconds: 240, segmentCount: 16 }, { kind: 'video' });
  assert.equal(h3.costRmb, 5.530848); assert.equal(h3.markupRmb, 24); assert.equal(h3.totalRmb, 29.530848);
  for (const duration of [undefined, null, 0, -1, Infinity, '5']) assert.throws(() => snapshot({ outputDurationSeconds: duration }, { kind: 'video' }), { code: 'YCAPI_OUTPUT_DURATION_UNKNOWN' });
});

test('指纹固定全部有效计价数据，不受查询时间影响且不泄露采购报价', () => {
  const one = snapshot({ checkedAt: 'first', expiresAt: 'before', ruleVersion: 'supplier-v1' });
  assert.equal(one.fingerprint, snapshot({ checkedAt: 'second', expiresAt: 'after', ruleVersion: 'supplier-v1' }).fingerprint);
  for (const changes of [{ costRmb: 0.24 }, { laneId: 'image-standard@premium:main' }, { parameterFingerprint: 'b'.repeat(64) }, { ruleVersion: 'supplier-v2' }]) assert.notEqual(one.fingerprint, snapshot(changes).fingerprint);
  assert.deepEqual(Object.keys(publicYcapiPricing(one)).sort(), ['currency', 'estimated', 'outputCount', 'policyVersion', 'reservedRmb', 'totalRmb']);
  assert.equal(publicYcapiPricing(one).costRmb, undefined);
});

test('固定价完整订单按确认成本结算，部分输出须确认实际采购费用', () => {
  const value = snapshot({ outputCount: 4, costRmb: 1.2 });
  assert.equal(settleYcapiPrice(value, { statusFinal: true, outputCount: 4, actualCostRmb: 1.1 }).pricing.totalRmb, 1.6);
  assert.equal(settleYcapiPrice(value, { statusFinal: true, outputCount: 2 }), undefined);
  const partial = settleYcapiPrice(value, { statusFinal: true, outputCount: 2, actualCostRmb: 0.6 });
  assert.equal(partial.pricing.totalRmb, 0.8); assert.equal(partial.markupRmb, 0.2); assert.equal(partial.units, 80);
  assert.equal(settleYcapiPrice(value, { statusFinal: false, outputCount: 4 }), undefined);
  assert.equal(settleYcapiPrice(value, { statusFinal: true, outputCount: 0 }, { success: false }), undefined);
  assert.equal(settleYcapiPrice(value, { statusFinal: true, outputCount: 0, actualCostRmb: 0 }, { success: false }).units, 0);
});

test('token估价不能冒充实结，实际费须CNY且不超过已确认预占，按成功输出量加价', () => {
  const value = snapshot({ billingMode: 'token_metered', costRmb: 0.45, reserveCostRmb: 1.5, outputCount: 2, outputDurationSeconds: 6 }, { kind: 'video' });
  assert.equal(value.estimated, true); assert.equal(value.totalRmb, 1.65); assert.equal(value.reservedRmb, 2.7);
  assert.equal(settleYcapiPrice(value, { statusFinal: true, outputCount: 2, outputDurationSeconds: 6 }), undefined);
  assert.equal(settleYcapiPrice(value, { statusFinal: true, outputCount: 2, outputDurationSeconds: 6, actualCostRmb: 1.500001 }), undefined);
  assert.equal(settleYcapiPrice(value, { statusFinal: true, outputCount: 2, outputDurationSeconds: 6, actualCostRmb: 0.2, currency: 'USD' }), undefined);
  const actual = settleYcapiPrice(value, { statusFinal: true, outputCount: 1, outputDurationSeconds: 5.2, actualCostRmb: 0.3 }, { success: false });
  assert.equal(actual.pricing.totalRmb, 0.82); assert.equal(actual.pricing.totalOutputSeconds, 5.2); assert.equal(actual.units, 82);
});

test('未启用钱包仍能保留并结算人民币零售价，无需臆测积分汇率', () => {
  const value = snapshot({}, { creditsPerCny: undefined });
  assert.equal(value.totalCreditUnits, undefined); assert.equal(value.totalRmb, 0.33);
  const result = settleYcapiPrice(value, { statusFinal: true, outputCount: 1 });
  assert.equal(result.pricing.estimated, false); assert.equal(result.pricing.totalRmb, 0.33); assert.equal(result.units, undefined);
});

test('H3短尾的采购生成秒数独立于交付目标，16秒成片只加1.6元；参考秒不重复加价',()=>{
  const value=snapshot({costRmb:0.19,outputDurationSeconds:16,generatedDurationSeconds:19,referenceDurationSeconds:120},{kind:'video'});
  assert.equal(value.costRmb,0.19);assert.equal(value.markupRmb,1.6);assert.equal(value.totalRmb,1.79);
  const settled=settleYcapiPrice(value,{statusFinal:true,outputCount:1,outputDurationSeconds:16,actualCostRmb:0.19});assert.equal(settled.pricing.totalRmb,1.79);assert.equal(settled.units,179);
  const publicPrice=publicYcapiPricing(value);assert.equal(validPublicYcapiPricing(publicPrice),true);
  for(const invalid of [{...publicPrice,currency:'USD'},{...publicPrice,totalOutputSeconds:19},{...publicPrice,outputDurationSeconds:undefined},{...publicPrice,outputCount:NaN},{...publicPrice,reservedRmb:0},{...publicPrice,estimated:undefined}])assert.equal(validPublicYcapiPricing(invalid),false);
});
