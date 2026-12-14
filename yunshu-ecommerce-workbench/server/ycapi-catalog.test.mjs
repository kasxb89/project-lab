import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createYcapiCatalog, ycapiModelId, ycapiUpstreamId, ycapiDefinitions, YCAPI_CATALOG_METADATA } from './ycapi-catalog.mjs';

test('public catalog includes exactly the 62 account-available media models without credentials or health', () => {
  const snapshot = JSON.parse(readFileSync(new URL('../verification/ycapi-full-pricing-2026-10-27/catalog-snapshot.json', import.meta.url), 'utf8'));
  const expected = snapshot.data.models.filter(model => model.available === true && ['image', 'video'].includes(model.category));
  const catalog = createYcapiCatalog({ config: { ycapi: { apiKey: 'private-test-credential', baseUrl: 'https://private-test.example' } } });
  const { images, videos } = catalog.list(), models = [...images, ...videos];
  assert.equal(images.length, 25); assert.equal(videos.length, 37);
  assert.equal(new Set(models.map(model => model.id)).size, 62);
  assert.deepEqual(models.map(model => model.upstreamModelId).sort(), expected.map(model => model.id).sort());
  for (const original of expected) {
    const model = catalog.get(ycapiModelId(original.id));
    assert.equal(model.protocol, 'ycapi'); assert.equal(model.executionMode, 'live');
    assert.deepEqual(model.paramSchema, original.param_schema);
  }
  const serialized = JSON.stringify(models);
  for (const forbidden of ['private-test-credential', 'private-test.example', 'health_score', 'supported_vendors', 'apiKey', 'baseUrl']) assert.ok(!serialized.includes(forbidden), forbidden);
  assert.equal(YCAPI_CATALOG_METADATA.modelCount, 62);
  assert.match(YCAPI_CATALOG_METADATA.sha256, /^[a-f0-9]{64}$/);
  assert.equal(ycapiUpstreamId('minimax-h3'), undefined);
  assert.equal(ycapiUpstreamId('ycapi-minimax-h3'), 'minimax-h3');
  assert.equal(ycapiUpstreamId('ycapi-nonexistent'), undefined);
});

test('missing or disabled credentials never advertises live execution', () => {
  for (const config of [{}, { ycapi: { apiKey: '  ' } }, { ycapi: { apiKey: 'present', enabled: false } }]) {
    const catalog = createYcapiCatalog({ config });
    assert.equal(catalog.get('ycapi-gpt-image-2').executionMode, 'unavailable');
    assert.throws(() => catalog.validate('ycapi-gpt-image-2', 'image'), { code: 'MODEL_NOT_CONFIGURED' });
  }
  const catalog = createYcapiCatalog({ config: { ycapi: { apiKey: 'present' } } });
  assert.throws(() => catalog.validate('ycapi-gpt-image-2', 'video'), { code: 'MODEL_KIND_MISMATCH' });
  assert.throws(() => catalog.get('ycapi-nonexistent'), { code: 'INVALID_MODEL' });
});

test('H3 stages are explicit and preserve a 15 second single-call contract', () => {
  const h3 = createYcapiCatalog().get('ycapi-minimax-h3');
  assert.deepEqual(h3.capabilities.resolutions, ['768p', '2k']);
  assert.equal(Math.max(...h3.capabilities.durations), 15);
  assert.equal(h3.capabilities.staged.maxTargetDuration, 240);
  assert.equal(h3.capabilities.staged.maxSegments, 16);
  assert.equal(h3.capabilities.staged.maxSegmentDuration, 15);
});

test('fingerprints and returned definitions are independent of mutable callers', () => {
  const a = createYcapiCatalog({ config: { ycapi: { apiKey: 'a' } } }), b = createYcapiCatalog({ config: { ycapi: { apiKey: 'b' } } });
  assert.notEqual(a.fingerprint('ycapi-gpt-image-2'), b.fingerprint('ycapi-gpt-image-2'));
  const defs = ycapiDefinitions(); defs[0].param_schema.mode.enum.push('fake');
  assert.ok(!ycapiDefinitions()[0].param_schema.mode.enum.includes('fake'));
  const model = a.get('ycapi-gpt-image-2'); model.paramSchema.mode.enum.push('fake');
  assert.ok(!a.get('ycapi-gpt-image-2').paramSchema.mode.enum.includes('fake'));
});
