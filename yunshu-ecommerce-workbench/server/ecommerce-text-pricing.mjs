import { createHash } from "node:crypto";
import { HttpError } from "./validation.mjs";
import { deepseekMediaBudget } from "./deepseek-media-budget.mjs";

export const ECOMMERCE_TEXT_POLICY = "ecommerce-text-retail-v1";
const BASES = Object.freeze({
  "deepseek-v4.1-flash": "https://maas.qianwenaiapi.com/compatible-mode/v1",
  "deepseek-flash": "https://api.deepseek.com",
});
const SCALE = 1_000_000_000_000n;
const MAX_UNITS = 2_147_483_647;
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const integer = (value, maximum = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(value) && value >= 0 && value <= maximum;
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const hash = (value) =>
  createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value))
    .digest("hex");
const fail = (message) => {
  throw new HttpError(503, message, "TEXT_PRICE_UNAVAILABLE");
};

// Only these exact model/endpoint pairs can use administrator-defined CNY
// tariffs. Keep the historical proxy pair for existing frozen task receipts.
export function isEcommerceProxyTextRoute({ modelId, model, baseUrl } = {}) {
  const expected = BASES[modelId ?? model];
  if (!expected) return false;
  try {
    const url = new URL(baseUrl);
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      [expected, ...(modelId === "deepseek-flash" || model === "deepseek-flash" ? [expected + "/v1"] : [])].includes(url.href.replace(/\/+$/, ""))
    );
  } catch {
    return false;
  }
}

export function validateEcommerceTextRates(value, modelId) {
  if (
    !object(value) ||
    value.schema !== 1 ||
    value.source !== "ecommerce-api" ||
    value.currency !== "CNY" ||
    value.priceType !== "retail" ||
    value.modelId !== modelId ||
    !Object.hasOwn(BASES, modelId) ||
    value.group !== "product" ||
    !HASH.test(value.revision || "") ||
    value.quotaUnitsPerCny !== 100000 ||
    !object(value.ratesPerMillionTokens)
  )
    fail("电商-api 文字零售价未核实，请刷新报价");
  const rates = {};
  for (const name of ["input", "cacheHit", "output"]) {
    const rate = value.ratesPerMillionTokens[name];
    if (
      typeof rate !== "number" ||
      !Number.isFinite(rate) ||
      rate < 0 ||
      rate > 1_000_000 ||
      (name !== "cacheHit" && rate === 0) ||
      Math.abs(rate * 1e6 - Math.round(rate * 1e6)) > 1e-6
    )
      fail("电商-api 文字零售价精度或范围无效");
    rates[name] = rate;
  }
  if (rates.cacheHit > rates.input) fail("电商-api 缓存输入零售价无效");
  return {
    schema: 1,
    source: "ecommerce-api",
    currency: "CNY",
    priceType: "retail",
    modelId,
    group: "product",
    revision: value.revision,
    quotaUnitsPerCny: 100000,
    ratesPerMillionTokens: rates,
  };
}

const tokenPicos = (tokens, rate) => BigInt(tokens) * BigInt(Math.round(rate * 1e6));
function creditUnits(picos, creditsPerCny) {
  const units = (picos * BigInt(creditsPerCny * 100) + SCALE - 1n) / SCALE;
  if (units < 0n || units > BigInt(MAX_UNITS)) fail("文字零售价预算超出单次钱包上限");
  return Number(units);
}

function identity(value) {
  const baseUrl = value.modelId === "deepseek-flash" ? new URL(value.baseUrl).href.replace(/\/+$/, "") : BASES[value.modelId];
  return {
    version: 1,
    policyVersion: ECOMMERCE_TEXT_POLICY,
    kind: "text",
    currency: "CNY",
    priceType: "retail",
    source: "ecommerce-api",
    modelId: value.modelId,
    baseUrl,
    endpoint: baseUrl + "/chat/completions",
    revision: value.authoritativeRates.revision,
    authoritativeRates: value.authoritativeRates,
    requestHash: value.requestHash,
    requestBytes: value.requestBytes,
    maxInputTokens: value.maxInputTokens,
    maxOutputTokens: value.maxOutputTokens,
    creditsPerCny: value.creditsPerCny,
    ratesPerMillionTokens: {
      cacheMiss: value.authoritativeRates.ratesPerMillionTokens.input,
      cacheHit: value.authoritativeRates.ratesPerMillionTokens.cacheHit,
      output: value.authoritativeRates.ratesPerMillionTokens.output,
    },
    precision: { moneyScale: Number(SCALE), creditDecimals: 2, creditRounding: "ceil" },
    reservationBasis:
      "serialized_non_image_utf8_bytes_plus_4096_framing_plus_1024_per_inline_image_at_configured_rates",
    ...(value.preparedMedia
      ? {
          inputMode: "prepared-media",
          preparedMedia: value.preparedMedia,
          textBytes: value.textBytes,
          imageCount: value.imageCount,
          imageInputTokenUpperBound: value.imageInputTokenUpperBound,
          imageManifestHash: value.imageManifestHash,
        }
      : {}),
  };
}

function priced(value) {
  const reservedCreditUnits = creditUnits(
    tokenPicos(value.maxInputTokens, value.ratesPerMillionTokens.cacheMiss) +
      tokenPicos(value.maxOutputTokens, value.ratesPerMillionTokens.output),
    value.creditsPerCny,
  );
  return {
    ...value,
    reservedCreditUnits,
    estimatedCreditUnits: reservedCreditUnits,
    totalCreditUnits: reservedCreditUnits,
    reservedRmb: reservedCreditUnits / (value.creditsPerCny * 100),
    totalRmb: reservedCreditUnits / (value.creditsPerCny * 100),
    estimated: true,
    fingerprint: hash(value),
  };
}

export function createEcommerceTextPriceSnapshot({
  modelId,
  baseUrl,
  requestBody,
  authoritativeRates,
  preparedMedia,
  creditsPerCny = 1000,
  nowMs = Date.now(),
} = {}) {
  if (!isEcommerceProxyTextRoute({ modelId, baseUrl }) || creditsPerCny !== 1000 || !integer(nowMs))
    fail("文字零售价仅支持当前已核实的电商-api 渠道");
  const rates = validateEcommerceTextRates(authoritativeRates, modelId);
  const budget = deepseekMediaBudget({ requestBody, modelId });
  if (!preparedMedia && budget.requestBytes + 4096 > 1_000_000)
    fail("文字请求超过已核实的保守输入预算");
  if (budget.imageCount && !preparedMedia) fail("素材分析缺少服务端冻结输入凭据");
  let handle;
  if (preparedMedia !== undefined) {
    if (
      !object(preparedMedia) ||
      Object.keys(preparedMedia).length !== 3 ||
      !UUID.test(preparedMedia.id || "") ||
      preparedMedia.requestHash !== budget.requestHash ||
      !HASH.test(preparedMedia.bindingFingerprint || "")
    )
      fail("素材分析冻结输入凭据无效");
    handle = {
      id: preparedMedia.id,
      requestHash: preparedMedia.requestHash,
      bindingFingerprint: preparedMedia.bindingFingerprint,
    };
  }
  const value = identity({
    modelId,
    baseUrl,
    authoritativeRates: rates,
    requestHash: budget.requestHash,
    requestBytes: budget.requestBytes,
    maxInputTokens: handle ? budget.maxInputTokens : budget.requestBytes + 4096,
    maxOutputTokens: budget.maxOutputTokens,
    creditsPerCny,
    ...(handle
      ? {
          preparedMedia: handle,
          textBytes: budget.textBytes,
          imageCount: budget.imageCount,
          imageInputTokenUpperBound: budget.imageInputTokenUpperBound,
          imageManifestHash: hash(budget.images),
        }
      : {}),
  });
  return { ...priced(value), createdAtMs: nowMs };
}

export function validateEcommerceTextPriceSnapshot(snapshot) {
  if (
    !object(snapshot) ||
    !isEcommerceProxyTextRoute(snapshot) ||
    snapshot.creditsPerCny !== 1000 ||
    !integer(snapshot.createdAtMs) ||
    !HASH.test(snapshot.requestHash || "") ||
    !integer(snapshot.requestBytes, 48 * 1024 * 1024) ||
    !integer(snapshot.maxInputTokens, 1_000_000) ||
    !integer(snapshot.maxOutputTokens, 32768) ||
    snapshot.maxOutputTokens < 1
  )
    fail("已保存的文字零售价快照无效");
  const rates = validateEcommerceTextRates(snapshot.authoritativeRates, snapshot.modelId);
  const media = snapshot.preparedMedia;
  if (media) {
    if (
      !object(media) ||
      Object.keys(media).length !== 3 ||
      !UUID.test(media.id || "") ||
      media.requestHash !== snapshot.requestHash ||
      !HASH.test(media.bindingFingerprint || "") ||
      !integer(snapshot.textBytes, 1_000_000) ||
      !integer(snapshot.imageCount, 600) ||
      snapshot.imageInputTokenUpperBound !== snapshot.imageCount * 1024 ||
      snapshot.maxInputTokens !== snapshot.textBytes + 4096 + snapshot.imageInputTokenUpperBound ||
      !HASH.test(snapshot.imageManifestHash || "")
    )
      fail("已保存的素材分析零售价预算无效");
  } else if (
    snapshot.maxInputTokens !== snapshot.requestBytes + 4096 ||
    snapshot.inputMode !== undefined
  )
    fail("已保存的文字零售价预算无效");
  const expected = priced(identity({ ...snapshot, authoritativeRates: rates }));
  for (const [key, value] of Object.entries(expected))
    if (JSON.stringify(snapshot[key]) !== JSON.stringify(value))
      fail("已保存的文字零售价指纹或金额不一致");
  return structuredClone({ ...expected, createdAtMs: snapshot.createdAtMs });
}

export function publicEcommerceTextPricing(snapshot) {
  const value = validateEcommerceTextPriceSnapshot(snapshot);
  return {
    kind: "text",
    currency: "CNY",
    priceType: "retail",
    source: "ecommerce-api",
    revision: value.revision,
    policyVersion: ECOMMERCE_TEXT_POLICY,
    billingMode: "token_metered",
    modelId: value.modelId,
    estimated: true,
    creditsPerCny: value.creditsPerCny,
    credits: value.estimatedCreditUnits / 100,
    reservedCredits: value.reservedCreditUnits / 100,
    totalRmb: value.totalRmb,
    reservedRmb: value.reservedRmb,
    maxInputTokens: value.maxInputTokens,
    maxOutputTokens: value.maxOutputTokens,
    ratesPerMillionTokens: value.ratesPerMillionTokens,
    precision: value.precision,
    reservationBasis: value.reservationBasis,
    ...(value.inputMode
      ? {
          inputMode: value.inputMode,
          imageCount: value.imageCount,
          imageInputTokenUpperBound: value.imageInputTokenUpperBound,
        }
      : {}),
  };
}

export function settleEcommerceTextPrice(snapshot, evidence) {
  let value;
  try {
    value = validateEcommerceTextPriceSnapshot(snapshot);
  } catch {
    return undefined;
  }
  const usage = evidence?.usage;
  if (
    !object(evidence) ||
    evidence.usageConflicted === true ||
    evidence.requestedModel !== value.modelId ||
    evidence.modelId !== value.modelId ||
    evidence.requestHash !== value.requestHash ||
    !integer(evidence.startedAtMs) ||
    evidence.startedAtMs < value.createdAtMs ||
    !integer(evidence.finishedAtMs) ||
    evidence.finishedAtMs < evidence.startedAtMs ||
    !object(usage) ||
    !integer(usage.prompt_tokens, value.maxInputTokens) ||
    !integer(usage.completion_tokens, value.maxOutputTokens) ||
    usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens
  )
    return undefined;
  const detailed = usage.prompt_tokens_details?.cached_tokens;
  const hit =
    usage.prompt_cache_hit_tokens ??
    detailed ??
    (usage.prompt_cache_miss_tokens !== undefined
      ? usage.prompt_tokens - usage.prompt_cache_miss_tokens
      : 0);
  if (
    !integer(hit, usage.prompt_tokens) ||
    (detailed !== undefined && detailed !== hit) ||
    (usage.prompt_cache_miss_tokens !== undefined &&
      usage.prompt_cache_miss_tokens !== usage.prompt_tokens - hit)
  )
    return undefined;
  const miss = usage.prompt_tokens - hit;
  let units;
  try {
    units = creditUnits(
      tokenPicos(miss, value.ratesPerMillionTokens.cacheMiss) +
        tokenPicos(hit, value.ratesPerMillionTokens.cacheHit) +
        tokenPicos(usage.completion_tokens, value.ratesPerMillionTokens.output),
      value.creditsPerCny,
    );
  } catch {
    return undefined;
  }
  if (units > value.reservedCreditUnits) return undefined;
  return {
    units,
    pricing: {
      ...publicEcommerceTextPricing(value),
      credits: units / 100,
      totalRmb: units / (value.creditsPerCny * 100),
      estimated: false,
      actualUsage: {
        prompt_tokens: usage.prompt_tokens,
        prompt_cache_hit_tokens: hit,
        prompt_cache_miss_tokens: miss,
        completion_tokens: usage.completion_tokens,
        total_tokens: usage.total_tokens,
      },
      cacheSettlementBasis:
        detailed !== undefined ||
        usage.prompt_cache_hit_tokens !== undefined ||
        usage.prompt_cache_miss_tokens !== undefined
          ? "reported_cache_usage"
          : "standard_input_rate",
    },
  };
}
