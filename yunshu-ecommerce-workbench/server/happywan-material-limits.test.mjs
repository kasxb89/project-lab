import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { createCreativeTools } from './creative-tools.mjs';
import { createModelCatalog } from './provider-catalog.mjs';
import { OwnedMap } from './tenant-context.mjs';

// Validation only: no Store, database, temporary files or supplier transport.
function fixture(capabilities) {
  const maps = { records: new Map(), assets: new Map(), creativeJobs: new Map(), jobs: new Map() };
  const store = { maps, ...Object.fromEntries(Object.entries(maps).map(([key, map]) => [key, new OwnedMap(map)])), async persist() { assert.fail('Validation cannot persist a task'); } };
  const config = { modelRoutes: Object.fromEntries(['happywan', 'happywan-prime'].map(model => [model, {
    protocol: 'happywan-videos', model, apiKey: 'synthetic-happywan-material-key', baseUrl: 'https://maas.example.test/api/v1',
    ...(capabilities ? { capabilities } : {}),
  }])) };
  const provider = { info: () => ({ mode: 'live' }) };
  const catalog = createModelCatalog({ provider, config });
  const runner = createCreativeTools({ store, provider, config, dataDir: '/dev/null/validation-only', fetchImpl() { assert.fail('Validation cannot invoke a supplier'); } });
  const source = (type = 'image') => {
    const id = randomUUID();
    store.assets.set(id, { id, kind: type === 'image' ? 'product' : type === 'video' ? 'reference' : 'audio', name: 'synthetic-reference', mime: type + '/' + (type === 'image' ? 'png' : type === 'video' ? 'mp4' : 'wav'), ...(type !== 'image' ? { duration: 5 } : {}) });
    return id;
  };
  const draft = (model, assetIds) => ({ tool: 'video', prompt: '保持商品外观，制作15秒产品宣传视频。', assetIds, settings: { modelId: model, duration: 15, ratio: '16:9', resolution: '480p', audio: true } });
  return { runner, source, draft, catalog, store };
}

for (const model of ['happywan', 'happywan-prime']) {
  test(model + ': workbench validation accepts the declared 50 images instead of the old generic 40 cap', () => {
    const f = fixture(), ids = Array.from({ length: 51 }, () => f.source());
    assert.equal(f.catalog.get(model).capabilities.maxImages, 50);
    for (const count of [1, 40, 41, 50]) {
      const task = f.runner.validate(f.draft(model, ids.slice(0, count)));
      assert.equal(task.assetIds.length, count); assert.equal(task.settings.duration, 15);
    }
    assert.throws(() => f.runner.validate(f.draft(model, ids)), /超过 50 项/);
    assert.throws(() => f.runner.validate(f.draft(model, [f.source('video')])), { code: 'MODEL_INPUT_UNSUPPORTED' });
    assert.throws(() => f.runner.validate(f.draft(model, [f.source('audio')])), { code: 'MODEL_INPUT_UNSUPPORTED' });
    assert.equal(f.store.creativeJobs.size, 0);
  });
}

test('an operator-reduced HappyWan reference cap remains authoritative', () => {
  const f = fixture({ maxImages: 12 }), ids = Array.from({ length: 13 }, () => f.source());
  assert.equal(f.runner.validate(f.draft('happywan', ids.slice(0, 12))).assetIds.length, 12);
  assert.throws(() => f.runner.validate(f.draft('happywan', ids)), /超过 12 项/);
});

test('the actual frontend picker bound follows HappyWan capabilities while keeping legacy model bounds', async () => {
  const file = await readFile(new URL('../src/CreationWorkspace.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('CreationWorkspace.tsx', file, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression;
  const visit = node => { if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'maxMaterials') expression = node.initializer.getText(ast); ts.forEachChild(node, visit); };
  visit(ast); assert(expression);
  const limit = new Function('data', 'selectedModel', 'isImage', 'modelLimits', 'characterReplacing', 'return (' + expression + ')');
  assert.equal(limit({}, { protocol: 'happywan-videos' }, false, { maxImages: 50, maxVideos: 0, maxAudio: 0 }, true), 2);
  assert.equal(limit({}, { protocol: 'happywan-videos' }, false, { maxImages: 50, maxVideos: 0, maxAudio: 0 }), 50);
  assert.equal(limit({}, { protocol: 'happywan-videos' }, false, { maxImages: 12, maxVideos: 0, maxAudio: 0 }), 12);
  assert.equal(limit({}, { protocol: 'ark-videos' }, false, { maxImages: 50, maxVideos: 0, maxAudio: 0 }), 40);
  assert.equal(limit({}, { protocol: 'ycapi' }, false, { maxImages: 100, maxVideos: 0, maxAudio: 0 }), 100);
  assert.equal(limit({}, { protocol: 'openai-images' }, true, { maxImages: 14, maxVideos: 0, maxAudio: 0 }), 14);
});
