import { createHash } from 'node:crypto';
import { HttpError } from './validation.mjs';
import { retailMediaOfferById,RETAIL_POLICY_VERSION } from './retail-policy.mjs';

export const YCAPI_PRICE_POLICY = Object.freeze({ version: 'ycapi-cost-plus-v1', currency: 'CNY', markupPerImage: 0.10, markupPerOutputSecond: 0.10, precision: 6 });
const SCALE = 1_000_000;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const reject = (message, code = 'YCAPI_PRICE_UNAVAILABLE') => { throw new HttpError(503, message, code); };
const number = (value, { positive = false, maximum = 100_000_000 } = {}) => typeof value === 'number' && Number.isFinite(value) && value >= (positive ? Number.MIN_VALUE : 0) && value <= maximum;
const micros = value => {
  if (!number(value) || !Number.isSafeInteger(Math.round(value * SCALE))) reject('上游人民币成本金额无效，不能生成用户报价');
  return Math.round(value * SCALE);
};
const money = units => units / SCALE;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Channel groups are opaque upstream identifiers and may contain Chinese text.
// Keep the same full model@vendor:group shape accepted by the API client.
const validLane = value => typeof value === 'string' && value.length <= 500 && !/[\u0000-\u001f\u007f]/.test(value) && /^[^\s@]+@[^\s@:]+:[^\s]+$/u.test(value);
function output(kind, quote, { allowZero = false } = {}) {
  const count = quote.outputCount;
  if (!Number.isSafeInteger(count) || count < (allowZero ? 0 : 1) || count > 100) reject('输出数量未知或无效，不能计算用户价格');
  let duration, totalSeconds;
  if (kind === 'video') {
    duration = quote.outputDurationSeconds;
    // Zero successful outputs have no output markup. Never use reference/input
    // seconds or a default assumed duration as a substitute for generated time.
    if (count === 0 && allowZero) { duration = 0; totalSeconds = 0; }
    else {
      if (!number(duration, { positive: true, maximum: 86400 })) reject('生成视频时长未确认，不能按默认价格计算售价', 'YCAPI_OUTPUT_DURATION_UNKNOWN');
      totalSeconds = Math.round(duration * count * SCALE) / SCALE;
      if (!number(totalSeconds, { positive: true, maximum: 8_640_000 })) reject('生成视频总时长无效');
    }
  }
  const markupMicros = Math.round((kind === 'image' ? count : totalSeconds) * 100_000);
  if (!Number.isSafeInteger(markupMicros)) reject('用户加价超出有效范围');
  return { outputCount: count, ...(kind === 'video' ? { outputDurationSeconds: duration, totalOutputSeconds: totalSeconds } : {}), markupMicros };
}

/** Explicit conversion belongs to this application's wallet, never supplier CREDIT/USD. */
export function ycapiCreditUnits(rmb, creditsPerCny) {
  if (!number(creditsPerCny, { positive: true, maximum: 1_000_000 })) reject('尚未配置人民币与本地积分的转换比例', 'YCAPI_CREDIT_CONVERSION_REQUIRED');
  const amount = Math.max(0, Math.ceil(micros(rmb) * creditsPerCny / 10_000 - 1e-9));
  if (!Number.isSafeInteger(amount) || amount < 0) reject('用户积分价格超出有效范围');
  return amount;
}

export function createYcapiPriceSnapshot(quote, { kind, modelId, creditsPerCny, requireCredits = false } = {}) {
  if (!object(quote) || !['image', 'video'].includes(kind) || typeof modelId !== 'string' || !modelId) reject('动态成本报价缺少已校验的模型信息');
  if (quote.currency !== 'CNY' || quote.priceType !== undefined && !['cost', 'procurement'].includes(quote.priceType) || ['retailRmb', 'userPriceRmb', 'markupRmb'].some(key => Object.hasOwn(quote, key))) reject('报价接口须提供采购人民币成本，不能重复加价', 'YCAPI_COST_CURRENCY_INVALID');
  if (!['fixed_amount', 'token_metered'].includes(quote.billingMode)) reject('上游计费模式尚未确认');
  if (!validLane(quote.laneId) || !/^[a-f0-9]{64}$/i.test(quote.parameterFingerprint || '')) reject('成本报价缺少固定渠道或参数指纹');
  const costMicros = micros(quote.costRmb), reserveCostMicros = micros(quote.reserveCostRmb ?? quote.costRmb);
  if (reserveCostMicros < costMicros) reject('上游预占成本小于当前估价');
  const outputs = output(kind, quote);
  const retail=quote.retailOfferId?retailMediaOfferById(quote.retailOfferId,modelId):undefined;
  if(retail&&(retail.laneId!==quote.laneId||retail.category!==kind||quote.billingMode!=='fixed_amount'||kind==='video'&&Math.abs(retail.nativeQuantity-outputs.outputDurationSeconds)>1e-6||quote.costRmb>retail.procurementTotalCny*outputs.outputCount+1e-6))reject('当前报价超出已上架的固定低价规格','RETAIL_PRICE_CHANGED');
  const totalMicros=retail?micros(retail.retailTotalCny*outputs.outputCount):costMicros+outputs.markupMicros;
  const reservedMicros=retail?totalMicros:reserveCostMicros+outputs.markupMicros;
  if (![totalMicros, reservedMicros].every(Number.isSafeInteger)) reject('用户报价超出有效范围');
  const snapshot = {
    version: 1, policyVersion: retail?RETAIL_POLICY_VERSION:YCAPI_PRICE_POLICY.version, currency: 'CNY', kind, modelId,
    costRmb: money(costMicros), reserveCostRmb: money(reserveCostMicros), markupRmb: money(totalMicros-costMicros),
    totalRmb: money(totalMicros), reservedRmb: money(reservedMicros), billingMode: quote.billingMode,
    outputCount: outputs.outputCount, ...(kind === 'video' ? { outputDurationSeconds: outputs.outputDurationSeconds, totalOutputSeconds: outputs.totalOutputSeconds } : {}),
    laneId: quote.laneId, parameterFingerprint: quote.parameterFingerprint.toLowerCase(),
    estimated: quote.billingMode === 'token_metered',
    ...(retail?{retailOfferId:retail.quoteId,retailPerOutputRmb:retail.retailTotalCny,officialPerOutputRmb:retail.officialTotalCny}:{}),
  };
  if (quote.ruleVersion !== undefined) {
    if (typeof quote.ruleVersion !== 'string' || !quote.ruleVersion.trim() || quote.ruleVersion.length > 200) reject('上游成本规则版本无效');
    snapshot.procurementRuleVersion = quote.ruleVersion;
  }
  if (quote.adjustments !== undefined) {
    if (!Array.isArray(quote.adjustments) || quote.adjustments.length > 100) reject('上游参数改写说明无效');
    snapshot.adjustments = quote.adjustments.map(value => {
      if (!object(value)) reject('上游参数改写说明无效');
      const item = Object.fromEntries(['param','requested','applied','reason'].filter(key => Object.hasOwn(value,key)).map(key => [key, value[key]]));
      if (JSON.stringify(item).length > 4096) reject('上游参数改写说明过长');
      return structuredClone(item);
    });
  }
  if (requireCredits || creditsPerCny !== undefined) {
    snapshot.creditsPerCny = creditsPerCny;
    snapshot.totalCreditUnits = ycapiCreditUnits(snapshot.totalRmb, creditsPerCny);
    snapshot.reservedCreditUnits = ycapiCreditUnits(snapshot.reservedRmb, creditsPerCny);
  }
  // Exclude expiry/check timestamps and transport IDs: equivalent fresh prices
  // must compare equal, while lane, exact parameters or amount changes must not.
  snapshot.fingerprint = hash(snapshot);
  return snapshot;
}

export function publicYcapiPricing(snapshot) {
  if (!snapshot) return undefined;
  const { currency, totalRmb, reservedRmb, estimated, outputCount, outputDurationSeconds, totalOutputSeconds, policyVersion } = snapshot;
  return { currency, totalRmb, reservedRmb, estimated, outputCount, ...(snapshot.kind === 'video' ? { outputDurationSeconds, totalOutputSeconds } : {}), policyVersion };
}

/** A public quote is CNY retail data; no supplier currency or guessed duration. */
export function validPublicYcapiPricing(pricing) {
  if (!object(pricing) || pricing.currency !== 'CNY' || ![pricing.totalRmb, pricing.reservedRmb].every(value => number(value, { maximum: Number.MAX_SAFE_INTEGER / SCALE }) && Number.isSafeInteger(Math.round(value * SCALE)))
    || pricing.reservedRmb < pricing.totalRmb || typeof pricing.estimated !== 'boolean' || !Number.isInteger(pricing.outputCount) || pricing.outputCount < 0 || pricing.outputCount > 100
    || typeof pricing.policyVersion !== 'string' || !pricing.policyVersion || pricing.policyVersion.length > 200) return false;
  const duration = pricing.outputDurationSeconds, total = pricing.totalOutputSeconds;
  if (duration === undefined && total === undefined) return true;
  return number(duration) && number(total) && (pricing.outputCount === 0 ? duration === 0 && total === 0 : duration > 0 && Math.abs(duration * pricing.outputCount - total) <= 1e-6);
}

/** Return undefined for incomplete billing; the caller must retain review funds. */
export function settleYcapiPrice(snapshot, metadata, { success = true } = {}) {
  if (!object(snapshot) || ![YCAPI_PRICE_POLICY.version,RETAIL_POLICY_VERSION].includes(snapshot.policyVersion) || !object(metadata) || metadata.statusFinal !== true) return undefined;
  const count = metadata.outputCount;
  if (!Number.isInteger(count) || count < 0 || count > snapshot.outputCount) return undefined;
  let measured;
  try { measured = output(snapshot.kind, metadata, { allowZero: true }); } catch { return undefined; }
  if (snapshot.kind === 'video' && measured.totalOutputSeconds > snapshot.totalOutputSeconds + 1e-6) return undefined;
  let actualCost = snapshot.billingMode === 'fixed_amount' && success && count === snapshot.outputCount ? snapshot.costRmb : metadata.actualCostRmb;
  if (actualCost === undefined) {
    // A fixed quote covers the complete original order, never a prorated guess
    // for partially returned outputs or a failed accepted supplier task.
    if (!success || count !== snapshot.outputCount || snapshot.billingMode !== 'fixed_amount') return undefined;
    actualCost = snapshot.costRmb;
  }
  if (!number(actualCost) || metadata.currency !== undefined && metadata.currency !== 'CNY') return undefined;
  try {
    const actualMicros = snapshot.retailOfferId?micros(snapshot.retailPerOutputRmb*count):micros(actualCost)+measured.markupMicros;
    if(snapshot.retailOfferId&&(micros(actualCost)>actualMicros||actualMicros>=micros(snapshot.officialPerOutputRmb*count)&&count>0))return undefined;
    const totalRmb=money(actualMicros);
    if (actualMicros > micros(snapshot.reservedRmb)) return undefined;
    const units = snapshot.reservedCreditUnits === undefined ? undefined : ycapiCreditUnits(totalRmb, snapshot.creditsPerCny);
    if (units !== undefined && units > snapshot.reservedCreditUnits) return undefined;
    return { ...(units === undefined ? {} : { units }), pricing: { ...publicYcapiPricing(snapshot), totalRmb, reservedRmb: snapshot.reservedRmb, estimated: false, outputCount: count, ...(snapshot.kind === 'video' ? { outputDurationSeconds: measured.outputDurationSeconds, totalOutputSeconds: measured.totalOutputSeconds } : {}) }, actualCostRmb: money(micros(actualCost)), markupRmb: money(actualMicros-micros(actualCost)) };
  } catch { return undefined; }
}
