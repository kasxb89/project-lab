import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from './store.mjs';
import { OwnedMap, withOwner } from './tenant-context.mjs';
import { createWorkspaceRoutes } from './workspace-routes.mjs';
import { createCommerce } from './commerce.mjs';
import { createAgentWorkflow } from './agent-workflow.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const input = { tool: 'image', prompt: '生成一张白色陶瓷杯', assetIds: [], settings: { modelId: 'ycapi-gpt-image-2', providerParams: { mode: 'text-to-image', aspect_ratio: '1:1', resolution: '1K', quality: 'high', output_format: 'png', count: 1 } } };
const configuration = () => ({ textKey: 'controlled-no-network-text', ycapi: { apiKey: 'controlled-no-network-ycapi', baseUrl: 'https://ycapi.invalid' }, commerce: { billing: { enabled: false, prices: [] } } });

test('YCAPI提交必须携带确认指纹，关闭积分也校验价变，公开任务移除采购计划和成本元数据', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-ycapi-quote-route-')), store = new Store(dataDir); await store.init();
  const config = configuration(), provider = { info: () => ({ mode: 'live', imageProvider: 'toapis' }), image: {}, video: {} }; let cost = 0.23, queued = 0;
  const commerce = createCommerce({ store, config: config.commerce, costResolver: async task => { task.ycapiPlan = { secret: 'private-procurement-plan' }; return { currency: 'CNY', costRmb: cost, billingMode: 'fixed_amount', outputCount: 1, laneId: 'image@default:fixture', parameterFingerprint: digest(task.settings) }; } });
  const routes = createWorkspaceRoutes({ store, dataDir, provider, config, commerce, fetchImpl: async () => { assert.fail('不得向模型发请求'); }, readJson: async request => request.body, json: (response, value) => response.value = value, queue: { enqueue() { queued++; return new Promise(() => {}); } } });
  t.after(async () => { await routes.close(); await store.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = (path, method = 'GET', body) => withOwner('alice', async () => { const response = {}; await routes.handle({ body, headers: { 'content-type': 'application/json' } }, response, path, method, new URL(path, 'http://localhost')); return response.value; });
  const quote = await call('/api/creative/quote', 'POST', input); assert.equal(quote.pricing.totalRmb, 0.33); assert.equal(quote.requiresConfirmation, true); assert.equal(queued, 0);
  await assert.rejects(call('/api/creative/jobs', 'POST', input), { code: 'CREDIT_QUOTE_REQUIRED' }); assert.equal(queued, 0);
  cost = 0.24; await assert.rejects(call('/api/creative/jobs', 'POST', { ...input, quoteFingerprint: quote.fingerprint }), { code: 'CREDIT_QUOTE_CHANGED' }); assert.equal(queued, 0);
  const fresh = await call('/api/creative/quote', 'POST', input), task = await call('/api/creative/jobs', 'POST', { ...input, quoteFingerprint: fresh.fingerprint });
  assert.equal(queued, 1); assert.equal(task.providerCost, undefined); assert.equal(task.ycapiPlan, undefined); assert.equal(task.billing.pricing.totalRmb, 0.34);
  const internal = await withOwner('alice', () => store.creativeJobs.get(task.id)); internal.metadata = { retained: 'public-result', ycapi: { actualCostRmb: cost, upstreamBilling: { secret: 'private-supplier-price' }, statusFinal: true, outputCount: 1 } };internal.checkpoint={providers:{private:'private-identity-hash'},results:{image:{billing:{costRmb:cost},metadata:{secret:'private-checkpoint-receipt'},ycapiOutputs:[{url:'https://private-supplier.invalid/output.png'}]}}};
  const described = await call('/api/creative/jobs/'+task.id), listed = await call('/api/creative/jobs');
  assert.equal(described.metadata.retained, 'public-result'); assert.equal(described.metadata.ycapi, undefined);
  assert.equal(described.checkpoint,undefined);
  for (const result of [task, described, listed]) for (const secret of ['private-procurement-plan', 'private-supplier-price', 'providerCost', 'ycapiPlan', 'actualCostRmb','private-identity-hash','private-checkpoint-receipt','private-supplier.invalid']) assert(!JSON.stringify(result).includes(secret));
});

test('Agent自动模式遇到动态价也逐项展示人民币价格，批准后绑定同一报价且不公开采购内容', async t => {
  const maps = { records: new Map(), assets: new Map(), creativeJobs: new Map() }, store = { maps, records: new OwnedMap(maps.records), assets: new OwnedMap(maps.assets), creativeJobs: new OwnedMap(maps.creativeJobs), async persist() {} }, config = configuration(), starts = [], quotedFingerprints = [];
  const workflow = createAgentWorkflow({ store, config, provider: { info: () => ({ mode: 'live', imageProvider: 'toapis' }), image: {}, video: {} }, pollMs: 1,
    getTask: id => store.creativeJobs.get(id),
    quoteTask: async request => {quotedFingerprints.push(digest(request));return { input: request, quote: { enabled: false, chargeable: false, credits: 0, availableCredits: 0, sufficientBalance: true, requiresConfirmation: true, components: [], fingerprint: digest(request), pricing: { currency: 'CNY', totalRmb: 0.33, reservedRmb: 0.33, estimated: false, outputCount: 1, policyVersion: 'ycapi-cost-plus-v1', costRmb: 'private-supplier-price' }, providerCost: { secret: 'private-procurement' } } };},
    startTask: async (request, onCreated) => { starts.push(request); const planner = request.prompt.startsWith('你是创作工作流规划器。'); const task = { id: crypto.randomUUID(), tool: request.tool, mode: 'live', status: 'succeeded', progress: 100, stage: '受控完成', outputs: [], providerCost: { secret: 'private-task-cost' }, ycapiPlan: { secret: 'private-task-plan' }, metadata: { ycapi: { actualCostRmb: 0.23 } }, text: planner ? JSON.stringify({ summary: '受控图像计划', steps: [{ id: 'image', title: '生成杯子图', ...input, dependsOn: [] }] }) : undefined }; store.creativeJobs.set(task.id, task); onCreated(task); return task; },
  });
  t.after(() => workflow.close());
  const session = await workflow.create({ prompt: '生成白杯图片', approvalMode: 'auto', approvalScope: 'all' });
  let pending;
  for (let i = 0; i < 200; i++) { const value = workflow.get(session.id); if (value.runs[0].status === 'awaiting_tool_approval') { pending = value; break; } if (value.runs[0].status === 'failed') assert.fail(value.runs[0].error); await delay(2); }
  assert(pending); assert.equal(starts.length, 1); const run = pending.runs[0], approval = run.pendingToolApproval;
  assert.equal(run.approvalMode, 'request'); assert.equal(run.approvalScope, 'tools'); assert.equal(approval.quote.pricing.totalRmb, 0.33); assert.equal(approval.quote.requiresConfirmation, true); assert.equal(approval.settings.providerParams.resolution, '1K');
  for (const secret of ['private-supplier-price', 'private-procurement', 'private-task-cost', 'private-task-plan', 'actualCostRmb']) assert(!JSON.stringify(pending).includes(secret));
  await workflow.approve(session.id, { runId: run.id, stage: 'tool', stepId: approval.stepId, quoteFingerprint: approval.quoteFingerprint });
  for (let i = 0; i < 200 && workflow.get(session.id).runs[0].status !== 'succeeded'; i++) await delay(2);
  assert.equal(workflow.get(session.id).runs[0].status, 'succeeded'); assert.equal(starts.length, 2); assert.equal(starts[1].quoteFingerprint, quotedFingerprints.at(-1));
});

test('YCAPI缺少Commerce时不使用零积分占位报价，也不能以任意指纹直接创建任务',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-ycapi-no-retail-')),store=new Store(dataDir);await store.init();let queued=0;
  const routes=createWorkspaceRoutes({store,dataDir,config:configuration(),provider:{info:()=>({mode:'live',imageProvider:'toapis'}),image:{},video:{}},fetchImpl:async()=>assert.fail('没有报价服务不得调用供应商'),readJson:async request=>request.body,json:(response,value)=>response.value=value,queue:{enqueue(){queued++;return new Promise(()=>{});}}});
  t.after(async()=>{await routes.close();await store.close();await rm(dataDir,{recursive:true,force:true});});
  const call=(path,body)=>withOwner('alice',()=>routes.handle({body,headers:{'content-type':'application/json'}},{},path,'POST',new URL(path,'http://localhost')));
  await assert.rejects(call('/api/creative/quote',input),{code:'YCAPI_PRICE_UNAVAILABLE'});
  await assert.rejects(call('/api/creative/jobs',{...input,quoteFingerprint:'0'.repeat(64)}),{code:'YCAPI_PRICE_UNAVAILABLE'});
  assert.equal(queued,0);assert.equal(store.maps.creativeJobs.size,0);
});
