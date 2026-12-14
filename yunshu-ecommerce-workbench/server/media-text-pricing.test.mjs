import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createTextPriceSnapshot, publicTextPricing, validateTextPriceSnapshot, settleTextPrice } from './text-pricing.mjs';
import { deepseekMediaBudget } from './deepseek-media-budget.mjs';

const nowMs = Date.parse('2026-10-27T01:10:00Z');
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const make = (bytes = image) => {
  const requestBody = JSON.stringify({ model: 'deepseek-flash', stream: false, max_tokens: 256, messages: [{ role: 'user', content: [{ type: 'text', text: '分析真实参考画面' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,' + bytes.toString('base64'), detail: 'low' } }] }] });
  const requestHash = createHash('sha256').update(requestBody).digest('hex');
  return { modelId: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', requestBody, nowMs, creditsPerCny: 1000, preparedMedia: { id: '82000000-0000-4000-8000-000000000001', requestHash, bindingFingerprint: 'b'.repeat(64) } };
};
test('媒体预算按真实图数上界，内联base64不误当文字tokens、不加价', () => {
  const input = make(Buffer.concat([image, Buffer.alloc(2 * 1024 * 1024, 1)])), budget = deepseekMediaBudget(input), snapshot = createTextPriceSnapshot(input);
  assert.equal(snapshot.inputMode, 'prepared-media'); assert.equal(snapshot.imageCount, 1); assert.equal(snapshot.imageInputTokenUpperBound, 1024);
  assert.equal(snapshot.maxInputTokens, budget.textBytes + 4096 + 1024); assert.ok(snapshot.requestBytes > 2 * 1024 * 1024); assert.ok(snapshot.maxInputTokens < 10000);
  assert.equal(snapshot.markupRmb, 0); assert.equal(snapshot.reservedCreditUnits, Math.ceil((snapshot.maxInputTokens * 0.000002 + 256 * 0.000008) * 100000));
  const view = publicTextPricing(snapshot); assert.equal(view.inputMode, 'prepared-media'); assert.equal(view.imageCount, 1); assert.equal(view.preparedMedia, undefined);
  assert.equal(view.requestHash, undefined); assert.equal(view.imageManifestHash, undefined); assert.equal(view.baseUrl, undefined);
});
test('只有已冻结服务端输入可获得媒体原价，正文或handle身份不符不能报价', () => {
  const input = make();
  assert.throws(() => createTextPriceSnapshot({ ...input, preparedMedia: undefined }), { code: 'TEXT_PRICE_UNAVAILABLE' });
  for (const preparedMedia of [null, {}, { ...input.preparedMedia, id: '../private' }, { ...input.preparedMedia, requestHash: 'a'.repeat(64) }, { ...input.preparedMedia, bindingFingerprint: 'bad' }]) assert.throws(() => createTextPriceSnapshot({ ...input, preparedMedia }), { code: 'TEXT_PRICE_UNAVAILABLE' });
});
test('媒体冻结快照可重启校验且图数、body、费率、限额、handle均受指纹保护', () => {
  const snapshot = createTextPriceSnapshot(make()); assert.deepEqual(validateTextPriceSnapshot(structuredClone(snapshot)), snapshot);
  for (const patch of [{ imageCount: 2 }, { imageInputTokenUpperBound: 0 }, { maxInputTokens: 1 }, { textBytes: 0 }, { imageManifestHash: 'a'.repeat(64) }, { preparedMedia: { ...snapshot.preparedMedia, id: '82000000-0000-4000-8000-000000000002' } }, { inputMode: 'text' }]) assert.throws(() => validateTextPriceSnapshot({ ...snapshot, ...patch }), { code: 'TEXT_PRICE_UNAVAILABLE' });
});
test('媒体原价仍按真实input/cache/output结算，无法核验usage时不把预占当费用', () => {
  const snapshot = createTextPriceSnapshot(make()), evidence = { requestedModel: 'deepseek-flash', modelId: 'deepseek-flash', requestHash: snapshot.requestHash, startedAtMs: nowMs + 1, finishedAtMs: nowMs + 1000, usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80, completion_tokens: 50, total_tokens: 150 } };
  const actual = settleTextPrice(snapshot, evidence); assert.equal(actual.units, 57); assert.equal(actual.markupRmb, 0); assert.equal(actual.pricing.imageCount, 1); assert.equal(actual.pricing.estimated, false);
  assert.equal(settleTextPrice(snapshot, { ...evidence, usage: undefined }), undefined); assert.equal(settleTextPrice(snapshot, { ...evidence, modelId: undefined }), undefined);
});
