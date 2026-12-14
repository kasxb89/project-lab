import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.mjs';
import { createCommerce } from './commerce.mjs';
import { withOwner } from './tenant-context.mjs';

async function fixture(t, prices = [{ tool: 'video', unit: 'second', credits: 1 }]) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-native-duration-billing-'));
  const config = { billing: { enabled: true, prices }, redeemCodes: [{ id: 'controlled-native-card', codeHash: createHash('sha256').update('NATIVE-DURATION-CARD').digest('hex'), credits: 100, days: 30 }] };
  let store = new Store(dataDir); await store.init();
  const create = () => createCommerce({ store, config, fetchImpl: async () => assert.fail('Native billing tests cannot call any remote service') });
  let commerce = create();
  t.after(async () => { await store.close(); await rm(dataDir, { recursive: true, force: true }); });
  const own = work => withOwner('native-owner', work);
  await own(() => commerce.redeem({ code: 'NATIVE-DURATION-CARD' }));
  const job = { id: crypto.randomUUID(), tool: 'video', mode: 'live', status: 'queued', nativeBillingRequired: true, model: { id: 'seedance-2.5', protocol: 'ark-videos' }, settings: { modelId: 'seedance-2.5', duration: 30 }, metadata: {}, outputs: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  return { own, job, get store() { return store; }, get commerce() { return commerce; }, async reserve() { return own(() => commerce.reserveTask(job, { collection: 'creativeJobs' })); }, async restart() { await store.close(); store = new Store(dataDir); await store.init(); commerce = create(); } };
}
const measured = (actualDuration, reservedDuration = 30) => ({ rule: 'ceil_actual', actualDuration, reservedDuration });

test('原生时长计费：30秒上限预占，5.54秒真实成片按6秒结算并原子返差额，重启或恢复不重复扣', async t => {
  const env = await fixture(t), reservation = await env.reserve(); assert.equal(reservation.reservedCredits, 30);
  assert.equal((await env.own(() => env.commerce.summary())).balance, 70);
  env.job.metadata.nativeBilling = measured(5.54); env.job.status = 'succeeded';
  const finished = await env.own(() => env.commerce.finishTask(env.job)); assert.equal(finished.status, 'settled'); assert.equal(finished.actualCredits, 6);
  assert.equal((await env.own(() => env.commerce.summary())).balance, 94);
  const refunds = (await env.own(() => env.commerce.ledger())).filter(item => item.type === 'refund'); assert.equal(refunds.length, 1); assert.equal(refunds[0].delta, 24);
  await env.own(() => env.commerce.finishTask(env.job)); await env.restart();
  const stored = env.own(() => env.store.creativeJobs.get(env.job.id)); await env.own(() => env.commerce.finishTask(stored));
  assert.equal((await env.own(() => env.commerce.summary())).balance, 94); assert.equal((await env.own(() => env.commerce.ledger())).filter(item => item.type === 'refund').length, 1);
});

test('原生时长计费：按原预占费率计算到百分之一积分，固定task分量不随时长减少', async t => {
  const env = await fixture(t, [{ tool: 'video', unit: 'second', credits: .29 }, { tool: 'video', unit: 'task', credits: 2.55 }]);
  const reservation = await env.reserve(); assert.equal(reservation.reservedCredits, 11.25);
  env.job.metadata.nativeBilling = measured(5.54); env.job.status = 'succeeded';
  const finished = await env.own(() => env.commerce.finishTask(env.job)); assert.equal(finished.actualCredits, 4.29); assert.equal((await env.own(() => env.commerce.summary())).balance, 95.71);
});

test('原生时长计费：缺测量、无效/越界测量或非原生协议均待核对，不把预占冒充实际费用', async t => {
  const cases = [
    ['missing', undefined], ['wrong rule', { ...measured(5.54), rule: 'client_actual' }], ['zero', measured(0)], ['not finite', measured(NaN)],
    ['above cap', measured(30.04)], ['mismatched cap', measured(5.54, 29)], ['wrong protocol', measured(5.54), 'openai-videos'],
  ];
  for (const [name, metadata, protocol] of cases) await t.test(name, async child => {
    const env = await fixture(child); await env.reserve(); if (metadata !== undefined) env.job.metadata.nativeBilling = metadata; if (protocol) env.job.model.protocol = protocol;
    env.job.status = 'succeeded'; const finished = await env.own(() => env.commerce.finishTask(env.job));
    assert.equal(finished.status, 'review'); assert.equal(finished.reason, 'native_duration_unverified'); assert.equal(finished.actualCredits, undefined);
    assert.equal((await env.own(() => env.commerce.summary())).balance, 70); assert.equal((await env.own(() => env.commerce.summary())).reviewCredits, 30);
    assert.equal((await env.own(() => env.commerce.ledger())).filter(item => item.type === 'refund').length, 0);
  });
});

test('原生时长计费：一帧内封装误差不突破已确认上限，超出一帧则不自动结算', async t => {
  const env = await fixture(t); await env.reserve(); env.job.metadata.nativeBilling = measured(30.01); env.job.status = 'succeeded';
  assert.equal((await env.own(() => env.commerce.finishTask(env.job))).actualCredits, 30); assert.equal((await env.own(() => env.commerce.summary())).balance, 70);
});

test('原生时长计费：尚未执行finish的成功记录可在读取账本时恢复同一实测结算', async t => {
  const env = await fixture(t); await env.reserve(); env.job.metadata.nativeBilling = measured(5.54); env.job.status = 'succeeded'; await env.own(() => env.store.persist()); await env.restart();
  const summary = await env.own(() => env.commerce.summary()); assert.equal(summary.balance, 94); assert.equal(summary.reviewCredits, 0);
  assert.equal((await env.own(() => env.commerce.reservations()))[0].actualCredits, 6);
});

test('原生时长计费：差额退款仍沿用原积分到期时间，不复活已过期额度', async t => {
  const env = await fixture(t); await env.reserve();
  for (const entry of env.store.maps.records.values()) if (entry.type === 'commerce-ledger' && entry.data.entryType === 'redeem') entry.data.expiresAt = new Date(Date.now() - 1).toISOString();
  env.job.metadata.nativeBilling = measured(5.54); env.job.status = 'succeeded';
  assert.equal((await env.own(() => env.commerce.finishTask(env.job))).actualCredits, 6);
  const summary = await env.own(() => env.commerce.summary()); assert.equal(summary.balance, 0); assert.equal(summary.reviewCredits, 0);
  assert.equal((await env.own(() => env.commerce.ledger())).filter(item => item.type === 'refund').length, 1);
});

test('原生时长计费：事务失败回滚实际结算与退款，重投仅退款一次', async t => {
  const env = await fixture(t); await env.reserve(); env.job.metadata.nativeBilling = measured(5.54); env.job.status = 'succeeded';
  const persist = env.store.persist.bind(env.store); let rejected = false;
  env.store.persist = async () => { if (!rejected) { rejected = true; throw new Error('Controlled native settlement persistence failure'); } return persist(); };
  await assert.rejects(env.own(() => env.commerce.finishTask(env.job)), /Controlled native settlement/);
  const balanceBefore = env.own(() => [...env.store.records.values()].filter(item => item.type === 'commerce-ledger').reduce((sum, item) => sum + item.data.units, 0) / 100);
  assert.equal(balanceBefore, 70); assert.equal(env.job.billing.status, 'reserved');
  const finished = await env.own(() => env.commerce.finishTask(env.job)); assert.equal(finished.actualCredits, 6); assert.equal((await env.own(() => env.commerce.summary())).balance, 94);
  assert.equal((await env.own(() => env.commerce.ledger())).filter(item => item.type === 'refund').length, 1);
});

test('原生时长计费：旧固定时长任务没有新server标记时保持原完整结算规则', async t => {
  const env = await fixture(t); delete env.job.nativeBillingRequired; await env.reserve(); env.job.status = 'succeeded';
  assert.equal((await env.own(() => env.commerce.finishTask(env.job))).actualCredits, 30); assert.equal((await env.own(() => env.commerce.summary())).balance, 70);
});
