import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskQueue } from './task-queue.mjs';
import { createSpeechRoutes } from './speech-routes.mjs';
import { OwnedMap, currentOwner, withContext } from './tenant-context.mjs';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
test('cancelling a waiting ID resolves only its queue promise and preserves every active task', async t => {
  const queue = new TaskQueue({ concurrency: 2 }), started = deferred(), hold = deferred();
  let activeCount = 0, completed = 0, targetExecuted = false, otherExecuted = false, finalized = false;
  t.after(async () => { const close = queue.close(); hold.resolve(); await close; });
  const active = id => queue.enqueue(id, async () => { if (++activeCount === 2) started.resolve(); await hold.promise; completed++; });
  const one = active('active-one'), two = active('active-two'); await started.promise;
  const target = queue.enqueue('cancel-only-this', async () => { targetExecuted = true; }).finally(() => { finalized = true; });
  const other = queue.enqueue('preserve-this-waiter', async () => { otherExecuted = true; });
  assert.equal(queue.info().queued, 2);
  assert.equal(queue.cancelQueued('active-one'), false); assert.equal(queue.cancelQueued('missing'), false);
  assert.equal(queue.cancelQueued('cancel-only-this'), true);
  assert.deepEqual(queue.info(), { concurrency: 2, active: 2, queued: 1 });
  await target; assert.equal(finalized, true); assert.equal(targetExecuted, false); assert.equal(otherExecuted, false); assert.equal(completed, 0);
  assert.equal(queue.cancelQueued('cancel-only-this'), false);
  hold.resolve(); await Promise.all([one, two, other]); assert.equal(completed, 2); assert.equal(otherExecuted, true);
});

test('queued speech cancellation removes admission and settles its original owner exactly once', async t => {
  const queue = new TaskQueue({ concurrency: 2 }), hold = deferred(), started = deferred(); let activeCount = 0, generated = 0;
  t.after(async () => { const close = queue.close(); hold.resolve(); await close; });
  for (const id of ['active-one', 'active-two']) queue.enqueue(id, async () => { if (++activeCount === 2) started.resolve(); await hold.promise; });
  await started.promise;
  const id = '10000000-0000-4000-8000-000000000003', ownerId = 'speech-owner-alice', date = new Date().toISOString();
  const task = { id, ownerId, tool: 'speech', mode: 'live', status: 'queued', progress: 0, outputs: [], events: [], billingSubmission: 'none', createdAt: date, updatedAt: date, metadata: { operation: 'preset' }, settings: { modelId: 'qwen3-tts-flash' } };
  const maps = { creativeJobs: new Map([[id, task]]), records: new Map(), assets: new Map(), projects: new Map() }, store = { maps, async persist() {} };
  for (const [kind, map] of Object.entries(maps)) store[kind] = new OwnedMap(map);
  const settlements = [];
  const service = createSpeechRoutes({ store, queue, dataDir: '/unused-pure-memory', config: { commerce: { billing: { enabled: true } } }, provider: { speech: { info: () => ({ configured: true, provider: 'qwen-tts', paid: true, cloud: true }), generate: async () => { generated++; assert.fail('A cancelled queued speech must never submit'); } } }, commerce: { async finishTask(saved, input) { settlements.push({ id: saved.id, ownerId: currentOwner(), outcome: input.outcome, submission: saved.billingSubmission }); } } });
  t.after(() => service.close()); service.recoverQueued(); assert.equal(queue.info().queued, 1);
  await withContext({ ownerId }, () => service.adminCancel(id));
  assert.deepEqual(queue.info(), { concurrency: 2, active: 2, queued: 0 }); assert.equal(generated, 0); assert.equal(task.status, 'cancelled'); assert.equal(task.events.at(-1).message, task.stage);
  assert.deepEqual(settlements, [{ id, ownerId, outcome: 'cancelled', submission: 'none' }]);
  await assert.rejects(withContext({ ownerId: 'another-owner' }, () => service.adminCancel(id)), { code: 'NOT_FOUND' });
});
