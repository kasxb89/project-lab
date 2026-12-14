import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile, writeFile, readdir, stat, chmod, unlink, symlink, link, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store, readStoreSnapshot } from './store.mjs';
import { withOwner } from './tenant-context.mjs';
import { deepseekMediaBudget } from './deepseek-media-budget.mjs';
import { createTextInputSnapshots } from './text-input-snapshots.mjs';
import { createApp } from './app.mjs';
import { validateAnalysisOutput } from './providers/analysis.mjs';

const binding = value => createHash('sha256').update(value).digest('hex');
const request = text => JSON.stringify({ model: 'deepseek-flash', stream: false, max_tokens: 100, messages: [{ role: 'user', content: text }] });
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=';
const mediaRequest = () => JSON.stringify({ model: 'deepseek-flash', stream: false, max_tokens: 100, messages: [{ role: 'user', content: [{ type: 'text', text: 'private transcript' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${png}` } }] }] });
const invalid = error => error.status === 409 && error.code === 'TEXT_INPUT_SNAPSHOT_INVALID' && !/\/text-inputs\/|workspace\.sqlite|sensitive-outside/.test(error.message);
async function fixture(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-text-input-test-'));
  let store = new Store(dataDir), clock = 10_000;
  await store.init();
  const make = () => createTextInputSnapshots({ store, dataDir, now: () => clock, ttlMs: 100, ...options });
  let snapshots = make();
  t.after(async () => { await store.close(); await rm(dataDir, { recursive: true, force: true }); });
  return {
    dataDir, get store() { return store; }, get snapshots() { return snapshots; }, setTime(value) { clock = value; },
    own: (work, owner = 'alice') => withOwner(owner, work),
    async save(seed = 'first', text = 'private body', metadata = { privateNote: 'PRIVATE-METADATA-MUST-NOT-LEAK' }) {
      const requestBody = request(text);
      return withOwner('alice', () => snapshots.save({ bindingFingerprint: binding(seed), requestBody, budget: deepseekMediaBudget({ requestBody }), metadata }));
    },
    bodyFile: handle => join(dataDir, 'text-inputs', handle.id + '.json'),
    async restart() { await store.close(); store = new Store(dataDir); await store.init(); snapshots = make(); },
  };
}
function task(env, handle, changes = {}, owner = 'alice') {
  return withOwner(owner, () => {
    const value = { id: randomUUID(), status: 'queued', tool: 'chat', textPreparation: structuredClone(handle), ...changes };
    env.store.creativeJobs.set(value.id, value); return value;
  });
}
function reservation(env, handle, job, status = 'reserved', owner = 'alice') {
  return withOwner(owner, () => {
    const record = { id: randomUUID(), type: 'commerce-credit', data: { taskId: job?.id || randomUUID(), status, pricingSnapshot: { preparedMedia: structuredClone(handle) } } };
    env.store.records.set(record.id, record); return record;
  });
}
function workbenchResult(env, handle, { billingStatus = 'settled', analysis, evidence } = {}) {
  const frameId = randomUUID();
  const result = analysis ?? validateAnalysisOutput({ summary: '已保存的真实工作台分析', notes: [], scenes: [{ sourceStart: 0, sourceEnd: 1, start: 0, end: 4, frameId, title: '商品', description: '真实商品置于桌面', camera: '固定镜头', replacementPrompt: 'Preserve the actual product on the table.' }] }, { frames: [{ asset: { id: frameId }, timestamp: 0.5 }], segments: [], sourceDuration: 1, targetDuration: 4 }, 'deepseek-flash');
  const job = task(env, handle, { kind: 'analysis', tool: 'workbench-analysis', status: 'succeeded', analysis: result,
    metadata: { textUsage: evidence ?? { requestedModel: 'deepseek-flash', modelId: 'deepseek-flash', requestHash: handle.requestHash, startedAtMs: 10_000, finishedAtMs: 10_001, usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100, completion_tokens: 10, total_tokens: 110 } } },
    billing: { status: billingStatus, ...(billingStatus === 'exempt' ? { reason: 'billing_disabled' } : {}) } });
  env.own(() => { env.store.creativeJobs.delete(job.id); env.store.jobs.set(job.id, job); }); return job;
}

test('private body roundtrip recomputes media budget, uses 600/700 permissions, and returns detached metadata', async t => {
  const env = await fixture(t), requestBody = mediaRequest(), budget = deepseekMediaBudget({ requestBody });
  const handle = await env.own(() => env.snapshots.save({ bindingFingerprint: binding('media'), requestBody, budget, metadata: { nested: { transcript: 'private ASR' } } }));
  assert.deepEqual(Object.keys(handle).sort(), ['bindingFingerprint', 'id', 'requestHash']);
  assert.equal((await stat(env.bodyFile(handle))).mode & 0o777, 0o600);
  assert.equal((await stat(join(env.dataDir, 'text-inputs'))).mode & 0o777, 0o700);
  const restored = await env.own(() => env.snapshots.read(handle, { bindingFingerprint: binding('media') }));
  assert.equal(restored.requestBody, requestBody); assert.deepEqual(restored.budget, budget);
  restored.metadata.nested.transcript = 'mutated'; restored.budget.images[0].sha256 = '0'.repeat(64);
  const again = await env.own(() => env.snapshots.read(handle));
  assert.equal(again.metadata.nested.transcript, 'private ASR'); assert.equal(again.budget.images[0].sha256, budget.images[0].sha256);
});

test('same binding is isolated by owner and wrong-owner reads disclose neither body nor metadata', async t => {
  const env = await fixture(t), alice = await env.save();
  assert.equal(await env.own(() => env.snapshots.find({ bindingFingerprint: binding('first') }), 'bob'), null);
  await assert.rejects(env.own(() => env.snapshots.read(alice), 'bob'), invalid);
  const requestBody = request('bob-only');
  const bob = await env.own(() => env.snapshots.save({ bindingFingerprint: binding('first'), requestBody, budget: deepseekMediaBudget({ requestBody }) }), 'bob');
  assert.notEqual(alice.id, bob.id);
  assert.equal((await env.own(() => env.snapshots.read(bob), 'bob')).requestBody, requestBody);
  await assert.rejects(env.own(() => env.snapshots.read(bob)), invalid);
});

test('forged handles, path components, hash/binding substitutions and unknown handle fields fail closed', async t => {
  const env = await fixture(t), handle = await env.save();
  for (const candidate of [undefined, {}, { ...handle, id: '../sensitive-outside' }, { ...handle, path: env.bodyFile(handle) }, { ...handle, requestHash: '0'.repeat(64) }, { ...handle, bindingFingerprint: binding('other') }, { ...handle, id: randomUUID() }]) await assert.rejects(env.own(() => env.snapshots.read(candidate)), invalid);
  await assert.rejects(env.own(() => env.snapshots.read(handle, { bindingFingerprint: binding('other') })), invalid);
});

test('body hash, byte length, file privacy and hard-link integrity are checked before any body is returned', async t => {
  for (const change of ['hash', 'size', 'mode', 'hardlink']) {
    const env = await fixture(t), handle = await env.save(), path = env.bodyFile(handle), original = await readFile(path, 'utf8');
    if (change === 'hash') await writeFile(path, original.replace('private body', 'changed body'));
    if (change === 'size') await writeFile(path, original + ' ');
    if (change === 'mode') await chmod(path, 0o644);
    if (change === 'hardlink') await link(path, join(env.dataDir, 'hardlink-copy'));
    await assert.rejects(env.own(() => env.snapshots.read(handle)), invalid);
  }
});

test('file, storage-directory and configured-root symlinks are rejected without touching their targets', async t => {
  for (const position of ['file', 'directory', 'root']) {
    const env = await fixture(t), handle = await env.save(), outside = await mkdtemp(join(tmpdir(), 'sensitive-outside-'));
    t.after(() => rm(outside, { recursive: true, force: true }));
    await chmod(outside, 0o755);
    if (position === 'file') { const target = join(outside, 'body.json'); await writeFile(target, await readFile(env.bodyFile(handle)), { mode: 0o600 }); await unlink(env.bodyFile(handle)); await symlink(target, env.bodyFile(handle)); }
    if (position === 'directory') { await rename(join(env.dataDir, 'text-inputs'), join(env.dataDir, 'text-inputs-original')); await symlink(outside, join(env.dataDir, 'text-inputs')); }
    if (position === 'root') { const fakeRoot = join(outside, 'root-link'); await symlink(env.dataDir, fakeRoot); const snapshots = createTextInputSnapshots({ store: env.store, dataDir: fakeRoot }); await assert.rejects(env.own(() => snapshots.read(handle)), invalid); }
    else await assert.rejects(env.own(() => env.snapshots.read(handle)), invalid);
    assert.equal((await stat(outside)).mode & 0o777, 0o755);
  }
});

test('snapshot budget cannot understate real body, image counts or token budget, and private metadata is bounded JSON', async t => {
  const env = await fixture(t), requestBody = mediaRequest(), budget = deepseekMediaBudget({ requestBody });
  for (const patch of [{ requestHash: '0'.repeat(64) }, { requestBytes: 1 }, { imageCount: 0 }, { maxInputTokens: 1 }, { images: [] }]) await assert.rejects(env.own(() => env.snapshots.save({ bindingFingerprint: binding(JSON.stringify(patch)), requestBody, budget: { ...budget, ...patch } })), invalid);
  for (const metadata of [{ nan: NaN }, { fn: () => {} }, { huge: 'x'.repeat(1024 * 1024) }]) await assert.rejects(env.own(() => env.snapshots.save({ bindingFingerprint: binding('invalid-meta'), requestBody, budget, metadata })), invalid);
  assert.equal(env.store.maps.records.size, 0);
});

test('workspace snapshots preserve accepted inputs without record quotas and still enforce the single-body limit', async t => {
  const env = await fixture(t, { maxOwnerRecords: 1 }), handle = await env.save();
  task(env, handle); env.setTime(10_101);
  assert.ok(await env.save('second'));
  assert.equal((await env.own(() => env.snapshots.read(handle))).requestBody, request('private body'));
  const requestBody = request('bob');
  assert.ok(await env.own(() => env.snapshots.save({ bindingFingerprint: binding('second'), requestBody, budget: deepseekMediaBudget({ requestBody }) }), 'bob'));
  const tooSmall = createTextInputSnapshots({ store: env.store, dataDir: env.dataDir, maxBodyBytes: 10 });
  await assert.rejects(env.own(() => tooSmall.save({ bindingFingerprint: binding('tiny'), requestBody, budget: deepseekMediaBudget({ requestBody }) })), invalid);
});

test('legacy owner-byte settings cannot impose an aggregate snapshot quota', async t => {
  const bytes = Buffer.byteLength(request('private body'));
  const env = await fixture(t, { maxOwnerBytes: bytes + 1 }); await env.save();
  assert.ok(await env.save('next'));
  assert.equal((await readdir(join(env.dataDir, 'text-inputs'))).length, 2);
});

test('expired unused quotes are removed, but queued/running tasks survive TTL even before retain', async t => {
  const unused = await fixture(t), old = await unused.save(); unused.setTime(10_101);
  assert.equal(await unused.own(() => unused.snapshots.find({ bindingFingerprint: old.bindingFingerprint })), null);
  await assert.rejects(readFile(unused.bodyFile(old)), { code: 'ENOENT' });
  for (const status of ['queued', 'running']) {
    const env = await fixture(t), handle = await env.save(); task(env, handle, { status }); env.setTime(10_101);
    assert.deepEqual(await env.own(() => env.snapshots.find({ bindingFingerprint: handle.bindingFingerprint })), handle);
    assert.ok(await env.own(() => env.snapshots.read(handle)));
  }
});

test('reserved/review financial evidence protects input even without a task or retained hint', async t => {
  for (const status of ['reserved', 'review']) {
    const env = await fixture(t), handle = await env.save(); reservation(env, handle, undefined, status); env.setTime(10_101);
    assert.ok(await env.own(() => env.snapshots.read(handle)));
    assert.deepEqual(await env.own(() => env.snapshots.find({ bindingFingerprint: handle.bindingFingerprint })), handle);
  }
});

test('terminal settled/refunded saved text releases expired body; retained IDs alone never pin forever', async t => {
  for (const status of ['settled', 'refunded']) {
    const env = await fixture(t), handle = await env.save(), job = task(env, handle);
    await env.own(() => env.snapshots.retain(handle, job.id));
    job.status = 'succeeded'; job.checkpoint = { results: { text: { content: 'saved answer', textUsage: { evidence: 'preserved' } } } };
    const credit = reservation(env, handle, job, status); env.setTime(10_101);
    assert.equal(await env.own(() => env.snapshots.find({ bindingFingerprint: handle.bindingFingerprint })), null);
    assert.equal(job.checkpoint.results.text.content, 'saved answer'); assert.equal(credit.data.status, status);
    await assert.rejects(readFile(env.bodyFile(handle)), { code: 'ENOENT' });
    assert.ok(await env.save('next'));
  }
});

test('completed workbench analysis frees expired body after many jobs without deleting saved results', async t => {
  const env = await fixture(t, { maxOwnerRecords: 1, maxOwnerBytes: Buffer.byteLength(request('private body')) });
  let clock = 10_000, previous;
  for (let index = 0; index < 5; index++) {
    const handle = await env.save('workbench-' + index);
    if (previous) await assert.rejects(readFile(env.bodyFile(previous)), { code: 'ENOENT' });
    const status = index % 2 ? 'refunded' : 'settled', job = workbenchResult(env, handle, { billingStatus: status });
    reservation(env, handle, job, status); await env.own(() => env.snapshots.retain(handle, job.id)); await env.store.persist();
    assert.equal(job.checkpoint?.results?.text?.content, undefined, 'real workbench result uses job.analysis');
    assert.equal([...env.store.maps.records.values()].filter(record => record.type === 'text-input-snapshot').length, 1);
    clock += 101; env.setTime(clock); previous = handle;
  }
  assert.equal(await env.own(() => env.snapshots.find({ bindingFingerprint: previous.bindingFingerprint })), null);
  assert.equal(env.store.maps.jobs.size, 5);
  for (const job of env.store.maps.jobs.values()) { assert.ok(job.analysis.scenes.length); assert.equal(job.metadata.textUsage.usage.total_tokens, 110); }
});

test('billing-disabled completed workbench result may expire; active reserved/review always protects even saved analysis', async t => {
  const exempt = await fixture(t, { maxOwnerRecords: 1 }), handle = await exempt.save(), job = workbenchResult(exempt, handle, { billingStatus: 'exempt' });
  await exempt.own(() => exempt.snapshots.retain(handle, job.id)); exempt.setTime(10_101);
  assert.equal(await exempt.own(() => exempt.snapshots.find({ bindingFingerprint: handle.bindingFingerprint })), null);
  assert.ok(await exempt.save('replacement'));
  for (const status of ['reserved', 'review']) {
    const env = await fixture(t, { maxOwnerRecords: 1 }), protectedHandle = await env.save(), completed = workbenchResult(env, protectedHandle);
    reservation(env, protectedHandle, completed, status); env.setTime(10_101);
    assert.deepEqual(await env.own(() => env.snapshots.find({ bindingFingerprint: protectedHandle.bindingFingerprint })), protectedHandle);
    assert.ok(await env.save('replacement'));
    assert.ok(await env.own(() => env.snapshots.read(protectedHandle)));
  }
});

test('empty/incomplete workbench results, missing/mismatched receipt, unfinished or review billing never release body', async t => {
  for (const variant of ['empty-analysis', 'no-scenes', 'invalid-scene', 'no-evidence', 'wrong-hash', 'missing-billing', 'review', 'queued', 'running', 'failed']) {
    const env = await fixture(t, { maxOwnerRecords: 1 }), handle = await env.save(), job = workbenchResult(env, handle);
    if (variant === 'empty-analysis') job.analysis = {};
    if (variant === 'no-scenes') job.analysis.scenes = [];
    if (variant === 'invalid-scene') job.analysis.scenes[0].end = 0;
    if (variant === 'no-evidence') job.metadata.textUsage = {};
    if (variant === 'wrong-hash') job.metadata.textUsage.requestHash = binding('other-body');
    if (variant === 'missing-billing') delete job.billing;
    if (variant === 'review') job.billing.status = 'review';
    if (['queued', 'running', 'failed'].includes(variant)) job.status = variant;
    env.setTime(10_101);
    assert.deepEqual(await env.own(() => env.snapshots.find({ bindingFingerprint: handle.bindingFingerprint })), handle, variant);
    assert.ok(await env.own(() => env.snapshots.read(handle)));
    assert.ok(await env.save('replacement'));
    assert.ok(await env.own(() => env.snapshots.read(handle)), variant);
  }
});

test('failed work still needing submission and terminal review work retain their exact body', async t => {
  for (const review of [false, true]) {
    const env = await fixture(t), handle = await env.save(), job = task(env, handle, { status: 'failed' });
    if (review) { job.checkpoint = { results: { text: { content: 'saved answer' } } }; reservation(env, handle, job, 'review'); }
    await env.own(() => env.snapshots.retain(handle, job.id)); env.setTime(10_101);
    assert.ok(await env.own(() => env.snapshots.read(handle)));
  }
});

test('retain requires a same-owner persisted task pointing to the complete handle', async t => {
  const env = await fixture(t), handle = await env.save(), wrong = task(env, { ...handle, requestHash: '0'.repeat(64) });
  await assert.rejects(env.own(() => env.snapshots.retain(handle, wrong.id)), invalid);
  await assert.rejects(env.own(() => env.snapshots.retain(handle, randomUUID())), invalid);
  const bob = task(env, handle, {}, 'bob'); await assert.rejects(env.own(() => env.snapshots.retain(handle, bob.id)), invalid);
  const alice = task(env, handle); await env.own(() => env.snapshots.retain(handle, alice.id)); await env.own(() => env.snapshots.retain(handle, alice.id));
  assert.deepEqual(env.store.maps.records.get(handle.id).data.retainedTaskIds, [alice.id]);
  env.own(() => env.store.creativeJobs.delete(alice.id));
  await assert.rejects(env.own(() => env.snapshots.retain(handle, alice.id)), invalid);
});

test('save/retain transaction failure rolls back references and files, and never returns raw storage paths', async t => {
  const env = await fixture(t), persist = env.store.persist.bind(env.store);
  env.store.persist = async () => { throw new Error(join(env.dataDir, 'workspace.sqlite') + ' controlled disk failure'); };
  await assert.rejects(env.save(), invalid);
  assert.equal(env.store.maps.records.size, 0); assert.deepEqual(await readdir(join(env.dataDir, 'text-inputs')), []);
  env.store.persist = persist;
  const handle = await env.save(), job = task(env, handle);
  env.store.persist = async () => { throw new Error('controlled private path failure'); };
  await assert.rejects(env.own(() => env.snapshots.retain(handle, job.id)), invalid);
  assert.deepEqual(env.store.maps.records.get(handle.id).data.retainedTaskIds, []);
  env.store.persist = persist; env.setTime(10_101);
  assert.ok(await env.own(() => env.snapshots.read(handle)), 'owned queued task protects input after retain rollback');
});

test('prune persistence failure restores metadata/body; acceptance during persistence prevents unlink', async t => {
  const env = await fixture(t), handle = await env.save(), persist = env.store.persist.bind(env.store); env.setTime(10_101);
  env.store.persist = async () => { throw new Error('controlled delete failure'); };
  await assert.rejects(env.own(() => env.snapshots.find({ bindingFingerprint: handle.bindingFingerprint })), invalid);
  assert.ok(env.store.maps.records.has(handle.id)); assert.ok(await readFile(env.bodyFile(handle)));
  let accepted = false;
  env.store.persist = async () => { if (!accepted && !env.store.maps.records.has(handle.id)) { accepted = true; task(env, handle); } return persist(); };
  assert.deepEqual(await env.own(() => env.snapshots.find({ bindingFingerprint: handle.bindingFingerprint })), handle);
  assert.equal(accepted, true); assert.ok(await readFile(env.bodyFile(handle))); env.store.persist = persist;
});

test('rollback is durably queued when persistence committed then rejected, not only restored in memory', async t => {
  const env = await fixture(t), persist = env.store.persist.bind(env.store);
  let once = false;
  env.store.persist = async () => { await persist(); if (!once) { once = true; throw new Error('controlled post-commit failure'); } };
  await assert.rejects(env.save(), invalid);
  assert.equal(readStoreSnapshot(env.dataDir).records.length, 0); assert.deepEqual(await readdir(join(env.dataDir, 'text-inputs')), []);
  env.store.persist = persist; const handle = await env.save(), job = task(env, handle); once = false;
  env.store.persist = async () => { await persist(); if (!once) { once = true; throw new Error('controlled retained-hint post-commit failure'); } };
  await assert.rejects(env.own(() => env.snapshots.retain(handle, job.id)), invalid);
  assert.deepEqual(readStoreSnapshot(env.dataDir).records.find(record => record.id === handle.id).data.retainedTaskIds, []);
  env.store.persist = persist; job.status = 'succeeded'; job.checkpoint = { results: { text: { content: 'saved answer' } } }; await persist(); env.setTime(10_101); once = false;
  env.store.persist = async () => { await persist(); if (!once) { once = true; throw new Error('controlled prune post-commit failure'); } };
  await assert.rejects(env.own(() => env.snapshots.find({ bindingFingerprint: handle.bindingFingerprint })), invalid);
  assert.ok(readStoreSnapshot(env.dataDir).records.some(record => record.id === handle.id)); assert.ok(await readFile(env.bodyFile(handle)));
  env.store.persist = persist;
});

test('concurrent find/save across module instances publishes one snapshot for each owner/binding', async t => {
  const env = await fixture(t), other = createTextInputSnapshots({ store: env.store, dataDir: env.dataDir, now: 10_000 });
  const requestBody = request('concurrent'), budget = deepseekMediaBudget({ requestBody });
  const handles = await Promise.all(Array.from({ length: 12 }, (_, index) => env.own(async () => {
    const service = index % 2 ? env.snapshots : other;
    return await service.find({ bindingFingerprint: binding('concurrent') }) || await service.save({ bindingFingerprint: binding('concurrent'), requestBody, budget });
  })));
  assert.equal(new Set(handles.map(handle => handle.id)).size, 1);
  assert.equal([...env.store.maps.records.values()].filter(record => record.type === 'text-input-snapshot').length, 1);
  assert.deepEqual((await readdir(join(env.dataDir, 'text-inputs'))).sort(), [handles[0].id + '.json']);
});

test('retained queued snapshot and exact private metadata survive a real temporary Store reload', async t => {
  const env = await fixture(t), handle = await env.save(), job = task(env, handle);
  await env.own(() => env.snapshots.retain(handle, job.id)); await env.store.persist(); env.setTime(10_101); await env.restart();
  assert.deepEqual(await env.own(() => env.snapshots.find({ bindingFingerprint: handle.bindingFingerprint })), handle);
  const restored = await env.own(() => env.snapshots.read(handle)); assert.equal(restored.requestBody, request('private body'));
  assert.equal(restored.metadata.privateNote, 'PRIVATE-METADATA-MUST-NOT-LEAK'); assert.equal(env.store.maps.creativeJobs.get(job.id).status, 'queued');
});

test('HTTP records cannot list/read/create/patch private metadata or serve a snapshot body, even for its owner', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-text-input-http-test-'));
  const app = await createApp({ dataDir, providerMode: 'mock', fetchImpl: () => { throw new Error('No network allowed'); }, sessionConfig: { secret: 'private-snapshot-test-secret-at-least-32-characters', tokens: ['alice', 'bob'].map(ownerId => ({ ownerId, token: `snapshot-${ownerId}-token-at-least-24-characters` })) } });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + (await app.listen(0)).port, snapshots = createTextInputSnapshots({ store: app.store, dataDir });
  const requestBody = request('BODY-MUST-STAY-PRIVATE'), budget = deepseekMediaBudget({ requestBody });
  const handle = await withOwner('alice', () => snapshots.save({ bindingFingerprint: binding('private-http'), requestBody, budget, metadata: { transcript: 'METADATA-MUST-STAY-PRIVATE' } }));
  for (const owner of ['alice', 'bob']) {
    const call = async (path, method = 'GET', body) => {
      const response = await fetch(base + path, { method, headers: { Authorization: `Bearer snapshot-${owner}-token-at-least-24-characters`, 'Content-Type': 'application/json' }, ...(body && !['GET', 'HEAD'].includes(method) ? { body: JSON.stringify(body) } : {}) });
      const text = await response.text(); assert.doesNotMatch(text, /BODY-MUST-STAY-PRIVATE|METADATA-MUST-STAY-PRIVATE/); return { response, text };
    };
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) assert.equal((await call('/api/records/text-input-snapshot' + (['PATCH', 'DELETE'].includes(method) ? '/' + handle.id : ''), method, { data: { forged: true } })).response.status, 400);
    for (const type of ['canvas', 'library', 'role', 'prompt', 'chat', 'draft', 'profile', 'template', 'favorite', 'invoice-title']) {
      const listing = await call('/api/records/' + type); assert.equal(listing.response.status, 200); assert.equal(listing.text.includes(handle.id), false);
      assert.equal((await call('/api/records/' + type + '/' + handle.id)).response.status, 404);
    }
    assert.equal((await call('/api/records/draft/' + handle.id, 'PATCH', { data: { overwrite: true } })).response.status, 404);
    assert.equal((await call('/api/text-inputs/' + handle.id)).response.status, 404);
  }
  assert.equal((await withOwner('alice', () => snapshots.read(handle))).requestBody, requestBody);
});
