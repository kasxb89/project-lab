import { testScratchRoot } from './testing/owned-task-scratch.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, lstat, readdir, readFile, writeFile, unlink, rmdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { OwnedMap, withOwner } from './tenant-context.mjs';
import { deepseekMediaBudget } from './deepseek-media-budget.mjs';
import { createTextInputSnapshots } from './text-input-snapshots.mjs';

const fingerprint = value => createHash('sha256').update(value).digest('hex');
const body = value => JSON.stringify({ model: 'deepseek-v4.1-flash', max_tokens: 32, messages: [{ role: 'user', content: value }] });
const identity = value => ({ dev: String(value.dev), inode: String(value.ino), uid: String(value.uid), ctimeNs: String(value.ctimeNs), size: String(value.size), mtimeNs: String(value.mtimeNs) });

/** Real private-body files, synthetic owned Maps, and no Store or database. */
async function fixture(t, options = {}) {
  const root = resolve(process.env.CODEX_TASK_SCRATCH || '');
  assert.equal(root, testScratchRoot());
  const rootIdentity = await lstat(root, { bigint: true });
  assert.ok(rootIdentity.isDirectory() && !rootIdentity.isSymbolicLink());
  const dataDir = await mkdtemp(join(root, 'snapshot-fixture-')), directoryIdentity = await lstat(dataDir, { bigint: true });
  const receiptPath = join(root, basename(dataDir) + '.receipt.json');
  const receipt = { task_id: 'ecommerce-text-snapshot-20261210', status: 'active', origin: 'synthetic snapshot capacity test; real body files and memory Maps only', ephemeral_disposable: true, directory: { path: dataDir, ...identity(directoryIdentity) }, leaves: [] };
  await writeFile(receiptPath, JSON.stringify(receipt), { mode: 0o600, flag: 'wx' });
  const handles = new Set(), maps = { records: new Map(), creativeJobs: new Map(), jobs: new Map() };
  let clock = 1_000_000, durable;
  const store = { maps, ...Object.fromEntries(Object.entries(maps).map(([name, map]) => [name, new OwnedMap(map)])), async persist() { durable = structuredClone([...maps.records.values()]); } };
  const snapshots = createTextInputSnapshots({ store, dataDir, now: () => clock, ...options });
  t.after(async () => {
    const current = await lstat(dataDir, { bigint: true });
    assert.deepEqual([current.dev, current.ino, current.uid], [directoryIdentity.dev, directoryIdentity.ino, directoryIdentity.uid]);
    assert.ok(current.isDirectory() && !current.isSymbolicLink());
    const folders = await readdir(dataDir); assert.ok(folders.every(name => name === 'text-inputs'));
    const entries = [];
    if (folders.length) {
      const inputs = join(dataDir, 'text-inputs'), inputIdentity = await lstat(inputs, { bigint: true });
      assert.ok(inputIdentity.isDirectory() && !inputIdentity.isSymbolicLink() && inputIdentity.dev === current.dev && inputIdentity.uid === current.uid);
      for (const name of await readdir(inputs)) {
        assert.ok(handles.has(name), 'Unknown synthetic fixture leaf; HOLD');
        const path = join(inputs, name), stat = await lstat(path, { bigint: true });
        assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.dev === current.dev && stat.uid === current.uid);
        entries.push({ path, ...identity(stat), sha256: fingerprint(await readFile(path)) });
      }
      receipt.leaves = entries; await writeFile(receiptPath, JSON.stringify(receipt), { mode: 0o600 });
      for (const entry of entries) {
        const stat = await lstat(entry.path, { bigint: true }); assert.equal(String(stat.ino), entry.inode); assert.equal(String(stat.ctimeNs), entry.ctimeNs);
        assert.equal(fingerprint(await readFile(entry.path)), entry.sha256); await unlink(entry.path);
      }
      await rmdir(inputs);
    }
    await rmdir(dataDir); receipt.status = 'closed'; receipt.removedSyntheticBytes = entries.reduce((sum, entry) => sum + Number(entry.size), 0); receipt.leaves = [];
    await writeFile(receiptPath, JSON.stringify(receipt), { mode: 0o600 });
  });
  return {
    dataDir, store, snapshots, setTime(value) { clock = value; }, own: (work, owner = 'alice') => withOwner(owner, work),
    durable: () => durable,
    async save(value, owner = 'alice') {
      const requestBody = body(value), handle = await withOwner(owner, () => snapshots.save({ bindingFingerprint: fingerprint(value), requestBody, budget: deepseekMediaBudget({ requestBody, modelId: 'deepseek-v4.1-flash' }), metadata: { synthetic: value } }));
      handles.add(handle.id + '.json'); return handle;
    },
    bodyFile: handle => join(dataDir, 'text-inputs', handle.id + '.json'),
  };
}

test('more than 64 distinct valid snapshot inputs remain usable without workspace count or byte quotas', async t => {
  const env = await fixture(t, { maxOwnerRecords: 1, maxOwnerBytes: 1 }), handles = [];
  for (let index = 0; index < 65; index++) handles.push(await env.save('synthetic input ' + index));
  assert.equal(new Set(handles.map(handle => handle.id)).size, 65);
  assert.equal(env.store.maps.records.size, 65);
  assert.equal((await readdir(join(env.dataDir, 'text-inputs'))).length, 65);
  assert.equal((await env.own(() => env.snapshots.read(handles[0]))).requestBody, body('synthetic input 0'));
  assert.equal((await env.own(() => env.snapshots.read(handles[64]))).requestBody, body('synthetic input 64'));
  assert.deepEqual(await env.save('synthetic input 64'), handles[64], 'same-binding reuse remains enabled');
  assert.equal(env.store.maps.records.size, 65);
  assert.equal((await lstat(env.bodyFile(handles[0]))).mode & 0o777, 0o600);
  assert.equal((await lstat(join(env.dataDir, 'text-inputs'))).mode & 0o777, 0o700);
});

test('removing workspace quotas preserves owner, binding and individual input-size validation', async t => {
  const env = await fixture(t, { maxOwnerRecords: 0, maxOwnerBytes: 0 }), alice = await env.save('owner-bound');
  await assert.rejects(env.own(() => env.snapshots.read(alice), 'bob'), error => error.code === 'TEXT_INPUT_SNAPSHOT_INVALID');
  const bob = await env.save('owner-bound', 'bob'); assert.notEqual(alice.id, bob.id);
  await assert.rejects(env.own(() => env.snapshots.read({ ...alice, requestHash: fingerprint('forged') })), error => error.code === 'TEXT_INPUT_SNAPSHOT_INVALID');
  const small = createTextInputSnapshots({ store: env.store, dataDir: env.dataDir, maxBodyBytes: 10 }), requestBody = body('too large for this configured single request');
  await assert.rejects(env.own(() => small.save({ bindingFingerprint: fingerprint('too-large'), requestBody, budget: deepseekMediaBudget({ requestBody, modelId: 'deepseek-v4.1-flash' }) })), error => error.code === 'TEXT_INPUT_SNAPSHOT_INVALID');
  assert.throws(() => createTextInputSnapshots({ store: env.store, dataDir: env.dataDir, maxBodyBytes: 48 * 1024 * 1024 + 1 }), /配置无效/);
  assert.equal(env.store.maps.records.size, 2);
});

test('existing expiry still removes unused inputs while preserving queued, retained and financially held inputs', async t => {
  const env = await fixture(t, { ttlMs: 100 }), unused = await env.save('unused'), queued = await env.save('queued'), review = await env.save('review');
  const task = { id: randomUUID(), status: 'queued', tool: 'director', textPreparation: queued };
  env.own(() => env.store.creativeJobs.set(task.id, task)); await env.own(() => env.snapshots.retain(queued, task.id));
  env.own(() => { const id = randomUUID(); env.store.records.set(id, { id, type: 'commerce-credit', data: { taskId: randomUUID(), status: 'review', pricingSnapshot: { preparedMedia: review } } }); });
  env.setTime(1_000_101);
  assert.equal(await env.own(() => env.snapshots.find({ bindingFingerprint: unused.bindingFingerprint })), null);
  await assert.rejects(readFile(env.bodyFile(unused)), { code: 'ENOENT' });
  assert.ok(await env.own(() => env.snapshots.read(queued))); assert.ok(await env.own(() => env.snapshots.read(review)));
  assert.ok(await env.save('new accepted-free input'));
  assert.ok(await env.own(() => env.snapshots.read(queued))); assert.ok(await env.own(() => env.snapshots.read(review)));
});

test('acceptance during expiry persistence restores the existing body before any unlink', async t => {
  const env = await fixture(t, { ttlMs: 100 }), handle = await env.save('acceptance race'), persist = env.store.persist.bind(env.store);
  env.setTime(1_000_101); let accepted = false;
  env.store.persist = async () => {
    if (!accepted && !env.store.maps.records.has(handle.id)) {
      accepted = true; env.own(() => { const id = randomUUID(); env.store.creativeJobs.set(id, { id, status: 'queued', tool: 'director', textPreparation: handle }); });
    }
    await persist();
  };
  assert.deepEqual(await env.own(() => env.snapshots.find({ bindingFingerprint: handle.bindingFingerprint })), handle);
  assert.equal(accepted, true); assert.ok(env.durable().some(record => record.id === handle.id));
  assert.equal((await env.own(() => env.snapshots.read(handle))).requestBody, body('acceptance race'));
});
