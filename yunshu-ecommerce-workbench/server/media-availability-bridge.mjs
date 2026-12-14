import { createHash, timingSafeEqual } from 'node:crypto'

import { retailMediaPrice } from './retail-policy.mjs'
import { HttpError } from './validation.mjs'

const PATH = '/api/internal/media-availability'
const digest = (value) => createHash('sha256').update(value).digest()
const identifier = (value) =>
  typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value)
const resolution = (value) =>
  typeof value === 'string' &&
  /^(?:\d+(?:\.\d+)?k|\d+p|\d{2,5}x\d{2,5})$/i.test(value)
const unavailable = () =>
  new HttpError(503, '创作模型状态暂时不可用', 'MEDIA_AVAILABILITY_UNAVAILABLE')

function projectCatalog(catalog) {
  const models = []
  for (const [group, kind] of [
    ['images', 'image'],
    ['videos', 'video'],
    ['audios', 'audio'],
  ]) {
    for (const model of catalog[group] || []) {
      if (
        model.configured !== true ||
        model.executionMode !== 'live' ||
        model.configurationStatus !== 'ready'
      ) {
        continue
      }
      if (model.kind !== kind || !identifier(model.id)) throw unavailable()
      // Only the character-metered, implemented preset adapter has a retail row.
      if (kind === 'audio' && (model.id !== 'qwen3-tts-flash' || model.protocol !== 'qwen-tts')) continue
      const resolutions = [
        ...new Set(
          (model.capabilities?.resolutions || [])
            .filter(resolution)
            .map((value) => value.toLowerCase())
        ),
      ].sort()
      const offers = []
      // A catalog's retail spec must also resolve through the submission policy.
      // Static price-book rows alone are never evidence of an available adapter.
      for (const offer of model.retailOffers || []) {
        if (!/^[a-f0-9]{16}$/.test(offer.id)) throw unavailable()
        const row = retailMediaPrice(model.id, {
          providerParams: { retail_spec: offer.id },
        })
        if (row.category !== kind || !identifier(row.quoteId)) {
          throw unavailable()
        }
        // Match the authoritative book field exactly. Image size is already
        // bound by specId and must not invent a separate resolution selector.
        const candidate = offer.params?.resolution
        const specResolution = resolution(candidate)
          ? candidate.toLowerCase()
          : undefined
        if (specResolution && !resolutions.includes(specResolution)) {
          throw unavailable()
        }
        offers.push({
          offerId: row.quoteId,
          specId: offer.id,
          ...(specResolution ? { resolution: specResolution } : {}),
        })
      }
      offers.sort((a, b) => a.specId.localeCompare(b.specId))
      models.push({ kind, modelId: model.id, resolutions, offers })
    }
  }
  return models.sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.modelId.localeCompare(b.modelId)
  )
}

/** Server-only inventory. Shares the exact catalog instance used by /api/models. */
export function createMediaAvailabilityBridge({
  modelCatalog,
  availability,
  wallet,
  now = Date.now,
} = {}) {
  const enabled =
    wallet?.enabled === true &&
    typeof wallet.key === 'string' &&
    wallet.key.length >= 32
  const expected = enabled ? digest(wallet.key) : undefined
  return {
    async handle(request, response, url) {
      if (url.pathname !== PATH) return false
      if (!enabled) throw new HttpError(404, '资源不存在', 'NOT_FOUND')
      const remote = request.socket?.remoteAddress?.replace(/^::ffff:/, '')
      const loopback = remote === '::1' || remote === '127.0.0.1'
      if (
        request.headers.origin !== undefined ||
        (!request.socket?.encrypted && !loopback)
      ) {
        throw new HttpError(403, '此接口仅供受信服务使用', 'SERVICE_FORBIDDEN')
      }
      const bearer = /^Bearer ([^\s]{1,4096})$/.exec(
        request.headers.authorization || ''
      )
      if (!bearer || !timingSafeEqual(expected, digest(bearer[1]))) {
        throw new HttpError(401, '服务凭证无效', 'SERVICE_UNAUTHORIZED')
      }
      if (request.method !== 'GET') {
        throw new HttpError(405, '不支持的请求方式', 'METHOD_NOT_ALLOWED')
      }
      if (url.search) {
        throw new HttpError(400, '此接口不接受查询参数', 'INVALID_REQUEST')
      }
      let models
      try {
        if (!availability || !modelCatalog) throw unavailable()
        await availability.refresh({ force: true })
        availability.assertFresh()
        models = projectCatalog(modelCatalog.list())
      } catch {
        // Never turn a failed channel refresh into a static-catalog fallback.
        throw unavailable()
      }
      const bytes = JSON.stringify({
        schema: 1,
        source: 'yunshu-workbench',
        asOf: new Date(now()).toISOString(),
        models,
      })
      response.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(bytes),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      response.end(bytes)
      return true
    },
  }
}
