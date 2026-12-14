import assert from 'node:assert/strict'
import test from 'node:test'

import { createMediaAvailabilityBridge } from './media-availability-bridge.mjs'
import { createModelAvailability } from './model-availability.mjs'
import { createModelCatalog } from './provider-catalog.mjs'

const KEY = 'inventory-service-test-secret-32-characters'
const ADDRESS = new URL('http://127.0.0.1/api/internal/media-availability')
const WALLET = {
  enabled: true,
  baseUrl: 'http://127.0.0.1:4181/wallet',
  key: KEY,
}
const NOW = Date.parse('2026-12-10T06:30:00.000Z')
const route = (model) => ({
  protocol: 'happywan-videos',
  model,
  baseUrl: 'https://provider.invalid/api/v1',
  apiKey: 'supplier-secret-not-for-response',
})

function fixture({
  config = {},
  modelIds = [],
  fetchImpl,
  mode = 'live',
  wallet = WALLET,
} = {}) {
  const reads = []
  const availability = createModelAvailability({
    wallet,
    fetchImpl: async (url, init) => {
      reads.push({ url: String(url), init })
      if (fetchImpl) return fetchImpl(url, init)
      return {
        ok: true,
        json: async () => ({
          schema: 1,
          source: 'ecommerce-api',
          models: modelIds,
        }),
      }
    },
  })
  const modelCatalog = createModelCatalog({
    provider: { info: () => ({ mode, imageProvider: 'toapis' }) },
    config: { ...config, modelAvailability: availability },
  })
  const bridge = createMediaAvailabilityBridge({
    modelCatalog,
    availability,
    wallet,
    now: () => NOW,
  })
  async function request({
    method = 'GET',
    headers = {},
    socket = {},
    url = ADDRESS,
  } = {}) {
    const response = {
      writeHead(status, values) {
        this.status = status
        this.headers = values
      },
      end(bytes) {
        this.body = JSON.parse(bytes)
      },
    }
    const handled = await bridge.handle(
      {
        method,
        headers: { authorization: `Bearer ${KEY}`, ...headers },
        socket: { remoteAddress: '127.0.0.1', ...socket },
      },
      response,
      url
    )
    return { handled, ...response }
  }
  return { request, reads }
}

test('runtime native inventory contains exactly the three callable models and nine resolutions', async () => {
  const app = fixture({
    config: {
      imageKey: 'private-image-key',
      modelRoutes: {
        happywan: route('happywan'),
        'happywan-prime': route('happywan-prime'),
      },
    },
    modelIds: [
      'yunshu-internal-gpt-image-2',
      'happywan',
      'happywan-prime',
      'lc-image-2.5-pro',
      'wan-3.0',
    ],
  })
  const response = await app.request()
  assert.equal(response.handled, true)
  assert.equal(response.status, 200)
  assert.equal(response.headers['Cache-Control'], 'no-store')
  assert.deepEqual(response.body, {
    schema: 1,
    source: 'yunshu-workbench',
    asOf: '2026-12-10T06:30:00.000Z',
    models: [
      {
        kind: 'image',
        modelId: 'toapis-image',
        resolutions: ['1k', '2k', '4k'],
        offers: [],
      },
      {
        kind: 'video',
        modelId: 'happywan',
        resolutions: ['1080p', '480p', '720p'],
        offers: [],
      },
      {
        kind: 'video',
        modelId: 'happywan-prime',
        resolutions: ['1080p', '480p', '720p'],
        offers: [],
      },
    ],
  })
  assert.equal(app.reads.length, 1)
  assert.equal(app.reads[0].url, 'http://127.0.0.1:4181/wallet/models')
  assert.equal(app.reads[0].init.headers.Authorization, `Bearer ${KEY}`)
  assert.doesNotMatch(
    JSON.stringify(response.body),
    /secret|private|https?:|price|retailCny|apiKey|baseUrl/
  )
})

test('missing credentials, disabled channels, mock mode and unconnected YCAPI remain absent', async () => {
  for (const [config, mode] of [
    [{ ycapi: { retailOnly: true } }, 'live'],
    [
      {
        imageKey: 'key',
        ycapi: { enabled: false, apiKey: 'key', retailOnly: true },
      },
      'mock',
    ],
  ]) {
    const app = fixture({
      config,
      mode,
      modelIds: ['yunshu-internal-gpt-image-2', 'doubao-seedream-5-0-pro'],
    })
    assert.deepEqual((await app.request()).body.models, [])
  }
  const disabledChannel = fixture({
    config: { imageKey: 'key', modelRoutes: { happywan: route('happywan') } },
  })
  assert.deepEqual((await disabledChannel.request()).body.models, [])
})

test('YCAPI projects only callable retail specs with the exact submission offer identity', async () => {
  const app = fixture({
    config: {
      ycapi: {
        apiKey: 'private-ycapi-key',
        baseUrl: 'https://supplier.invalid',
        retailOnly: true,
      },
    },
    modelIds: ['doubao-seedream-5-0-pro'],
  })
  const response = await app.request()
  assert.deepEqual(response.body.models, [
    {
      kind: 'image',
      modelId: 'ycapi-doubao-seedream-5-0-pro',
      resolutions: ['1k', '2k'],
      offers: [
        { offerId: 'q0105', specId: '2b5e714abc9ffe6b', resolution: '2k' },
        { offerId: 'q0104', specId: '54646ea3fa521240', resolution: '1k' },
      ],
    },
  ])
  assert.doesNotMatch(
    JSON.stringify(response.body),
    /private|supplier|price|retailCny|params|paramSchema|laneId/
  )
})

test('size-only retail specs do not invent a resolution absent from the authoritative book', async () => {
  const app = fixture({
    config: { ycapi: { apiKey: 'private-ycapi-key', retailOnly: true } },
    modelIds: ['gemini-3-pro-image'],
  })
  const { body } = await app.request()
  assert.equal(body.models.length, 1)
  const model = body.models[0]
  assert.equal(model.modelId, 'ycapi-gemini-3-pro-image')
  assert.ok(
    model.resolutions.includes('1k'),
    'catalog capabilities still describe supported image sizes'
  )
  const sizeOnly = model.offers.find(
    (offer) => offer.specId === 'ed67fe2877e5345e'
  )
  assert.ok(sizeOnly, 'the size=1K specification remains callable')
  assert.deepEqual(sizeOnly, { offerId: 'q0122', specId: 'ed67fe2877e5345e' })
  assert.equal(Object.hasOwn(sizeOnly, 'resolution'), false)
  assert.ok(model.offers.every((offer) => !Object.hasOwn(offer, 'resolution')))
})

test('inventory refreshes every request and never retains stale enabled channels', async () => {
  let allowed = ['yunshu-internal-gpt-image-2']
  let failing = false
  const app = fixture({
    config: { imageKey: 'key' },
    fetchImpl: async () => {
      if (failing) throw new Error('private upstream URL must not escape')
      return {
        ok: true,
        json: async () => ({
          schema: 1,
          source: 'ecommerce-api',
          models: allowed,
        }),
      }
    },
  })
  assert.equal((await app.request()).body.models.length, 1)
  allowed = []
  assert.deepEqual((await app.request()).body.models, [])
  failing = true
  await assert.rejects(
    app.request(),
    (error) =>
      error.status === 503 &&
      error.code === 'MEDIA_AVAILABILITY_UNAVAILABLE' &&
      !error.message.includes('private')
  )
  assert.equal(app.reads.length, 3)
})

test('service auth rejects browser origins and plaintext remote requests before catalog reads', async () => {
  const app = fixture()
  for (const input of [
    { headers: { origin: 'http://127.0.0.1' } },
    { headers: { origin: '' } },
    {
      socket: { remoteAddress: '192.0.2.1' },
      headers: { 'x-forwarded-proto': 'https' },
    },
  ]) {
    await assert.rejects(app.request(input), (error) => error.status === 403)
  }
  for (const authorization of [
    '',
    'Bearer incorrect',
    `bearer ${KEY}`,
    `Bearer ${KEY} extra`,
  ]) {
    await assert.rejects(
      app.request({ headers: { authorization } }),
      (error) => error.status === 401
    )
  }
  assert.equal(app.reads.length, 0)
  assert.equal(
    (
      await app.request({
        socket: { remoteAddress: '192.0.2.1', encrypted: true },
      })
    ).status,
    200
  )
  assert.equal(
    (await app.request({ socket: { remoteAddress: '::ffff:127.0.0.1' } }))
      .status,
    200
  )
  assert.equal(
    (await app.request({ socket: { remoteAddress: '::1' } })).status,
    200
  )
})

test('disabled wallet hides the route, unrelated routes pass through, and methods and queries are bounded', async () => {
  const app = fixture()
  assert.equal(
    (await app.request({ url: new URL('http://127.0.0.1/api/models') }))
      .handled,
    false
  )
  await assert.rejects(
    fixture({ wallet: { enabled: false } }).request(),
    (error) => error.status === 404
  )
  await assert.rejects(
    app.request({ method: 'POST' }),
    (error) => error.status === 405
  )
  await assert.rejects(
    app.request({ url: new URL(`${ADDRESS}?all=1`) }),
    (error) => error.status === 400
  )
  assert.equal(app.reads.length, 0)
})
