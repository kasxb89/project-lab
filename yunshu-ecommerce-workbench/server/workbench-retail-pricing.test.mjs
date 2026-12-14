import assert from 'node:assert/strict'
import test from 'node:test'

import { createCommerce } from './commerce.mjs'
import { withContext } from './tenant-context.mjs'
import {
  quotaForQuantity,
  saleQuoteRequest,
  validateSaleQuote,
  stableSaleFingerprint,
  settleSaleQuote,
  publicSalePricing,
  publicRetailTask,
  speechActualCharacters,
} from './workbench-retail-pricing.mjs'

// All records and the external service boundary are synthetic and in memory.
// These tests create no files, database, provider requests or payment requests.
function fixture({ costResolver, prices = [] } = {}) {
  const maps = { records: new Map(), creativeJobs: new Map(), jobs: new Map() }
  const store = {
    maps,
    records: maps.records,
    creativeJobs: maps.creativeJobs,
    jobs: maps.jobs,
    persist: async () => {},
  }
  const state = {
    revision: '1'.repeat(64),
    unitQuota: 20000,
    balance: 10000000,
    quotes: 0,
    holds: 0,
    finishes: 0,
    reservations: new Map(),
    unavailable: false,
    flipAtReserve: false,
  }
  const fetchImpl = async (url, options) => {
    assert.equal(new URL(url).origin, 'https://wallet.example.invalid')
    const action = new URL(url).pathname.split('/').at(-1),
      body = JSON.parse(options.body)
    assert.equal(body.ownerId, 'synthetic-owner')
    if (action === 'summary') {
      return Response.json({
        authority: 'ecommerce-api',
        balanceUnits: state.balance,
      })
    }
    if (action === 'ledger') return Response.json([])
    if (action === 'sale-quote') {
      state.quotes++
      if (state.unavailable) {
        return Response.json(
          { code: 'SALE_PRICE_UNAVAILABLE' },
          { status: 503 }
        )
      }
      const lines = body.lines.map((line) => {
        let unit = 'second'
        if (line.kind === 'image') unit = 'image'
        else if (line.kind === 'audio') unit = 'character'
        else if (line.offerId) unit = 'task'
        const factor = line.videoMode === 'character-replacement' ? line.modelId === 'happywan-prime' ? 0.6 : 1 : 0
        const quantity = unit === 'character' ? line.characters : unit === 'second' ? Number((line.seconds + (line.inputSeconds || 0) * factor).toFixed(9)) : line.count
        return {
          ...line,
          entryId: `entry:${line.modelId}`,
          unit,
          quantity,
          unitQuota: state.unitQuota,
          units: Math.ceil(state.unitQuota * quantity),
          ...(factor ? {inputFactor:factor} : {}),
        }
      })
      return Response.json({
        schema: 1,
        source: 'ecommerce-api',
        revision: state.revision,
        requestHash: body.requestHash,
        expiresAt: Date.now() + 60000,
        quotaUnitsPerCny: 100000,
        units: lines.reduce((sum, line) => sum + line.units, 0),
        lines,
        signature: 'synthetic-service-quote-signature',
      })
    }
    if (action === 'reserve') {
      const previous = state.reservations.get(body.reservationId)
      if (previous) return Response.json(previous)
      const prior = [...state.reservations.values()].filter(
        (value) =>
          value.taskId === body.taskId && value.fingerprint === body.fingerprint
      )
      const paid = prior.reduce(
        (sum, value) => sum + (value.actualUnits || 0),
        0
      )
      if (state.flipAtReserve) {
        state.flipAtReserve = false
        state.revision = '3'.repeat(64)
      }
      if (
        !prior.length &&
        body.saleQuote &&
        body.saleQuote.revision !== state.revision
      ) {
        return Response.json({ code: 'SALE_PRICE_CHANGED' }, { status: 409 })
      }
      if (body.saleQuote) assert.equal(body.units, body.saleQuote.units - paid)
      else {
        assert(
          [
            'chat',
            'prompt',
            'director',
            'image-plan',
            'workbench-analysis',
            'audio',
            'speech',
            'voice-clone',
            'voice-convert',
            'role-registration',
            'quality',
            'erase',
            'editor',
            'frames',
            'extract-audio',
            'face-privacy',
            'action-reference',
          ].includes(JSON.parse(body.quote).tool)
        )
      }
      state.holds++
      state.balance -= body.units
      const value = {
        taskId: body.taskId,
        reservationId: body.reservationId,
        fingerprint: body.fingerprint,
        reservedUnits: body.units,
        actualUnits: 0,
        status: 'reserved',
        ...(body.saleQuote
          ? { saleQuote: structuredClone(body.saleQuote) }
          : {}),
      }
      state.reservations.set(body.reservationId, value)
      return Response.json(value)
    }
    if (action === 'finish') {
      const held = state.reservations.get(body.reservationId)
      assert(held)
      if (['settled', 'refunded'].includes(held.status)) {
        assert.equal(body.actualUnits, held.actualUnits)
        return Response.json(held)
      }
      if (body.status === 'settled' && held.saleQuote) {
        const paid = [...state.reservations.values()]
          .filter(
            (value) =>
              value !== held &&
              value.taskId === held.taskId &&
              value.fingerprint === held.fingerprint
          )
          .reduce((sum, value) => sum + (value.actualUnits || 0), 0)
        assert(Array.isArray(body.actualLines))
        assert.equal(
          Math.max(0, settleSaleQuote(held.saleQuote, body.actualLines) - paid),
          body.actualUnits
        )
      }
      assert(body.actualUnits <= held.reservedUnits)
      if (body.status !== 'review') {
        state.balance += held.reservedUnits - body.actualUnits
        held.actualUnits = body.actualUnits
      }
      held.status = body.status
      state.finishes++
      return Response.json(held)
    }
    if (action === 'reservation') {
      const value = state.reservations.get(body.reservationId)
      return value
        ? Response.json(value)
        : Response.json({ code: 'NOT_FOUND' }, { status: 404 })
    }
    assert.fail(`Unexpected service action ${action}`)
  }
  const commerce = createCommerce({
    store,
    fetchImpl,
    costResolver,
    config: {
      billing: {
        enabled: true,
        prices: [{ tool: 'image', unit: 'task', credits: 999 }, ...prices],
      },
      wallet: {
        enabled: true,
        baseUrl: 'https://wallet.example.invalid/api/yunshu-video/wallet',
        key: 'synthetic-service-key-no-network-2026',
      },
    },
  })
  const own = (work) =>
    withContext({ ownerId: 'synthetic-owner', clientSource: 'web' }, work)
  const task = (tool = 'image') => ({
    id: crypto.randomUUID(),
    tool,
    mode: 'live',
    status: 'queued',
    model: {
      id: tool === 'image' ? 'toapis-image' : 'happywan',
      protocol: tool === 'image' ? 'toapis-images' : 'happywan-videos',
    },
    settings: {
      modelId: tool === 'image' ? 'toapis-image' : 'happywan',
      resolution: '720p',
      duration: 10,
    },
    metadata: {},
    outputs: [],
    createdAt: new Date().toISOString(),
  })
  return { commerce, own, store, state, task }
}

test('sale quota uses exact decimal ceil and preserves a zero actual quantity', () => {
  assert.equal(quotaForQuantity(100000, 1.00001), 100001)
  assert.equal(quotaForQuantity(700, 0.29), 203)
  assert.equal(quotaForQuantity(1, 1e-7), 1)
  assert.equal(quotaForQuantity(700, 0), 0)
  assert.throws(() => quotaForQuantity(1, -1))
  assert.throws(() => quotaForQuantity(2147483647, 2))
})

test('single images and selected image-set slots use server-validated counts', () => {
  const common = {
    mode: 'live',
    model: { id: 'toapis-image' },
    settings: { modelId: 'toapis-image', imageResolution: '2k' },
  }
  assert.equal(saleQuoteRequest({ ...common, tool: 'image' }).lines[0].count, 1)
  const imageSet = {
    ...common,
    tool: 'image-set',
    modules: [{ count: 2 }, { count: 3 }],
  }
  assert.equal(saleQuoteRequest(imageSet).lines[0].count, 5)
  assert.equal(
    saleQuoteRequest({ ...imageSet, moduleIndex: 1, itemIndex: 2 }).lines[0]
      .count,
    1
  )
  assert.throws(() =>
    saleQuoteRequest({ ...imageSet, modules: [{ count: 129 }] })
  )
})

test('new non-media wallet work keeps its existing price path without requesting a media sale quote', async () => {
  const env = fixture({
      prices: [{ tool: 'speech', unit: 'task', credits: 3 }],
    }),
    task = env.task('speech')
  await env.own(async () => {
    const quote = await env.commerce.quoteTask(task)
    assert.equal(quote.credits, 3)
    assert.equal(env.state.quotes, 0)
    await env.commerce.reserveTask(task, {
      collection: 'creativeJobs',
      expectedQuoteFingerprint: quote.fingerprint,
    })
    task.status = 'succeeded'
    const value = await env.commerce.finishTask(task)
    assert.equal(value.actualCredits, 3)
    assert.equal(env.state.quotes, 0)
  })
})

test('DeepSeek wallet quotes and measured token settlement remain on the verified text snapshot', async () => {
  const startedAtMs = Date.parse('2026-10-27T01:15:00Z')
  const requestBody = JSON.stringify({
    model: 'deepseek-flash',
    stream: false,
    max_tokens: 256,
    messages: [{ role: 'user', content: '写一句产品介绍。' }],
  })
  const env = fixture({
    costResolver: () => ({
      kind: 'text',
      modelId: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
      requestBody,
      nowMs: startedAtMs,
    }),
  })
  const task = env.task('chat')
  task.model = { id: 'deepseek-flash', protocol: 'openai-chat-completions' }
  task.textModel = { ...task.model }
  task.settings = {}
  await env.own(async () => {
    const quote = await env.commerce.quoteTask(task)
    assert.equal(quote.pricing.kind, 'text')
    assert.equal(env.state.quotes, 0)
    await env.commerce.reserveTask(task, {
      collection: 'creativeJobs',
      expectedQuoteFingerprint: quote.fingerprint,
    })
    task.metadata.textUsage = {
      requestedModel: 'deepseek-flash',
      modelId: 'deepseek-flash',
      requestHash: task.providerCost.requestHash,
      startedAtMs,
      finishedAtMs: startedAtMs + 1000,
      usage: {
        prompt_tokens: 100,
        prompt_cache_hit_tokens: 20,
        prompt_cache_miss_tokens: 80,
        completion_tokens: 50,
        total_tokens: 150,
      },
    }
    task.status = 'succeeded'
    const value = await env.commerce.finishTask(task)
    assert.equal(value.actualCredits, 0.57)
    assert.equal(env.state.quotes, 0)
  })
})

test('new wallet image quotes always use Go, retain a stable revision fingerprint, and never fall back to env prices', async () => {
  const env = fixture(),
    task = env.task()
  await env.own(async () => {
    const first = await env.commerce.quoteTask(task),
      again = await env.commerce.quoteTask(task)
    assert.equal(first.credits, 200)
    assert.equal(first.pricing.totalRmb, 0.2)
    assert.equal(first.pricing.source, 'ecommerce-api')
    assert.equal(first.fingerprint, again.fingerprint)
    assert.equal(env.state.quotes, 2)
    env.state.unavailable = true
    await assert.rejects(env.commerce.quoteTask(task), {
      code: 'SALE_PRICE_UNAVAILABLE',
    })
    assert.equal(env.state.holds, 0)
  })
})

test('an admin price update invalidates unreserved confirmation and a reserve race creates no hold', async () => {
  const env = fixture(),
    task = env.task()
  await env.own(async () => {
    const old = await env.commerce.quoteTask(task)
    env.state.revision = '2'.repeat(64)
    env.state.unitQuota = 30000
    await assert.rejects(
      env.commerce.reserveTask(task, {
        collection: 'creativeJobs',
        expectedQuoteFingerprint: old.fingerprint,
      }),
      { code: 'CREDIT_QUOTE_CHANGED' }
    )
    assert.equal(env.state.holds, 0)
    const quote = await env.commerce.quoteTask(task)
    env.state.flipAtReserve = true
    await assert.rejects(
      env.commerce.reserveTask(task, {
        collection: 'creativeJobs',
        expectedQuoteFingerprint: quote.fingerprint,
      }),
      { code: 'SALE_PRICE_CHANGED' }
    )
    assert.equal(env.state.holds, 0)
    assert.equal(env.state.balance, 10000000)
    assert(
      [...env.store.records.values()].some(
        (record) => record.data.notAdmitted === true
      )
    )
    const fresh = await env.commerce.quoteTask(task)
    await env.commerce.reserveTask(task, {
      collection: 'creativeJobs',
      expectedQuoteFingerprint: fresh.fingerprint,
    })
    assert.equal(env.state.holds, 1)
  })
})

test('reserved native image prices stay frozen across admin changes and finish is idempotent', async () => {
  const env = fixture(),
    task = env.task()
  await env.own(async () => {
    const quoted = await env.commerce.quoteTask(task)
    await env.commerce.reserveTask(task, {
      collection: 'creativeJobs',
      expectedQuoteFingerprint: quoted.fingerprint,
    })
    const count = env.state.quotes
    env.state.revision = '9'.repeat(64)
    env.state.unitQuota = 99999
    await env.commerce.reserveTask(task, { collection: 'creativeJobs' })
    assert.equal(env.state.holds, 1)
    assert.equal(env.state.quotes, count)
    task.outputs = [{ mime: 'image/png', source: 'generated' }]
    task.status = 'succeeded'
    const finished = await env.commerce.finishTask(task)
    assert.equal(finished.actualCredits, 200)
    assert.equal(finished.pricing.totalRmb, 0.2)
    await env.commerce.finishTask(task)
    assert.equal(env.state.holds, 1)
    assert.equal(env.state.balance, 9980000)
    assert(
      !JSON.stringify(finished).includes('synthetic-service-quote-signature')
    )
  })
})

test('HappyWan settles real fractional output seconds at the original sale price and refunds the difference', async () => {
  const env = fixture(),
    task = env.task('video')
  task.nativeBillingRequired = true
  await env.own(async () => {
    const quoted = await env.commerce.quoteTask(task)
    assert.equal(quoted.pricing.totalRmb, 2)
    await env.commerce.reserveTask(task, {
      collection: 'creativeJobs',
      expectedQuoteFingerprint: quoted.fingerprint,
    })
    task.metadata.nativeBilling = {
      rule: 'actual_output',
      actualDuration: 5.54,
      reservedDuration: 10,
      inputVideoDuration: 0,
      resolution: '720p',
    }
    task.status = 'succeeded'
    env.state.revision = '7'.repeat(64)
    env.state.unitQuota = 50000
    const value = await env.commerce.finishTask(task)
    assert.equal(value.actualCredits, 1108)
    assert.equal(value.pricing.totalRmb, 1.108)
    assert.equal(value.pricing.lines[0].quantity, 5.54)
    assert.equal(env.state.balance, 9889200)
  })
})

test('missing or excessive native output evidence retains the held funds for review', async () => {
  for (const actualDuration of [undefined, 10.01]) {
    const env = fixture(),
      task = env.task('video')
    task.nativeBillingRequired = true
    await env.own(async () => {
      await env.commerce.reserveTask(task, { collection: 'creativeJobs' })
      task.metadata.nativeBilling = {
        rule: 'actual_output',
        actualDuration,
        reservedDuration: 10,
        inputVideoDuration: 0,
        resolution: '720p',
      }
      task.status = 'succeeded'
      const value = await env.commerce.finishTask(task)
      assert.equal(value.status, 'review')
      assert.equal(value.actualCredits, undefined)
      assert.equal(env.state.balance, 9800000)
    })
  }
})

test('continuing a partly settled task retains its original sale revision and only reserves the unpaid remainder', async () => {
  const env = fixture(),
    task = env.task('video')
  task.nativeBillingRequired = true
  await env.own(async () => {
    await env.commerce.reserveTask(task, { collection: 'creativeJobs' })
    task.metadata.nativeBilling = {
      rule: 'actual_output',
      actualDuration: 5,
      reservedDuration: 10,
      inputVideoDuration: 0,
      resolution: '720p',
    }
    task.status = 'succeeded'
    await env.commerce.finishTask(task)
    assert.equal(env.state.balance, 9900000)
    env.state.revision = '9'.repeat(64)
    env.state.unitQuota = 90000
    task.status = 'queued'
    const quote = await env.commerce.quoteTask(task, { remaining: true })
    assert.equal(quote.credits, 1000)
    await env.commerce.reserveTask(task, {
      collection: 'creativeJobs',
      allowReopen: true,
      expectedQuoteFingerprint: quote.fingerprint,
    })
    assert.equal(env.state.holds, 2)
    assert.equal(env.state.balance, 9800000)
    task.metadata.nativeBilling.actualDuration = 8
    task.status = 'succeeded'
    const value = await env.commerce.finishTask(task)
    assert.equal(value.actualCredits, 600)
    assert.equal(value.pricing.totalRmb, 1.6)
    assert.equal(env.state.balance, 9840000)
    await env.commerce.finishTask(task)
    assert.equal(env.state.balance, 9840000)
  })
})

test('a persisted legacy wallet reservation remains usable without fetching a new sale quote', async () => {
  const env = fixture(),
    task = env.task(),
    id = crypto.randomUUID(),
    fingerprint = 'b'.repeat(64)
  const quote = {
    clientSource: 'web',
    enabled: true,
    chargeable: true,
    credits: 2,
    components: [{ unit: 'task', quantity: 1, unitPrice: 2, credits: 2 }],
    tool: 'image',
    modelId: 'toapis-image',
    fingerprint,
  }
  env.store.records.set(id, {
    id,
    type: 'commerce-credit',
    data: {
      taskId: task.id,
      sequence: 1,
      quote,
      reservedUnits: 200,
      status: 'reserved',
      walletAuthority: 'ecommerce-api',
      clientSource: 'web',
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  })
  env.store.creativeJobs.set(task.id, task)
  env.state.balance -= 200
  env.state.reservations.set(id, {
    reservationId: id,
    taskId: task.id,
    fingerprint,
    reservedUnits: 200,
    actualUnits: 0,
    status: 'reserved',
  })
  await env.own(async () => {
    await env.commerce.reserveTask(task, { collection: 'creativeJobs' })
    assert.equal(env.state.quotes, 0)
    task.status = 'succeeded'
    const value = await env.commerce.finishTask(task)
    assert.equal(value.actualCredits, 2)
    assert.equal(env.state.quotes, 0)
    assert.equal(env.state.balance, 9999800)
  })
})

test('YCAPI keeps its procurement plan and old cost snapshot while Go alone prices delivery', async () => {
  const fingerprint = 'a'.repeat(64),
    laneId = 'fixture-model@vendor:default'
  const env = fixture({
    costResolver: async () => ({
      currency: 'CNY',
      priceType: 'procurement',
      costRmb: 0.1,
      reserveCostRmb: 0.1,
      billingMode: 'fixed_amount',
      outputCount: 2,
      laneId,
      parameterFingerprint: fingerprint,
    }),
  })
  const task = env.task('image-set')
  task.model = { id: 'ycapi-fixture-model', protocol: 'ycapi' }
  task.settings = { modelId: task.model.id, resolution: '1k' }
  task.modules = [{ count: 2 }]
  task.ycapiPlan = {
    version: 1,
    kind: 'image',
    upstreamModelId: 'fixture-model',
    laneId,
    parameterFingerprint: fingerprint,
    outputCount: 2,
    entries: [{ laneId }],
  }
  await env.own(async () => {
    const quote = await env.commerce.quoteTask(task),
      procurement = structuredClone(task.providerCost),
      plan = structuredClone(task.ycapiPlan)
    assert.equal(quote.pricing.totalRmb, 0.4)
    assert.notEqual(procurement.totalRmb, quote.pricing.totalRmb)
    await env.commerce.reserveTask(task, {
      collection: 'creativeJobs',
      expectedQuoteFingerprint: quote.fingerprint,
    })
    assert.deepEqual(task.providerCost, procurement)
    assert.deepEqual(task.ycapiPlan, plan)
    task.metadata.ycapi = {
      statusFinal: true,
      outputCount: 2,
      currency: 'CNY',
      actualCostRmb: 0.1,
    }
    task.status = 'succeeded'
    const value = await env.commerce.finishTask(task)
    assert.equal(value.actualCredits, 400)
    assert.equal(value.pricing.totalRmb, 0.4)
    assert.deepEqual(task.providerCost, procurement)
    assert.deepEqual(task.ycapiPlan, plan)
  })
})

test('composite workbench quotes image and video lines separately and charges only verified new stages', async () => {
  const env = fixture(),
    task = env.task('workbench-generation')
  task.saleInputs = [
    {
      id: 'images',
      kind: 'image',
      modelId: 'toapis-image',
      resolution: '2k',
      count: 2,
      seconds: 0,
    },
    {
      id: 'videos',
      kind: 'video',
      modelId: 'configured-native-video',
      resolution: '720p',
      count: 1,
      seconds: 6,
    },
  ]
  await env.own(async () => {
    const quote = await env.commerce.quoteTask(task)
    assert.equal(quote.pricing.kind, undefined)
    assert.equal(quote.pricing.lines.length, 2)
    assert.equal(quote.pricing.totalRmb, 1.6)
    await env.commerce.reserveTask(task, {
      collection: 'creativeJobs',
      expectedQuoteFingerprint: quote.fingerprint,
    })
    task.metadata.saleUsage = {
      requestHash: task.saleSnapshot.requestHash,
      lines: [
        { id: 'images', count: 2, seconds: 0 },
        { id: 'videos', count: 1, seconds: 6 },
      ],
    }
    task.status = 'succeeded'
    const value = await env.commerce.finishTask(task)
    assert.equal(value.pricing.totalRmb, 1.6)
    assert.equal(value.actualCredits, 1600)
  })
})

test('tampered server quote totals and duplicate actual lines cannot become a charge', () => {
  const request = saleQuoteRequest({
    tool: 'image',
    mode: 'live',
    settings: { modelId: 'synthetic-model' },
  })
  const line = {
    ...request.lines[0],
    entryId: 'entry',
    unit: 'image',
    quantity: 1,
    unitQuota: 20000,
    units: 20000,
  }
  const quote = {
    schema: 1,
    source: 'ecommerce-api',
    revision: '1',
    requestHash: request.requestHash,
    expiresAt: Date.now() + 60000,
    quotaUnitsPerCny: 100000,
    units: 20000,
    lines: [line],
    signature: 'synthetic-signature',
  }
  assert.equal(validateSaleQuote(quote, request).units, 20000)
  assert.throws(() => validateSaleQuote({ ...quote, units: 19999 }, request))
  assert.equal(
    stableSaleFingerprint(quote),
    stableSaleFingerprint({
      ...quote,
      expiresAt: quote.expiresAt + 1000,
      signature: 'another-signature',
    })
  )
  assert.throws(() =>
    settleSaleQuote(quote, [
      { id: '0', count: 1, seconds: 0 },
      { id: '0', count: 1, seconds: 0 },
    ])
  )
  const publicPrice = publicSalePricing(quote)
  assert.equal(publicPrice.lines[0].unitPriceCny, 0.2)
  assert(!JSON.stringify(publicPrice).includes('signature'))
})

test('task and event DTO projection excludes signed receipts without mutating persisted task data', () => {
  const task = {
    id: 'task',
    saleSnapshot: { signature: 'private-service-receipt', expiresAt: 123 },
    saleInputs: [{ modelId: 'internal' }],
    metadata: {
      mode: 'live',
      saleUsage: { requestHash: 'internal', lines: [] },
    },
    billing: { pricing: { source: 'ecommerce-api', totalRmb: 1 } },
  }
  const result = publicRetailTask(task)
  assert.equal(result.id, 'task')
  assert.deepEqual(result.metadata, { mode: 'live' })
  assert.deepEqual(result.billing, task.billing)
  assert(!JSON.stringify(result).includes('private-service-receipt'))
  assert(!Object.hasOwn(result, 'saleInputs'))
  assert.equal(task.saleSnapshot.signature, 'private-service-receipt')
  assert(task.metadata.saleUsage)
})


test('Qwen speech freezes the character tariff, binds text and voice, and settles real usage on audio download failure',async()=>{
 const {commerce,own,store,state,task}=fixture({costResolver:()=>{throw new Error('procurement must remain unknown')}});state.unitQuota=8;
 const value=task('speech');Object.assign(value,{prompt:'云枢语音测试。',model:{id:'qwen3-tts-flash',protocol:'qwen-tts'},settings:{modelId:'qwen3-tts-flash',language:'Chinese'},metadata:{operation:'preset',voiceId:'Cherry',characterCount:14}});
 const req=saleQuoteRequest(value);assert.equal(req.lines[0].characters,14);
 assert.notEqual(req.requestHash,saleQuoteRequest({...value,prompt:'不同内容七字。'}).requestHash);
 assert.notEqual(req.requestHash,saleQuoteRequest({...value,metadata:{...value.metadata,voiceId:'Ethan'}}).requestHash);
 const q=await own(()=>commerce.quoteTask(value,{billable:true}));assert.equal(q.credits,1.12);assert.equal(q.pricing.lines[0].quantity,14);assert.equal(q.pricing.kind,'audio');
 store.creativeJobs.set(value.id,value);await own(()=>commerce.reserveTask(value,{billable:true,quoteFingerprint:q.fingerprint}));
 state.unitQuota=800;state.revision='4'.repeat(64);
 value.metadata.speechPending=false;value.metadata.speechUsage={characters:13,requests:[{requestId:'actual-1',provider:'qwen-tts',model:'qwen3-tts-flash',characters:13}]};value.billingSubmission='submitted';value.status='failed';
 const receipt=await own(()=>commerce.finishTask(value,{outcome:'failed'}));assert.equal(receipt.status,'settled');assert.equal(receipt.actualCredits,1.04);assert.equal(receipt.pricing.totalRmb,.00104);assert.equal(receipt.pricing.lines[0].quantity,13);assert.equal(state.balance,10000000-104);
});
test('incomplete, duplicated or conflicting speech usage never releases an uncertain hold',async()=>{
 const actual={provider:'qwen-tts',model:'qwen3-tts-flash',requestId:'same',characters:13};
 const value={metadata:{speechPending:false,speechUsage:{characters:13,requests:[actual]}}};
 assert.equal(speechActualCharacters(value,14),13);
 for(const usage of [{characters:26,requests:[actual,actual]},{characters:14,requests:[actual]},{characters:13,requests:[{...actual,provider:'other'}]},{characters:1201,requests:[{...actual,characters:1201}]}])assert.equal(speechActualCharacters({metadata:{speechPending:false,speechUsage:usage}},2000),undefined);
 assert.equal(speechActualCharacters({...value,metadata:{...value.metadata,speechPending:true}},14),undefined);assert.equal(speechActualCharacters(value,12),undefined);
 const {commerce,own,store,state,task}=fixture();state.unitQuota=8;const pending=task('speech');Object.assign(pending,{prompt:'测试',model:{id:'qwen3-tts-flash',protocol:'qwen-tts'},settings:{modelId:'qwen3-tts-flash'},metadata:{characterCount:4}});store.creativeJobs.set(pending.id,pending);
 const q=await own(()=>commerce.quoteTask(pending,{billable:true}));await own(()=>commerce.reserveTask(pending,{billable:true,quoteFingerprint:q.fingerprint}));pending.metadata.speechPending=true;pending.billingSubmission='unknown';
 const result=await own(()=>commerce.finishTask(pending,{outcome:'failed'}));assert.equal(result.status,'review');assert.equal(state.balance,10000000-32);
});

function replacementTask(env, modelId = 'happywan') {
  const task = env.task('clone')
  Object.assign(task, {prompt:'将视频1的人物替换为图1，保留场景、动作与运镜',assetIds:['source-video','person-photo'],skill:'元素替换',nativeBillingRequired:true,model:{id:modelId,protocol:'happywan-videos'},settings:{modelId,resolution:'480p',duration:4.125,characterReplacement:true},characterReplacement:{version:1,sourceVideoId:'source-video',personImageId:'person-photo',sourceDuration:4.125,inputVideoDuration:4.125,sourceSha256:'a'.repeat(64),sourceIdentity:{size:1024,ino:'123'}},checkpoint:{taskIds:{video:'native-edit-task'}}})
  return task
}

test('character replacement quotes input and output seconds from one signed tariff and binds source identity', async () => {
  for (const modelId of ['happywan','happywan-prime']) {
    const env=fixture(),task=replacementTask(env,modelId),factor=modelId==='happywan-prime'?.6:1
    const request=saleQuoteRequest(task)
    assert.deepEqual(request.lines[0],{id:'0',kind:'video',modelId,count:1,seconds:4.125,inputSeconds:4.125,videoMode:'character-replacement',resolution:'480p'})
    const quote=await env.own(()=>env.commerce.quoteTask(task))
    assert.equal(quote.pricing.outputCount,1)
    assert.equal(quote.pricing.totalOutputSeconds,4.125)
    assert.equal(quote.pricing.totalInputSeconds,4.125)
    assert.equal(quote.pricing.lines[0].inputVideoFactor,factor)
    assert.equal(quote.pricing.lines[0].outputSeconds,4.125)
    assert.equal(quote.pricing.lines[0].inputSeconds,4.125)
    assert.equal(quote.pricing.lines[0].quantity,Number((4.125*(1+factor)).toFixed(9)))
    assert.notEqual(request.requestHash,saleQuoteRequest({...task,characterReplacement:{...task.characterReplacement,sourceSha256:'b'.repeat(64)}}).requestHash)
    assert.notEqual(request.requestHash,saleQuoteRequest({...task,prompt:'替换成另一人物'}).requestHash)
    assert.throws(()=>saleQuoteRequest({...task,characterReplacement:undefined}),{code:'SALE_PRICE_UNAVAILABLE'})
    assert(!Object.hasOwn(publicRetailTask(task),'characterReplacement'))
  }
})

test('character replacement freezes the signed input multiplier, settles fractional usage and is idempotent', async () => {
  for (const modelId of ['happywan','happywan-prime']) {
    const env=fixture(),task=replacementTask(env,modelId),factor=modelId==='happywan-prime'?.6:1
    await env.own(async()=>{
      const quote=await env.commerce.quoteTask(task)
      await env.commerce.reserveTask(task,{collection:'creativeJobs',expectedQuoteFingerprint:quote.fingerprint})
      env.state.unitQuota=50000;env.state.revision='f'.repeat(64)
      task.metadata.nativeBilling={rule:'actual_output',actualDuration:4,reservedDuration:4.125,inputVideoDuration:4.1,resolution:'480p',taskId:'native-edit-task'}
      task.status='succeeded'
      const result=await env.commerce.finishTask(task)
      const actualUnits=quotaForQuantity(20000,Number((4+4.1*factor).toFixed(9)))
      assert.equal(result.status,'settled')
      assert.equal(result.actualCredits,actualUnits/100)
      assert.equal(result.pricing.totalRmb,actualUnits/100000)
      assert.equal(result.pricing.totalOutputSeconds,4)
      assert.equal(result.pricing.totalInputSeconds,4.1)
      assert.equal(env.state.balance,10000000-actualUnits)
      await env.commerce.finishTask(task)
      assert.equal(env.state.balance,10000000-actualUnits)
      assert.equal(env.state.holds,1)
    })
  }
})

test('character replacement cannot settle missing, oversized, foreign or rebound usage', async () => {
  for (const defect of ['input-missing','input-zero','input-excess','input-wrong','foreign-task','source-rebound']) {
    const env=fixture(),task=replacementTask(env)
    await env.own(async()=>{
      await env.commerce.reserveTask(task,{collection:'creativeJobs'})
      task.metadata.nativeBilling={rule:'actual_output',actualDuration:4,reservedDuration:4.125,inputVideoDuration:4.125,resolution:'480p',taskId:'native-edit-task'}
      if(defect==='input-missing')delete task.metadata.nativeBilling.inputVideoDuration
      if(defect==='input-zero')task.metadata.nativeBilling.inputVideoDuration=0
      if(defect==='input-excess')task.metadata.nativeBilling.inputVideoDuration=4.126
      if(defect==='input-wrong')task.metadata.nativeBilling.inputVideoDuration=2
      if(defect==='foreign-task')task.metadata.nativeBilling.taskId='other-task'
      if(defect==='source-rebound')task.characterReplacement.sourceSha256='b'.repeat(64)
      task.status='succeeded'
      const result=await env.commerce.finishTask(task)
      assert.equal(result.status,'review',defect)
      assert.equal(result.actualCredits,undefined,defect)
      assert.equal(env.state.balance,10000000-165000,defect)
    })
  }
})

test('character replacement signed quote rejects altered input factors and output-only settlement', async()=>{
  const env=fixture(),task=replacementTask(env,'happywan-prime')
  await env.own(()=>env.commerce.quoteTask(task))
  const request=saleQuoteRequest(task),quote=task.saleSnapshot
  assert.equal(validateSaleQuote(quote,request).units,132000)
  for(const change of [{inputFactor:1},{inputFactor:undefined},{inputSeconds:0},{videoMode:undefined}])assert.throws(()=>validateSaleQuote({...quote,lines:[{...quote.lines[0],...change}]},request))
  assert.throws(()=>settleSaleQuote(quote,[{id:'0',count:1,seconds:4}]))
  assert.throws(()=>settleSaleQuote(quote,[{id:'0',count:1,seconds:4,inputSeconds:4.2}]))
})
