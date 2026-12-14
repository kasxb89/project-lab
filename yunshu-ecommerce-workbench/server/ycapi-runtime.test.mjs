import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createYcapiRuntime } from './ycapi-runtime.mjs';
import { withOwner } from './tenant-context.mjs';
import { createVideoCreativeDirection } from './video-creative-direction.mjs';
import { createYcapiCatalog } from './ycapi-catalog.mjs';
import { createHash } from 'node:crypto';

const imageModel = { id: 'ycapi-gt-image-2', upstreamModelId: 'gt-image-2', protocol: 'ycapi', kind: 'image', paramSchema: {
  prompt: { type: 'string' }, mode: { type: 'enum', enum: ['text-to-image', 'image-edit'], default: 'text-to-image', options: [{ value: 'text-to-image' }, { value: 'image-edit', ref_min: 1 }] }, count: { type: 'int', min: 1, max: 30, default: 1 }, resolution: { type: 'enum', enum: ['1K'], default: '1K' }, images: { type: 'upload', max_items: 4, max_bytes: 50 * 1024 * 1024 },
} };
const h3Model = { id: 'ycapi-minimax-h3', upstreamModelId: 'minimax-h3', protocol: 'ycapi', kind: 'video', capabilities: { staged: { minSegmentDuration: 4, maxTargetDuration: 240 } }, paramSchema: {
  prompt: { type: 'string' }, mode: { type: 'enum', enum: ['text-to-video'], default: 'text-to-video' }, duration: { type: 'int', min: 4, max: 15, default: 15 }, resolution: { type: 'enum', enum: ['480p'], default: '480p' }, aspect_ratio: { type: 'enum', enum: ['16:9'], default: '16:9' }, generate_audio: { type: 'bool', default: true },
} };

async function fixture(t, { model = imageModel, settings = {}, ...options } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-ycapi-runtime-')); t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets')); await mkdir(join(dataDir, 'outputs'));
  let persisted = 0, taskCount = 0, active = 0, maximum = 0;
  const calls = { estimate: [], upload: [], generate: [], query: [], compose: [], save: [] };
  const store = { assets: new Map(), async persist() { persisted++; } };
  const task = { id: crypto.randomUUID(), tool: model.kind === 'image' ? 'image' : 'video', mode: 'live', model: { id: model.id, protocol: model.protocol }, prompt: 'A white ceramic mug', assetIds: [], assetRoles: {}, settings: { modelId: model.id, providerParams: {}, ...settings }, outputs: [] };
  const laneId = `${model.upstreamModelId}@FIXTURE:default`;
  const sourceDurations = new Map();
  const client = {
    async upload(input) { calls.upload.push(input); return { url: `https://cdn.example.test/reference-${calls.upload.length}.png` }; },
    async estimate(input) { calls.estimate.push(input); return { laneId, effectiveTotalRmb: model.kind === 'image' ? 0.2 : (input.params.duration || 5) * 0.01, requiredFreezeRmb: model.kind === 'image' ? 0.2 : (input.params.duration || 5) * 0.01, billingMode: options.billingMode || 'fixed_amount', priceBasis: { output_duration_sec: input.params.duration || 5 }, mediaDurationVerified: true, requiresConfirmation: false }; },
    async generate(input) {
      calls.generate.push(input); active++; maximum = Math.max(maximum, active); const taskId = `task_${++taskCount}`;
      try {
        await input.onSubmitted?.(taskId, { kind: input.kind });
        assert.equal(task.checkpoint.taskIds[Object.keys(task.checkpoint.taskIds).find(key => task.checkpoint.taskIds[key] === taskId)], taskId, 'upstream identity must be persisted before polling');
        if (options.generateError) throw options.generateError;
        await new Promise(resolve => setTimeout(resolve, options.outOfOrder ? (31 - taskCount) % 10 : 1));
        const duration = input.params.duration || 5; const ext = model.kind === 'image' ? 'png' : 'mp4';
        const outputs = Array.from({ length: options.extraOutput ? 2 : 1 }, (_, index) => ({ url: `https://cdn.example.test/${taskId}-${index}.${ext}`, duration }));
        for (const output of outputs) sourceDurations.set(output.url, duration);
        const billing = options.cnyActual ? { actualCostRmb: 0.17, actual_cost_rmb: 0.17, cnyVerified: true } : { actual_cost_credits: 0.2, cnyVerified: false };
        await input.onReceipt?.({ taskId, status: 'completed', isFinal: true, billing, metadata: { seed: 4 } });
        return { taskId, outputs, billing, metadata: { model: model.upstreamModelId } };
      } finally { active--; }
    },
    async waitForTask(input) { calls.query.push(input); const url = `https://cdn.example.test/${input.taskId}.png`; sourceDurations.set(url, 5); await input.onReceipt?.({ taskId: input.taskId, status: 'completed', isFinal: true, billing: {}, metadata: {} }); return { taskId: input.taskId, outputs: [{ url, duration: 5 }], billing: {}, metadata: {} }; },
  };
  const modelCatalog = { get() { return model; }, route() { return { protocol: 'ycapi', baseUrl: 'https://ycapi.token6688.com', apiKey: 'test-fixture-not-live', model: model.upstreamModelId }; } };
  const media = {
    async ready() {},
    async download(url) { return { name: `${crypto.randomUUID()}.mp4`, url: `/api/outputs/${crypto.randomUUID()}.mp4`, bytes: new Uint8Array([1, 2]), actualDuration: sourceDurations.get(url) || 5 }; },
    async probeOutput(output) { return { duration: output.actualDuration || output.duration || 5, audio: output.actualAudio ?? true, width: 640, height: 360, ...(options.probeDimensions || {}) }; },
    async composeClips(clips, settings) { calls.compose.push({ clips, settings }); return { name: `${crypto.randomUUID()}.mp4`, url: '/api/outputs/final.mp4', actualDuration: settings.duration, actualAudio: settings.audio }; },
  };
  const runtime = createYcapiRuntime({ store, dataDir, modelCatalog, provider: { [model.kind]: client }, media });
  const callbacks = {
    async checkpoint(step, work, query) {
      task.checkpoint ||= { pending: {}, taskIds: {}, results: {}, completed: {}, outputs: {} };
      const checkpoint = task.checkpoint;
      let result;
      if (checkpoint.taskIds[step]) result = await query(checkpoint.taskIds[step]);
      else if (checkpoint.pending[step]) throw Object.assign(new Error('ambiguous'), { code: 'AMBIGUOUS_UPSTREAM_SUBMISSION' });
      else {
        checkpoint.pending[step] = true; checkpoint.startedAt ||= new Date().toISOString(); await store.persist();
        result = await work(async id => { checkpoint.taskIds[step] = id; await store.persist(); });
      }
      checkpoint.results[step] = result; checkpoint.completed[step] = true; delete checkpoint.pending[step]; await store.persist(); return result;
    },
    async saveOutput(output, type, metadata) {
      calls.save.push({ output, type, metadata });
      const asset = { id: crypto.randomUUID(), taskId: task.id, ...output, ...metadata, mime: `${type}/${type === 'image' ? 'png' : 'mp4'}`, url: `/api/assets/${crypto.randomUUID()}/file` };
      store.assets.set(asset.id, asset); task.outputs.push(asset); (task.checkpoint.outputs ||= {})[metadata.step] = asset.id; return asset;
    },
    async restoredAsset(step) { const id = task.checkpoint?.outputs?.[step], asset = id && store.assets.get(id); return asset ? { asset, path: join(dataDir, 'assets', id) } : undefined; },
  };
  return { runtime, store, task, client, calls, callbacks, dataDir, modelCatalog, media, get persisted() { return persisted; }, get maximum() { return maximum; }, laneId };
}

test('image batch quotes exact single requests and multiplies procurement cost only', async t => {
  const f = await fixture(t, { settings: { count: 3 } });
  const quote = await f.runtime.quoteCost(f.task);
  assert.equal(quote.currency, 'CNY'); assert.equal(quote.priceType, 'procurement'); assert.equal(quote.costRmb, 0.6); assert.equal(quote.reserveCostRmb, 0.6); assert.equal(quote.outputCount, 3);
  assert.equal(quote.laneId, f.laneId); assert.match(quote.parameterFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(f.calls.generate.length, 0); assert.equal(f.task.ycapiPlan.entries.length, 3);
  assert(f.task.ycapiPlan.entries.every(entry => entry.params.count === 1));
  assert.equal(f.calls.estimate[1].pinnedLaneId, f.laneId);
});

test('YCAPI普通视频quote与generate冻结同一方向prompt，方向漂移不能使用旧报价',async t=>{
  const f=await fixture(t,{model:h3Model,settings:{providerParams:{duration:6}}});f.task.skill='local-store-discovery';f.task.videoCreativeDirection=createVideoCreativeDirection(f.task);
  await f.runtime.quoteCost(f.task);const quoted=f.calls.estimate[0].params;
  assert.match(quoted.prompt,/A white ceramic mug/);assert.match(quoted.prompt,/创作方向：同城到店 \/ 门店发现/);assert.match(quoted.prompt,/进入门店/);
  await f.runtime.execute(f.task,f.callbacks);assert.equal(f.calls.generate.length,1);assert.deepEqual(f.calls.generate[0].params,quoted);
  const other=await fixture(t,{model:h3Model,settings:{providerParams:{duration:6}}});other.task.skill='local-store-discovery';other.task.videoCreativeDirection=createVideoCreativeDirection(other.task);await other.runtime.quoteCost(other.task);
  other.task.videoCreativeDirection=createVideoCreativeDirection({...other.task,skill:'advertising-brand-story'});
  await assert.rejects(other.runtime.execute(other.task,other.callbacks),{code:'YCAPI_PLAN_CHANGED'});assert.equal(other.calls.generate.length,0);
});

test('known upload metadata above50MiB is rejected before reading files, upload or free estimate',async t=>{
  const descriptor=structuredClone(imageModel);descriptor.paramSchema.images.max_bytes=200*1024*1024;
  const f=await fixture(t,{model:descriptor}),asset={id:crypto.randomUUID(),name:'oversized.png',mime:'image/png',size:50*1024*1024+1,width:1024,height:1024};
  f.store.assets.set(asset.id,asset);f.task.assetIds=[asset.id];
  // No physical file is created: reaching readAsset would instead fail with
  // YCAPI_ASSET_UNAVAILABLE, so this checks the preflight ordering itself.
  assert.throws(()=>f.runtime.validateTask(f.task),{code:'YCAPI_UPLOAD_TOO_LARGE'});
  await assert.rejects(f.runtime.quoteCost(f.task),{code:'YCAPI_UPLOAD_TOO_LARGE'});
  assert.equal(f.calls.upload.length,0);assert.equal(f.calls.estimate.length,0);assert.equal(f.calls.generate.length,0);
});

test('image execution saves all outputs and real CNY receipts after persisted submission', async t => {
  const f = await fixture(t, { settings: { count: 3 }, cnyActual: true }); await f.runtime.quoteCost(f.task);
  const result = await f.runtime.execute(f.task, f.callbacks);
  assert.equal(result.outputs.length, 3); assert.equal(f.calls.generate.length, 3); assert.equal(f.calls.save.length, 3);
  assert.equal(new Set(f.calls.generate.map(input => input.clientRequestId)).size, 3);
  assert.equal(f.task.metadata.ycapi.statusFinal, true); assert.equal(f.task.metadata.ycapi.outputCount, 3); assert.equal(f.task.metadata.ycapi.actualCostRmb, 0.51);
  assert(f.calls.generate.every(input => input.laneId === f.laneId)); assert(f.persisted > 6);
});

test('independent fan-out is ordered and bounded to 16 running jobs', async t => {
  const f = await fixture(t, { settings: { count: 30 }, outOfOrder: true }); await f.runtime.quoteCost(f.task);
  const result = await f.runtime.execute(f.task, f.callbacks);
  assert.equal(result.outputs.length, 30); assert(f.maximum <= 16); assert.equal(f.maximum, 16);
  assert.deepEqual(result.outputs.map(asset => asset.upstream.taskId), Array.from({ length: 30 }, (_, index) => `task_${index + 1}`));
});

test('multi-output upstream responses retain ordered originals rather than dropping all but first', async t => {
  const f = await fixture(t, { extraOutput: true }); await f.runtime.quoteCost(f.task);
  const result = await f.runtime.execute(f.task, f.callbacks);
  assert.equal(result.outputs.length, 2); assert.equal(result.outputs[0].upstream.outputIndex, 0); assert.equal(result.outputs[1].upstream.outputIndex, 1);
  assert.match(f.task.checkpoint.results['image:0:0'].ycapiOutputs[0].url, /-0\.png$/); assert.match(f.task.checkpoint.results['image:0:0'].ycapiOutputs[1].url, /-1\.png$/);
  assert.equal(result.outputs[0].upstream.originalUrl, undefined); assert.equal(result.outputs[0].upstream.laneId, undefined); assert.equal(result.outputs[0].upstream.metadata, undefined);
  assert.equal(f.calls.save[1].metadata.step, 'image:0:0:output:1');
});

test('upload references use safe local bytes and cache across runtime instances sharing store', async t => {
  const f = await fixture(t);
  const id = crypto.randomUUID(), bytes = Buffer.from('safe local fixture');
  await writeFile(join(f.dataDir, 'assets', id), bytes);
  f.store.assets.set(id, { id, name: 'mug.png', mime: 'image/png', size: bytes.length });
  f.task.assetIds = [id];
  const quote = await f.runtime.quoteCost(f.task);
  const second = createYcapiRuntime({ store: f.store, dataDir: f.dataDir, modelCatalog: f.modelCatalog, provider: { image: f.client }, media: f.media });
  const next = structuredClone(f.task); delete next.id; delete next.ycapiPlan;
  const quote2 = await second.quoteCost(next);
  assert.equal(f.calls.upload.length, 1); assert.deepEqual(Buffer.from(f.calls.upload[0].file.bytes), bytes);
  assert.deepEqual(f.task.ycapiPlan.entries[0].params.images, ['https://cdn.example.test/reference-1.png']);
  assert.equal(quote.parameterFingerprint, quote2.parameterFingerprint);
});

test('cached upload identity separates owners', async t => {
  const f = await fixture(t); const id = crypto.randomUUID(); await writeFile(join(f.dataDir, 'assets', id), 'same'); f.store.assets.set(id, { id, mime: 'image/png', size: 4 }); f.task.assetIds = [id];
  await withOwner('owner-one', () => f.runtime.quoteCost(f.task));
  await withOwner('owner-two', () => f.runtime.quoteCost(structuredClone(f.task)));
  assert.equal(f.calls.upload.length, 2);
});

test('symlink references are rejected before upstream upload or estimate', async t => {
  const f = await fixture(t); const id = crypto.randomUUID(); const outside = join(f.dataDir, 'outside.txt'); await writeFile(outside, 'private'); await symlink(outside, join(f.dataDir, 'assets', id));
  f.store.assets.set(id, { id, mime: 'image/png', size: 7 }); f.task.assetIds = [id];
  await assert.rejects(f.runtime.quoteCost(f.task), { code: 'YCAPI_ASSET_UNAVAILABLE' });
  assert.equal(f.calls.upload.length, 0); assert.equal(f.calls.estimate.length, 0);
});

test('asset changes after quote are rejected before any paid generation', async t => {
  const f = await fixture(t); const id = crypto.randomUUID(); await writeFile(join(f.dataDir, 'assets', id), 'before'); f.store.assets.set(id, { id, mime: 'image/png', size: 6 }); f.task.assetIds = [id];
  await f.runtime.quoteCost(f.task); await writeFile(join(f.dataDir, 'assets', id), 'after!');
  await assert.rejects(f.runtime.execute(f.task, f.callbacks), { code: 'YCAPI_ASSET_CHANGED' }); assert.equal(f.calls.generate.length, 0);
});

test('execute refuses missing plan, changed parameters or mismatched billing snapshot', async t => {
  const f = await fixture(t);
  await assert.rejects(f.runtime.execute(f.task, f.callbacks), { code: 'YCAPI_QUOTE_REQUIRED' });
  await f.runtime.quoteCost(f.task); f.task.prompt = 'changed';
  await assert.rejects(f.runtime.execute(f.task, f.callbacks), { code: 'YCAPI_PLAN_CHANGED' });
  f.task.prompt = 'A white ceramic mug'; f.task.providerCost = { laneId: f.laneId, parameterFingerprint: 'b'.repeat(64) };
  await assert.rejects(f.runtime.execute(f.task, f.callbacks), { code: 'YCAPI_PLAN_CHANGED' }); assert.equal(f.calls.generate.length, 0);
});

test('adjusted parameters and assumed media timing prevent generation quotes', async t => {
  const f = await fixture(t);
  f.client.estimate = async () => ({ requiresConfirmation: true });
  await assert.rejects(f.runtime.quoteCost(f.task), { code: 'YCAPI_PARAMETERS_ADJUSTED' });
  f.client.estimate = async () => ({ mediaDurationVerified: false });
  await assert.rejects(f.runtime.quoteCost(f.task), { code: 'YCAPI_REFERENCE_DURATION_UNVERIFIED' }); assert.equal(f.calls.generate.length, 0);
});

test('resume known IDs only queries and can recover missing local artifact without resubmission', async t => {
  const f = await fixture(t); await f.runtime.quoteCost(f.task);
  f.task.checkpoint = { startedAt: 'fixture', pending: { 'image:0:0': true }, taskIds: { 'image:0:0': 'prior_task' }, completed: {}, results: {}, outputs: {} };
  const result = await f.runtime.execute(f.task, { ...f.callbacks, resume: true });
  assert.equal(result.outputs.length, 1); assert.equal(f.calls.generate.length, 0); assert.equal(f.calls.query.length, 1); assert.equal(f.calls.query[0].taskId, 'prior_task');
});

test('ambiguous submission with no task ID cannot be submitted again on resume', async t => {
  const f = await fixture(t); await f.runtime.quoteCost(f.task);
  f.task.checkpoint = { startedAt: 'fixture', pending: { 'image:0:0': true }, taskIds: {}, completed: {}, results: {}, outputs: {} };
  await assert.rejects(f.runtime.execute(f.task, { ...f.callbacks, resume: true }), { code: 'AMBIGUOUS_UPSTREAM_SUBMISSION' });
  assert.equal(f.calls.generate.length, 0); assert.equal(f.calls.query.length, 0);
});

test('resume cannot create unsubmitted later entries without explicit allowNewSubmissions', async t => {
  const f = await fixture(t); await f.runtime.quoteCost(f.task);
  await assert.rejects(f.runtime.execute(f.task, { ...f.callbacks, resume: true }), { code: 'NEW_SUBMISSIONS_REQUIRED' }); assert.equal(f.calls.generate.length, 0);
});

test('original supplier units are preserved without inventing actual CNY', async t => {
  const f = await fixture(t, { billingMode: 'token_metered' }); await f.runtime.quoteCost(f.task); await f.runtime.execute(f.task, f.callbacks);
  assert.equal(f.task.metadata.ycapi.actualCostRmb, undefined); assert.equal(f.task.metadata.ycapi.receipts['image:0:0'].billing.actual_cost_credits, 0.2);
});

test('H3 240 seconds uses exactly 16 native 15-second tasks and composes in timeline order', async t => {
  const f = await fixture(t, { model: h3Model, settings: { targetDuration: 240, duration: 4 }, outOfOrder: true });
  const quote = await f.runtime.quoteCost(f.task);
  assert.equal(quote.costRmb, 2.4); assert.equal(quote.outputCount, 1); assert.equal(quote.outputDurationSeconds, 240);
  assert.equal(f.task.ycapiPlan.entries.length, 16); assert(f.task.ycapiPlan.entries.every(entry => entry.params.duration === 15));
  const result = await f.runtime.execute(f.task, f.callbacks);
  assert.equal(f.calls.generate.length, 16); assert.equal(f.maximum, 16); assert.equal(f.calls.compose.length, 1);
  assert.deepEqual(f.calls.compose[0].clips.map(clip => clip.start), Array.from({ length: 16 }, (_, index) => index * 15));
  assert.equal(f.calls.compose[0].settings.duration, 240); assert.equal(result.outputs[0].outputRole, 'final'); assert.equal(result.outputs.length, 17);
  assert.equal(f.task.metadata.ycapi.outputCount, 1); assert.equal(f.task.metadata.ycapi.outputDurationSeconds, 240);
});

test('H3 short tail quotes real generation duration and only trims final composition timeline', async t => {
  const f = await fixture(t, { model: h3Model, settings: { targetDuration: 16 } });
  const quote = await f.runtime.quoteCost(f.task);
  assert.equal(quote.costRmb, 0.19); assert.equal(quote.outputDurationSeconds, 16);
  assert.deepEqual(f.task.ycapiPlan.entries.map(entry => [entry.duration, entry.generationDuration, entry.params.duration]), [[15, 15, 15], [1, 4, 4]]);
  await f.runtime.execute(f.task, f.callbacks);
  assert.deepEqual(f.calls.compose[0].clips.map(clip => clip.duration), [15, 1]);
  assert.deepEqual(f.calls.save.filter(call => call.metadata.outputRole === 'segment').map(call => call.output.duration).sort((a, b) => a - b), [4, 15]);
});

test('H3 unsupported target or extra segment outputs cannot silently produce an arbitrary final', async t => {
  const f = await fixture(t, { model: h3Model, settings: { targetDuration: 241 } });
  await assert.rejects(f.runtime.quoteCost(f.task)); assert.equal(f.calls.generate.length, 0);
  const g = await fixture(t, { model: h3Model, settings: { targetDuration: 16 }, extraOutput: true }); await g.runtime.quoteCost(g.task);
  await assert.rejects(g.runtime.execute(g.task, g.callbacks), { code: 'YCAPI_OUTPUT_COUNT_MISMATCH' }); assert.equal(g.calls.compose.length, 0); assert(g.calls.save.length > 0);
});

test('dynamic video tools get explicit output seconds from exact supplier estimate', async t => {
  const model = { ...h3Model, id: 'ycapi-avatar', upstreamModelId: 'avatar', capabilities: {}, paramSchema: { prompt: { type: 'string' } } };
  const f = await fixture(t, { model });
  const quote = await f.runtime.quoteCost(f.task); assert.equal(quote.outputDurationSeconds, 5); assert.equal(quote.costRmb, 0.05);
  assert.equal(f.task.ycapiPlan.entries[0].params.duration, undefined);
  await f.runtime.execute(f.task, f.callbacks); assert.equal(f.task.metadata.ycapi.outputDurationSeconds, 5);
});

async function sourceToolFixture(t, id, sourceSeconds = 10) {
  const model = createYcapiCatalog().get('ycapi-' + id), f = await fixture(t, { model });
  const types = id === 'kling-avatar' ? ['image', 'audio'] : id === 'kling-lip-sync' ? ['video', 'audio'] : ['video'];
  for (const type of types) {
    const assetId = crypto.randomUUID(), bytes = Buffer.from('controlled timing reference: ' + assetId);
    await writeFile(join(f.dataDir, 'assets', assetId), bytes);
    f.store.assets.set(assetId, { id: assetId, name: 'source.' + ({ image: 'png', video: 'mp4', audio: 'wav' })[type], mime: ({ image: 'image/png', video: 'video/mp4', audio: 'audio/wav' })[type], size: bytes.length, ...(type !== 'audio' ? { width: 720, height: 720 } : {}), ...(type !== 'image' ? { duration: id === 'kling-lip-sync' && type === 'audio' ? 5 : sourceSeconds, fps: 24 } : {}) });
    f.task.assetIds.push(assetId);
  }
  return f;
}

test('source-length video tools reject a default five-second price for an actual ten-second source before freezing or generating', async t => {
  for (const id of ['kling-avatar', 'kling-lip-sync', 'aliyun-video-superres']) {
    const f = await sourceToolFixture(t, id), estimate = f.client.estimate;
    f.client.estimate = async input => ({ ...await estimate(input), priceBasis: { billing_unit: 'per_second', output_duration_sec: 5 } });
    await assert.rejects(f.runtime.quoteCost(f.task), { code: 'YCAPI_OUTPUT_DURATION_UNKNOWN' });
    assert.equal(f.task.ycapiPlan, undefined); assert.equal(f.calls.generate.length, 0);
    f.client.estimate = async input => ({ ...await estimate(input), priceBasis: { billing_unit: 'per_second', output_duration_sec: 10 } });
    const quote = await f.runtime.quoteCost(f.task); assert.equal(quote.outputDurationSeconds, 10); assert.equal(f.calls.generate.length, 0);
  }
});

test('source-length tools preserve real supplier fractional billing values without inventing a rounding policy', async t => {
  for (const [id, seconds] of [['kling-avatar', 5], ['kling-lip-sync', 5], ['aliyun-video-superres', 6]]) {
    const f = await sourceToolFixture(t, id, 5.17), estimate = f.client.estimate;
    f.client.estimate = async input => ({ ...await estimate(input), priceBasis: { billing_unit: 'per_second', output_duration_sec: seconds } });
    const quote = await f.runtime.quoteCost(f.task); assert.equal(quote.outputDurationSeconds, seconds); assert.equal(f.calls.generate.length, 0);
    const entry = f.task.ycapiPlan.entries[0]; assert.equal(entry.params[id === 'kling-avatar' ? 'audio_total_duration_sec' : 'video_total_duration_sec'], 5.17);
  }
});

test('explicit grok six-second request cannot silently use a ten-second supplier billing baseline', async t => {
  const model = createYcapiCatalog().get('ycapi-grok-imagine-video-special');
  const f = await fixture(t, { model, settings: { providerParams: { mode: 'text-to-video', duration: '6', resolution: '720p' } } }), estimate = f.client.estimate;
  f.client.estimate = async input => ({ ...await estimate(input), priceBasis: { billing_unit: 'per_call', output_duration_sec: 10 } });
  await assert.rejects(f.runtime.quoteCost(f.task), { code: 'YCAPI_OUTPUT_DURATION_UNKNOWN' });
  assert.equal(f.task.ycapiPlan, undefined); assert.equal(f.calls.generate.length, 0);
  f.client.estimate = async input => ({ ...await estimate(input), priceBasis: { billing_unit: 'per_call', output_duration_sec: 6 } });
  assert.equal((await f.runtime.quoteCost(f.task)).outputDurationSeconds, 6);
});

test('source-length physical validation does not require a 5.17-second video to last six rounded billing seconds', async t => {
  const f = await sourceToolFixture(t, 'aliyun-video-superres', 5.17), estimate = f.client.estimate;
  f.client.estimate = async input => ({ ...await estimate(input), priceBasis: { billing_unit: 'per_second', output_duration_sec: 6 } });
  f.media.probeOutput = async () => ({ duration: 5.17, audio: true, width: 640, height: 360 });
  f.media.probeVideoTrack = async () => ({ duration: 5.17 });
  const quote = await f.runtime.quoteCost(f.task); assert.equal(quote.outputDurationSeconds, 6);
  assert.equal(f.task.ycapiPlan.entries[0].sourceDurationSeconds, 5.17);
  const result = await f.runtime.execute(f.task, f.callbacks);
  assert.equal(result.outputs[0].duration, 5.17); assert.equal(f.task.metadata.ycapi.outputDurationSeconds, 6); assert.equal(f.calls.generate.length, 1);
});

test('fractional source physical checks still reject a genuinely short picture even if its audio lasts the source duration', async t => {
  const f = await sourceToolFixture(t, 'aliyun-video-superres', 5.17), estimate = f.client.estimate;
  f.client.estimate = async input => ({ ...await estimate(input), priceBasis: { billing_unit: 'per_second', output_duration_sec: 6 } });
  f.media.probeOutput = async () => ({ duration: 5.17, audio: true, width: 640, height: 360 });
  f.media.probeVideoTrack = async () => ({ duration: 4 });
  await f.runtime.quoteCost(f.task);
  await assert.rejects(f.runtime.execute(f.task, f.callbacks), { code: 'YCAPI_OUTPUT_TOO_SHORT' });
  assert.equal(f.calls.save.length, 0);
});

test('source physical-target recovery retains the approved target and does not submit or estimate a second time', async t => {
  const f = await sourceToolFixture(t, 'aliyun-video-superres', 5.17), estimate = f.client.estimate;
  f.client.estimate = async input => ({ ...await estimate(input), priceBasis: { billing_unit: 'per_second', output_duration_sec: 6 } });
  f.media.probeOutput = async () => ({ duration: 5.17, audio: true, width: 640, height: 360 });
  let short = true; f.media.probeVideoTrack = async () => ({ duration: short ? 4 : 5.17 });
  await f.runtime.quoteCost(f.task); const frozen = structuredClone(f.task.ycapiPlan);
  await assert.rejects(f.runtime.execute(f.task, f.callbacks), { code: 'YCAPI_OUTPUT_TOO_SHORT' });
  short = false;
  const result = await f.runtime.execute(f.task, { ...f.callbacks, resume: true });
  assert.equal(result.outputs[0].duration, 5.17); assert.equal(f.calls.generate.length, 1); assert.equal(f.calls.estimate.length, 1); assert.equal(f.calls.upload.length, 1);
  assert.equal(f.task.ycapiPlan.entries[0].sourceDurationSeconds, frozen.entries[0].sourceDurationSeconds); assert.equal(f.task.ycapiPlan.parameterFingerprint, frozen.parameterFingerprint);
});

test('a previously approved source-tool plan without the new physical field keeps its original request and fingerprint', async t => {
  const f = await sourceToolFixture(t, 'aliyun-video-superres', 5.17), estimate = f.client.estimate;
  f.client.estimate = async input => ({ ...await estimate(input), priceBasis: { billing_unit: 'per_second', output_duration_sec: 6 } });
  f.media.probeOutput = async () => ({ duration: 6, audio: true, width: 640, height: 360 }); f.media.probeVideoTrack = async () => ({ duration: 6 });
  await f.runtime.quoteCost(f.task);
  const plan = f.task.ycapiPlan; delete plan.entries[0].sourceDurationSeconds;
  const hash = createHash('sha256').update(JSON.stringify({ version: 1, model: plan.upstreamModelId, kind: plan.kind, outputCount: plan.outputCount, target: plan.outputDurationSeconds, assets: plan.assets, entries: plan.entries.map(entry => ({ step: entry.step, params: entry.params, duration: entry.duration, start: entry.start, end: entry.end })) })).digest('hex');
  plan.parameterFingerprint = hash; f.task.providerCost = { parameterFingerprint: hash, laneId: plan.laneId }; const params = structuredClone(plan.entries[0].params);
  await f.runtime.execute(f.task, f.callbacks);
  assert.equal(f.calls.estimate.length, 1); assert.deepEqual(f.calls.generate[0].params, params); assert.equal(plan.parameterFingerprint, hash); assert.equal(plan.entries[0].sourceDurationSeconds, undefined);
});

test('a wrong timed-source echo cannot quote another input even when an injected provider claims metadata is verified', async t => {
  const f = await sourceToolFixture(t, 'kling-avatar'), estimate = f.client.estimate;
  f.client.estimate = async input => ({ ...await estimate(input), priceBasis: { output_duration_sec: 10, reference_audio_sec: 5 } });
  await assert.rejects(f.runtime.quoteCost(f.task), { code: 'YCAPI_REFERENCE_DURATION_UNVERIFIED' });
  assert.equal(f.task.ycapiPlan, undefined); assert.equal(f.calls.generate.length, 0);
});

test('image-set module prompts and slots are preserved in exact quoted parameters', async t => {
  const f = await fixture(t); f.task.tool = 'image-set'; f.task.modules = [{ name: '包装', count: 2, prompt: 'Show package details' }, { name: '收尾', count: 1, prompt: 'Show CTA' }];
  await f.runtime.quoteCost(f.task);
  assert.equal(f.task.ycapiPlan.entries.length, 3); assert.match(f.task.ycapiPlan.entries[0].params.prompt, /Show package details/); assert.match(f.task.ycapiPlan.entries[2].params.prompt, /Show CTA/);
  const result = await f.runtime.execute(f.task, f.callbacks); assert.deepEqual(result.outputs.map(asset => [asset.moduleIndex, asset.itemIndex]), [[0, 0], [0, 1], [1, 0]]);
});

test('unrelated legacy and text tasks bypass catalog lookup and dynamic costs', async t => {
  const f = await fixture(t);
  f.modelCatalog.get = () => assert.fail('legacy jobs must not be sent to YCAPI catalog');
  for (const task of [{ tool: 'chat' }, { tool: 'director', settings: {} }, { tool: 'image', settings: { modelId: 'legacy-model' } }, { tool: 'director', model: { protocol: 'ycapi' }, settings: { modelId: 'ycapi-minimax-h3' } }, { tool: 'image-plan', model: { protocol: 'ycapi' }, settings: { modelId: 'ycapi-gpt-image-2' } }]) assert.equal(await f.runtime.quoteCost(task), undefined);
});

test('source image edit uploads the existing image first and deduplicates selected references', async t => {
  const f = await fixture(t); const first = crypto.randomUUID(), second = crypto.randomUUID();
  for (const id of [first, second]) { await writeFile(join(f.dataDir, 'assets', id), id); f.store.assets.set(id, { id, mime: 'image/png', name: 'source.png', size: id.length }); }
  f.task.sourceImageId = first; f.task.editInstruction = 'Make handle blue'; f.task.assetIds = [second, first];
  await f.runtime.quoteCost(f.task);
  const params = f.task.ycapiPlan.entries[0].params;
  assert.deepEqual(params.images, ['https://cdn.example.test/reference-1.png', 'https://cdn.example.test/reference-2.png']);
  assert.equal(f.calls.upload[0].file.bytes.toString(), first); assert.equal(f.calls.upload.length, 2); assert.match(params.prompt, /Make handle blue/);
});

test('a nonverified actualCostRmb cannot become a confirmed CNY settlement', async t => {
  const f = await fixture(t, { cnyActual: true }); await f.runtime.quoteCost(f.task); await f.runtime.execute(f.task, f.callbacks);
  f.task.ycapiPlan.entries[0].receipt.billing.cnyVerified = false;
  await f.runtime.execute(f.task, { ...f.callbacks, resume: true }); assert.equal(f.task.metadata.ycapi.actualCostRmb, undefined);
});

test('batch videos validate supplier output seconds for every independent entry', async t => {
  const model = { ...h3Model, paramSchema: { ...h3Model.paramSchema, count: { type: 'int', min: 1, max: 2, default: 2 } } };
  const f = await fixture(t, { model }); let i = 0;
  const estimate = f.client.estimate;
  f.client.estimate = async input => ({ ...await estimate(input), priceBasis: { output_duration_sec: ++i === 1 ? 15 : 14 } });
  await assert.rejects(f.runtime.quoteCost(f.task), { code: 'YCAPI_OUTPUT_DURATION_UNKNOWN' }); assert.equal(f.calls.generate.length, 0);
});

test('H3 hidden ratio uses actual video dimensions and canonical local resolution', async t => {
  const model = structuredClone(h3Model); delete model.paramSchema.aspect_ratio; model.paramSchema.resolution = { type: 'enum', enum: ['768p', '2k'], default: '768p' };
  for (const [resolution, expected] of [['768p', '768P'], ['2k', '2K']]) {
    const f = await fixture(t, { model, settings: { targetDuration: 16, providerParams: { resolution } }, probeDimensions: { width: 1000, height: 800 } });
    await f.runtime.quoteCost(f.task); await f.runtime.execute(f.task, f.callbacks);
    assert.equal(f.calls.compose[0].settings.ratio, '5:4'); assert.equal(f.calls.compose[0].settings.resolution, expected);
  }
});

test('video settlement uses confirmed billable seconds while asset preserves measured container duration', async t => {
  const f = await fixture(t, { model: h3Model });
  const probe = f.media.probeOutput;
  f.media.probeOutput = async (...args) => ({ ...await probe(...args), duration: 15.17 });
  await f.runtime.quoteCost(f.task); await f.runtime.execute(f.task, f.callbacks);
  assert.equal(f.task.metadata.ycapi.outputDurationSeconds, 15); assert.equal(f.task.outputs[0].duration, 15.17);
});

test('short picture tracks cannot be hidden behind a full-duration audio/container track', async t => {
  const f = await fixture(t, { model: h3Model }); f.media.probeVideoTrack = async () => ({ duration: 0.1 });
  await f.runtime.quoteCost(f.task);
  await assert.rejects(f.runtime.execute(f.task, f.callbacks), { code: 'YCAPI_OUTPUT_TOO_SHORT' }); assert.equal(f.calls.save.length, 0);
});

test('resume repairs provenance flags after a crash between asset save and metadata persistence', async t => {
  const f = await fixture(t); await f.runtime.quoteCost(f.task); await f.runtime.execute(f.task, f.callbacks);
  delete f.task.outputs[0].upstream; delete f.task.outputs[0].ycapi;
  await f.runtime.execute(f.task, { ...f.callbacks, resume: true });
  assert.equal(f.task.metadata.ycapi.outputCount, 1); assert.equal(f.task.outputs[0].ycapi, true); assert.equal(f.calls.generate.length, 1);
});

test('H3 single-segment target keeps native count fan-out instead of imposing the long-film count limit', async t => {
  const model = { ...h3Model, paramSchema: { ...h3Model.paramSchema, count: { type: 'int', min: 1, max: 50, default: 1 } } };
  const f = await fixture(t, { model, settings: { targetDuration: 5, count: 2 } });
  const quote = await f.runtime.quoteCost(f.task);
  assert.equal(quote.outputCount, 2); assert.equal(quote.outputDurationSeconds, 5); assert.equal(quote.costRmb, 0.1);
  assert.deepEqual(f.task.ycapiPlan.entries.map(entry => [entry.duration, entry.params.duration, entry.params.count]), [[5, 5, 1], [5, 5, 1]]);
  const result = await f.runtime.execute(f.task, f.callbacks); assert.equal(result.outputs.length, 2); assert.equal(f.calls.compose.length, 0); assert.equal(f.task.metadata.ycapi.outputDurationSeconds, 5);
});

test('H3 director requests only each segment visual/audio bindings and preserves frozen quote parameters', async t => {
  const model = structuredClone(h3Model); model.paramSchema.mode = { type: 'enum', enum: ['reference'], default: 'reference' };
  model.paramSchema.images = { type: 'upload', max_items: 9 }; model.paramSchema.audios = { type: 'upload', max_items: 3 };
  const f = await fixture(t, { model, settings: { targetDuration: 30 } });
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  for (const [index, id] of ids.entries()) { const bytes = Buffer.from(`trusted-${index}`); await writeFile(join(f.dataDir, 'assets', id), bytes); f.store.assets.set(id, { id, name: `ref${index}`, mime: index === 2 ? 'audio/mpeg' : 'image/png', size: bytes.length, ...(index === 2 ? { duration: 3 } : {}) }); }
  f.task.assetIds = ids;
  f.task.directorPlan = { title: 'Two separate locations', summary: 'Each shot uses only its approved location', audioAssetIds: [ids[2]], scenes: [
    { start: 0, end: 15, title: 'First', description: 'Show first location', camera: 'wide', prompt: 'Render first location only', assetIds: [ids[0]], speaker: 'A', dialogue: 'First line' },
    { start: 15, end: 30, title: 'Second', description: 'Show second location', camera: 'wide', prompt: 'Render second location only', assetIds: [ids[1]], speaker: 'B', dialogue: 'Second line' },
  ] };
  await f.runtime.quoteCost(f.task);
  const entries = f.task.ycapiPlan.entries;
  assert.deepEqual(entries[0].referenceAssetIds, [ids[0], ids[2]]); assert.deepEqual(entries[1].referenceAssetIds, [ids[1], ids[2]]);
  assert.deepEqual(entries[0].params.images, ['https://cdn.example.test/reference-1.png']); assert.deepEqual(entries[1].params.images, ['https://cdn.example.test/reference-2.png']);
  assert.match(entries[1].params.prompt, /<Picture 1>/); assert.doesNotMatch(entries[1].params.prompt, /<Picture 2>/); assert.match(entries[1].params.prompt, /\(S2\)/); assert.doesNotMatch(entries[1].params.prompt, /First line/);
  const frozen = entries.map(entry => structuredClone(entry.params)); await f.runtime.execute(f.task, f.callbacks);
  assert.deepEqual(f.calls.generate.map(call => call.params), frozen); assert.equal(f.calls.compose[0].settings.width, 640); assert.equal(f.calls.compose[0].settings.height, 360);
});

test('H3 native first-last controls preserve the entire approved frame pair for every segment', async t => {
  const model = structuredClone(h3Model); model.paramSchema.mode = { type: 'enum', enum: ['first-last'], default: 'first-last' }; model.paramSchema.images = { type: 'upload', max_items: 2 };
  const f = await fixture(t, { model, settings: { targetDuration: 30 } }); const ids = [crypto.randomUUID(), crypto.randomUUID()];
  for (const id of ids) { await writeFile(join(f.dataDir, 'assets', id), id); f.store.assets.set(id, { id, mime: 'image/png', size: id.length }); }
  f.task.assetIds = ids; f.task.assetRoles = { [ids[0]]: 'first-frame', [ids[1]]: 'last-frame' };
  f.task.directorPlan = { title: 'Frames', summary: 'Approved first and last frames', scenes: [0, 1].map(index => ({ start: index * 15, end: (index + 1) * 15, title: 'Frame', description: 'Follow frame', camera: 'static', prompt: 'Preserve frame identity', assetIds: [ids[index]], dialogue: '' })) };
  await f.runtime.quoteCost(f.task); assert(f.task.ycapiPlan.entries.every(entry => entry.params.images.length === 2));
});

test('H3 first-last prompt labels follow actual first-frame URL ordering even when selection is reversed', async t => {
  const model = structuredClone(h3Model); model.paramSchema.mode = { type: 'enum', enum: ['first-last'], default: 'first-last' }; model.paramSchema.images = { type: 'upload', max_items: 2 };
  const f = await fixture(t, { model, settings: { targetDuration: 5 } }); const [last, first] = [crypto.randomUUID(), crypto.randomUUID()];
  for (const id of [last, first]) { await writeFile(join(f.dataDir, 'assets', id), id); f.store.assets.set(id, { id, mime: 'image/png', size: id.length }); }
  f.task.assetIds = [last, first]; f.task.assetRoles = { [first]: 'first-frame', [last]: 'last-frame' }; f.task.prompt = 'Use @图片1 as ending and @图片2 as start';
  await f.runtime.quoteCost(f.task); const entry = f.task.ycapiPlan.entries[0];
  assert.deepEqual(entry.referenceAssetIds, [first, last]); assert.deepEqual(entry.params.images, ['https://cdn.example.test/reference-2.png', 'https://cdn.example.test/reference-1.png']);
  assert.match(entry.params.prompt, /Use <Picture 2> as ending and <Picture 1> as start/);
});

test('H3 director project can use 12 images when each of its 12 requests uses only one', async t => {
  const model = structuredClone(h3Model); model.paramSchema.mode = { type: 'enum', enum: ['reference'], default: 'reference' }; model.paramSchema.images = { type: 'upload', max_items: 9 };
  const f = await fixture(t, { model, settings: { targetDuration: 180 } });
  const ids = Array.from({ length: 12 }, () => crypto.randomUUID());
  for (const id of ids) { await writeFile(join(f.dataDir, 'assets', id), id); f.store.assets.set(id, { id, mime: 'image/png', size: id.length }); }
  f.task.assetIds = ids; f.task.directorPlan = { title: 'Twelve locations', summary: 'Each segment uses its own single approved image', scenes: ids.map((id, index) => ({ start: index * 15, end: (index + 1) * 15, title: `Location ${index}`, description: `Show location ${index}`, camera: 'wide', prompt: 'Follow this shot only', assetIds: [id], dialogue: '' })) };
  assert.deepEqual(f.runtime.validateTask(f.task), { kind: 'video', outputCount: 1, requestCount: 12 }); assert.equal(f.calls.upload.length, 0); assert.equal(f.calls.estimate.length, 0);
  await f.runtime.quoteCost(f.task); assert.equal(f.task.ycapiPlan.entries.length, 12); assert(f.task.ycapiPlan.entries.every(entry => entry.params.images.length === 1));
  const expected = f.task.ycapiPlan.entries.map(entry => structuredClone(entry.params));
  await f.runtime.execute(f.task, f.callbacks); assert.deepEqual(f.calls.generate.map(call => call.params), expected); assert.equal(f.calls.compose[0].settings.duration, 180);
});

test('H3 per-request limits remain strict before upload even when project asset totals are allowed', async t => {
  const model = structuredClone(h3Model); model.paramSchema.mode = { type: 'enum', enum: ['reference'], default: 'reference' }; model.paramSchema.images = { type: 'upload', max_items: 9 };
  const f = await fixture(t, { model, settings: { targetDuration: 30 } });
  const ids = Array.from({ length: 10 }, () => crypto.randomUUID());
  for (const id of ids) f.store.assets.set(id, { id, mime: 'image/png', size: 10 });
  f.task.assetIds = ids; f.task.directorPlan = { title: 'Overloaded shot', summary: 'Ten images cannot be sent in one H3 request', scenes: [0, 1].map(index => ({ start: index * 15, end: (index + 1) * 15, title: 'Shot', description: 'All references', camera: 'wide', prompt: 'Use all', assetIds: ids, dialogue: '' })) };
  assert.throws(() => f.runtime.validateTask(f.task), /0–9|需.*9/);
  await assert.rejects(f.runtime.quoteCost(f.task), /0–9|需.*9/); assert.equal(f.calls.upload.length, 0); assert.equal(f.calls.estimate.length, 0);
});

test('H3 cannot silently drop an approved dialogue that crosses the 15-second generation boundary', async t => {
  const f = await fixture(t, { model: h3Model, settings: { targetDuration: 30 } });
  f.task.directorPlan = { title: 'One long line', summary: 'The confirmed line must not disappear', scenes: [{ start: 0, end: 30, title: 'Continuous shot', description: 'Show the product', camera: 'wide', prompt: 'Keep one continuous shot', assetIds: [], dialogue: 'This approved line must be spoken.' }] };
  assert.throws(() => f.runtime.validateTask(f.task), { code: 'YCAPI_DIRECTOR_DIALOGUE_BOUNDARY' });
  await assert.rejects(f.runtime.quoteCost(f.task), /15 秒.*拆镜.*单独配音/); assert.equal(f.calls.upload.length, 0); assert.equal(f.calls.estimate.length, 0); assert.equal(f.calls.generate.length, 0);
  f.task.directorPlan.scenes[0].dialogue = ''; assert.equal(f.runtime.validateTask(f.task).requestCount, 2);
  f.task.directorPlan.scenes[0].dialogue = 'Explicitly muted dialogue'; f.task.settings.audio = false;
  assert.equal(f.runtime.validateTask(f.task).requestCount, 2, 'an explicitly silent render does not promise spoken dialogue');
});

const directedScenes = (ranges, spoken = ranges.map(() => true)) => ({ title: 'Approved continuous story', summary: 'Preserve confirmed shot boundaries and complete lines', audioAssetIds: [], scenes: ranges.map(([start, end], index) => ({ start, end, title: `Shot ${index + 1}`, description: 'The same white cup remains on the table', camera: 'static', prompt: 'Maintain the approved cup and continue the action.', assetIds: [], dialogue: spoken[index] ? `Approved line ${index + 1}.` : '' })) });

test('H3 aligns a crossing approved line to shot boundaries without rewriting the director plan', async t => {
  const f = await fixture(t, { model: h3Model, settings: { targetDuration: 25 } });
  f.task.directorPlan = directedScenes([[0, 8], [8, 16], [16, 25]], [false, true, false]);
  const approved = structuredClone(f.task.directorPlan);
  await f.runtime.quoteCost(f.task);
  assert.deepEqual(f.task.ycapiPlan.entries.map(entry => [entry.start, entry.end, entry.duration, entry.params.duration]), [[0, 8, 8, 8], [8, 16, 8, 8], [16, 25, 9, 9]]);
  assert.deepEqual(f.task.directorPlan, approved);
  assert.equal(f.task.ycapiPlan.entries.map(entry => entry.params.prompt).join('\n').split('Approved line 2.').length - 1, 1, 'the full confirmed line is sent exactly once');
  const frozen = f.task.ycapiPlan.entries.map(entry => structuredClone(entry.params));
  await f.runtime.execute(f.task, f.callbacks);
  assert.deepEqual(f.calls.generate.map(call => call.params), frozen);
  assert.deepEqual(f.calls.compose[0].clips.map(clip => [clip.start, clip.end]), [[0, 8], [8, 16], [16, 25]]);
});

test('H3 fractional director boundaries keep exact trim spans while quoting integer native seconds', async t => {
  const f = await fixture(t, { model: h3Model, settings: { targetDuration: 25 } });
  f.task.directorPlan = directedScenes([[0, 8.2], [8.2, 16.3], [16.3, 25]]);
  await f.runtime.quoteCost(f.task);
  const entries = f.task.ycapiPlan.entries;
  assert.deepEqual(entries.map(entry => [entry.start, entry.end, entry.generationDuration, entry.params.duration]), [[0, 8.2, 9, 9], [8.2, 16.3, 9, 9], [16.3, 25, 9, 9]]);
  assert.equal(entries.reduce((sum, entry) => sum + entry.duration, 0), 25);
  assert.equal(entries.reduce((sum, entry) => sum + entry.generationDuration, 0), 27);
  await f.runtime.execute(f.task, f.callbacks);
  assert.deepEqual(f.calls.compose[0].clips.map(clip => [clip.start, clip.end, clip.duration]), entries.map(entry => [entry.start, entry.end, entry.duration]));
  assert.equal(f.calls.compose[0].settings.duration, 25);
});

test('H3 refuses approved dialogue requiring more than 16 segments before uploads or estimates', async t => {
  const f = await fixture(t, { model: h3Model, settings: { targetDuration: 240 } });
  f.task.directorPlan = directedScenes(Array.from({ length: 30 }, (_, index) => [index * 8, (index + 1) * 8]));
  assert.throws(() => f.runtime.validateTask(f.task), { code: 'YCAPI_DIRECTOR_SEGMENT_LIMIT' });
  await assert.rejects(f.runtime.quoteCost(f.task), { code: 'YCAPI_DIRECTOR_SEGMENT_LIMIT' });
  assert.equal(f.calls.upload.length, 0); assert.equal(f.calls.estimate.length, 0); assert.equal(f.calls.generate.length, 0);
});

test('H3 shot-end preference falls back to safe silent cuts when a film fits within 16 segments', async t => {
  const f = await fixture(t, { model: h3Model, settings: { targetDuration: 180 } });
  f.task.directorPlan = directedScenes(Array.from({ length: 18 }, (_, index) => [index * 10, (index + 1) * 10]), Array.from({ length: 18 }, (_, index) => index === 1));
  const approved = structuredClone(f.task.directorPlan);
  await f.runtime.quoteCost(f.task);
  const entries = f.task.ycapiPlan.entries;
  assert.equal(entries.length, 13); assert.equal(entries[0].end, 10); assert.equal(entries[1].end, 25);
  assert.equal(entries.at(-1).end, 180); assert(entries.every(entry => entry.duration <= 15 && entry.generationDuration <= 15));
  assert.equal(entries.map(entry => entry.params.prompt).join('\n').split('Approved line 2.').length - 1, 1);
  assert.deepEqual(f.task.directorPlan, approved);
});

test('H3 composed estimates reject changed effective parameters or unverified segment billing seconds', async t => {
  for (const change of [
    (estimate, params) => ({ ...estimate, effectiveParams: { ...params, duration: 14 } }),
    estimate => ({ ...estimate, priceBasis: { output_duration_sec: 14 } }),
    estimate => ({ ...estimate, priceBasis: {} }),
  ]) {
    const f = await fixture(t, { model: h3Model, settings: { targetDuration: 240 } }), estimate = f.client.estimate;
    f.client.estimate = async input => change(await estimate(input), input.params);
    await assert.rejects(f.runtime.quoteCost(f.task), error => ['YCAPI_PARAMETERS_ADJUSTED', 'YCAPI_OUTPUT_DURATION_UNKNOWN'].includes(error.code));
    assert.equal(f.calls.generate.length, 0); assert.equal(f.task.ycapiPlan, undefined);
  }
});

test('H3 without a staged target requires quoted seconds to match its native15-second request', async t => {
  const f = await fixture(t, { model: h3Model, settings: { duration: 15 } }), estimate = f.client.estimate;
  f.client.estimate = async input => ({ ...await estimate(input), effectiveParams: structuredClone(input.params), priceBasis: { output_duration_sec: 4 } });
  await assert.rejects(f.runtime.quoteCost(f.task), { code: 'YCAPI_OUTPUT_DURATION_UNKNOWN' });
  assert.equal(f.calls.estimate[0].params.duration, 15); assert.equal(f.calls.generate.length, 0); assert.equal(f.task.ycapiPlan, undefined);
  const g = await fixture(t, { model: h3Model, settings: { duration: 15 } }), validEstimate = g.client.estimate;
  g.client.estimate = async input => ({ ...await validEstimate(input), effectiveParams: structuredClone(input.params), priceBasis: { output_duration_sec: '15' } });
  const quote = await g.runtime.quoteCost(g.task);
  assert.equal(quote.outputDurationSeconds, 15); assert.equal(g.task.ycapiPlan.entries[0].generationDuration, 15); assert.equal(g.calls.generate.length, 0);
});

test('H3 estimate echoes accept schema numeric strings without weakening media or prompt equality', async t => {
  const model = structuredClone(h3Model); model.paramSchema.duration = { type: 'enum', enum: ['4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15'], default: '15' };
  const f = await fixture(t, { model, settings: { targetDuration: 30 } }), estimate = f.client.estimate;
  f.client.estimate = async input => ({ ...await estimate(input), effectiveParams: { ...input.params, duration: Number(input.params.duration) } });
  const quote = await f.runtime.quoteCost(f.task);
  assert.equal(quote.outputDurationSeconds, 30); assert(f.task.ycapiPlan.entries.every(entry => entry.params.duration === '15'));
  const g = await fixture(t, { model, settings: { targetDuration: 30 } }), otherEstimate = g.client.estimate;
  g.client.estimate = async input => ({ ...await otherEstimate(input), effectiveParams: { ...input.params, prompt: input.params.prompt + ' changed' } });
  await assert.rejects(g.runtime.quoteCost(g.task), { code: 'YCAPI_PARAMETERS_ADJUSTED' }); assert.equal(g.calls.generate.length, 0);
});

test('H3 effective reference arrays must preserve the approved upload order', async t => {
  const model = structuredClone(h3Model); model.paramSchema.mode = { type: 'enum', enum: ['reference'], default: 'reference' }; model.paramSchema.images = { type: 'upload', max_items: 9 };
  const f = await fixture(t, { model, settings: { targetDuration: 30 } });
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  for (const id of ids) { await writeFile(join(f.dataDir, 'assets', id), id); f.store.assets.set(id, { id, mime: 'image/png', size: id.length }); }
  f.task.assetIds = ids;
  const estimate = f.client.estimate;
  f.client.estimate = async input => ({ ...await estimate(input), effectiveParams: { ...input.params, images: [...input.params.images].reverse() } });
  await assert.rejects(f.runtime.quoteCost(f.task), { code: 'YCAPI_PARAMETERS_ADJUSTED' }); assert.equal(f.calls.generate.length, 0);
});

test('H3 saved approved grid resumes original request bodies without replanning or requoting', async t => {
  const f = await fixture(t, { model: h3Model, settings: { targetDuration: 25 } });
  f.task.directorPlan = directedScenes([[0, 8], [8, 16], [16, 25]], [false, false, false]);
  await f.runtime.quoteCost(f.task);
  // The old 15-second grid remains authoritative for accepted work even though
  // the director has different shot boundaries. Recovery consumes the plan.
  const oldPlan = structuredClone(f.task.ycapiPlan);
  f.task.checkpoint = { startedAt: 'fixture', pending: {}, taskIds: Object.fromEntries(oldPlan.entries.map(entry => [entry.step, `accepted_${entry.step.replace(':', '_')}`])), results: {}, completed: {}, outputs: {} };
  const resumed = [];
  const callbacks = { ...f.callbacks, checkpoint: async (step, _create, query) => { resumed.push(step); return query(`accepted_${step.replace(':', '_')}`); } };
  f.media.download = async () => ({ name: `${crypto.randomUUID()}.mp4`, url: `/api/outputs/${crypto.randomUUID()}.mp4`, actualDuration: 15 });
  f.client.estimate = async () => assert.fail('resume must never re-estimate or plan a different split');
  await f.runtime.execute(f.task, { ...callbacks, resume: true });
  assert.equal(f.calls.generate.length, 0); assert.equal(f.calls.estimate.length, oldPlan.entries.length);
  assert.deepEqual(f.task.ycapiPlan.entries.map(({ start, end, params }) => ({ start, end, params })), oldPlan.entries.map(({ start, end, params }) => ({ start, end, params })));
  assert.deepEqual(resumed, oldPlan.entries.map(entry => entry.step));
});

test('H3 explicit silence removes audio references and confirmed speech from each native director request', async t => {
  const model = structuredClone(h3Model); delete model.paramSchema.generate_audio;
  model.paramSchema.mode = { type: 'enum', enum: ['reference'], default: 'reference' };
  model.paramSchema.images = { type: 'upload', max_items: 9 }; model.paramSchema.audios = { type: 'upload', max_items: 3 };
  const f = await fixture(t, { model, settings: { targetDuration: 30, audio: false } });
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  for (const [index, id] of ids.entries()) { await writeFile(join(f.dataDir, 'assets', id), id); f.store.assets.set(id, { id, mime: index ? 'audio/mpeg' : 'image/png', size: id.length, ...(index ? { duration: 3 } : {}) }); }
  f.task.assetIds = ids;
  f.task.directorPlan = directedScenes([[0, 15], [15, 30]]);
  f.task.directorPlan.audioAssetIds = [ids[1]]; f.task.directorPlan.scenes.forEach(scene => scene.assetIds = [ids[0]]);
  await f.runtime.quoteCost(f.task);
  for (const entry of f.task.ycapiPlan.entries) {
    assert.deepEqual(entry.referenceAssetIds, [ids[0]]); assert.equal(entry.params.audios, undefined); assert.equal(entry.params.generate_audio, undefined);
    assert.doesNotMatch(entry.params.prompt, /Approved line|<Audio 1>/); assert.match(entry.params.prompt, /Silent output/);
  }
  await f.runtime.execute(f.task, f.callbacks); assert.equal(f.calls.compose[0].settings.audio, false);
});

test('H3 single output is locally muted with dimensions and picture duration verified before saving', async t => {
  const model = structuredClone(h3Model); delete model.paramSchema.generate_audio;
  const f = await fixture(t, { model, settings: { targetDuration: 4, audio: false } }); let muteCalls = 0;
  f.media.probeOutput = async output => ({ duration: 4, audio: output.muted !== true, width: 640, height: 360 });
  f.media.probeVideoTrack = async () => ({ duration: 4, packets: 120 });
  f.media.mute = async output => { muteCalls++; return { ...output, muted: true }; };
  await f.runtime.quoteCost(f.task); const frozen = structuredClone(f.task.ycapiPlan.entries[0].params);
  const result = await f.runtime.execute(f.task, f.callbacks);
  assert.equal(muteCalls, 1); assert.equal(result.outputs[0].muted, true); assert.equal(result.outputs[0].width, 640); assert.equal(result.outputs[0].duration, 4);
  assert.deepEqual(f.calls.generate[0].params, frozen); assert.equal(frozen.generate_audio, undefined);
});

test('H3 already silent single output avoids processing; unsuccessful local mute cannot be saved as silent', async t => {
  const model = structuredClone(h3Model); delete model.paramSchema.generate_audio;
  const f = await fixture(t, { model, settings: { targetDuration: 4, audio: false } });
  f.media.probeOutput = async () => ({ duration: 4, audio: false, width: 640, height: 360 });
  f.media.mute = async () => assert.fail('already silent source must be preserved');
  await f.runtime.quoteCost(f.task); await f.runtime.execute(f.task, f.callbacks); assert.equal(f.calls.save.length, 1);
  const g = await fixture(t, { model, settings: { targetDuration: 4, audio: false } });
  g.media.probeOutput = async () => ({ duration: 4, audio: true, width: 640, height: 360 });
  g.media.probeVideoTrack = async () => ({ duration: 4, packets: 120 });
  g.media.mute = async output => output;
  await g.runtime.quoteCost(g.task);
  await assert.rejects(g.runtime.execute(g.task, g.callbacks), { code: 'YCAPI_MUTE_UNVERIFIED' }); assert.equal(g.calls.save.length, 0); assert.equal(g.calls.generate.length, 1);
});
