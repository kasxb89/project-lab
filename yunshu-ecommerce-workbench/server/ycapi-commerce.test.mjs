import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.mjs';
import { withOwner, withContext } from './tenant-context.mjs';
import { createCommerce } from './commerce.mjs';
import { createYcapiPriceSnapshot } from './ycapi-pricing.mjs';

async function fixture(t, options = {}) {
  const { enabled = true } = options, creditsPerCny = Object.hasOwn(options, 'creditsPerCny') ? options.creditsPerCny : 1000;
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-ycapi-commerce-'));
  const config = { billing: { enabled, creditsPerCny, prices: [{ tool: 'image', unit: 'task', credits: 3 }] }, redeemCodes: [{ id: 'fixture', codeHash: createHash('sha256').update('PRICE-FIXTURE').digest('hex'), credits: 100000, days: 30 }] };
  let price = { currency: 'CNY', costRmb: 0.23, billingMode: 'fixed_amount', outputCount: 1, laneId: 'image@default:main', parameterFingerprint: 'a'.repeat(64) }, calls = 0;
  const costResolver = async task => {
    if (task.model?.protocol !== 'ycapi') return undefined; calls++;
    if(task.checkpoint?.startedAt)throw Object.assign(new Error('报价不能覆盖已提交的执行计划'),{code:'ALREADY_SUBMITTED'});
    const kind=['image','image-set'].includes(task.tool)?'image':'video';
    task.ycapiPlan={version:1,kind,upstreamModelId:(task.settings?.modelId||task.model.id).replace(/^ycapi-/,''),laneId:price.laneId,parameterFingerprint:price.parameterFingerprint,outputCount:price.outputCount,...(kind==='video'?{outputDurationSeconds:price.outputDurationSeconds}:{}),entries:[{step:kind,index:0,laneId:price.laneId}]};
    return { ...price };
  };
  let store = new Store(directory); await store.init(); let commerce = createCommerce({ store, config, costResolver });
  const own = work => withOwner('alice', work);
  await own(() => commerce.redeem({ code: 'PRICE-FIXTURE' }));
  t.after(async () => { await store.close(); await rm(directory, { recursive: true, force: true }); });
  return { own, config, get store() { return store; }, get commerce() { return commerce; }, get calls() { return calls; }, setPrice(value) { price = { ...price, ...value }; }, async restart() { await store.close(); store = new Store(directory); await store.init(); commerce = createCommerce({ store, config, costResolver }); } };
}
const task = changes => ({ id: crypto.randomUUID(), tool: 'image', mode: 'live', model: { id: 'image-model', protocol: 'ycapi' }, settings: { modelId: 'image-model' }, status: 'queued', outputs: [], billingSubmission: 'none', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...changes });

test('动态人民币报价优先于旧静态价，预占冻结采购快照且刷新价必须重新确认', async t => {
  const env = await fixture(t), job = task(), quote = await env.own(() => env.commerce.quoteTask(job));
  assert.equal(quote.credits, 330); assert.equal(quote.requiresConfirmation, true); assert.equal(quote.pricing.totalRmb, 0.33); assert.equal(quote.pricing.costRmb, undefined);
  env.setPrice({ costRmb: 0.24 });
  await assert.rejects(env.own(() => env.commerce.reserveTask(job, { collection: 'creativeJobs', expectedQuoteFingerprint: quote.fingerprint })), { code: 'CREDIT_QUOTE_CHANGED' });
  assert.equal((await env.own(() => env.commerce.summary())).balance, 100000); assert.equal(env.store.maps.creativeJobs.size, 0);
  const fresh = await env.own(() => env.commerce.quoteTask(job));
  const reserved = await env.own(() => env.commerce.reserveTask(job, { collection: 'creativeJobs', expectedQuoteFingerprint: fresh.fingerprint }));
  assert.equal(reserved.reservedCredits, 340); assert.equal(job.providerCost.costRmb, 0.24);
  const record = [...env.store.maps.records.values()].find(item => item.type === 'commerce-credit');
  assert.equal(record.data.pricingSnapshot.fingerprint, job.providerCost.fingerprint); assert.equal(record.data.pricingSnapshot.creditsPerCny, 1000);
});

test('fresh quote receipts expose verification time without changing a stable price or leaking procurement data', async t => {
  const env = await fixture(t), job = task();
  const first = await env.own(() => env.commerce.quoteTask(job));
  await new Promise(resolve => setTimeout(resolve, 3));
  const second = await env.own(() => env.commerce.quoteTask(job));
  assert(Number.isFinite(Date.parse(first.quotedAt)));
  assert(Number.isFinite(Date.parse(second.quotedAt)));
  assert(Date.parse(second.quotedAt) > Date.parse(first.quotedAt));
  assert.equal(first.fingerprint, second.fingerprint);
  assert.deepEqual(first.pricing, second.pricing);
  assert(!Object.hasOwn(second.pricing, 'costRmb'));
  assert(!Object.hasOwn(second.pricing, 'laneId'));
});

test('重启queryOnly和已预占任务复用原价不再次估价或扣费，完整成功幂等结算', async t => {
  const env = await fixture(t), job = task();
  await env.own(() => env.commerce.reserveTask(job, { collection: 'creativeJobs' }));
  const calls = env.calls; env.config.billing.creditsPerCny = 2; await env.restart();
  const rehydrated = await env.own(() => env.store.creativeJobs.get(job.id));
  env.setPrice({ costRmb: 90, laneId: 'image@other:backup' });
  const resumed = await env.own(() => env.commerce.quoteTask(rehydrated, { remaining: true, queryOnly: true }));
  assert.equal(env.calls, calls); assert.equal(resumed.credits, 0); assert.equal(resumed.requiresConfirmation, false); assert.equal(resumed.pricing.totalRmb, 0.33);
  await env.own(() => env.commerce.assertReservedTask(rehydrated)); assert.equal(env.calls, calls);
  rehydrated.status = 'succeeded'; rehydrated.metadata = { ycapi: { statusFinal: true, outputCount: 1 } };
  const settled = await env.own(() => env.commerce.finishTask(rehydrated));
  assert.equal(settled.status, 'settled'); assert.equal(settled.actualCredits, 330);
  await env.own(() => env.commerce.finishTask(rehydrated)); await env.restart();
  assert.equal((await env.own(() => env.commerce.summary())).balance, 99670);
  assert.equal((await env.own(() => env.commerce.ledger())).filter(item => item.type === 'consume').length, 1); assert.equal(env.calls, calls);
});

test('token须真实费用结算，缺少费用进入review，未确认费用不能突破预占', async t => {
  const env = await fixture(t), job = task(); env.setPrice({ billingMode: 'token_metered', costRmb: 0.4, reserveCostRmb: 1 });
  const quote = await env.own(() => env.commerce.quoteTask(job)); assert.equal(quote.pricing.totalRmb, 0.5); assert.equal(quote.pricing.reservedRmb, 1.1); assert.equal(quote.credits, 1100);
  await env.own(() => env.commerce.reserveTask(job, { collection: 'creativeJobs', expectedQuoteFingerprint: quote.fingerprint }));
  job.status = 'succeeded'; job.metadata = { ycapi: { statusFinal: true, outputCount: 1 } };
  assert.equal((await env.own(() => env.commerce.finishTask(job))).status, 'review');
  job.metadata.ycapi.actualCostRmb = 1.01;
  assert.equal((await env.own(() => env.commerce.finishTask(job))).status, 'review');
  job.metadata.ycapi.actualCostRmb = 0.25;
  const settled = await env.own(() => env.commerce.finishTask(job)); assert.equal(settled.status, 'settled'); assert.equal(settled.actualCredits, 350); assert.equal(settled.pricing.totalRmb, 0.35); assert.equal(settled.pricing.estimated, false);
  assert.equal((await env.own(() => env.commerce.summary())).balance, 99650);
});

test('失败未提交退款，部分成功只加成功图片数量且不猜采购损失', async t => {
  const env = await fixture(t), neverSubmitted = task();
  await env.own(() => env.commerce.reserveTask(neverSubmitted, { collection: 'creativeJobs' })); neverSubmitted.status = 'failed';
  assert.equal((await env.own(() => env.commerce.finishTask(neverSubmitted))).status, 'refunded');
  assert.equal((await env.own(() => env.commerce.summary())).balance, 100000);
  const partial = task(); env.setPrice({ costRmb: 1.2, outputCount: 4 });
  await env.own(() => env.commerce.reserveTask(partial, { collection: 'creativeJobs' })); partial.status = 'failed'; partial.billingSubmission = 'submitted'; partial.metadata = { ycapi: { statusFinal: true, outputCount: 2 } };
  assert.equal((await env.own(() => env.commerce.finishTask(partial))).status, 'review');
  partial.metadata.ycapi.actualCostRmb = 0.7;
  const settled = await env.own(() => env.commerce.finishTask(partial)); assert.equal(settled.actualCredits, 900); assert.equal(settled.pricing.outputCount, 2); assert.equal((await env.own(() => env.commerce.summary())).balance, 99100);
});

test('钱包关闭仍有非免费人民币报价与参数确认，价变仍409，快照持久化', async t => {
  const env = await fixture(t, { enabled: false, creditsPerCny: undefined }), job = task();
  const quote = await env.own(() => env.commerce.quoteTask(job)); assert.equal(quote.credits, 0); assert.equal(quote.chargeable, false); assert.equal(quote.requiresConfirmation, true); assert.equal(quote.pricing.totalRmb, 0.33);
  env.setPrice({ laneId: 'image@alternate:other' });
  await assert.rejects(env.own(() => env.commerce.reserveTask(job, { collection: 'creativeJobs', expectedQuoteFingerprint: quote.fingerprint })), { code: 'CREDIT_QUOTE_CHANGED' });
  const fresh = await env.own(() => env.commerce.quoteTask(job));
  await env.own(() => env.commerce.reserveTask(job, { collection: 'creativeJobs', expectedQuoteFingerprint: fresh.fingerprint }));
  await env.restart(); const saved = await env.own(() => env.store.creativeJobs.get(job.id));
  assert.equal(saved.providerCost.totalRmb, 0.33); assert.equal(saved.billing.pricing.totalRmb, 0.33); assert.equal((await env.own(() => env.commerce.summary())).balance, 100000);
});

test('旧模型静态积分价格与原生时长流程保持兼容，缺失人民币汇率不影响旧静态任务', async t => {
  const env = await fixture(t, { creditsPerCny: undefined });
  const job = task({ model: { id: 'legacy', protocol: 'openai-images' }, settings: { modelId: 'legacy' } });
  const quote = await env.own(() => env.commerce.quoteTask(job)); assert.equal(quote.credits, 3); assert.equal(quote.pricing, undefined); assert.equal(quote.requiresConfirmation, undefined);
  await env.own(() => env.commerce.reserveTask(job, { collection: 'creativeJobs', expectedQuoteFingerprint: quote.fingerprint }));
  job.status = 'succeeded'; assert.equal((await env.own(() => env.commerce.finishTask(job))).actualCredits, 3); assert.equal((await env.own(() => env.commerce.summary())).balance, 99997);
});

test('新人民币报价固定一元1000积分，缺失或旧配置不改售价；持久化失败不遗留扣款或任务', async t => {
  for (const creditsPerCny of [undefined, 1]) {
    const fixed = await fixture(t, { creditsPerCny }), draft = task();
    const quote = await fixed.own(() => fixed.commerce.quoteTask(draft));
    assert.equal(quote.pricing.totalRmb, 0.33); assert.equal(quote.credits, 330); assert.equal(draft.providerCost.creditsPerCny, 1000);
    for (const clientSource of ['web', 'miniapp']) {
      const clientQuote = await withContext({ ownerId: 'alice', clientSource }, () => fixed.commerce.quoteTask(task()));
      assert.equal(clientQuote.clientSource, clientSource); assert.equal(clientQuote.credits, 330); assert.equal(clientQuote.pricing.totalRmb, 0.33);
    }
    fixed.setPrice({ costRmb: 0.000001 });
    const precise = await fixed.own(() => fixed.commerce.quoteTask(task())); assert.equal(precise.pricing.totalRmb, 0.100001); assert.equal(precise.credits, 100.01);
    fixed.setPrice({ costRmb: 0.2, outputCount: 2, outputDurationSeconds: 5 });
    const video = task({ tool: 'video', model: { id: 'video-model', protocol: 'ycapi' }, settings: { modelId: 'video-model', duration: 5 } });
    const videoQuote = await fixed.own(() => fixed.commerce.quoteTask(video)); assert.equal(videoQuote.pricing.totalRmb, 1.2); assert.equal(videoQuote.credits, 1200); assert.equal(videoQuote.pricing.totalOutputSeconds, 10);
    assert.equal((await fixed.own(() => fixed.commerce.summary())).balance, 100000);
  }
  const env = await fixture(t), job = task();
  const persist = env.store.persist.bind(env.store); let failOnce = true;
  env.store.persist = async () => { if (failOnce) { failOnce = false; throw new Error('controlled persistence error'); } return persist(); };
  await assert.rejects(env.own(() => env.commerce.reserveTask(job, { collection: 'creativeJobs' })), /controlled persistence/);
  assert.equal(env.store.maps.creativeJobs.size, 0); assert.equal(job.billing, undefined);
  assert.equal((await env.own(() => env.commerce.summary())).balance, 100000);
  assert.equal((await env.own(() => env.commerce.reservations())).length, 0);
});

test('关闭钱包的部分批量恢复复用持久报价与原计划，重启后quote/reserve不重新估价或上传', async t => {
  const env=await fixture(t,{enabled:false,creditsPerCny:undefined}),job=task();env.setPrice({costRmb:1.2,outputCount:4});
  const first=await env.own(()=>env.commerce.quoteTask(job));
  await env.own(()=>env.commerce.reserveTask(job,{collection:'creativeJobs',expectedQuoteFingerprint:first.fingerprint}));
  job.status='failed';job.checkpoint={startedAt:new Date().toISOString(),taskIds:{image:'already-accepted-upstream-id'},completed:{image:false},pending:{'image:remaining':false}};
  job.ycapiPlan.entries.push({step:'image:remaining',index:1,laneId:job.providerCost.laneId});job.ycapiPlan.entries[0].taskId='already-accepted-upstream-id';
  job.metadata={ycapi:{statusFinal:false,outputCount:1}};await env.own(()=>env.store.persist());
  const calls=env.calls,plan=structuredClone(job.ycapiPlan),snapshot=structuredClone(job.providerCost);await env.restart();
  env.setPrice({costRmb:90,laneId:'image@changed:backup',parameterFingerprint:'f'.repeat(64)});
  const saved=await env.own(()=>env.store.creativeJobs.get(job.id));
  const query=await env.own(()=>env.commerce.quoteTask(saved,{remaining:true,queryOnly:true}));assert.equal(query.requiresConfirmation,false);assert.equal(env.calls,calls);
  const resumed=await env.own(()=>env.commerce.quoteTask(saved,{remaining:true,queryOnly:false}));
  assert.equal(resumed.pricing.totalRmb,1.6);assert.equal(resumed.requiresConfirmation,true);assert.equal(resumed.credits,0);
  await env.own(()=>env.commerce.reserveTask(saved,{collection:'creativeJobs',allowReopen:true,expectedQuoteFingerprint:resumed.fingerprint}));
  await env.own(()=>env.commerce.assertReservedTask(saved));
  assert.equal(env.calls,calls);assert.deepEqual(saved.ycapiPlan,plan);assert.deepEqual(saved.providerCost,snapshot);
  assert.equal((await env.own(()=>env.commerce.reservations())).length,0);assert.equal((await env.own(()=>env.commerce.summary())).balance,100000);
});

test('关闭钱包恢复的报价快照或执行计划不匹配时拒绝，不重新报价、不覆盖已提交计划', async t => {
  const env=await fixture(t,{enabled:false,creditsPerCny:undefined}),job=task();await env.own(()=>env.commerce.reserveTask(job,{collection:'creativeJobs'}));
  job.status='failed';job.checkpoint={startedAt:new Date().toISOString(),taskIds:{image:'accepted'},completed:{},pending:{}};await env.own(()=>env.store.persist());
  const original=structuredClone(job),calls=env.calls;
  const cases=[
    value=>{delete value.providerCost;},value=>{delete value.ycapiPlan;},
    value=>{value.providerCost.totalRmb=0.01;},value=>{value.providerCost.costRmb=0;},value=>{value.providerCost.fingerprint='0'.repeat(64);},
    value=>{value.providerCost.totalRmb=0.01;const {fingerprint,...body}=value.providerCost;value.providerCost.fingerprint=createHash('sha256').update(JSON.stringify(body)).digest('hex');},
    value=>{value.settings.modelId='changed-model';},value=>{value.model.id='changed-model';},value=>{value.ycapiPlan.upstreamModelId='changed-model';},
    value=>{value.ycapiPlan.parameterFingerprint='b'.repeat(64);},value=>{value.ycapiPlan.laneId='image@other:route';},value=>{value.ycapiPlan.entries[0].laneId='image@other:route';},
    value=>{value.ycapiPlan.outputCount=2;},value=>{value.ycapiPlan.kind='video';},
  ];
  for(const mutate of cases){
    const altered=structuredClone(original);mutate(altered);await env.own(()=>env.store.creativeJobs.set(job.id,altered));const before=structuredClone(altered);
    await assert.rejects(env.own(()=>env.commerce.quoteTask(altered,{remaining:true,queryOnly:false})),{code:'YCAPI_PRICE_SNAPSHOT_INVALID'});
    await assert.rejects(env.own(()=>env.commerce.reserveTask(altered,{collection:'creativeJobs',allowReopen:true})),{code:'YCAPI_PRICE_SNAPSHOT_INVALID'});
    assert.equal(env.calls,calls);assert.deepEqual(altered,before);
  }
  await env.own(()=>env.store.creativeJobs.delete(job.id));
  await assert.rejects(env.own(()=>env.commerce.quoteTask(structuredClone(original),{remaining:true})),{code:'YCAPI_PRICE_SNAPSHOT_INVALID'});assert.equal(env.calls,calls);
});

test('已有钱包预占的新增步骤仍要求人民币确认，冻结价不重估且不重复预占', async t => {
  const env=await fixture(t),job=task();env.setPrice({costRmb:1.2,outputCount:4});
  await env.own(()=>env.commerce.reserveTask(job,{collection:'creativeJobs'}));job.status='failed';job.billingSubmission='submitted';job.checkpoint={startedAt:new Date().toISOString(),taskIds:{image:'known-original-id'},pending:{remaining:false}};
  await env.own(()=>env.commerce.finishTask(job));const calls=env.calls;env.setPrice({costRmb:90,laneId:'image@changed:route'});
  const query=await env.own(()=>env.commerce.quoteTask(job,{remaining:true,queryOnly:true}));assert.equal(query.requiresConfirmation,false);assert.equal(query.credits,0);
  const resumed=await env.own(()=>env.commerce.quoteTask(job,{remaining:true,queryOnly:false}));assert.equal(resumed.requiresConfirmation,true);assert.equal(resumed.pricing.totalRmb,1.6);assert.equal(resumed.credits,0);assert.equal(resumed.reason,'already_reserved');
  await env.own(()=>env.commerce.reserveTask(job,{collection:'creativeJobs',allowReopen:true,expectedQuoteFingerprint:resumed.fingerprint}));
  assert.equal(env.calls,calls);assert.equal((await env.own(()=>env.commerce.reservations())).length,1);assert.equal((await env.own(()=>env.commerce.summary())).balance,98400);
  job.ycapiPlan.laneId='image@tampered:route';
  for(const work of [()=>env.commerce.quoteTask(job,{remaining:true}),()=>env.commerce.reserveTask(job,{collection:'creativeJobs',allowReopen:true}),()=>env.commerce.assertReservedTask(job)])await assert.rejects(env.own(work),{code:'YCAPI_PRICE_SNAPSHOT_INVALID'});
  assert.equal(env.calls,calls);assert.equal((await env.own(()=>env.commerce.summary())).balance,98400);
});

test('历史一元一积分快照跨重启查询、退回、恢复和结算均保留原率，新任务独立使用1000', async t => {
  const env = await fixture(t), job = task(), date = job.createdAt, reservationId = crypto.randomUUID();
  const price = createYcapiPriceSnapshot({ currency: 'CNY', costRmb: 0.23, billingMode: 'fixed_amount', outputCount: 1, laneId: 'image@default:main', parameterFingerprint: 'a'.repeat(64) }, { kind: 'image', modelId: 'image-model', creditsPerCny: 1, requireCredits: true });
  job.providerCost = price;
  job.ycapiPlan = { version: 1, kind: 'image', upstreamModelId: 'image-model', laneId: price.laneId, parameterFingerprint: price.parameterFingerprint, outputCount: 1, entries: [{ step: 'image', index: 0, laneId: price.laneId }] };
  const originalPlan = structuredClone(job.ycapiPlan), originalSnapshot = structuredClone(price);
  await env.own(async () => {
    const grant = [...env.store.records.values()].find(record => record.type === 'commerce-ledger' && record.data.entryType === 'redeem');
    const quote = { enabled: true, chargeable: true, credits: 0.33, availableCredits: 100000, sufficientBalance: true, components: [{ unit: 'task', quantity: 1, unitPrice: 0.33, credits: 0.33 }], tool: 'image', modelId: 'image-model', fingerprint: 'b'.repeat(64) };
    const reservation = { id: reservationId, type: 'commerce-credit', createdAt: date, updatedAt: date, data: { taskId: job.id, sequence: 1, quote, pricingSnapshot: price, reservedUnits: 33, status: 'reserved', allocations: [{ grantId: grant.id, bucket: 'recharge', units: 33 }] } };
    const consume = { id: crypto.randomUUID(), type: 'commerce-ledger', createdAt: date, updatedAt: date, data: { entryType: 'consume', bucket: 'recharge', units: -33, grantId: grant.id, reservationId, taskId: job.id, description: '任务积分预占' } };
    env.store.records.set(reservation.id, reservation); env.store.records.set(consume.id, consume); env.store.creativeJobs.set(job.id, job); await env.store.persist();
  });
  env.config.billing.creditsPerCny = 1000; await env.restart();
  const saved = await env.own(() => env.store.creativeJobs.get(job.id));
  const query = await env.own(() => env.commerce.quoteTask(saved, { remaining: true, queryOnly: true }));
  assert.equal(query.credits, 0); assert.equal(query.pricing.totalRmb, 0.33); await env.own(() => env.commerce.assertReservedTask(saved));
  assert.equal(env.calls, 0); assert.deepEqual(saved.providerCost, originalSnapshot); assert.deepEqual(saved.ycapiPlan, originalPlan);
  saved.status = 'failed'; await env.own(() => env.commerce.finishTask(saved)); assert.equal((await env.own(() => env.commerce.summary())).balance, 100000);
  const resumed = await env.own(() => env.commerce.quoteTask(saved, { remaining: true })); assert.equal(resumed.credits, 0.33); assert.equal(saved.providerCost.creditsPerCny, 1);
  await env.own(() => env.commerce.reserveTask(saved, { collection: 'creativeJobs', allowReopen: true, expectedQuoteFingerprint: resumed.fingerprint }));
  saved.status = 'succeeded'; saved.metadata = { ycapi: { statusFinal: true, outputCount: 1 } };
  const settled = await env.own(() => env.commerce.finishTask(saved)); assert.equal(settled.actualCredits, 0.33); assert.equal(settled.pricing.totalRmb, 0.33);
  await env.restart(); assert.equal((await env.own(() => env.commerce.summary())).balance, 99999.67); assert.equal(env.calls, 0);
  const fresh = task(), quote = await env.own(() => env.commerce.quoteTask(fresh)); assert.equal(quote.credits, 330); assert.equal(quote.pricing.totalRmb, 0.33); assert.equal(fresh.providerCost.creditsPerCny, 1000);
});
