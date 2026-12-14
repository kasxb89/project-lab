import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.mjs';
import { createCommerce } from './commerce.mjs';
import { withOwner } from './tenant-context.mjs';

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-h3-billing-bound-')), store = new Store(dataDir);
  await store.init();
  t.after(async () => { await store.close(); await rm(dataDir, { recursive: true, force: true }); });
  let upstreamCalls=0;
  t.after(()=>assert.equal(upstreamCalls,0,'No upstream calls are permitted, including rejected quotes'));
  const commerce = createCommerce({ store, config: { billing: { enabled: true, prices: ['video', 'clone', 'workbench-generation', 'workbench-analysis', 'speech'].map(tool => ({ tool, unit: 'second', credits: .01 })) } }, fetchImpl: async () => {upstreamCalls++;assert.fail('No remote service is permitted');} });
  return task => withOwner('controlled-h3-owner', () => commerce.quoteTask(task));
}
const task = (tool, duration, protocol = 'metaso-h3') => ({ tool, mode: 'live', settings: { modelId: 'minimax-h3', duration }, model: { id: 'minimax-h3', protocol }, metadata: tool === 'speech' ? { operation: 'project' } : {} });
const unsupported = error => error.code === 'CREDIT_PRICE_NOT_CONFIGURED' && error.status === 503;

test('H3 composed quotes accept all 240 seconds for the validated video protocol and reject overflowing targets', async t => {
  const quote = await fixture(t);
  for (const tool of ['video', 'clone', 'workbench-generation']) {
    const result = await quote(task(tool, 240));
    assert.equal(result.credits, 2.4); assert.deepEqual(result.components, [{ unit: 'second', quantity: 240, unitPrice: .01, credits: 2.4 }]);
    await assert.rejects(quote(task(tool, 241)), unsupported);
  }
});

test('An H3 model name cannot loosen other protocols, unverified models or unrelated per-second tools', async t => {
  const quote = await fixture(t);
  for (const protocol of ['openai-videos', 'ark-videos', 'wan-video', undefined]) {
    const draft = task('video', 240, protocol);
    if (protocol === undefined) delete draft.model.protocol;
    await assert.rejects(quote(draft), unsupported);
  }
  const noModel = task('video', 240); delete noModel.model;
  await assert.rejects(quote(noModel), unsupported);
  // Text analysis must first have a verified upstream CNY price; the H3 name
  // cannot bypass that newer guard or fall back to the old per-second tariff.
  await assert.rejects(quote(task('workbench-analysis',240)),error=>error.code==='TEXT_PRICE_UNAVAILABLE'&&error.status===503);
  await assert.rejects(quote(task('speech',240)),unsupported);
  assert.equal((await quote(task('video', 120, 'openai-videos'))).credits, 1.2);
  await assert.rejects(quote(task('video', 121, 'openai-videos')), unsupported);
});
