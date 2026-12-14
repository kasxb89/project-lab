import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommerce } from './commerce.mjs';
import { OwnedMap } from './tenant-context.mjs';

const imagePrices = ['image', 'image-set'].flatMap(tool => ['1k', '2k', '4k'].map((resolution, index) => ({ tool, modelId: 'toapis-image', resolution, unit: 'image', credits: [200, 300, 400][index] })));
const videoPrices = ['happywan', 'happywan-prime'].flatMap(modelId => ['480p', '720p', '1080p'].map((resolution, index) => ({ tool: 'video', modelId, resolution, unit: 'second', credits: (modelId === 'happywan' ? 438 : 657) * [1, 2, 4][index] })));

function fixture(prices = [...imagePrices, ...videoPrices]) {
  // Fresh synthetic monetary state in memory; no database, provider or files.
  const maps = { records: new Map(), creativeJobs: new Map(), jobs: new Map() };
  const store = { maps, persist: async () => {} };
  for (const name of Object.keys(maps)) store[name] = new OwnedMap(maps[name]);
  store.records.set('synthetic-opening', { id: 'synthetic-opening', type: 'commerce-ledger', createdAt: new Date().toISOString(), data: { entryType: 'recharge', bucket: 'recharge', units: 10_000_000, clientSource: 'web' } });
  const config = { billing: { enabled: true, prices } };
  return { store, commerce: createCommerce({ store, config }), restart: nextPrices => createCommerce({ store, config: { billing: { enabled: true, prices: nextPrices } } }) };
}

function task(tool = 'image', resolution = '1k', modelId = 'toapis-image') {
  return { id: crypto.randomUUID(), tool, mode: 'live', status: 'queued', settings: { modelId, resolution, duration: 5 }, model: { id: modelId, protocol: tool === 'video' ? 'happywan-videos' : 'toapis-images' }, modules: [{ count: 2 }, { count: 1 }], metadata: {}, checkpoint: {}, outputs: [] };
}

test('resolution prices quote every image and video tier without silently using an unpriced tier', async () => {
  const { commerce } = fixture();
  for (const [resolution, credits] of [['1k', 200], ['2k', 300], ['4k', 400]]) {
    assert.equal((await commerce.quoteTask(task('image', resolution))).credits, credits);
    assert.equal((await commerce.quoteTask(task('image-set', resolution))).credits, credits * 3);
  }
  for (const modelId of ['happywan', 'happywan-prime']) {
    for (const [resolution, multiplier] of [['480p', 1], ['720p', 2], ['1080p', 4]]) {
      const quoted = await commerce.quoteTask(task('video', resolution, modelId));
      assert.equal(quoted.credits, 5 * (modelId === 'happywan' ? 438 : 657) * multiplier);
    }
  }
  const unpriced = task('image', '8k');
  assert.equal(commerce.hasPrice(unpriced), false);
  await assert.rejects(commerce.quoteTask(unpriced), { code: 'CREDIT_PRICE_NOT_CONFIGURED' });
});

test('flat prices remain compatible and model-specific resolution prices override only the matching tier', async () => {
  const defaults = { tool: 'image', unit: 'image', credits: 10 };
  const specific = { tool: 'image', modelId: 'toapis-image', unit: 'image', credits: 20 };
  const tier = { ...specific, resolution: '2k', credits: 30 };
  const { commerce, store } = fixture([tier, defaults, specific]);
  assert.equal((await commerce.quoteTask(task('image', '1k'))).credits, 20);
  assert.equal((await commerce.quoteTask(task('image', '2k'))).credits, 30);
  assert.equal((await commerce.quoteTask(task('image', '2k', 'another-image'))).credits, 10);
  assert.throws(() => createCommerce({ store, config: { billing: { prices: [tier, { ...tier }] } } }), /重复定价/);
  for (const resolution of ['', null, '*', '../2k']) {
    assert.throws(() => createCommerce({ store, config: { billing: { prices: [{ ...tier, resolution }] } } }), /CREDIT_PRICES/);
  }
});

test('image quotes use the normalized imageResolution consumed by the real adapter', async () => {
  const { commerce } = fixture();
  for (const tool of ['image', 'image-set']) for (const [imageResolution, credits] of [['1k',200],['2k',300],['4k',400]]) {
    const image = task(tool); image.settings = {...image.settings,resolution:'768P',imageResolution};
    assert.equal(commerce.hasPrice(image),true);
    assert.equal((await commerce.quoteTask(image)).credits,credits*(tool==='image-set'?3:1));
  }
  const conflicting = task('image','1k'); conflicting.settings.imageResolution='4k';
  assert.equal((await commerce.quoteTask(conflicting)).credits,400);
});

test('reserved resolution quote survives price updates, and a never-submitted image is refunded once', async () => {
  const f = fixture(), first = task('image', '2k');
  const quote = await f.commerce.quoteTask(first);
  await f.commerce.reserveTask(first, { collection: 'creativeJobs', expectedQuoteFingerprint: quote.fingerprint });
  assert.equal((await f.commerce.summary()).balance, 99_700);
  const restarted = f.restart(imagePrices.map(price => ({ ...price, credits: price.credits * 2 })));
  await restarted.assertReservedTask(first);
  first.status = 'succeeded';
  assert.equal((await restarted.finishTask(first)).actualCredits, 300);
  await restarted.finishTask(first);
  assert.equal((await restarted.summary()).balance, 99_700);
  const failed = task('image', '1k');
  await restarted.reserveTask(failed, { collection: 'creativeJobs' });
  failed.status = 'failed';
  assert.equal((await restarted.finishTask(failed, { submission: 'none' })).status, 'refunded');
  await restarted.finishTask(failed, { submission: 'none' });
  assert.equal((await restarted.summary()).balance, 99_700);
});

test('HappyWan settles exact measured output seconds and refunds only the unused reservation', async () => {
  const { commerce } = fixture(), video = task('video', '720p', 'happywan-prime');
  video.nativeBillingRequired = true;
  await commerce.reserveTask(video, { collection: 'creativeJobs' });
  assert.equal((await commerce.summary()).balance, 93_430);
  video.status = 'succeeded';
  video.metadata.nativeBilling = { rule: 'actual_output', reservedDuration: 5, actualDuration: 4.125, inputVideoDuration: 0 };
  const result = await commerce.finishTask(video);
  assert.equal(result.status, 'settled');
  assert.equal(result.actualCredits, 5420.25, '4.125 seconds is not rounded up to 5 seconds');
  assert.equal((await commerce.summary()).balance, 94_579.75);
});

test('existing Ark native billing still rounds the measured output up to whole seconds', async () => {
  const { commerce } = fixture([{ tool: 'video', modelId: 'seedance-2.5', unit: 'second', credits: 100 }]);
  const video = task('video', '720p', 'seedance-2.5');
  video.model.protocol = 'ark-videos';
  video.nativeBillingRequired = true;
  await commerce.reserveTask(video, { collection: 'creativeJobs' });
  video.status = 'succeeded';
  video.metadata.nativeBilling = { rule: 'ceil_actual', reservedDuration: 5, actualDuration: 4.125 };
  assert.equal((await commerce.finishTask(video)).actualCredits, 500);
});

test('HappyWan missing usage, input-video usage, and output beyond the quote retain review funds', async () => {
  for (const measured of [undefined, { rule: 'actual_output', reservedDuration: 5, actualDuration: 4 }, { rule: 'actual_output', reservedDuration: 5, actualDuration: 4, inputVideoDuration: 1 }, { rule: 'actual_output', reservedDuration: 5, actualDuration: 5.01, inputVideoDuration: 0 }, { rule:'actual_output',reservedDuration:5,actualDuration:4,inputVideoDuration:0,resolution:'1080p' }]) {
    const { commerce } = fixture(), video = task('video', '480p', 'happywan');
    video.nativeBillingRequired = true;
    await commerce.reserveTask(video, { collection: 'creativeJobs' });
    video.status = 'succeeded';
    video.metadata.nativeBilling = measured;
    const result = await commerce.finishTask(video);
    assert.equal(result.status, 'review');
    assert.equal(result.actualCredits, undefined);
    assert.equal((await commerce.summary()).balance, 97_810);
  }
});

test('only a bound confirmed HappyWan FAILED receipt refunds submitted video; unknown responses remain held', async () => {
  for (const condition of ['confirmed', 'legacy', 'unknown', 'wrong-task', 'wrong-legacy', 'has-output']) {
    const { commerce } = fixture(), video = task('video', '480p', 'happywan');
    video.nativeBillingRequired = true;
    await commerce.reserveTask(video, { collection: 'creativeJobs' });
    if (condition === 'legacy') video.checkpoint.videoTaskId = 'provider-task-001';
    else video.checkpoint = { taskIds: { video: 'provider-task-001' }, videoTaskId: 'old-task-id' };
    video.status = 'failed';
    video.metadata.nativeBilling = { rule: 'actual_output', status: condition === 'unknown' ? 'UNKNOWN' : 'FAILED', taskId: condition === 'wrong-task' ? 'other-task' : condition === 'wrong-legacy' ? 'old-task-id' : 'provider-task-001' };
    if (condition === 'has-output') video.outputs.push({ url: '/api/assets/synthetic/file' });
    const result = await commerce.finishTask(video, { submission: 'submitted' });
    const refundable = ['confirmed', 'legacy'].includes(condition);
    assert.equal(result.status, refundable ? 'refunded' : 'review');
    assert.equal((await commerce.summary()).balance, refundable ? 100_000 : 97_810);
    await commerce.finishTask(video, { submission: 'submitted' });
    assert.equal((await commerce.summary()).balance, refundable ? 100_000 : 97_810);
  }
});

test('single-image ToAPIs refunds require a confirmed no-charge receipt bound to the real image checkpoint', async () => {
  for (const condition of ['confirmed', 'pending-billing', 'missing-id', 'wrong-id', 'wrong-step', 'has-output', 'image-set', 'wrong-model']) {
    const { commerce } = fixture(), image = task();
    await commerce.reserveTask(image, { collection: 'creativeJobs' });
    image.status = 'failed';
    image.checkpoint = { taskIds: { [condition === 'wrong-step' ? 'image:1:0' : 'image:0:0']: 'image-provider-task' } };
    image.metadata.imageBilling = { status: 'FAILED', taskId: condition === 'missing-id' ? undefined : condition === 'wrong-id' ? 'other-image-task' : 'image-provider-task', noCharge: condition !== 'pending-billing' };
    if (condition === 'has-output') image.outputs.push({ url: '/api/assets/synthetic/file' });
    if (condition === 'image-set') image.tool = 'image-set';
    if (condition === 'wrong-model') image.model.id = 'other-image-model';
    const result = await commerce.finishTask(image, { submission: 'submitted' });
    assert.equal(result.status, condition === 'confirmed' ? 'refunded' : 'review');
    assert.equal((await commerce.summary()).balance, condition === 'confirmed' ? 100_000 : 99_800);
    await commerce.finishTask(image, { submission: 'submitted' });
    assert.equal((await commerce.summary()).balance, condition === 'confirmed' ? 100_000 : 99_800);
  }
});
