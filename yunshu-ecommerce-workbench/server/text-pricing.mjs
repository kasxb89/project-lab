import { createHash } from 'node:crypto';
import { HttpError } from './validation.mjs';
import { deepseekMediaBudget, DEEPSEEK_MEDIA_BUDGET_LIMITS } from './deepseek-media-budget.mjs';
import {createRetailTextPriceSnapshot,validateRetailTextPriceSnapshot,publicRetailTextPricing,settleRetailTextPrice,RETAIL_TOKEN_POLICY} from './retail-token-pricing.mjs';
import { ECOMMERCE_TEXT_POLICY, isEcommerceProxyTextRoute, createEcommerceTextPriceSnapshot, validateEcommerceTextPriceSnapshot, publicEcommerceTextPricing, settleEcommerceTextPrice } from './ecommerce-text-pricing.mjs';

const NANO_CNY = 1_000_000_000;
const MAX_INPUT = 1_000_000;
const MAX_OUTPUT = 32_768;
const FRAMING = 4096;
const DAY_MS = 86_400_000;
const BEIJING_OFFSET = 8 * 3_600_000;
const MODEL = 'deepseek-flash';
const POLICY = 'deepseek-cny-at-cost-v1';
const CALENDAR = 'cn-public-holidays-2026-gbfmd-2025-7';
const PRICE_SOURCE = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/';
const CALENDAR_SOURCE = 'https://www.gov.cn/zhengce/content/202511/content_7047090.htm';
const CALENDAR_EXPIRES = '2027-01-01T00:00:00+08:00';
const RATES = { offPeak: { cacheHit: 0.02, cacheMiss: 1, output: 4 }, peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 } };
// Integer nano-CNY per token, derived from the official CNY / million table.
const TOKEN_NANOS = { offPeak: { cacheHit: 20, cacheMiss: 1000, output: 4000 }, peak: { cacheHit: 40, cacheMiss: 2000, output: 8000 } };
const PRECISION = { moneyScale: NANO_CNY, creditDecimals: 2, creditRounding: 'ceil' };
const RESERVATION_BASIS = 'serialized_utf8_bytes_plus_4096_framing_at_peak_rates';
const MEDIA_RESERVATION_BASIS = 'frozen_text_bytes_plus_4096_and_1024_per_image_at_peak_rates';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const DIGEST = /^[a-f0-9]{64}$/i;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = (value, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const hash = value => createHash('sha256').update(value).digest('hex');
const reject = message => { throw new HttpError(503, message, 'TEXT_PRICE_UNAVAILABLE'); };

// 国办发明电〔2025〕7号, verified against the government notice on 2026-10-27.
// Official reproduction: https://www.beijing.gov.cn/cs/gncs/zcwj/202603/t20260327_4568275.html
// Include the complete announced public breaks. Make-up working weekends remain
// off-peak under DeepSeek's explicit weekend rule; they are never made weekdays.
const HOLIDAYS_2026 = new Set([
  ...['01-01', '01-02', '01-03'],
  ...Array.from({ length: 9 }, (_, i) => `02-${15 + i}`),
  '04-04', '04-05', '04-06',
  ...Array.from({ length: 5 }, (_, i) => `05-0${1 + i}`),
  '06-19', '06-20', '06-21', '09-25', '09-26', '09-27',
  ...Array.from({ length: 7 }, (_, i) => `10-0${1 + i}`),
]);

function periodAt(ms) {
  if (!integer(ms)) return undefined;
  const local = new Date(ms + BEIJING_OFFSET);
  if (local.getUTCFullYear() !== 2026) return undefined;
  const day = local.getUTCDay();
  const date = local.toISOString().slice(5, 10);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  return day > 0 && day < 6 && !HOLIDAYS_2026.has(date)
    && (minute >= 540 && minute < 720 || minute >= 840 && minute < 1080) ? 'peak' : 'offPeak';
}

function windowPeriod(start, finish) {
  if (!integer(start) || !integer(finish) || finish < start) return undefined;
  const period = periodAt(start);
  if (!period || periodAt(finish) !== period) return undefined;
  // Check every boundary inside the whole call, including intermediate days.
  // Matching start/end alone would miss an entire peak window in between.
  const firstDay = Math.floor((start + BEIJING_OFFSET) / DAY_MS);
  const lastDay = Math.floor((finish + BEIJING_OFFSET) / DAY_MS);
  if (lastDay - firstDay > 366) return undefined;
  for (let day = firstDay; day <= lastDay; day++) {
    for (const minute of [0, 540, 720, 840, 1080]) {
      const boundary = day * DAY_MS - BEIJING_OFFSET + minute * 60_000;
      if (boundary > start && boundary <= finish && periodAt(boundary) !== period) return undefined;
    }
  }
  return period;
}

function normalizedBase(value) {
  let url;
  try { url = new URL(value); } catch { reject('文本原价计费仅支持已核实的 DeepSeek 官方接口'); }
  if (url.protocol !== 'https:' || url.hostname !== 'api.deepseek.com' || url.port || url.username || url.password || url.search || url.hash || !['/', '/v1', '/v1/'].includes(url.pathname)) reject('文本原价计费仅支持已核实的 DeepSeek 官方接口');
  return url.href.replace(/\/$/, '');
}

function requestLimits(requestBody, modelId) {
  if (typeof requestBody !== 'string') reject('文本计价需要与发送内容完全一致的 JSON 字符串');
  const requestBytes = Buffer.byteLength(requestBody, 'utf8');
  if (requestBytes + FRAMING > MAX_INPUT) reject('文本请求超过已核实的保守输入预算');
  let body;
  try { body = JSON.parse(requestBody); } catch { reject('文本计价请求 JSON 无效'); }
  const allowed = ['model', 'stream', 'stream_options', 'max_tokens', 'max_completion_tokens', 'messages', 'thinking', 'response_format', 'temperature', 'top_p', 'stop', 'reasoning_effort'];
  if (!object(body) || Object.keys(body).some(key => !allowed.includes(key)) || body.model !== modelId) reject('仅支持无工具调用的纯文本计价');
  const validStream = body.stream === true
    ? object(body.stream_options) && Object.keys(body.stream_options).length === 1 && body.stream_options.include_usage === true
    : (body.stream === undefined || body.stream === false) && body.stream_options === undefined;
  if (!validStream) reject('流式文本须明确返回用量，旧非流式请求不能附带流式选项');
  if (!Array.isArray(body.messages) || !body.messages.length || body.messages.some(message => {
    if (!object(message) || Object.keys(message).some(key => !['role', 'content'].includes(key)) || !['system', 'user', 'assistant'].includes(message.role)) return true;
    if (typeof message.content === 'string') return false;
    return !Array.isArray(message.content) || !message.content.length || message.content.some(part => !object(part) || Object.keys(part).length !== 2 || part.type !== 'text' || typeof part.text !== 'string');
  })) reject('文本原价计费不支持媒体、工具或未知消息格式');
  if (body.thinking !== undefined && (!object(body.thinking) || Object.keys(body.thinking).length !== 1 || !['enabled', 'disabled'].includes(body.thinking.type))) reject('未知的文本思考配置');
  if (body.response_format !== undefined && (!object(body.response_format) || Object.keys(body.response_format).length !== 1 || !['text', 'json_object'].includes(body.response_format.type))) reject('未知的文本输出格式');
  const output = body.max_completion_tokens ?? body.max_tokens;
  if (!integer(output, MAX_OUTPUT) || output < 1 || body.max_tokens !== undefined && body.max_completion_tokens !== undefined && body.max_tokens !== body.max_completion_tokens) reject('文本请求须明确提供不超过 32768 的输出 token 上限');
  return { requestBytes, maxInputTokens: requestBytes + FRAMING, maxOutputTokens: output };
}

function creditUnits(nanos, creditsPerCny) {
  // One wallet unit is 0.01 credit. Ceil only once at this declared precision;
  // the CNY amount stays exact and no procurement markup is introduced.
  const numerator = BigInt(nanos) * BigInt(creditsPerCny) * 100n;
  return Number((numerator + BigInt(NANO_CNY) - 1n) / BigInt(NANO_CNY));
}

function frozenIdentity(value) {
  return {
    version: 1, policyVersion: POLICY, kind: 'text', currency: 'CNY', billingMode: 'token_metered', modelId: value.modelId,
    baseUrl: value.baseUrl, endpoint: `${value.baseUrl}/chat/completions`, requestHash: value.requestHash,
    requestBytes: value.requestBytes, maxInputTokens: value.maxInputTokens, maxOutputTokens: value.maxOutputTokens,
    creditsPerCny: value.creditsPerCny, ratesPerMillionTokens: structuredClone(RATES), precision: { ...PRECISION },
    reservationBasis: value.preparedMedia ? MEDIA_RESERVATION_BASIS : RESERVATION_BASIS, calendarVersion: CALENDAR, calendarExpiresAt: CALENDAR_EXPIRES,
    priceSource: PRICE_SOURCE, calendarSource: CALENDAR_SOURCE,
    ...(value.preparedMedia ? { inputMode: 'prepared-media', preparedMedia: { id: value.preparedMedia.id, requestHash: value.preparedMedia.requestHash, bindingFingerprint: value.preparedMedia.bindingFingerprint }, textBytes: value.textBytes, imageCount: value.imageCount, imageInputTokenUpperBound: value.imageInputTokenUpperBound, imageManifestHash: value.imageManifestHash } : {}),
  };
}

function pricedSnapshot(identity) {
  const nanos = identity.maxInputTokens * TOKEN_NANOS.peak.cacheMiss + identity.maxOutputTokens * TOKEN_NANOS.peak.output;
  const units = creditUnits(nanos, identity.creditsPerCny);
  return { ...identity, costRmb: nanos / NANO_CNY, reserveCostRmb: nanos / NANO_CNY, totalRmb: nanos / NANO_CNY, reservedRmb: nanos / NANO_CNY,
    markupRmb: 0, estimated: true, estimatedCreditUnits: units, totalCreditUnits: units, reservedCreditUnits: units,
    fingerprint: hash(JSON.stringify(identity)) };
}

export function createTextPriceSnapshot({ modelId, baseUrl, requestBody, preparedMedia, authoritativeRates, creditsPerCny = 1000, nowMs = Date.now() } = {}) {
  if (authoritativeRates !== undefined || isEcommerceProxyTextRoute({ modelId, baseUrl }) && modelId !== MODEL) return createEcommerceTextPriceSnapshot({ modelId, baseUrl, requestBody, preparedMedia, authoritativeRates, creditsPerCny, nowMs });
  if(typeof baseUrl==='string'&&/^https:\/\/ycapi\.token6688\.com(?:\/|$)/.test(baseUrl))return createRetailTextPriceSnapshot({modelId,baseUrl,requestBody,creditsPerCny,nowMs});
  if (modelId !== MODEL || !integer(creditsPerCny, 1_000_000) || creditsPerCny < 1) reject('文本模型或积分兑换比例尚未核实');
  if (!periodAt(nowMs)) reject('文本计价缺少该年份已核实的中国节假日日历');
  let limits;
  if (preparedMedia !== undefined) {
    if (!object(preparedMedia) || !UUID.test(preparedMedia.id || '') || !DIGEST.test(preparedMedia.requestHash || '') || !DIGEST.test(preparedMedia.bindingFingerprint || '')) reject('多模态请求缺少服务端冻结输入凭据');
    const budget = deepseekMediaBudget({ requestBody, modelId });
    if (preparedMedia.requestHash !== budget.requestHash) reject('多模态正文与已冻结输入指纹不一致');
    limits = { requestBytes: budget.requestBytes, maxInputTokens: budget.maxInputTokens, maxOutputTokens: budget.maxOutputTokens,
      preparedMedia, textBytes: budget.textBytes, imageCount: budget.imageCount, imageInputTokenUpperBound: budget.imageInputTokenUpperBound,
      imageManifestHash: hash(JSON.stringify(budget.images)) };
  } else limits = requestLimits(requestBody, modelId);
  const identity = frozenIdentity({ modelId, baseUrl: normalizedBase(baseUrl), requestHash: hash(requestBody), ...limits, creditsPerCny });
  return { ...pricedSnapshot(identity), createdAtMs: nowMs };
}

/** Validate a persisted frozen policy without repricing it against today's clock. */
export function validateTextPriceSnapshot(snapshot) {
  if (snapshot?.policyVersion === ECOMMERCE_TEXT_POLICY) return validateEcommerceTextPriceSnapshot(snapshot);
  if(snapshot?.policyVersion===RETAIL_TOKEN_POLICY)return validateRetailTextPriceSnapshot(snapshot);
  const media = object(snapshot?.preparedMedia);
  const mediaValid = media && snapshot.inputMode === 'prepared-media' && UUID.test(snapshot.preparedMedia.id || '')
    && snapshot.preparedMedia.requestHash === snapshot.requestHash && DIGEST.test(snapshot.preparedMedia.bindingFingerprint || '')
    && integer(snapshot.requestBytes, DEEPSEEK_MEDIA_BUDGET_LIMITS.maxRequestBytes) && integer(snapshot.textBytes, MAX_INPUT - FRAMING)
    && integer(snapshot.imageCount, DEEPSEEK_MEDIA_BUDGET_LIMITS.maxImages)
    && snapshot.imageInputTokenUpperBound === snapshot.imageCount * DEEPSEEK_MEDIA_BUDGET_LIMITS.imageTokens
    && snapshot.maxInputTokens === snapshot.textBytes + FRAMING + snapshot.imageInputTokenUpperBound
    && integer(snapshot.maxInputTokens, MAX_INPUT) && DIGEST.test(snapshot.imageManifestHash || '');
  if (!object(snapshot) || snapshot.modelId !== MODEL || typeof snapshot.requestHash !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot.requestHash)
    || (media ? !mediaValid : snapshot.preparedMedia !== undefined || snapshot.inputMode !== undefined || !integer(snapshot.requestBytes, MAX_INPUT - FRAMING) || snapshot.maxInputTokens !== snapshot.requestBytes + FRAMING)
    || !integer(snapshot.maxOutputTokens, MAX_OUTPUT) || snapshot.maxOutputTokens < 1
    || !integer(snapshot.creditsPerCny, 1_000_000) || snapshot.creditsPerCny < 1 || !periodAt(snapshot.createdAtMs)) reject('已保存的文本原价预算无效，需人工核对');
  const identity = frozenIdentity({ ...snapshot, baseUrl: normalizedBase(snapshot.baseUrl) });
  const expected = pricedSnapshot(identity);
  for (const [key, value] of Object.entries(expected)) {
    if (JSON.stringify(snapshot[key]) !== JSON.stringify(value)) reject('已保存的文本费率或预算指纹不一致，需人工核对');
  }
  return structuredClone({ ...expected, createdAtMs: snapshot.createdAtMs });
}

export function publicTextPricing(snapshot) {
  if (!snapshot) return undefined;
  if (snapshot.policyVersion === ECOMMERCE_TEXT_POLICY) return publicEcommerceTextPricing(snapshot);
  if(snapshot.policyVersion===RETAIL_TOKEN_POLICY)return publicRetailTextPricing(snapshot);
  const frozen = validateTextPriceSnapshot(snapshot);
  const { costRmb, reserveCostRmb, totalRmb, reservedRmb, markupRmb, currency, kind, modelId, estimated, creditsPerCny, billingMode, policyVersion,
    maxInputTokens, maxOutputTokens, ratesPerMillionTokens, precision, reservationBasis, calendarVersion, calendarExpiresAt, priceSource, calendarSource, inputMode, imageCount, imageInputTokenUpperBound } = frozen;
  return { costRmb, reserveCostRmb, totalRmb, reservedRmb, markupRmb, currency, kind, modelId, estimated, creditsPerCny,
    credits: frozen.estimatedCreditUnits / 100, reservedCredits: frozen.reservedCreditUnits / 100, billingMode, policyVersion,
    maxInputTokens, maxOutputTokens, ratesPerMillionTokens, precision, reservationBasis, calendarVersion, calendarExpiresAt, priceSource, calendarSource,
    ...(inputMode ? { inputMode, imageCount, imageInputTokenUpperBound } : {}) };
}

/** Missing/ambiguous usage or time tariff evidence must retain review funds. */
export function settleTextPrice(snapshot, evidence, { success = true } = {}) {
  if (snapshot?.policyVersion === ECOMMERCE_TEXT_POLICY) return settleEcommerceTextPrice(snapshot, evidence);
  if(snapshot?.policyVersion===RETAIL_TOKEN_POLICY)return settleRetailTextPrice(snapshot,evidence);
  let frozen;
  try { frozen = validateTextPriceSnapshot(snapshot); } catch { return undefined; }
  if (!object(evidence) || typeof success !== 'boolean' || evidence.requestedModel !== frozen.modelId
    || evidence.modelId !== frozen.modelId || evidence.requestHash !== frozen.requestHash
    || !object(evidence.usage) || !integer(evidence.startedAtMs) || evidence.startedAtMs < frozen.createdAtMs) return undefined;
  const usage = evidence.usage;
  const fields = ['prompt_tokens', 'prompt_cache_hit_tokens', 'prompt_cache_miss_tokens', 'completion_tokens', 'total_tokens'];
  if (!fields.every(key => integer(usage[key], MAX_INPUT + MAX_OUTPUT))
    || usage.prompt_cache_hit_tokens + usage.prompt_cache_miss_tokens !== usage.prompt_tokens
    || usage.prompt_tokens + usage.completion_tokens !== usage.total_tokens
    || usage.prompt_tokens > frozen.maxInputTokens || usage.completion_tokens > frozen.maxOutputTokens) return undefined;
  const period = windowPeriod(evidence.startedAtMs, evidence.finishedAtMs);
  if (!period) return undefined;
  const rate = TOKEN_NANOS[period];
  const nanos = usage.prompt_cache_hit_tokens * rate.cacheHit + usage.prompt_cache_miss_tokens * rate.cacheMiss + usage.completion_tokens * rate.output;
  const units = creditUnits(nanos, frozen.creditsPerCny);
  if (nanos > Math.round(frozen.reservedRmb * NANO_CNY) || units > frozen.reservedCreditUnits) return undefined;
  const actualCostRmb = nanos / NANO_CNY;
  return { units, actualCostRmb, markupRmb: 0, pricing: { ...publicTextPricing(frozen), costRmb: actualCostRmb, totalRmb: actualCostRmb,
    credits: units / 100, estimated: false, actualRatePeriod: period, actualUsage: Object.fromEntries(fields.map(key => [key, usage[key]])) } };
}
