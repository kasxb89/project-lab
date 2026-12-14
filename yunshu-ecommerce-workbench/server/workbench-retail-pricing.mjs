import { createHash } from 'node:crypto'

import { HttpError } from './validation.mjs'

const MAX_QUOTA = 2147483647
export const MAX_SPEECH_CHARACTERS = 128 * 600 * 2
export const isRetailSpeech = (task) => task?.tool === 'speech' && task.model?.id === 'qwen3-tts-flash' && task.model?.protocol === 'qwen-tts'
export const isRetailCharacterReplacement = task => task?.tool === 'clone' && task.settings?.characterReplacement === true && task.model?.protocol === 'happywan-videos'
const inputVideoFactor = modelId => modelId === 'happywan' ? 1 : modelId === 'happywan-prime' ? 0.6 : undefined
const videoQuantity = (seconds, inputSeconds, factor) => inputSeconds ? Number((seconds + inputSeconds * factor).toFixed(9)) : seconds
const MEDIA_TOOLS = new Set([
  'image',
  'image-set',
  'video',
  'clone',
  'workbench-generation',
])
const object = (value) =>
  value && typeof value === 'object' && !Array.isArray(value)
const invalid = () => {
  throw new HttpError(
    503,
    '后台售价或任务计量尚未核实，不能提交生成，请重新报价',
    'SALE_PRICE_UNAVAILABLE'
  )
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (!object(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, canonical(item)])
  )
}
const hash = (value) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex')
const text = (value, maximum = 300) =>
  typeof value === 'string' &&
  value.trim() === value &&
  value.length > 0 &&
  value.length <= maximum

export const needsSaleQuote = (task) =>
  (MEDIA_TOOLS.has(task?.tool) || isRetailSpeech(task)) && task.mode !== 'mock' && task.mode !== 'local'

/** Signed service receipts and internal usage facts never enter browser DTOs. */
export function publicRetailTask(task) {
  const result = { ...task }
  delete result.saleSnapshot
  delete result.saleInputs
  delete result.characterReplacement
  if (result.metadata) {
    result.metadata = { ...result.metadata }
    delete result.metadata.saleUsage
    if (task.tool === 'speech') for (const key of ['speechUsage','speechPending','snapshot']) delete result.metadata[key]
  }
  return result
}

/** Exact positive-decimal multiplication; round each billed line up once. */
export function quotaForQuantity(unitQuota, quantity) {
  if (
    !Number.isSafeInteger(unitQuota) ||
    unitQuota <= 0 ||
    unitQuota > MAX_QUOTA ||
    !Number.isFinite(quantity) ||
    quantity < 0 ||
    quantity > MAX_SPEECH_CHARACTERS
  ) {
    invalid()
  }
  const [coefficient, exponent = '0'] = String(quantity)
    .toLowerCase()
    .split('e')
  const places = (coefficient.split('.')[1]?.length || 0) - Number(exponent)
  let numerator = BigInt(coefficient.replace('.', '')) * BigInt(unitQuota)
  const denominator = places > 0 ? 10n ** BigInt(places) : 1n
  if (places < 0) numerator *= 10n ** BigInt(-places)
  const result = (numerator + denominator - 1n) / denominator
  if (result > BigInt(MAX_QUOTA)) invalid()
  return Number(result)
}

function normalizedLine(value, index) {
  if (
    !object(value) ||
    !['image', 'video', 'audio'].includes(value.kind) ||
    !text(value.modelId) ||
    !Number.isInteger(value.count) ||
    value.count < 1 ||
    value.count > 128 ||
    !Number.isFinite(value.seconds) ||
    value.seconds < 0 ||
    value.seconds > 3600 ||
    (value.kind === 'image' && value.seconds !== 0) ||
    (value.kind === 'video' && value.seconds <= 0) ||
    (value.kind !== 'audio' && (value.characters || 0) !== 0) ||
    (value.kind === 'audio' && (value.modelId !== 'qwen3-tts-flash' || value.count !== 1 || value.seconds !== 0 || !Number.isSafeInteger(value.characters) || value.characters < 1 || value.characters > MAX_SPEECH_CHARACTERS || value.resolution || value.specId || value.offerId))
  ) {
    invalid()
  }
  const line = {
    id: value.id || String(index),
    kind: value.kind,
    modelId: value.modelId,
    count: value.count,
    seconds: value.seconds,
  }
  if (value.videoMode !== undefined || value.inputSeconds !== undefined) {
    if (value.videoMode !== 'character-replacement' || value.kind !== 'video' || value.count !== 1 || inputVideoFactor(value.modelId) === undefined || !Number.isFinite(value.inputSeconds) || value.inputSeconds < 2 || value.inputSeconds > 45 || value.seconds < 2 || value.seconds > 45 || Math.abs(value.seconds - value.inputSeconds) > 1e-9) invalid()
    line.videoMode = value.videoMode
    line.inputSeconds = value.inputSeconds
  }
  if (value.kind === 'audio') line.characters = value.characters
  if (!text(line.id, 100)) invalid()
  for (const key of ['resolution', 'specId', 'offerId']) {
    if (value[key] !== undefined && value[key] !== '') {
      if (!text(value[key], key === 'resolution' ? 30 : 300)) invalid()
      line[key] = value[key]
    }
  }
  return line
}

/** Input comes only from an already validated task or server-owned stage plan. */
export function saleQuoteRequest(task) {
  if (!needsSaleQuote(task)) invalid()
  if (task.settings?.characterReplacement === true) {
    const replacement = task.characterReplacement
    if (!isRetailCharacterReplacement(task) || !object(replacement) || replacement.version !== 1 || !text(replacement.sourceVideoId) || !text(replacement.personImageId) || !/^[a-f0-9]{64}$/.test(replacement.sourceSha256 || '') || !task.assetIds?.includes(replacement.sourceVideoId) || !task.assetIds?.includes(replacement.personImageId) || replacement.sourceVideoId === replacement.personImageId || replacement.sourceDuration !== replacement.inputVideoDuration || replacement.sourceDuration !== task.settings.duration) invalid()
  }
  let inputs
  if (isRetailSpeech(task)) {
    inputs = [{id:'0',kind:'audio',modelId:task.model.id,count:1,seconds:0,characters:task.metadata?.characterCount}]
  } else if (task.tool === 'workbench-generation') {
    inputs = task.saleInputs
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 128) {
      invalid()
    }
  } else {
    const image = task.tool === 'image' || task.tool === 'image-set'
    const provider = task.providerCost
    const ycapi = task.model?.protocol === 'ycapi'
    if (
      ycapi &&
      (!object(provider) ||
        !Number.isInteger(provider.outputCount) ||
        !text(provider.parameterFingerprint, 64))
    ) {
      invalid()
    }
    let count = 1
    if (ycapi) count = provider.outputCount
    else if (task.tool === 'image-set' && task.moduleIndex === undefined) {
      count = task.modules?.reduce((sum, module) => sum + module.count, 0)
    }
    let seconds = 0
    if (!image) {
      seconds = ycapi ? provider.totalOutputSeconds : task.settings?.duration
    }
    inputs = [
      {
        id: '0',
        kind: image ? 'image' : 'video',
        modelId: task.settings?.modelId || task.model?.id,
        count,
        seconds,
        ...(isRetailCharacterReplacement(task) ? {videoMode:'character-replacement',inputSeconds:task.characterReplacement?.inputVideoDuration} : {}),
        resolution: image
          ? task.settings?.imageResolution || task.settings?.resolution
          : task.settings?.resolution,
        ...(provider?.retailOfferId
          ? {
              offerId: provider.retailOfferId,
              specId: task.settings?.providerParams?.retail_spec,
            }
          : {}),
      },
    ]
  }
  const lines = inputs.map(normalizedLine)
  if (new Set(lines.map((line) => line.id)).size !== lines.length) invalid()
  const requestHash = hash({
    schema: 1,
    tool: task.tool,
    lines,
    settings: task.settings || {},
    assetIds: task.assetIds || [],
    regionEdit: task.regionEdit,
    ...(isRetailCharacterReplacement(task) ? {characterReplacement:task.characterReplacement,prompt:task.prompt} : {}),
    ...(isRetailSpeech(task) ? {speech:{prompt:task.prompt,metadata:Object.fromEntries(Object.entries(task.metadata || {}).filter(([key])=>!['speechUsage','speechPending'].includes(key)))}} : {}),
  })
  return { requestHash, lines }
}

export function validateSaleQuote(value, request) {
  if (
    !object(value) ||
    value.schema !== 1 ||
    value.source !== 'ecommerce-api' ||
    value.quotaUnitsPerCny !== 100000 ||
    !text(value.revision, 200) ||
    value.requestHash !== request.requestHash ||
    !Number.isSafeInteger(value.expiresAt) ||
    value.expiresAt <= Date.now() ||
    !text(value.signature, 300) ||
    !Number.isSafeInteger(value.units) ||
    value.units <= 0 ||
    value.units > MAX_QUOTA ||
    !Array.isArray(value.lines) ||
    value.lines.length !== request.lines.length
  ) {
    invalid()
  }
  let total = 0
  for (const expected of request.lines) {
    const line = value.lines.find((item) => item.id === expected.id)
    if (
      !object(line) ||
      !text(line.entryId, 300) ||
      !['image', 'second', 'task', 'character'].includes(line.unit) ||
      (expected.kind === 'audio' ? line.unit !== 'character' : line.unit === 'character') ||
      (expected.kind === 'image' && line.unit === 'second') ||
      (expected.kind === 'video' && line.unit === 'image')
    ) {
      invalid()
    }
    for (const key of [
      'id',
      'kind',
      'modelId',
      'resolution',
      'specId',
      'offerId',
      'count',
      'seconds',
      'characters',
      'videoMode',
      'inputSeconds',
    ]) {
      if (
        (line[key] ?? (['seconds','characters','inputSeconds'].includes(key) ? 0 : '')) !==
        (expected[key] ?? (['seconds','characters','inputSeconds'].includes(key) ? 0 : ''))
      ) {
        invalid()
      }
    }
    const editing = expected.videoMode === 'character-replacement', factor = editing ? inputVideoFactor(expected.modelId) : 0
    if (editing ? line.unit !== 'second' || line.inputFactor !== factor : line.inputFactor !== undefined && line.inputFactor !== 0) invalid()
    const quantity = line.unit === 'character' ? expected.characters : line.unit === 'second' ? videoQuantity(expected.seconds, expected.inputSeconds || 0, factor) : expected.count
    if (
      line.quantity !== quantity ||
      line.units !== quotaForQuantity(line.unitQuota, quantity)
    ) {
      invalid()
    }
    total += line.units
  }
  if (
    total !== value.units ||
    new Set(value.lines.map((line) => line.id)).size !== value.lines.length
  ) {
    invalid()
  }
  return structuredClone(value)
}

export function stableSaleFingerprint(quote) {
  return hash({
    revision: quote.revision,
    requestHash: quote.requestHash,
    units: quote.units,
    lines: quote.lines,
  })
}

/** Only adapter-persisted, complete provider usage may release a speech hold. */
export function speechActualCharacters(task, ceiling) {
  const usage = task?.metadata?.speechUsage
  if (task?.metadata?.speechPending !== false || !object(usage) || !Number.isSafeInteger(usage.characters) || usage.characters <= 0 || usage.characters > ceiling || !Array.isArray(usage.requests) || !usage.requests.length || usage.requests.length > 128) return undefined
  const seen = new Set()
  let sum = 0
  for (const receipt of usage.requests) {
    if (!object(receipt) || receipt.provider !== 'qwen-tts' || receipt.model !== 'qwen3-tts-flash' || !Number.isSafeInteger(receipt.characters) || receipt.characters < 1 || receipt.characters > 1200) return undefined
    if (receipt.requestId !== undefined) {
      if (!text(receipt.requestId, 300) || seen.has(receipt.requestId)) return undefined
      seen.add(receipt.requestId)
    }
    sum += receipt.characters
  }
  return sum === usage.characters ? sum : undefined
}

/** Actual facts must be provider/probe verified before reaching this function. */
export function settleSaleQuote(quote, actualLines) {
  if (
    !object(quote) ||
    !Array.isArray(quote.lines) ||
    !Array.isArray(actualLines) ||
    actualLines.length !== quote.lines.length ||
    new Set(actualLines.map((line) => line.id)).size !== actualLines.length
  ) {
    invalid()
  }
  let units = 0
  for (const line of quote.lines) {
    const actual = actualLines.find((item) => item.id === line.id)
    if (
      !actual ||
      !Number.isInteger(actual.count) ||
      actual.count < 0 ||
      actual.count > line.count ||
      !Number.isFinite(actual.seconds) ||
      actual.seconds < 0 ||
      actual.seconds > line.seconds + 1e-6 ||
      (line.kind === 'image' && actual.seconds !== 0) ||
      (actual.count === 0 && actual.seconds !== 0) ||
      (line.kind === 'video' && actual.count > 0 && actual.seconds <= 0) ||
      (!Number.isFinite(actual.inputSeconds ?? 0) || (actual.inputSeconds || 0) < 0 || (actual.inputSeconds || 0) > (line.inputSeconds || 0) + 1e-9) ||
      (line.videoMode !== 'character-replacement' && (actual.inputSeconds || 0) !== 0) ||
      (line.videoMode === 'character-replacement' && (actual.count === 0 ? (actual.inputSeconds || 0) !== 0 : !(actual.inputSeconds > 0))) ||
      (line.kind !== 'audio' && (actual.characters || 0) !== 0) ||
      (line.kind === 'audio' && (!Number.isSafeInteger(actual.characters) || actual.characters < 0 || actual.characters > line.characters || actual.seconds !== 0 || (actual.count === 0 ? actual.characters !== 0 : actual.characters <= 0)))
    ) {
      invalid()
    }
    const editing = line.videoMode === 'character-replacement', factor = editing ? inputVideoFactor(line.modelId) : 0
    if (editing && (line.unit !== 'second' || factor === undefined || line.inputFactor !== factor)) invalid()
    units += quotaForQuantity(
      line.unitQuota,
      line.unit === 'character' ? actual.characters : line.unit === 'second'
        ? videoQuantity(Math.min(actual.seconds, line.seconds), Math.min(actual.inputSeconds || 0,line.inputSeconds || 0), factor)
        : actual.count
    )
  }
  if (units > quote.units) invalid()
  return units
}

export function publicSalePricing(quote, { actualUnits, actualLines } = {}) {
  const lines = actualLines || quote.lines
  const outputCount = lines.reduce((sum, line) => sum + line.count, 0)
  const allVideo = quote.lines.every((line) => line.kind === 'video')
  const allImage = quote.lines.every((line) => line.kind === 'image')
  const allAudio = quote.lines.every((line) => line.kind === 'audio')
  let kind
  if (allVideo) kind = 'video'
  else if (allImage) kind = 'image'
  else if (allAudio) kind = 'audio'
  const seconds = lines.reduce((sum, line) => sum + line.seconds, 0)
  const inputSeconds = lines.reduce((sum, line) => sum + (line.inputSeconds || 0), 0)
  return {
    ...(kind ? { kind } : {}),
    currency: 'CNY',
    priceType: 'retail',
    source: 'ecommerce-api',
    revision: quote.revision,
    totalRmb: (actualUnits ?? quote.units) / 100000,
    reservedRmb: quote.units / 100000,
    estimated: actualUnits === undefined,
    outputCount,
    ...(allVideo && outputCount
      ? {
          outputDurationSeconds: seconds / outputCount,
          totalOutputSeconds: seconds,
        }
      : {}),
    policyVersion: `ecommerce-sale-v1:${quote.revision}`,
    ...(inputSeconds > 0 ? {totalInputSeconds:inputSeconds,inputDurationSeconds:inputSeconds/outputCount} : {}),
    lines: quote.lines.map((line) => {
      const actual = lines.find((item) => item.id === line.id)
      const editing = line.videoMode === 'character-replacement', factor = editing ? inputVideoFactor(line.modelId) : 0
      const quantity = line.unit === 'character' ? (actual.characters || 0) : line.unit === 'second' ? videoQuantity(actual.seconds, actual.inputSeconds || 0, factor) : actual.count
      return {
        id: line.id,
        kind: line.kind,
        modelId: line.modelId,
        unit: line.unit,
        quantity,
        ...(editing ? {videoMode:line.videoMode,outputSeconds:actual.seconds,inputSeconds:actual.inputSeconds,inputVideoFactor:factor} : {}),
        unitPriceCny: line.unitQuota / 100000,
        totalCny: quotaForQuantity(line.unitQuota, quantity) / 100000,
      }
    }),
  }
}
