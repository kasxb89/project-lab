import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.mjs';
import { applyManualCredit } from '../scripts/manual-credit.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'yunshu-manual-credit-'));
  const store = new Store(dir); await store.init();
  t.after(async () => { await store.close(); await rm(dir, { recursive: true, force: true }); });
  return { store, request: { ownerId: 'alice', operationId: 'manual-credit-' + randomUUID(), code: randomBytes(32).toString('hex').toUpperCase(), credits: 10000, days: 730 } };
}
test('authorized manual credit adds exactly10000 once with an audited non-payment grant', async t => {
  const { store, request } = await fixture(t);
  const result = await applyManualCredit({ store, ...request });
  assert.equal(result.addedCredits, 10000); assert.equal(result.afterBalance, 10000); assert.equal(result.replayDuplicate, true);
  const again = await applyManualCredit({ store, ...request });
  assert.equal(again.addedCredits, 0); assert.equal(again.afterBalance, 10000);
  const records = [...store.maps.records.values()]; assert.equal(records.length, 2);
  assert.equal(records.filter(value => value.type === 'commerce-order').length, 0);
  const ledger = records.find(value => value.type === 'commerce-ledger');
  assert.equal(ledger.data.description, '用户授权人工增加积分（非付款）');
  assert.equal(ledger.data.units, 1000000); assert.equal(ledger.data.manualAdjustment, true);
  assert.equal(ledger.data.providerPaymentId, undefined);
  await assert.rejects(applyManualCredit({ store, ...request, ownerId: 'bob' }), /人工积分操作/);
  await assert.rejects(applyManualCredit({ store, ...request, credits: 20000 }), /人工积分操作/);
  assert.equal(store.maps.records.size, 2);
});
test('failed persistence rolls back manual credit without leaving a false balance or payment', async t => {
  const { store, request } = await fixture(t), persist = store.persist.bind(store); let failed = false;
  store.persist = async () => { if (!failed) { failed = true; throw Error('controlled persistence failure'); } return persist(); };
  await assert.rejects(applyManualCredit({ store, ...request }), /controlled persistence failure/);
  assert.equal(store.maps.records.size, 0);
  const result = await applyManualCredit({ store, ...request }); assert.equal(result.afterBalance, 10000);
});
