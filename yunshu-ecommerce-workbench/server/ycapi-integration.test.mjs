import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { createCreativeTools } from './creative-tools.mjs';
import { createProvider } from './providers/index.mjs';
import { Store } from './store.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(120)]);
const TEST_KEY = 'synthetic-ycapi-loopback-key';
const imageInput = count => ({ tool: 'image', prompt: 'An illustrated white mug', assetIds: [], settings: { modelId: 'ycapi-gpt-image-2', providerParams: { count, resolution: '1K', quality: 'low', output_format: 'png', mode: 'text-to-image' } } });
const videoInput = () => ({ tool: 'video', prompt: 'A white mug rotates slowly', assetIds: [], settings: { modelId: 'ycapi-minimax-h3', providerParams: { mode: 'text-to-video', duration: 4, resolution: '768p', aspect_ratio: '16:9', count: 1 } } });

async function fixture(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-ycapi-integration-'));
  const state = { requests: [], submissions: 0, active: 0, maximum: 0, taskNumber: 0, taskRecords: new Map(), failPoll: options.failPoll === true, ambiguous: options.ambiguous === true };
  const upstream = createServer(async (request, response) => {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? request.url === '/v1/files' ? { multipartBytes: Buffer.concat(chunks).length } : JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    state.requests.push({ method: request.method, path: request.url, body });
    assert.equal(request.headers.authorization, `Bearer ${TEST_KEY}`);
    response.setHeader('content-type', 'application/json');
    if (request.url === '/v1/files') { const suffix = options.distinctUploads ? `-${state.requests.filter(item => item.path === '/v1/files').length}` : ''; response.end(JSON.stringify({ url: `https://references.example.invalid/controlled-source${suffix}.png` })); return; }
    if (request.url === '/v1/pricing-estimate') {
      if (options.unverifiedPrice) { response.end(JSON.stringify({ billing_mode: 'fixed_amount', channels: [{ lane: `${body.model}@LOOP:default`, is_delivery_head: true }] })); return; }
      const seconds = Number(body.params.duration || 0);
      response.end(JSON.stringify({ effective_total_rmb: seconds ? seconds * 0.01 : 0.2, required_freeze_rmb: seconds ? seconds * 0.01 : 0.2, billing_mode: 'fixed_amount', price_basis: { billing_unit: seconds ? 'per_second' : 'per_call', ...(seconds ? { output_duration_sec: seconds } : {}) }, channels: [{ lane: `${body.model}@LOOP:default`, is_delivery_head: true }] })); return;
    }
    if (request.url === '/api/v1/model-runtime/invoke' || request.url === '/v1/videos/generations') {
      state.submissions++;
      if (options.rejectAfterFirst && state.submissions > 1) { response.statusCode = 400; response.end(JSON.stringify({ error: 'controlled refusal before accepting remaining step' })); return; }
      if (options.rejectStatus) { response.statusCode = options.rejectStatus; response.end(JSON.stringify({ error: 'controlled explicit supplier refusal' })); return; }
      state.active++; state.maximum = Math.max(state.maximum, state.active);
      if (state.ambiguous) { response.destroy(); return; }
      const id = `loop_task_${++state.taskNumber}`, kind = body.modality || 'video';
      state.taskRecords.set(id, { id, kind, duration: body.params?.duration || body.duration || 4, polls: 0, finished: false });
      response.end(JSON.stringify({ task_id: id, status: 'pending' })); return;
    }
    const match = /\/(?:tasks)\/(loop_task_\d+)$/.exec(request.url);
    if (match) {
      const task = state.taskRecords.get(match[1]);
      if (!task) { response.statusCode = 404; response.end('{}'); return; }
      if (state.failPoll) { response.statusCode = 503; response.end(JSON.stringify({ error: 'controlled transient query problem' })); return; }
      task.polls++;
      if (task.polls <= (options.pendingPolls ?? 1)) { await delay(options.pollDelayMs ?? 3); response.end(JSON.stringify({ task_id: task.id, status: 'processing', is_final: false, progress_available: false, progress: null })); return; }
      if (!task.finished) { task.finished = true; state.active--; }
      const multi = options.multipleOutputs && task.kind === 'image' ? { result: { images: [0, 1].map(index => ({ url: `https://artifacts.example.invalid/${task.id}-${index}.png` })) } } : {};
      response.end(JSON.stringify({ task_id: task.id, status: 'completed', is_final: true, output_url: `https://artifacts.example.invalid/${task.id}.${task.kind === 'video' ? 'mp4' : 'png'}`, ...multi, billing: { actual_cost_credits: 0.2, actual_cost_micro_usd: 500 }, metadata: { supplier_unit_cost: 0.2 } })); return;
    }
    response.statusCode = 404; response.end(JSON.stringify({ error: 'unrecognized fixture route' }));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamBase = `http://127.0.0.1:${upstream.address().port}`;
  const fetchImpl = async (address, init) => {
    const url = new URL(address);
    assert.equal(url.origin, upstreamBase, `Unexpected external request ${url.origin}`);
    return fetch(address, init);
  };
  const mediaFiles = {
    async ready() {},
    async download(address, kind) {
      const id = /\/(loop_task_\d+)(?:-\d+)?\./.exec(address)?.[1]; assert(id, 'only controlled fixture artifacts are downloadable');
      if (options.failSecondOutput && /-1\.png$/.test(address)) { options.failSecondOutput = false; throw new Error('controlled second-artifact local download failure'); }
      return { bytes: kind === 'image' ? PNG : MP4, name: `${crypto.randomUUID()}.${kind === 'image' ? 'png' : 'mp4'}`, url: `/api/outputs/${crypto.randomUUID()}.${kind === 'image' ? 'png' : 'mp4'}`, duration: state.taskRecords.get(id)?.duration || 4 };
    },
    async probeOutput(output) { return { duration: output.duration || 4, width: 1024, height: 576, audio: true }; },
  };
  const config = { ycapi: { enabled: true, baseUrl: upstreamBase, apiKey: TEST_KEY, pollMs: 1, timeoutMs: 1000, maxWaitMs: 3000 }, commerce: { billing: { enabled: options.billingEnabled === true, creditsPerCny: 1000 }, ...(options.billingEnabled || options.testCredits ? { redeemCodes: [{ id: 'integration-credit', codeHash: createHash('sha256').update('INTEGRATION-CREDITS').digest('hex'), credits: options.credits ?? 100000, days: 30 }] } : {}) } };
  let app;
  const start = async () => { app = await createApp({ dataDir, providerMode: 'live', providerConfig: config, fetchImpl, mediaFiles, ossArtifactBridge: null }); await app.listen(0); };
  await start();
  const base = () => `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await app?.close(); await new Promise(resolve => { upstream.close(resolve); upstream.closeAllConnections(); }); await rm(dataDir, { recursive: true, force: true }); });
  const api = async (path, { method = 'GET', body, status = 200 } = {}) => {
    const response = await fetch(base() + '/api' + path, { method, ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const data = await response.json(); assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(data)}`); return data;
  };
  const wait = async id => {
    for (let attempt = 0; attempt < 300; attempt++) { const task = await api(`/creative/jobs/${id}`); if (!['queued', 'running'].includes(task.status)) return task; await delay(5); }
    assert.fail('controlled integration job timed out');
  };
  return { get app() { return app; }, state, config, fetchImpl, mediaFiles, dataDir, api, wait, async restart() { await app.close(); app = null; await start(); } };
}

test('createApp quote confirmation and fresh parse retain exact YCAPI price and parameter fingerprint', async t => {
  const f = await fixture(t);
  const input = imageInput(2);
  const quote = await f.api('/creative/quote', { method: 'POST', body: input });
  assert.equal(quote.pricing.totalRmb, 0.6); assert.equal(quote.pricing.outputCount, 2); assert.equal(quote.requiresConfirmation, true);
  await f.api('/creative/jobs', { method: 'POST', body: input, status: 409 }); assert.equal(f.state.submissions, 0);
  await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: '0'.repeat(64) }, status: 409 }); assert.equal(f.state.submissions, 0);
  const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 });
  const finished = await f.wait(started.id);
  assert.equal(finished.status, 'succeeded', finished.error); assert.equal(finished.outputs.length, 2); assert.equal(f.state.submissions, 2);
  assert(!JSON.stringify(finished).includes('PLAN_CHANGED')); assert(!JSON.stringify(finished).includes(TEST_KEY));
  const internal = f.app.store.maps.creativeJobs.get(started.id);
  assert.equal(internal.providerCost.parameterFingerprint, internal.ycapiPlan.parameterFingerprint);
  assert.deepEqual(Object.values(internal.checkpoint.taskIds).sort(), ['loop_task_1', 'loop_task_2']);
  assert(internal.checkpoint.results['image:0:0'].ycapiOutputs.length > 0); assert(internal.checkpoint.results['image:0:0'].billing);
});

test('live billing rejects unverified prices and insufficient funds before generation, then reserves one shared wallet atomically at 1000 credits per CNY', async t => {
  const unpriced = await fixture(t, { billingEnabled: true, unverifiedPrice: true });
  await unpriced.api('/creative/quote', { method: 'POST', body: imageInput(1), status: 503 });
  await unpriced.api('/creative/jobs', { method: 'POST', body: { ...imageInput(1), quoteFingerprint: '0'.repeat(64) }, status: 503 });
  assert.equal(unpriced.state.submissions, 0); assert.deepEqual(await unpriced.api('/account/credit-reservations'), []);
  const f = await fixture(t, { billingEnabled: true, credits: 500 }), input = imageInput(1);
  const unfunded = await f.api('/creative/quote', { method: 'POST', body: input }); assert.equal(unfunded.pricing.totalRmb, 0.3); assert.equal(unfunded.credits, 300); assert.equal(unfunded.sufficientBalance, false);
  const insufficient = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: unfunded.fingerprint }, status: 402 }); assert.equal(insufficient.code, 'INSUFFICIENT_CREDITS'); assert.equal(f.state.submissions, 0);
  await f.api('/account/redeem', { method: 'POST', body: { code: 'INTEGRATION-CREDITS' } });
  const quote = await f.api('/creative/quote', { method: 'POST', body: input }); assert.equal(quote.availableCredits, 500);
  const address = `http://127.0.0.1:${f.app.server.address().port}/api/creative/jobs`, body = JSON.stringify({ ...input, quoteFingerprint: quote.fingerprint });
  const responses = await Promise.all([fetch(address, { method: 'POST', headers: { 'content-type': 'application/json' }, body }), fetch(address, { method: 'POST', headers: { 'content-type': 'application/json' }, body })]);
  const results = await Promise.all(responses.map(async response => ({ status: response.status, data: await response.json() })));
  assert.deepEqual(results.map(result => result.status).sort(), [202, 402]); assert.equal(results.find(result => result.status === 402).data.code, 'INSUFFICIENT_CREDITS');
  const accepted = results.find(result => result.status === 202).data, done = await f.wait(accepted.id);
  assert.equal(done.status, 'succeeded', done.error); assert.equal(done.billing.actualCredits, 300); assert.equal(f.state.submissions, 1);
  assert.equal((await f.api('/account/summary')).balance, 200); assert.equal((await f.api('/account/credit-reservations')).length, 1);
  await f.restart(); assert.equal((await f.api('/account/summary')).balance, 200); assert.equal(f.state.submissions, 1);
});

test('createApp batch execution enforces 16 global active upstream image tasks', async t => {
  const f = await fixture(t, { pendingPolls: 3, pollDelayMs: 5 });
  const input = imageInput(30); const quote = await f.api('/creative/quote', { method: 'POST', body: input });
  const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 });
  const finished = await f.wait(started.id);
  assert.equal(finished.status, 'succeeded', finished.error); assert.equal(finished.outputs.length, 30); assert.equal(f.state.submissions, 30);
  assert(f.state.maximum <= 16, `observed ${f.state.maximum} active upstream tasks`); assert.equal(f.state.maximum, 16);
});

test('accepted video survives restart and resumes only GETs with the original task and reserved quote', async t => {
  const f = await fixture(t, { failPoll: true }); const input = videoInput();
  const quote = await f.api('/creative/quote', { method: 'POST', body: input }); assert.equal(quote.pricing.totalRmb, 0.44);
  const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 });
  const failed = await f.wait(started.id); assert.equal(failed.status, 'failed'); assert.equal(f.state.submissions, 1); assert.equal(failed.recovery.available, true);
  const before = f.app.store.maps.creativeJobs.get(started.id); const taskId = before.checkpoint.taskIds.video, parameterFingerprint = before.providerCost.parameterFingerprint;
  const estimatesBefore = f.state.requests.filter(request => request.path === '/v1/pricing-estimate').length;
  assert.equal(failed.billing.status, 'exempt'); f.config.commerce.billing.enabled = true;
  await f.restart(); f.state.failPoll = false;
  const resumeQuote = await f.api(`/creative/jobs/${started.id}/quote`, { method: 'POST', body: { action: 'resume' } }); assert.equal(resumeQuote.chargeable, false);
  await f.api(`/creative/jobs/${started.id}/resume`, { method: 'POST', body: {}, status: 202 });
  const finished = await f.wait(started.id); assert.equal(finished.status, 'succeeded', finished.error); assert.equal(finished.outputs.length, 1); assert.equal(f.state.submissions, 1);
  assert.equal(f.state.requests.filter(request => request.path === '/v1/pricing-estimate').length, estimatesBefore);
  const after = f.app.store.maps.creativeJobs.get(started.id); assert.equal(after.checkpoint.taskIds.video, taskId); assert.equal(after.providerCost.parameterFingerprint, parameterFingerprint);
  assert.equal((await f.api('/account/summary')).balance, 0); assert.deepEqual(await f.api('/account/credit-reservations'), []);
});

test('a historical exempt partial task cannot use its old zero-credit quote to submit new work after billing is enabled', async t => {
  const f = await fixture(t, { rejectAfterFirst: true, failPoll: true, testCredits: true }), input = imageInput(2);
  const oldQuote = await f.api('/creative/quote', { method: 'POST', body: input }); assert.equal(oldQuote.credits, 0); assert.equal(oldQuote.enabled, false);
  const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: oldQuote.fingerprint }, status: 202 }), failed = await f.wait(started.id);
  assert.equal(failed.billing.status, 'exempt'); assert.equal(failed.recovery.available, true); assert.equal(failed.recovery.requiresNewSubmissions, true);
  const original = f.app.store.maps.creativeJobs.get(started.id), originalPlan = structuredClone(original.ycapiPlan), originalPrice = structuredClone(original.providerCost), submissions = f.state.submissions;
  f.config.commerce.billing.enabled = true; await f.restart(); f.state.failPoll = false;
  const quotes = await f.api(`/creative/jobs/${started.id}/quote`, { method: 'POST', body: { action: 'resume' }, status: 503 }); assert.equal(quotes.code, 'YCAPI_PRICE_UNAVAILABLE');
  const resume = () => f.api(`/creative/jobs/${started.id}/resume`, { method: 'POST', body: { allowNewSubmissions: true, quoteFingerprint: oldQuote.fingerprint }, status: 503 });
  await resume(); assert.equal((await f.api('/account/summary')).balance, 0); assert.equal(f.state.submissions, submissions);
  await f.api('/account/redeem', { method: 'POST', body: { code: 'INTEGRATION-CREDITS' } }); await resume();
  assert.equal((await f.api('/account/summary')).balance, 100000); assert.deepEqual(await f.api('/account/credit-reservations'), []); assert.equal(f.state.submissions, submissions);
  const saved = f.app.store.maps.creativeJobs.get(started.id); assert.deepEqual(saved.ycapiPlan, originalPlan); assert.deepEqual(saved.providerCost, originalPrice);
});

test('ambiguous submission remains blocked after restart and cannot create a second supplier generation', async t => {
  const f = await fixture(t, { ambiguous: true }); const input = imageInput(1); const quote = await f.api('/creative/quote', { method: 'POST', body: input });
  const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 });
  const failed = await f.wait(started.id); assert.equal(failed.status, 'failed'); assert.equal(failed.recovery.available, false); assert.equal(failed.recovery.code, 'AMBIGUOUS_UPSTREAM_SUBMISSION'); assert.equal(f.state.submissions, 1);
  const originalRequestId = f.app.store.maps.creativeJobs.get(started.id).ycapiPlan.entries[0].clientRequestId;
  await f.restart();
  await f.api(`/creative/jobs/${started.id}/resume`, { method: 'POST', body: {}, status: 409 });
  assert.equal(f.state.submissions, 1); assert.equal(f.app.store.maps.creativeJobs.get(started.id).ycapiPlan.entries[0].clientRequestId, originalRequestId);
});

test('public tasks and asset records omit procurement lanes, receipts and supplier output locations', async t => {
  const f = await fixture(t); const input = imageInput(1); const quote = await f.api('/creative/quote', { method: 'POST', body: input });
  const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 }); const finished = await f.wait(started.id);
  assert.equal(finished.status, 'succeeded', finished.error);
  for (const value of [finished, await f.api('/creative/jobs'), await f.api('/assets')]) assert.doesNotMatch(JSON.stringify(value), /LOOP:default|actual_cost_|supplier_unit_cost|artifacts\.example\.invalid|parameterFingerprint|reserveCostRmb|ycapiPlan/);
});

test('createCreativeTools real modules validate, quote and execute without an app-specific adapter', async t => {
  const f = await fixture(t);
  const directory = join(f.dataDir, 'direct'); await mkdir(directory);
  const store = new Store(directory); await store.init(); t.after(() => store.close());
  const provider = createProvider({ mode: 'live', dataDir: directory, config: f.config, fetchImpl: f.fetchImpl, mediaFiles: f.mediaFiles });
  const creative = createCreativeTools({ store, provider, dataDir: directory, config: f.config, fetchImpl: f.fetchImpl });
  const task = creative.validate(imageInput(2)); task.id = crypto.randomUUID();
  const price = await creative.quoteCost(task); assert.equal(price.outputCount, 2); assert.equal(price.costRmb, 0.4);
  const result = await creative.execute(task); assert.equal(result.outputs.length, 2); assert(result.outputs.every(asset => store.assets.has(asset.id)));
});

test('two independent app jobs share one global admission budget of 16', async t => {
  const f = await fixture(t, { pendingPolls: 3, pollDelayMs: 5 }); const input = imageInput(12);
  const quote = await f.api('/creative/quote', { method: 'POST', body: input });
  const jobs = await Promise.all([0, 1].map(() => f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 })));
  const completed = await Promise.all(jobs.map(job => f.wait(job.id)));
  assert(completed.every(job => job.status === 'succeeded'), completed.map(job => job.error).join(';'));
  assert.equal(f.state.submissions, 24); assert(f.state.maximum <= 16); assert.equal(f.state.maximum, 16);
});

test('partial local multi-output delivery resumes missing artifacts without a second POST or losing order', async t => {
  const f = await fixture(t, { multipleOutputs: true, failSecondOutput: true }); const input = imageInput(1); const quote = await f.api('/creative/quote', { method: 'POST', body: input });
  const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 });
  const failed = await f.wait(started.id); assert.equal(failed.status, 'failed'); assert.equal(failed.outputs.length, 1); assert.equal(f.state.submissions, 1); assert.equal(failed.recovery.available, true);
  await f.restart(); const beforeQueries = f.state.requests.filter(request => request.method === 'GET').length;
  await f.api(`/creative/jobs/${started.id}/resume`, { method: 'POST', body: {}, status: 202 });
  const finished = await f.wait(started.id); assert.equal(finished.status, 'succeeded', finished.error); assert.equal(finished.outputs.length, 2); assert.equal(f.state.submissions, 1);
  assert.deepEqual(finished.outputs.map(output => output.upstream.outputIndex), [0, 1]);
  assert.equal(f.state.requests.filter(request => request.method === 'GET').length, beforeQueries, 'persisted complete task output list can restore the missing download locally');
});

test('failed local asset save recovers by querying the accepted task without another generation', async t => {
  const f = await fixture(t); const input = imageInput(1); const quote = await f.api('/creative/quote', { method: 'POST', body: input });
  const original = f.app.store.assets.set.bind(f.app.store.assets); let failOnce = true;
  f.app.store.assets.set = (id, value) => { if (value.source === 'generated' && failOnce) { failOnce = false; throw new Error('controlled local asset save failure'); } return original(id, value); };
  const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 });
  const failed = await f.wait(started.id); assert.equal(failed.status, 'failed'); assert.equal(failed.outputs.length, 0); assert.equal(f.state.submissions, 1);
  await f.restart(); await f.api(`/creative/jobs/${started.id}/resume`, { method: 'POST', body: {}, status: 202 });
  const finished = await f.wait(started.id); assert.equal(finished.status, 'succeeded', finished.error); assert.equal(finished.outputs.length, 1); assert.equal(f.state.submissions, 1);
});

test('unknown accepted cost is not charged or released as free on restart', async t => {
  const f = await fixture(t, { billingEnabled: true, ambiguous: true });
  await f.api('/account/redeem', { method: 'POST', body: { code: 'INTEGRATION-CREDITS' } });
  const input = imageInput(1), quote = await f.api('/creative/quote', { method: 'POST', body: input }); assert.equal(quote.credits, 300);
  const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 });
  const failed = await f.wait(started.id); assert.equal(failed.status, 'failed'); assert.equal(failed.billing.status, 'review'); assert.equal(failed.billing.reservedCredits, 300);
  await f.restart(); const recovered = await f.api(`/creative/jobs/${started.id}`); assert.equal(recovered.billing.status, 'review'); assert.equal(recovered.billing.reservedCredits, 300); assert.equal(f.state.submissions, 1);
});

test('HTTP 400/401/402 refusals clear pending submission state and release global admission', async t => {
  for (const rejectStatus of [400, 401, 402]) {
    const f = await fixture(t, { rejectStatus }); const input = imageInput(1), quote = await f.api('/creative/quote', { method: 'POST', body: input });
    const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 });
    const failed = await f.wait(started.id); assert.equal(failed.status, 'failed'); assert.equal(f.state.submissions, 1);
    const internal = f.app.store.maps.creativeJobs.get(started.id); assert.deepEqual(internal.checkpoint.pending, {}); assert.deepEqual(internal.checkpoint.taskIds, {});
    const health = await f.api('/health'); assert.equal(health.runtime.generation.unresolved, 0); assert.equal(health.runtime.generation.active, 0);
  }
});

test('HTTP 502 or a broken connection retains unknown submission and its global lease', async t => {
  for (const options of [{ rejectStatus: 502 }, { ambiguous: true }]) {
    const f = await fixture(t, options); const input = imageInput(1), quote = await f.api('/creative/quote', { method: 'POST', body: input });
    const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 });
    const failed = await f.wait(started.id); assert.equal(failed.status, 'failed'); assert.equal(f.state.submissions, 1);
    const internal = f.app.store.maps.creativeJobs.get(started.id); assert.equal(internal.checkpoint.pending['image:0:0'], true); assert.deepEqual(internal.checkpoint.taskIds, {});
    const health = await f.api('/health'); assert.equal(health.runtime.generation.unresolved, 1); assert.equal(internal.ycapiPlan.entries[0].submissionState, 'unknown');
  }
});

test('accepted image edit can query its original task after its reference asset is archived', async t => {
  const f = await fixture(t, { failPoll: true }); const sourceId = crypto.randomUUID();
  await writeFile(join(f.dataDir, 'assets', sourceId), PNG);
  f.app.store.assets.set(sourceId, { id: sourceId, kind: 'product', name: 'original.png', mime: 'image/png', size: PNG.length, width: 1, height: 1, createdAt: new Date().toISOString(), url: `/api/assets/${sourceId}/file` }); await f.app.store.persist();
  const input = imageInput(1); input.assetIds = [sourceId]; input.settings.providerParams.mode = 'image-edit';
  const quote = await f.api('/creative/quote', { method: 'POST', body: input });
  const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 });
  const failed = await f.wait(started.id); assert.equal(failed.status, 'failed'); assert.equal(f.state.submissions, 1);
  await f.api(`/assets/${sourceId}`, { method: 'PATCH', body: { archived: true } });
  const before = f.state.requests.length; await f.restart(); f.state.failPoll = false;
  await f.api(`/creative/jobs/${started.id}/resume`, { method: 'POST', body: {}, status: 202 });
  const completed = await f.wait(started.id); assert.equal(completed.status, 'succeeded', completed.error); assert.equal(completed.outputs.length, 1); assert.equal(f.state.submissions, 1);
  assert(f.state.requests.slice(before).every(request => request.method === 'GET'), 'query-only recovery cannot re-estimate, upload or submit');
});

test('MJ Blend traverses app quote, approval, owned uploads, native invoke and durable final output', async t => {
  const f = await fixture(t, { distinctUploads: true }); const assetIds = [];
  for (let index = 0; index < 2; index++) {
    const id = crypto.randomUUID(), bytes = Buffer.concat([PNG, Buffer.from([index])]); assetIds.push(id);
    await writeFile(join(f.dataDir, 'assets', id), bytes);
    f.app.store.assets.set(id, { id, kind: 'product', name: `mug-${index}.png`, mime: 'image/png', size: bytes.length, width: 1, height: 1, createdAt: new Date().toISOString(), url: `/api/assets/${id}/file` });
  }
  await f.app.store.persist();
  const input = { tool: 'image', prompt: '', assetIds, settings: { modelId: 'ycapi-mj_imagine', providerParams: { mode: 'multi-reference', count: 1 } } };
  const quote = await f.api('/creative/quote', { method: 'POST', body: input });
  assert.equal(quote.pricing.totalRmb, 0.3); assert.equal(quote.pricing.outputCount, 1, 'two reference inputs must not become two billable outputs');
  const estimate = f.state.requests.find(item => item.path === '/v1/pricing-estimate').body;
  assert.equal(estimate.params.image_count, 2); assert.equal(estimate.params.n, 1); assert.equal(estimate.params.images, undefined);
  assert.deepEqual(estimate.params.attachments, ['https://references.example.invalid/controlled-source-1.png', 'https://references.example.invalid/controlled-source-2.png']);
  await f.api('/creative/jobs', { method: 'POST', body: input, status: 409 }); assert.equal(f.state.submissions, 0);
  const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 });
  const finished = await f.wait(started.id); assert.equal(finished.status, 'succeeded', finished.error); assert.equal(finished.outputs.length, 1);
  const invokes = f.state.requests.filter(item => item.path === '/api/v1/model-runtime/invoke'); assert.equal(invokes.length, 1);
  const submitted = invokes[0].body; assert.equal(submitted.model_id, 'mj_imagine'); assert.equal(submitted.operation, 'generate');
  assert.deepEqual(submitted.attachments, estimate.params.attachments); assert.equal(submitted.params.images, undefined); assert.equal(submitted.params.attachments, undefined); assert.equal(submitted.params.image_count, undefined); assert.equal(submitted.params.n, 1);
  const internal = f.app.store.maps.creativeJobs.get(started.id);
  assert.deepEqual(internal.ycapiPlan.entries[0].params.images, submitted.attachments, 'frozen approval preserves exact ordered material identity');
  assert.equal(internal.ycapiPlan.entries[0].params.count, 1);
});

test('MJ owned character/style roles survive quote and generation; changing a role invalidates approval', async t => {
  const f = await fixture(t, { distinctUploads: true }); const assetIds = [];
  for (let index = 0; index < 6; index++) {
    const id=crypto.randomUUID(), bytes=Buffer.concat([PNG,Buffer.from([index])]); assetIds.push(id);
    await writeFile(join(f.dataDir,'assets',id),bytes);
    f.app.store.assets.set(id,{id,kind:'product',name:`reference-${index}.png`,mime:'image/png',size:bytes.length,width:1,height:1,createdAt:new Date().toISOString(),url:`/api/assets/${id}/file`});
  }
  await f.app.store.persist();
  const assetRoles=Object.fromEntries(assetIds.map((id,i)=>[id,i===4?'character-reference':i===5?'style-reference':'reference']));
  const input={tool:'image',prompt:'同一个角色，沿用参考风格。',assetIds,assetRoles,settings:{modelId:'ycapi-mj_imagine',providerParams:{mode:'text-to-image',version:'6.1',count:1}}};
  const quote=await f.api('/creative/quote',{method:'POST',body:input});assert.equal(quote.pricing.outputCount,1);assert.equal(quote.pricing.totalRmb,0.3);
  const params=f.state.requests.find(item=>item.path==='/v1/pricing-estimate').body.params;
  assert.equal(params.images.length,4);assert.match(params.cref,/-5\.png$/);assert.match(params.sref,/-6\.png$/);
  const changed={...input,assetRoles:{...assetRoles,[assetIds[4]]:'style-reference',[assetIds[5]]:'character-reference'}};
  await f.api('/creative/jobs',{method:'POST',body:{...changed,quoteFingerprint:quote.fingerprint},status:409});assert.equal(f.state.submissions,0);
  const started=await f.api('/creative/jobs',{method:'POST',body:{...input,quoteFingerprint:quote.fingerprint},status:202});const finished=await f.wait(started.id);
  assert.equal(finished.status,'succeeded',finished.error);assert.equal(finished.outputs.length,1);
  const submit=f.state.requests.find(item=>item.path==='/api/v1/model-runtime/invoke').body;
  assert.deepEqual(submit.params,params);assert.equal(submit.attachments,undefined);
  assert.deepEqual(f.app.store.maps.creativeJobs.get(started.id).assetRoles,assetRoles);
  await f.api('/creative/quote',{method:'POST',body:{...input,settings:{...input.settings,providerParams:{...input.settings.providerParams,version:'7'}}},status:400});
  await f.api('/creative/quote',{method:'POST',body:{...input,settings:{...input.settings,providerParams:{...input.settings.providerParams,cref:'https://unowned.example.test/reference.png'}}},status:400});
});

test('app preserves H3 native short-clip batch count when a targetDuration is present', async t => {
  const f = await fixture(t); const input = videoInput(); input.settings.targetDuration = 5; input.settings.providerParams.count = 2;
  const quote = await f.api('/creative/quote', { method: 'POST', body: input }); assert.equal(quote.pricing.outputCount, 2); assert.equal(quote.pricing.outputDurationSeconds, 5); assert.equal(quote.pricing.totalRmb, 1.1);
  const started = await f.api('/creative/jobs', { method: 'POST', body: { ...input, quoteFingerprint: quote.fingerprint }, status: 202 });
  const finished = await f.wait(started.id); assert.equal(finished.status, 'succeeded', finished.error); assert.equal(finished.outputs.length, 2); assert.equal(f.state.submissions, 2);
  assert(f.state.requests.filter(request => request.path === '/v1/videos/generations').every(request => Number(request.body.duration) === 5 && request.body.count === 1));
});
