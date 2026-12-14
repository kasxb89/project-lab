import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommerce } from './commerce.mjs';
import { createEcommerceWallet } from './ecommerce-wallet.mjs';
import { OwnedMap, withContext } from './tenant-context.mjs';
import { createCreativeTools } from './creative-tools.mjs';
import { createModelAvailability } from './model-availability.mjs';

// The Go controller PG test owns this loopback server, synthetic database
// schema, and key. No provider, payment, production account, or file is used.
test('Go PG prices govern Node quotes, frozen settlement and exactly-once refunds', {
  skip: !process.env.ECOMMERCE_RETAIL_TEST_SERVER,
}, async () => {
  const base = process.env.ECOMMERCE_RETAIL_TEST_SERVER;
  const key = process.env.ECOMMERCE_RETAIL_TEST_KEY;
  assert.equal(new URL(base).hostname, '127.0.0.1');
  const fetchLocal = (url, options) => {
    assert.equal(new URL(url).origin, base, 'all HTTP stays in the synthetic Go fixture');
    return fetch(url, options);
  };
  const config = { billing: { enabled: true }, wallet: { enabled: true, baseUrl: base + '/api/yunshu-video/wallet', key } };
  const maps = { records: new Map(), creativeJobs: new Map(), jobs: new Map(), assets: new Map() };
  const store = { maps, persist: async () => {} };
  for (const name of Object.keys(maps)) store[name] = new OwnedMap(maps[name]);
  const textModel = 'deepseek-v4.1-flash', proxyBase = 'https://maas.qianwenaiapi.com/compatible-mode/v1';
  let textPosts = 0;
  const textAvailability = createModelAvailability({ wallet: config.wallet, fetchImpl: fetchLocal });
  const pricingTools = createCreativeTools({ store, dataDir: '/synthetic/no-files-used', provider: { info: () => ({ mode: 'live' }) },
    config: { textModel, textBaseUrl: proxyBase, textKey: 'synthetic-proxy-text-key', analysisMaxOutputTokens: 512,
      commerce: config, ycapi: { retailOnly: true }, modelAvailability: textAvailability },
    fetchImpl: async (url, options) => {
      if (String(url) !== proxyBase + '/chat/completions') return fetchLocal(url, options);
      textPosts++;
      assert.equal(options.headers.Authorization, 'Bearer synthetic-proxy-text-key');
      const body = JSON.parse(options.body);
      assert.equal(body.model, textModel);
      assert.equal(body.thinking.type, 'disabled');
      return Response.json({ model: textModel, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '保持商品主体清晰，使用自然光。' } }],
        usage: { prompt_tokens: 1000, completion_tokens: 5, total_tokens: 1005, prompt_tokens_details: { cached_tokens: 1000 } } });
    } });
  const commerce = createCommerce({ store, config, fetchImpl: fetchLocal, costResolver: value => value.tool === 'prompt' ? pricingTools.quoteCost(value) : undefined });
  const wallet = createEcommerceWallet(config.wallet, fetchLocal);
  const ownerId = 'synthetic-retail-http-owner';
  const task = (id, tool = 'image', modelId = 'toapis-image', resolution = '1k') => ({
    id, ownerId, tool, mode: 'live', status: 'queued',
    settings: { modelId, resolution, imageResolution: resolution, duration: 6 },
    model: { id: modelId, protocol: tool === 'video' ? 'happywan-videos' : 'toapis-images' },
    metadata: {}, outputs: [], checkpoint: {},
  });
  async function admin(method = 'GET', body) {
    const response = await fetchLocal(base + '/api/yunshu-video/retail-prices', {
      method, headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = await response.json();
    assert.equal(response.status, 200, result.code || result.message);
    assert.equal(result.success, true);
    return result.data;
  }
  async function reprice(id, priceCny) {
    const current = await admin();
    assert(current.entries.some(entry => entry.id === id));
    const updated = await admin('PUT', { expectedRevision: current.revision,
      entries: current.entries.map(entry => ({ id: entry.id, priceCny: entry.id === id ? priceCny : entry.priceCny })) });
    assert.notEqual(updated.revision, current.revision);
    return updated;
  }
  await withContext({ ownerId, clientSource: 'web' }, async () => {
    await wallet.request('migrate', {
      migrationHash: 'a'.repeat(64),
      units: 10_000_000,
      grants: [{ id: 'synthetic-opening-grant', bucket: 'recharge', units: 10_000_000, expiresAtMs: Date.now() + 86_400_000 }],
      entries: [{ id: 'synthetic-opening-ledger', type: 'recharge', units: 10_000_000, clientSource: 'web', createdAtMs: Date.now(), data: '{"description":"synthetic opening"}' }],
    });
    assert.equal((await commerce.summary()).balance, 100_000);
    const first = task('retail-first-image');
    const quoted = await commerce.quoteTask(first);
    assert.equal(quoted.credits, 200);
    assert.equal(quoted.pricing.totalRmb, .2);
    assert.equal(quoted.pricing.source, 'ecommerce-api');
    await commerce.reserveTask(first, { collection: 'creativeJobs', expectedQuoteFingerprint: quoted.fingerprint });
    await commerce.reserveTask(first, { collection: 'creativeJobs' });
    assert.equal((await commerce.summary()).balance, 99_800, 'reservation retry debits once');
    const changed = await reprice('native:toapis-image:1k', '0.3');
    first.outputs = [{ mime: 'image/png', source: 'generated' }];
    first.status = 'succeeded';
    assert.equal((await commerce.finishTask(first)).actualCredits, 200, 'an existing task keeps its confirmed price');
    await commerce.finishTask(first);
    const second = task('retail-second-image');
    const secondQuote = await commerce.quoteTask(second);
    assert.equal(secondQuote.credits, 300);
    assert.equal(secondQuote.pricing.revision, changed.revision);
    assert.equal(secondQuote.pricing.totalRmb, .3);
    const stale = task('retail-stale-image');
    await assert.rejects(commerce.reserveTask(stale, { collection: 'creativeJobs', expectedQuoteFingerprint: quoted.fingerprint }), { status: 409 });
    assert.equal((await commerce.summary()).balance, 99_800, 'stale confirmation cannot debit');
    await commerce.reserveTask(second, { collection: 'creativeJobs', expectedQuoteFingerprint: secondQuote.fingerprint });
    second.outputs = [{ mime: 'image/png', source: 'generated' }];
    second.status = 'succeeded';
    assert.equal((await commerce.finishTask(second)).actualCredits, 300);
    const failed = task('retail-never-submitted-image');
    const failedQuote = await commerce.quoteTask(failed);
    await commerce.reserveTask(failed, { collection: 'creativeJobs', expectedQuoteFingerprint: failedQuote.fingerprint });
    failed.status = 'failed';
    await commerce.finishTask(failed, { submission: 'none' });
    await commerce.finishTask(failed, { submission: 'none' });
    assert.equal((await commerce.summary()).balance, 99_500, 'never-submitted refund applies once');
    const video = task('retail-measured-video', 'video', 'happywan', '480p');
    video.nativeBillingRequired = true;
    const videoQuote = await commerce.quoteTask(video);
    assert.equal(videoQuote.credits, 2628);
    await commerce.reserveTask(video, { collection: 'creativeJobs', expectedQuoteFingerprint: videoQuote.fingerprint });
    await reprice('native:happywan:480p', '0.5');
    video.status = 'succeeded';
    video.metadata.nativeBilling = { rule: 'actual_output', reservedDuration: 6, actualDuration: 4.125, inputVideoDuration: 0, resolution: '480p' };
    assert.equal((await commerce.finishTask(video)).actualCredits, 1806.75, 'actual seconds use the frozen 0.438 CNY rate');
    await commerce.finishTask(video);
    assert.equal((await commerce.summary()).balance, 97_693.25);
    assert.equal((await commerce.quoteTask(task('retail-new-video', 'video', 'happywan', '480p'))).credits, 3000, 'new video quotes see the changed rate immediately');
    assert.equal([...maps.records.values()].filter(record => record.type === 'commerce-ledger').length, 0, 'the Go PG wallet is the only monetary ledger');
    await textAvailability.refresh();
    const text = { ...pricingTools.validate({ tool: 'prompt', prompt: '用一句话给出商品构图建议。', assetIds: [], settings: { duration: 6, audio: false } }),
      id: 'a1000000-0000-4000-8000-000000000001', ownerId, mode: 'live', status: 'queued', metadata: {}, outputs: [] };
    const textQuote = await commerce.quoteTask(text);
    assert.equal(textQuote.modelId, textModel);
    assert.equal(textQuote.pricing.source, 'ecommerce-api');
    assert.equal(textQuote.pricing.policyVersion, 'ecommerce-text-retail-v1');
    assert.equal(textQuote.pricing.priceType, 'retail');
    assert.deepEqual(textQuote.pricing.ratesPerMillionTokens, { cacheMiss: 1, cacheHit: .02, output: 4 });
    assert.equal(textPosts, 0, 'pricing does not submit the provider request');
    await commerce.reserveTask(text, { collection: 'creativeJobs', expectedQuoteFingerprint: textQuote.fingerprint });
    const textResult = await pricingTools.execute(text);
    assert.ok(textResult.text);
    text.status = 'succeeded';
    const textReceipt = await commerce.finishTask(text);
    assert.equal(textReceipt.status, 'settled');
    assert.equal(textReceipt.actualCredits, .04);
    assert.equal(textReceipt.pricing.totalRmb, .00004);
    assert.equal(textReceipt.pricing.actualUsage.prompt_cache_hit_tokens, 1000, 'nested proxy cache counters survive transport and are charged at the cache-hit rate');
    assert.equal(textReceipt.pricing.actualUsage.prompt_cache_miss_tokens, 0);
    assert.equal(textPosts, 1);
    await commerce.finishTask(text);
    assert.equal((await commerce.summary()).balance, 97_693.21, 'text actual usage debits Go PG once and refunds the unused ceiling');
    const localReceipt = [...maps.records.values()].find(record => record.type === 'commerce-credit' && record.data.taskId === text.id);
    assert.deepEqual(localReceipt.data.settlementSnapshot, { currency: 'CNY', policyVersion: 'ecommerce-text-retail-v1', retailRmb: .00004 });
    assert.equal('costRmb' in textReceipt.pricing, false, 'unknown procurement cost is never reported as the sale price');
    assert.equal([...maps.records.values()].filter(record => record.type === 'commerce-ledger').length, 0);
  });
});
